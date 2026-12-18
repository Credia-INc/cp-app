const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../api/ht-mt.js'),'utf8').replace('export default async function handler','async function handler');
async function invoke(body,provider,raw){
 const calls=[]; const out={};
 const handler=vm.runInNewContext(source+'\nhandler',{Buffer,AbortController,setTimeout,clearTimeout,process:{env:{AZURE_TRANSLATOR_KEY:'test',AZURE_TRANSLATOR_REGION:'test'}},fetch:async(u,o)=>{calls.push(o);return provider();}});
 await handler({method:'POST',body,headers:{},async *[Symbol.asyncIterator](){yield Buffer.from(raw||'');}},{setHeader(){},status(n){out.status=n;return this;},json(x){out.body=x;}});
 return {out,calls};
}
test('invalid streamed JSON',async()=>{const r=await invoke(undefined,()=>{},'{');assert.equal(r.out.status,400);assert.equal(r.calls.length,0);});
test('oversized text',async()=>{const r=await invoke({inputs:'x'.repeat(5001)},()=>{});assert.equal(r.out.status,400);assert.equal(r.calls.length,0);});
test('wrong language rejected',async()=>{const r=await invoke({inputs:'bonjou',to:'fr'},()=>({ok:true,json:async()=>[{translations:[{to:'en',text:'hello'}]}]}));assert.equal(r.out.status,502);});
test('valid translation and cancellation signal',async()=>{const r=await invoke({inputs:'bonjou',to:'fr'},()=>({ok:true,json:async()=>[{translations:[{to:'fr',text:'bonjour'}]}]}));assert.equal(r.out.status,200);assert.equal(r.out.body.translation_text,'bonjour');assert.ok(r.calls[0].signal);});
test('provider error redacted',async()=>{const r=await invoke({inputs:'bonjou'},()=>{throw Error('private detail');});assert.equal(r.out.status,502);assert.equal(r.out.body.error,'Translation temporarily unavailable');});
test('same source and target rejected, never echoed',async()=>{const r=await invoke({inputs:'Hello, how are you today?',to:'ht'},()=>({ok:true,json:async()=>[{translations:[{to:'ht',text:'Hello, how are you today?'}]}]}));assert.equal(r.out.status,400);assert.equal(r.calls.length,0);});
test('explicit fr to ht accepted',async()=>{const r=await invoke({inputs:'Bonjour',from:'fr',to:'ht'},()=>({ok:true,json:async()=>[{translations:[{to:'ht',text:'Bonjou'}]}]}));assert.equal(r.out.status,200);assert.equal(r.out.body.translation_text,'Bonjou');});
