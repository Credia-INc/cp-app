/* Experimental cumulative translation segmenter; no audio or network. */
(function(root){
'use strict';
function createSegmenter({stableMs=450,clock=()=>performance.now()}={}){
 if(!Number.isFinite(stableMs)||stableMs<0)throw new RangeError('stableMs');
 let committed='',candidate='',since=0,index=0,blocked=false,ended=false;
 function push(value,{final=false}={}){
  if(ended||blocked||typeof value!=='string')return [];
  const text=value.normalize('NFC').replace(/\s+/gu,' ').trim();
  if(!text)return [];
  if(committed&&text!==committed&&!text.startsWith(committed+' ')){blocked=true;return [];}
  const tail=text.slice(committed.length).trimStart();
  const now=clock();
  if(!Number.isFinite(now))return [];
  if(!tail){candidate='';if(final)ended=true;return [];}
  // Only complete punctuation-delimited clauses; no comma or decimal split.
  const matches=[...tail.matchAll(/[.!?;。！？](?=\s|$)/gu)];
  const prefix=final?tail:matches.length?tail.slice(0,matches[matches.length-1].index+1):'';
  if(prefix!==candidate){candidate=prefix;since=now;}
  if(!prefix||(!final&&now-since<stableMs))return [];
  committed=committed?committed+' '+prefix:prefix;
  candidate='';since=now;
  if(final)ended=true;
  return [{index:++index,text:prefix}];
 }
 return {push,status:()=>({blocked,ended,emitted:index})};
}
if(typeof module==='object'&&module.exports)module.exports={createSegmenter};else root.CPSegments={createSegmenter};
})(typeof globalThis==='object'?globalThis:this);
