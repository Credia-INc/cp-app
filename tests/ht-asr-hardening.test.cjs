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

async function detect(payload, enabled=true, auto=true) {
  const calls=[];
  const env={HT_ASR_URL:'https://hf.invalid',HT_KEY:'test'};
  if(enabled) env.OPENAI_API_KEY='test';
  const handler=vm.runInNewContext(source+'\nhandler',{
    Buffer,AbortController,setTimeout,clearTimeout,Blob,FormData,process:{env},
    fetch:async(url,options)=>{
      calls.push(options.body);
      return {ok:true,json:async()=>payload};
    }
  });
  const res={status(n){this.code=n;return this},json(body){this.body=body},setHeader(){}};
  await handler({method:'POST',query:auto?{detect:'1'}:{},headers:{'content-type':'audio/webm'},body:Buffer.alloc(220)},res);
  return {res,calls};
}
for(const [name,code] of Object.entries({
  'Haitian Creole':'ht',Chinese:'zh-Hans',French:'fr',Spanish:'es',English:'en',German:'de',
  Japanese:'ja',Portuguese:'pt',Arabic:'ar',Russian:'ru',Hindi:'hi',Korean:'ko',Italian:'it',
  Dutch:'nl',Polish:'pl',Swedish:'sv',Turkish:'tr',Greek:'el',Vietnamese:'vi',Swahili:'sw'
})) test('Whisper detection contract '+name,async()=>{
  const {res,calls}=await detect({language:name,text:'sample'});
  assert.equal(calls.length,1);
  assert.equal(calls[0].has('language'),false);
  assert.equal(calls[0].get('response_format'),'verbose_json');
  assert.equal(res.body.language,code);
});
test('no automatic fallback to monolingual ASR or guessed language',async()=>{
  assert.equal((await detect({},false)).calls.length,0);
  for(const language of ['unknown',undefined,'Cantonese']){
    assert.equal((await detect({language,text:'sample'})).res.code,422);
  }
  assert.equal((await detect({language:'French',text:'sample',segments:[{no_speech_prob:0.99}]})).res.code,422);
  assert.equal((await detect({text:'sample'},true,false)).calls[0].get('language'),'ht');
});
