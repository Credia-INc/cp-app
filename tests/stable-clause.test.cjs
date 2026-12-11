const test=require('node:test');
const assert=require('node:assert/strict');
const {createSegmenter}=require('../cp-segments.js');
test('requires stable clause, emits only new suffix',()=>{
 let t=0;const s=createSegmenter({clock:()=>t});
 assert.deepEqual(s.push('Hello. Next'),[]);
 t=449;assert.deepEqual(s.push('Hello. Next words'),[]);
 t=450;assert.deepEqual(s.push('Hello. Next words'),[{index:1,text:'Hello.'}]);
 assert.deepEqual(s.push('Hello. Next words',{final:true}),[{index:2,text:'Next words'}]);
 assert.deepEqual(s.push('Hello. Next words',{final:true}),[]);
});
test('revision of spoken prefix blocks further speech',()=>{
 const s=createSegmenter({stableMs:0});
 s.push('I agree.');assert.deepEqual(s.push('I disagree. More',{final:true}),[]);
 assert.equal(s.status().blocked,true);
});
test('unstable candidate resets timer and no incomplete clause',()=>{
 let t=0;const s=createSegmenter({clock:()=>t});
 s.push('Yes.');t=400;s.push('No.');t=500;
 assert.deepEqual(s.push('No.'),[]);t=850;
 assert.deepEqual(s.push('No.'),[{index:1,text:'No.'}]);
 assert.deepEqual(s.push('No. unfinished'),[]);
});
test('decimal does not create a boundary',()=>{
 const s=createSegmenter({stableMs:0});
 assert.deepEqual(s.push('The value is 3.14'),[]);
});

test('whitespace and canonical accents do not invalidate spoken prefix',()=>{
 const s=createSegmenter({stableMs:0});
 assert.deepEqual(s.push('Bonjou.  Mèsi.'),[{index:1,text:'Bonjou. Mèsi.'}]);
 assert.deepEqual(s.push('Bonjou.\tMe\u0300si.\nN a wè.',{final:true}),[{index:2,text:'N a wè.'}]);
 assert.equal(s.status().blocked,false);
});
