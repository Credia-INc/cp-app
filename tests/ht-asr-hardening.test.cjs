const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../api/ht-asr.js'),'utf8').replace('export default async function handler','async function handler');
async function invoke(headers,chunks,provider,body){
 const calls=[];const handler=vm.runInNewContext(source+'\nhandler',{Buffer,AbortController,setTimeout,clearTimeout,process:{env:{HT_ASR_URL:'https://hf.invalid',HT_KEY:'test'}},fetch:async(u,o)=>{calls.push(o);return provider();}});
 const out={};const res={setHeader(){return this;},status(n){out.status=n;return this;},json(x){out.body=x;return this;}};
 await handler({method:'POST',headers,body,async *[Symbol.asyncIterator](){yield* chunks;}},res);return {out,calls};
}
test('reject unsupported media',async()=>{const r=await invoke({'content-type':'text/plain'},[],()=>{});assert.equal(r.out.status,415);assert.equal(r.calls.length,0);});
test('reject oversized declared length',async()=>{const r=await invoke({'content-type':'audio/webm','content-length':5000000},[],()=>{});assert.equal(r.out.status,413);assert.equal(r.calls.length,0);});
test('reject oversized streamed audio',async()=>{const r=await invoke({'content-type':'audio/mp4'},[Buffer.alloc(4194305)],()=>{});assert.equal(r.out.status,413);assert.equal(r.calls.length,0);});
test('valid audio uses abort signal',async()=>{const r=await invoke({'content-type':'audio/webm'},[Buffer.alloc(200)],()=>({ok:true,json:async()=>({text:'bonjou'})}));assert.equal(r.out.status,200);assert.equal(r.out.body.text,'bonjou');assert.ok(r.calls[0].signal);});
test('upstream failure redacted',async()=>{const r=await invoke({'content-type':'audio/webm'},[Buffer.alloc(200)],()=>{throw Error('private upstream detail');});assert.equal(r.out.status,502);assert.equal(r.out.body.error,'ASR temporarily unavailable');});

test('a serverless pre-buffered MP4 body reaches ASR once', async () => {
  const audio = Buffer.alloc(240);
  const r = await invoke({'content-type':'audio/mp4'}, [], () => ({
    ok: true, json: async () => ({text:'Bonjou'})
  }), audio);
  assert.equal(r.out.status, 200);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].body, audio);
});
