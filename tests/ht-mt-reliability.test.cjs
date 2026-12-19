const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../api/ht-mt.js'),'utf8').replace('export default async function handler','async function handler');
async function invoke(body,provider,raw){
 const calls=[]; const out={};
 const handler=vm.runInNewContext(source+'\nhandler',{Buffer,AbortController,setTimeout,clearTimeout,process:{env:{AZURE_TRANSLATOR_KEY:'test',AZURE_TRANSLATOR_REGION:'test'}},fetch:async(u,o)=>{calls.push({...o,url:u});return provider();}});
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

test('reject copied Creole sentences across all 19 destinations', async () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
  const codes = vm.runInNewContext(html.match(/const LANG_TRANS = [\s\S]*?};/)[0] + 'Object.values(LANG_TRANS)');
  const targets = new Set(codes.filter(code => code !== 'ht'));
  assert.equal(targets.size, 19);
  const phrases = ['Mwen poko resevwa 250 goud yo.', 'Èske w ap vini demen a 8è?',
    'Se pa Mari ki te rele m.', 'M pa t di l sa.', 'Tanpri, pote de boutèy dlo pou mwen.'];
  for (const to of targets) {
    for (const inputs of phrases) {
      const {out,calls} = await invoke({inputs,from:'ht',to}, () => ({
        ok:true, json:async () => [{translations:[{to,text:inputs}]}]
      }));
      assert.equal(new URL(calls[0].url).searchParams.get('to'),to);
      assert.equal(out.status,502);
      assert.equal(out.body.error,'translation_source_echo');
      assert.equal(out.body.translation_text,undefined);
    }
  }
});

test('ignore typography changes but allow numbers, standalone names and real translations', async () => {
  for (const [inputs,text,status] of [
    ['Èske w ap vini?', '  ÈSKE  W AP VINI!'.normalize('NFD'), 502],
    ['250 000', '250 000', 200], ['Marie', 'Marie', 200],
    ['Mwen poko resevwa 250 goud yo.', 'Je n’ai pas encore reçu les 250 gourdes.', 200]
  ]) {
    const {out} = await invoke({inputs,to:'fr'}, () => ({
      ok:true, json:async () => [{translations:[{to:'fr',text}]}]
    }));
    assert.equal(out.status,status);
  }
});
