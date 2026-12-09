/* Local-only latency recorder. No audio, text, identifiers or network export. */
(function(root){
'use strict';
const stages=['speechStart','firstPartial','firstTranslation','ttsRequest','firstAudioByte','playbackStart','playbackEnd'];
function createLatencyRecorder(clock=()=>performance.now(),capacity=1000){
 if(!Number.isInteger(capacity)||capacity<1||capacity>10000) throw new RangeError('capacity');
 const samples=[];
 function begin(){
  const marks=Object.create(null);let done=false;
  return {
   mark(stage){if(done||!stages.includes(stage)||Object.hasOwn(marks,stage))return false;const t=clock();if(!Number.isFinite(t))return false;marks[stage]=t;return true;},
   finish(){if(done)return false;done=true;const sample={};for(const stage of stages.slice(1)){if(Number.isFinite(marks.speechStart)&&Number.isFinite(marks[stage])&&marks[stage]>=marks.speechStart)sample[stage]=marks[stage]-marks.speechStart;}
    if(Number.isFinite(marks.ttsRequest)&&Number.isFinite(marks.firstAudioByte)&&marks.firstAudioByte>=marks.ttsRequest)sample.ttsFirstByte=marks.firstAudioByte-marks.ttsRequest;
    if(Object.keys(sample).length){samples.push(sample);if(samples.length>capacity)samples.shift();}return true;}
  };
 }
 function summary(){const out={};for(const key of [...stages.slice(1),'ttsFirstByte']){const a=samples.map(s=>s[key]).filter(Number.isFinite).sort((a,b)=>a-b);if(a.length){const q=p=>a[Math.ceil(a.length*p)-1];out[key]={n:a.length,p50:q(.5),p95:q(.95),p99:q(.99)};}}return out;}
 return {begin,summary,clear(){samples.length=0;}};
}
if(typeof module==='object'&&module.exports)module.exports={createLatencyRecorder};else root.CPLatency={createLatencyRecorder};
})(typeof globalThis==='object'?globalThis:this);
