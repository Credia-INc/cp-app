'use strict';
// Actual client functions with synthetic SDK events, responses and recording.
// Offline contract evidence only; no microphone, translation or audio provider.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const html=read('index.html'), helper=read('cp-kreyol.js');
function slice(a,b){const i=html.indexOf(a),j=html.indexOf(b,i+1);assert.ok(i>=0&&j>i);return html.slice(i,j);}
const maps=vm.runInNewContext(slice('const LANG_SPEECH =','// ── State')+';({LANG_SPEECH,LANG_TRANS})');
const languages=Object.entries(maps.LANG_TRANS).filter(([,c])=>c!=='ht');
function setup(name,side='A',fromHt=false,{fail=false,defer=false}={}){
 const nodes={},calls=[],tts=[],errors=[],handoffs=[],recognizers=[],configs=[];
 let resolveMt, recorder;
 const node=id=>nodes[id]??={textContent:'',innerHTML:'',classList:{add(){},remove(){}}};
 class Rec {constructor(config){this.config=config;recognizers.push(this)}startContinuousRecognitionAsync(ok){ok()}}
 class TranslationRec extends Rec{}
 class MR {constructor(){recorder=this;this.mimeType='audio/webm';this.state='inactive'}static isTypeSupported(){return true}start(){this.state='recording'}stop(){this.state='inactive';return this.onstop()}}
 const makeCfg=()=>{const c={targets:[],addTargetLanguage(t){this.targets.push(t)}};configs.push(c);return c};
 const c={...maps,window:{MediaRecorder:MR},AbortController,Blob,MediaRecorder:MR,console,
  setTimeout(){return 1},clearTimeout(){},navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}},
  currentLangA:{name:side==='A'?(fromHt?'Haitian Creole':name):(fromHt?name:'Haitian Creole')},
  currentLangB:{name:side==='B'?(fromHt?'Haitian Creole':name):(fromHt?name:'Haitian Creole')},
  twoWayAutoRunning:true,twoWaySessionId:1,isListening:false,isListeningB:false,
  azureRecognizer:null,azureRecognizerB:null,recognition:null,
  ensureMic:async()=>{},getCpToken:async()=>({token:'fake',region:'fake'}),
  SpeechSDK:{SpeechConfig:{fromAuthorizationToken:makeCfg},SpeechTranslationConfig:{fromAuthorizationToken:makeCfg},
   SpeechRecognizer:Rec,TranslationRecognizer:TranslationRec,AudioConfig:{fromDefaultMicrophoneInput:()=>({})},
   ResultReason:{RecognizedSpeech:1,TranslatedSpeech:2}},
  document:{getElementById:node},animateWave(){},
  typeText(id,t){node(id).textContent=t},
  failTwoWayRecognition(e){errors.push(e.message);c.twoWayAutoRunning=false},
  switchToSpeaker(who){handoffs.push(who)},
  speakCallTTS(text,code,creds,done){tts.push({text,code});done()},
  fetch:async(url,opt)=>{
   calls.push({url,opt});
   if(url.endsWith('asr'))return {ok:true,json:async()=>({text:'Nou bezwen èd.'})};
   if(defer)return new Promise(resolve=>{resolveMt=resolve});
   return {ok:!fail,status:fail?502:200,json:async()=>({translation_text:fromHt?'Synthetic target result':'Nou bezwen èd.'})};
  }
 };
 c.stopListening=()=>{c.isListening=false;c.azureRecognizer?.__lqMtController?.abort();c.azureRecognizer=null};
 c.stopListeningB=()=>{c.isListeningB=false;c.azureRecognizerB?.__lqMtController?.abort();c.azureRecognizerB=null};
 vm.runInNewContext(helper,c);
 vm.runInNewContext(slice('let htTurn = null;','function stopListening(){')+slice('async function startListeningB(){','function stopListeningB(){')+';this.start=()=>'+(side==='A'?'startListening()':'startListeningB()')+';',c);
 return {c,calls,tts,errors,handoffs,recognizers,configs,nodes,start:c.start,
  get recorder(){return recorder},resolve(){resolveMt({ok:true,status:200,json:async()=>({translation_text:'Nou bezwen èd.'})})}};
}
for(const [name,code] of languages)for(const side of ['A','B']) {
 test(`${side}: ${code}→ht uses actual source, MT once, one TTS and handoff`,async()=>{
  const r=setup(name,side);await r.start();
  assert.equal(r.configs[0].targets.length,0);
  assert.equal(r.configs[0].speechRecognitionLanguage,maps.LANG_SPEECH[name]);
  await r.recognizers[0].recognized(null,{result:{reason:1,text:'Synthetic source phrase'}});
  assert.equal(r.calls.length,1);assert.deepEqual(JSON.parse(r.calls[0].opt.body),{inputs:'Synthetic source phrase',from:code,to:'ht'});
  assert.equal(r.nodes['trans'+side].textContent,'Nou bezwen èd.');
  assert.deepEqual(r.tts,[{text:'Nou bezwen èd.',code:'ht'}]);assert.equal(r.handoffs.length,1);
 });
 test(`${side}: ht→${code} keeps recorded ASR, oriented MT and target TTS`,async()=>{
  const r=setup(name,side,true);await r.start();
  r.recorder.ondataavailable({data:new Blob(['a'.repeat(150)])});await r.recorder.stop();
  assert.equal(r.calls.length,2);assert.ok(r.calls[0].url.endsWith('asr'));
  assert.deepEqual(JSON.parse(r.calls[1].opt.body),{inputs:'Nou bezwen èd.',from:'ht',to:code});
  assert.deepEqual(r.tts,[{text:'Synthetic target result',code}]);assert.equal(r.handoffs.length,1);
 });
}
for(const side of ['A','B']){
 test(`${side}: MT failure is visible, never spoken or handed off`,async()=>{
  const r=setup('Russian',side,false,{fail:true});await r.start();
  await r.recognizers[0].recognized(null,{result:{reason:1,text:'Нам нужна помощь'}});
  assert.equal(r.errors.length,1);assert.equal(r.tts.length,0);assert.equal(r.handoffs.length,0);
 });
 test(`${side}: cancellation and repeated events during pending MT cannot speak`,async()=>{
  const r=setup('French',side,false,{defer:true});await r.start();
  const rec=r.recognizers[0],event={result:{reason:1,text:'Nous avons besoin d’aide'}};
  const pending=rec.recognized(null,event);await rec.recognized(null,event);
  assert.equal(r.calls.length,1);r.c.twoWaySessionId++;r.resolve();await pending;
  assert.equal(r.tts.length,0);assert.equal(r.handoffs.length,0);
 });
}
test('translation module leaves existing audio owners intact',()=>{
 const call=()=>{},conf=()=>{};
 const c={window:{speakCallTTS:call,speakConf:conf}};vm.runInNewContext(helper,c);
 assert.equal(c.window.speakCallTTS,call);assert.equal(c.window.speakConf,conf);
 assert.doesNotMatch(helper,/new Audio|new AudioContext|ht-tts|from:\s*'fr'/);
});
test('helper rejects empty response and propagates abort to request',async()=>{
 let signal;
 const controller=new AbortController();
 const c={window:{},AbortController,setTimeout,clearTimeout,fetch:async(_u,o)=>{signal=o.signal;return {ok:true,json:async()=>({translation_text:' '})}}};
 vm.runInNewContext(helper,c);
 await assert.rejects(c.window.CPTranslation.translate('Hello','en','ht'),/Empty/);
 controller.abort();
 await assert.rejects(c.window.CPTranslation.translate('Hello','en','ht',controller.signal));
 assert.equal(signal.aborted,true);
});
for(const [name,code] of languages)test(`${code}: acquired non-HT SDK translation path is unchanged`,async()=>{
 const r=setup(name);const target=code==='en'?'fr':'en';
 r.c.currentLangB={name:target==='fr'?'French':'English'};
 await r.start();assert.deepEqual(r.configs[0].targets,[target]);
 await r.recognizers[0].recognized(null,{result:{reason:2,text:'Original',translations:{get:t=>t===target?'Translated':null}}});
 assert.equal(r.calls.length,0);assert.deepEqual(r.tts,[{text:'Translated',code:target}]);
 assert.equal(r.handoffs.length,1);
});
test('helper deadline aborts transport and releases its timer',async()=>{
 let timeout,signal,cleared=false;
 const c={window:{},AbortController,setTimeout:fn=>(timeout=fn,1),clearTimeout(){cleared=true},
  fetch:async(_u,o)=>new Promise((_resolve,reject)=>{signal=o.signal;signal.addEventListener('abort',()=>reject(Error('aborted')))})};
 vm.runInNewContext(helper,c);
 const pending=c.window.CPTranslation.translate('Hello','en','ht');timeout();
 await assert.rejects(pending,/aborted/);assert.equal(signal.aborted,true);assert.equal(cleared,true);
});

for (const side of ['A','B']) {
 test(side + ': a late partial cannot overwrite a newer turn', async () => {
  const r=setup('French',side);
  await r.start();
  r.c.twoWaySessionId++;
  r.recognizers[0].recognizing(null,{result:{text:'late'}});
  const el=r.nodes['orig'+side];
  assert.equal(el.innerHTML,'');
  assert.equal(el.textContent,'');
 });
 test(side + ': an unsupported source never selects a default voice', async () => {
  const r=setup('Unknown',side);
  await r.start();
  assert.equal(r.errors.length,1);
  assert.equal(r.recognizers.length,0);
  assert.equal(r.tts.length,0);
 });
}

for(const source of ['ht','zh-Hans','es']) test('automatic Two-Way direction '+source,async()=>{
  const r=setup('Chinese','A',true);
  r.c.document.getElementById('autoSpeech').checked=true;
  r.c.showToast=()=>{};
  r.c.activeSpeaker='A';
  const fetch=r.c.fetch;
  r.c.fetch=async(url,opts)=>url.endsWith('?detect=1')
    ? {ok:true,json:async()=>({language:source,text:'sample'})} : fetch(url,opts);
  await r.start();
  r.recorder.ondataavailable({data:new Blob(['a'.repeat(150)])});
  await r.recorder.stop();
  if(source==='es'){
    assert.equal(r.calls.length,0);
    assert.equal(r.tts.length,0);
    assert.match(r.errors[0],/two selected/);
    return;
  }
  const target=source==='ht'?'zh-Hans':'ht';
  assert.deepEqual(JSON.parse(r.calls[0].opt.body),{inputs:'sample',from:source,to:target});
  assert.equal(r.tts[0].code,target);
  assert.equal(r.c.activeSpeaker,source==='ht'?'A':'B');
  assert.deepEqual(r.handoffs,[source==='ht'?'B':'A']);
});

test('380 detected Two-Way directions in one client, including repeated speakers',async()=>{
 const r=setup('English','A',true);
 r.c.document.getElementById('autoSpeech').checked=true;
 r.c.showToast=()=>{};
 r.c.activeSpeaker='A';
 let from,to,count=0;
 r.c.fetch=async(url,opts)=>{
   if(url.endsWith('?detect=1'))return {ok:true,json:async()=>({language:from,text:'sample'})};
   assert.deepEqual(JSON.parse(opts.body),{inputs:'sample',from,to});
   return {ok:true,json:async()=>({translation_text:'result '+to})};
 };
 const all=Object.entries(maps.LANG_TRANS);
 for(const [sourceName,src] of all)for(const [targetName,dst] of all){
   if(src===dst)continue;
   from=src;to=dst;
   const reverse=count%2===1;
   r.c.currentLangA.name=reverse?targetName:sourceName;
   r.c.currentLangB.name=reverse?sourceName:targetName;
   await r.start();
   r.recorder.ondataavailable({data:new Blob(['x'.repeat(150)])});
   await r.recorder.stop();
   assert.equal(r.errors.length,0);
   assert.deepEqual(r.tts[count],{text:'result '+to,code:to});
   assert.equal(r.handoffs[count],reverse?'A':'B');
   assert.equal(r.c.isListening,false);
   count++;
 }
 assert.equal(count,380);
 assert.equal(r.tts.length,count);
 assert.equal(r.recognizers.length,0);
});
