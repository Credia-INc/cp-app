'use strict';
// Run: node --test tests/conference-original-voice.test.cjs
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const meet=fs.readFileSync(path.join(__dirname,'..','cp-meet.js'),'utf8');

function harness(startAudioStream=async()=>true, room='ABCD'){
  let stops=0, starts=0, alerts=[];
  const buttons=[{textContent:'',setAttribute(){},id:'confOriginalVoiceBtn'},{textContent:'',setAttribute(){},id:'attOriginalVoiceBtn'}];
  const ctx={
    CPRemote: {
      room,
      async startAudioStream(){starts++;return startAudioStream();},
      stopAudioStream(){stops++;}
    },
    document:{getElementById(id){return buttons.find(x=>x.id===id)||null;}},
    alert(msg){alerts.push(msg);}
  };
  const from=source.indexOf('let confOriginalVoice = false;');
  const to=source.indexOf('let confCurrentTargets =',from);
  assert.ok(from>=0&&to>from,'voice toggle helpers exist');
  vm.runInNewContext(source.slice(from,to)+'\nthis.toggle=toggleConfOriginalVoice;this.stop=stopConfOriginalVoice;this.isOn=()=>confOriginalVoice;',ctx);
  return {ctx,buttons,alerts,get starts(){return starts;},get stops(){return stops;}};
}
test('original microphone requires explicit click and a joined room',async()=>{
  const h=harness();
  assert.equal(h.starts,0);
  await h.ctx.toggle();
  assert.equal(h.starts,1);
  assert.equal(h.ctx.isOn(),true);
  assert.match(h.buttons[0].textContent,/Stop sharing/);
  h.ctx.stop();
  assert.equal(h.ctx.isOn(),false);
  assert.equal(h.stops,1);
});
test('no conference room means no microphone permission request',async()=>{
  const h=harness(async()=>true,null);
  await h.ctx.toggle();
  assert.equal(h.starts,0);
  assert.equal(h.alerts.length,1);
});
test('stop while a microphone request is pending ignores its late completion',async()=>{
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const h=harness(()=>pending);
  const operation=h.ctx.toggle();
  h.ctx.stop();
  release(true);
  await operation;
  assert.equal(h.ctx.isOn(),false);
  assert.equal(h.stops,2);
});
test('view exit and conference stop release the original voice',()=>{
  assert.match(source,/function leaveAttendeeView\(\)\{\s*stopConfOriginalVoice\(\)/);
  assert.match(source,/function stopConference\(label, keepOriginalVoice = false\)\{\s*if\(!keepOriginalVoice\) stopConfOriginalVoice\(\)/);
  assert.match(meet,/return startVoice\(\)\.then\(ok =>/);
  assert.match(source,/id="confOriginalVoiceBtn"/);
  assert.match(source,/id="attOriginalVoiceBtn"/);
});

test('late WebRTC microphone permission cannot reopen a stopped session',async()=>{
  let release,stops=0;
  const ctx={S:{voiceStream:null,roster:[],peers:new Map()},send(){},navigator:{mediaDevices:{
    getUserMedia:()=>new Promise(resolve=>{release=resolve})
  }}};
  vm.runInNewContext(meet.slice(meet.indexOf('  async function startVoice()'),meet.indexOf('  function peer(id)')),ctx);
  const operation=ctx.startVoice();
  ctx.stopVoice();
  release({getTracks:()=>[{stop(){stops++}}]});
  assert.equal(await operation,false);
  assert.equal(stops,1);
  assert.equal(ctx.S.voiceStream,null);
});
