'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');

function harness() {
  const from = source.indexOf('const AZURE_TARGETS =');
  const to = source.indexOf('// ── WebSocket connection', from);
  assert.ok(from > 0 && to > from, 'target helper source must exist');
  const state = { peers: [], myLang: 'en', targetCodes: [], speakingRequested: false, restartTimer: null };
  const tasks = [];
  let stops=0,starts=0;
  const ctx = {
    state, Set, clearTimeout() {},
    setTimeout(fn) { tasks.push(fn); return tasks.length; },
    stopSpeaking() { stops++; state.targetCodes=[]; },
    startSpeaking() { starts++; return Promise.resolve(); }
  };
  vm.runInNewContext(source.slice(from, to) +
    '\nthis.targetCodes = remoteTargetCodes; this.changed = remoteTargetsChanged; this.restart = restartRemoteSpeaking;',ctx);
  return { ctx,state,tasks,get stops(){return stops;},get starts(){return starts;} };
}

test('roster with unsupported Haitian Creole does not trigger a phantom restart', () => {
  const h=harness();
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'ht'}];
  assert.equal(h.ctx.changed(),false);
  h.state.speakingRequested=true;
  h.ctx.restart();
  assert.equal(h.tasks.length,0);
});

test('roster order and duplicate languages do not cause restart', () => {
  const h=harness();
  h.state.peers=[{lang:'fr'},{lang:'es'},{lang:'fr'}];
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'es'},{lang:'fr'}];
  assert.equal(h.ctx.changed(),false);
});

test('new supported language restarts once; only six Azure targets are requested', () => {
  const h=harness();
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'ja'},{lang:'fr'},{lang:'de'},{lang:'ar'},{lang:'ko'},{lang:'it'},{lang:'ru'},{lang:'ht'}];
  assert.equal(Array.from(h.ctx.targetCodes()).length,6);
  assert.equal(h.ctx.changed(),true);
  h.state.speakingRequested=true;
  h.ctx.restart();
  assert.equal(h.tasks.length,1);
  h.tasks[0]();
  assert.equal(h.stops,1);
  assert.equal(h.starts,1);
});

test('stale results and recognizer stop callbacks cannot affect new sessions', () => {
  assert.match(source,/if\(rec !== state\.recognizer \|\| session !== state\.speechSession\) return/);
  assert.match(source,/const old = state\.recognizer;\s*state\.recognizer = null;/);
  assert.match(source,/stopContinuousRecognitionAsync\(\(\) => old\.close\(\)\)/);
  assert.match(source,/if\(!state\.speakingRequested \|\| session !== state\.speechSession\) return/);
});

test('unavailable Azure token and recognizer startup errors surface visibly', () => {
  assert.match(source,/try \{ creds = await getAzureToken\(\); \}/);
  assert.match(source,/state\.speakingRequested = false;\s*state\.onEvent\('error'/);
  assert.match(source,/rec\.canceled = \(_sender, event\) =>/);
  assert.match(source,/rec\.startContinuousRecognitionAsync\(\s*\(\) => \{\},\s*error =>/);
  assert.match(source,/state\.onEvent\('error', \{ error: String\(error \|\| 'Speech recognition could not start'\) \}\)/);
});

test('100 room replacements close old sockets, reject pending joins and isolate delayed microphone permissions',async()=>{
  const sockets=[],events=[];
  let release,stops=0;
  class Socket {
    static OPEN=1;
    constructor(){sockets.push(this);this.readyState=1}
    send(){}
    close(){this.readyState=3;queueMicrotask(()=>this.onclose())}
  }
  const ctx={window:{addEventListener(){}},WebSocket:Socket,console,clearTimeout,
    navigator:{mediaDevices:{getUserMedia:()=>new Promise(resolve=>{release=resolve})}}};
  vm.runInNewContext(source,ctx);
  const remote=ctx.window.CPRemote;
  remote.on(type=>events.push(type));
  const pending=[];
  for(let i=0;i<100;i++)pending.push(assert.rejects(remote.create({}),/closed before joining/));
  const joined=remote.join('ROOM',{});
  sockets.at(-1).onmessage({data:JSON.stringify({type:'joined',room:'ROOM',participants:[]})});
  await Promise.all([...pending,joined]);
  assert.equal(sockets.filter(s=>s.readyState===1).length,1);
  assert.equal(remote.room,'ROOM');
  const capture=remote.startAudioStream();
  remote.leave();
  release({getTracks:()=>[{stop(){stops++}}]});
  assert.equal(await capture,false);
  assert.equal(stops,1);
  assert.equal(remote.room,null);
  assert.deepEqual(events,['joined','closed']);
});

test('1000 hidden messages skip rendering, late translation cannot cross rooms',async()=>{
  const meet=fs.readFileSync(path.join(__dirname,'..','cp-meet.js'),'utf8');
  const slice=(a,b)=>meet.slice(meet.indexOf(a),meet.indexOf(b,meet.indexOf(a)));
  const input={value:'private'},body={textContent:'old'};
  let renders=0,release;
  const sent=[];
  const ctx={S:{myLang:'ht',roster:[{lang:'fr'}],open:false,unread:0},
    window:{CPRemote:{room:'AAAA'}},send:m=>sent.push(m),renderBadge(){},render(){renders++},
    document:{getElementById:id=>id==='cpmInput'?input:body},
    translateText:()=>new Promise(resolve=>{release=resolve})};
  vm.runInNewContext(slice('  const chat = [];','  function toggle(on')+
    slice('  async function sendChat()', '  // Traduction texte via')+
    slice('  function onChat(m)', '  // ── Main levée')+';this.messages=chat;',ctx);
  for(let i=0;i<1000;i++)ctx.onChat({text:String(i)});
  assert.equal(renders,0);
  assert.equal(ctx.messages.length,1000);
  const late=ctx.sendChat();
  ctx.resetChat();
  release({fr:'sample'});
  await late;
  assert.equal(sent.length,0);
  assert.equal(ctx.messages.length,0);
  assert.equal(ctx.S.unread,0);
  assert.equal(body.textContent,'');
});
