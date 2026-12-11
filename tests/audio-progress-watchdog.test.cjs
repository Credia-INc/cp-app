const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function setup(){
 const source=fs.readFileSync(require.resolve('../cp-meet.js'),'utf8');
 const start=source.indexOf('  function playBytes(buf, mime) {');
 const end=source.indexOf('  /* ── Anti-doublon',start);
 let now=0, tick, pauses=0, revoked=0, cleared=0;
 const audio={currentTime:0,paused:false,ended:false,play:()=>Promise.resolve(),pause(){pauses++;}};
 const ctx={ensureAudioEl:()=>audio,URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>revoked++},Blob:class{},duckVoices(){},diagAudio(){},performance:{now:()=>now},setInterval:f=>(tick=f,1),clearInterval:()=>cleared++,setTimeout:()=>2,clearTimeout(){},Promise};
 vm.runInNewContext(source.slice(start,end),ctx);
 const promise=ctx.playBytes(new Uint8Array([1]));
 return {audio,promise,advance(ms,pos){now+=ms;audio.currentTime=pos;tick();},stats:()=>({pauses,revoked,cleared})};
}
test('long progressing audio is not interrupted',async()=>{
 const h=setup();for(let i=1;i<=30;i++)h.advance(500,i/2);
 assert.equal(h.stats().revoked,0);h.audio.onended();await h.promise;
 assert.deepEqual(h.stats(),{pauses:0,revoked:1,cleared:1});
});
test('stalled audio is paused and queue released',async()=>{
 const h=setup();h.advance(10000,0);await h.promise;
 assert.deepEqual(h.stats(),{pauses:1,revoked:1,cleared:1});
 assert.equal(h.audio.onended,null);
});
test('late error callback cannot interrupt next playback',async()=>{
 const h=setup();const old=h.audio.onerror;h.audio.onended();await h.promise;old();
 assert.equal(h.stats().pauses,0);assert.equal(h.stats().revoked,1);
});
