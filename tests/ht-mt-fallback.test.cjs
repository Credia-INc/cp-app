const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../api/ht-mt.js'),'utf8').replace('export default async function handler','async function handler');
async function invoke(body,env,respond){
 const calls=[];const ctx={process:{env},fetch:async(url,opts)=>{calls.push({url,opts});return respond(url);},Buffer};
 const handler=vm.runInNewContext(source+'\nhandler',ctx);
 const out={};const res={setHeader(){},status(n){out.status=n;return this;},json(x){out.body=x;return this;}};
 await handler({method:'POST',body},res);return {out,calls};
}
const azure={AZURE_TRANSLATOR_KEY:'test',AZURE_TRANSLATOR_REGION:'test',HT_MT_URL:'https://hf.invalid',HT_KEY:'test'};
const hf={HT_MT_URL:'https://hf.invalid',HT_KEY:'test'};
const success=to=>({ok:true,json:async()=>[{translations:[{to,text:'translated'}]}]});
const failure=()=>({ok:false,status:500});
test('target alias and source alias',async()=>{const {out,calls}=await invoke({text:'hello',target:'ht',from:'en'},azure,()=>success('ht'));assert.equal(out.status,200);assert.match(calls[0].url,/from=en&to=ht$/);});
test('legacy inputs/to',async()=>{const {out,calls}=await invoke({inputs:'bonjou',to:'fr'},azure,()=>success('fr'));assert.equal(out.status,200);assert.match(calls[0].url,/from=ht&to=fr$/);});
test('Azure failure must not fall back to English for French',async()=>{const {out,calls}=await invoke({text:'bonjou',target:'fr'},azure,failure);assert.equal(out.status,502);assert.equal(calls.length,1);});
test('HF alone refuses unsupported direction',async()=>{const {out,calls}=await invoke({text:'hello',from:'en',to:'ht'},hf,failure);assert.equal(out.status,503);assert.equal(calls.length,0);});
test('default ht/en fallback',async()=>{const {out,calls}=await invoke({text:'bonjou'},azure,url=>url.includes('hf.invalid')?{ok:true,json:async()=>[{translation_text:'hello'}]}:failure());assert.equal(out.status,200);assert.equal(out.body.translation_text,'hello');assert.equal(calls.length,2);});
test('wrong Azure response language rejected',async()=>{const {out}=await invoke({text:'bonjou',to:'fr'},azure,()=>success('en'));assert.equal(out.status,502);});
test('empty translation rejected',async()=>{const {out}=await invoke({text:'bonjou'},hf,()=>({ok:true,json:async()=>[{translation_text:''}]}));assert.equal(out.status,502);});
