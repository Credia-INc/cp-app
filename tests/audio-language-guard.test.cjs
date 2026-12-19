'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../cp-meet.js'),'utf8');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+1));
function setup({defer=false}={}){
 let finishFetch;const requests=[],played=[],voices=[],diagnostics=[];
 const c={setTimeout,clearTimeout,window:{SpeechSDK:true,twoWayVoiceId:()=>null},Promise,console,
  callTtsEnabled:true,twoWaySessionId:7,
  HT_TTS:'/api/ht-tts',ttsQueue:Promise.resolve(),alreadySpoken:()=>false,
  TTS_VOICES:{en:'en-US-GuyNeural',fr:'fr-FR-VivienneMultilingualNeural',zh:'zh-CN-YunxiNeural'},
  shortCode:x=>x,diagAudio:m=>diagnostics.push(m),azureCreds:async()=>({token:'fake',region:'fake'}),
  playBytes:async(bytes,_mime,allowed)=>{if(!allowed||allowed())played.push(bytes)},
  fetch:async(url,options)=>{requests.push({url,options});if(defer)return new Promise(resolve=>{finishFetch=resolve});return {ok:true,arrayBuffer:async()=>new Uint8Array([1]).buffer}},
  SpeechSDK:{SpeechConfig:{fromAuthorizationToken:()=>({})},SpeechSynthesisOutputFormat:{},
   SpeechSynthesizer:class {constructor(cfg){voices.push(cfg.speechSynthesisVoiceName)}close(){}speakTextAsync(_t,cb){cb({audioData:new Uint8Array([1])})}}}
 };
 vm.runInNewContext(section('  function speakCreole(text','  // Prononce la traduction reçue')+'\n'+section('      const patched = function (text, langCode, _creds, onDone) {','      patched.__cpm = true;')+';this.wrapper=patched;',c);
 return {c,requests,played,voices,diagnostics,resolveFetch(){finishFetch({ok:true,arrayBuffer:async()=>new Uint8Array([1]).buffer})}};
}
const tick=()=>new Promise(setImmediate);
for(const lang of ['ht','fr'])test(`${lang}: muted before enqueue means no provider, callback once`,async()=>{
 const r=setup();r.c.callTtsEnabled=false;let done=0;r.c.wrapper('Bonjour',lang,null,()=>done++);await tick();
 assert.equal(done,1);assert.equal(r.requests.length,0);assert.equal(r.voices.length,0);assert.equal(r.played.length,0);
});
test('Creole muted while request is pending cannot play or switch twice',async()=>{
 const r=setup({defer:true});let done=0;r.c.wrapper('Bonjou','ht',null,()=>done++);await tick();
 assert.equal(r.requests.length,1);r.c.callTtsEnabled=false;r.resolveFetch();await tick();
 assert.equal(r.played.length,0);assert.equal(done,1);
});
test('obsolete session while request is pending cannot play',async()=>{
 const r=setup({defer:true});let done=0;r.c.wrapper('Bonjou','ht',null,()=>done++);await tick();
 r.c.twoWaySessionId++;r.resolveFetch();await tick();assert.equal(r.played.length,0);assert.equal(done,1);
});
test('cancelled queued request cannot fetch after predecessor completes',async()=>{
 const r=setup();let release;r.c.ttsQueue=new Promise(resolve=>{release=resolve});let done=0;
 r.c.wrapper('Bonjou','ht',null,()=>done++);r.c.twoWaySessionId++;release();await tick();
 assert.equal(r.requests.length,0);assert.equal(done,1);
});
test('standard unknown or inherited language never substitutes English',async()=>{
 for(const lang of ['zz','constructor','__proto__','toString']){
  const r=setup();await r.c.speakText('Some text',lang);
  assert.equal(r.voices.length,0);assert.equal(r.requests.length,0);assert.equal(r.diagnostics.length,1);
 }
});
test('Chinese script code chooses Chinese voice, never English',async()=>{
 const r=setup();await r.c.speakText('你好','zh-Hans');assert.deepEqual(r.voices,['zh-CN-YunxiNeural']);
});
test('playback guard stops the single player after mute and releases queue',async()=>{
 let interval,allowed=true,paused=0,revoked=0;
 const audio={currentTime:0,paused:false,ended:false,play:async()=>{},pause(){paused++}};
 const c={Promise,performance:{now:()=>0},ensureAudioEl:()=>audio,duckVoices(){},diagAudio(){},
  URL:{createObjectURL:()=> 'blob:test',revokeObjectURL(){revoked++}},Blob:class{},
  setInterval:fn=>(interval=fn,1),clearInterval(){},setTimeout(){return 1},clearTimeout(){}};
 vm.runInNewContext(section('  function playBytes(buf, mime) {','  /* ── Anti-doublon'),c);
 const p=c.playBytes(new Uint8Array([1]),null,()=>allowed);allowed=false;interval();await p;
 assert.equal(paused,1);assert.equal(revoked,1);assert.equal(audio.onended,null);
});

for (const cancel of [false, true]) test('personal voice failure waits for standard playback before handoff, cancel=' + cancel, async () => {
 const {c,voices}=setup();
 c.VOICE_TTS='/api/voice-tts';
 c.window.twoWayVoiceId=()=> 'TEST';
 c.fetch=async()=>({ok:false,status:503});
 const events=[];
 let release;
 c.playBytes=async (_bytes,_mime,allowed)=>{
   events.push('start');
   await new Promise(resolve=>{release=resolve});
   events.push(allowed()?'end':'cancel');
 };
 c.wrapper('Bonjour','fr',null,()=>events.push('done'));
 await tick();
 assert.deepEqual(events,['start']);
 assert.deepEqual(voices,['fr-FR-VivienneMultilingualNeural']);
 if(cancel)c.twoWaySessionId++;
 c.window.twoWayVoiceId=()=>null;
 c.playBytes=async()=>{events.push('next')};
 c.wrapper('Hello','en',null,()=>events.push('done2'));
 await tick();
 assert.deepEqual(events,['start']);
 release();
 await tick();
 assert.deepEqual(events,['start',cancel?'cancel':'end','done','next','done2']);
});
