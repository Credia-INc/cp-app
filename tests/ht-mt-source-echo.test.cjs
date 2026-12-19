// Offline contract tests: synthetic provider responses, never translation-quality evidence.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../api/ht-mt.js'), 'utf8')
  .replace('export default async function handler', 'async function handler');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('const LANG_TRANS =');
const end = html.indexOf(';', start);
const languages = vm.runInNewContext(html.slice(start, end + 1) + ';LANG_TRANS');
const codes = [...new Set(Object.values(languages))].filter(code => code !== 'ht');
const fixtures = {
 ht:'Nou pral reyini demen.', en:'We will meet tomorrow.', fr:'Nous nous réunirons demain.',
 es:'Nos reuniremos mañana.', de:'Wir treffen uns morgen.', ja:'明日会議をします。',
 'zh-Hans':'我们明天开会。', pt:'Vamos nos reunir amanhã.', ar:'سنجتمع غدًا.',
 ru:'Мы встретимся завтра.', hi:'हम कल मिलेंगे।', ko:'내일 만날 것입니다.',
 it:'Ci incontreremo domani.', nl:'We komen morgen bijeen.', pl:'Spotkamy się jutro.',
 sv:'Vi träffas i morgon.', tr:'Yarın buluşacağız.', el:'Θα συναντηθούμε αύριο.',
 vi:'Chúng ta sẽ gặp nhau vào ngày mai.', sw:'Tutakutana kesho.', th:'เราจะประชุมกันพรุ่งนี้'
};
async function invoke(from, to, input, output, {hf = false, wrongTarget = false} = {}) {
 const calls = [], out = {};
 const env = hf ? {HT_MT_URL:'https://hf.invalid', HT_KEY:'fake'}
   : {AZURE_TRANSLATOR_KEY:'fake', AZURE_TRANSLATOR_REGION:'fake'};
 const handler = vm.runInNewContext(source + ';handler', {
  Buffer, AbortController, setTimeout, clearTimeout, process:{env},
  fetch:async(url, options) => {
   calls.push({url, options});
   return {ok:true, json:async()=> hf ? [{translation_text:output}]
    : [{translations:[{to:wrongTarget?'zz':to, text:output}]}]};
  }
 });
 await handler({method:'POST',body:{from,to,inputs:input}}, {
  setHeader(){},status(s){out.status=s;return this},json(b){out.body=b;return this}
 });
 return {...out,calls};
}
for (const code of [...codes, 'th']) {
 for (const [from,to] of [['ht',code],[code,'ht']]) {
  test(`${code === 'th' ? 'TH contract only' : 'available language'} ${from}→${to}: valid route, echo and wrong target`, async()=>{
   assert.ok(fixtures[from]); assert.ok(fixtures[to]);
   const ok = await invoke(from,to,fixtures[from],fixtures[to]);
   assert.equal(ok.status,200); assert.equal(ok.body.translation_text,fixtures[to]);
   const url = new URL(ok.calls[0].url);
   assert.equal(url.searchParams.get('from'),from); assert.equal(url.searchParams.get('to'),to);
   for (const echo of [fixtures[from], '  '+fixtures[from].normalize('NFD')+'  ', fixtures[from].replace(/ /g,'  ')]) {
    const bad = await invoke(from,to,fixtures[from],echo);
    assert.equal(bad.status,502); assert.equal(bad.body.error,'translation_source_echo');
    assert.equal(bad.body.translation_text,undefined);
    assert.equal(bad.calls.length,1);
    assert.ok(!JSON.stringify(bad.body).includes(fixtures[from]));
   }
   const wrong = await invoke(from,to,fixtures[from],fixtures[to],{wrongTarget:true});
   assert.equal(wrong.status,502);
  });
 }
}
test('unchanged short entities remain valid for both providers',async()=>{
 for (const hf of [false,true]) for (const text of ['123,45','LOQUIVOX','Marie','New York','Jean Pierre Louis','https://loquivox.app','contact@loquivox.app']) {
  const r = await invoke('ht','en',text,text,{hf});
  assert.equal(r.status,200,text); assert.equal(r.body.translation_text,text);
 }
});
test('HF cannot silently echo a sentence',async()=>{
 const r = await invoke('ht','en',fixtures.ht,fixtures.ht,{hf:true});
 assert.equal(r.status,502); assert.equal(r.body.error,'translation_source_echo');
 assert.equal(r.body.translation_text,undefined);
});
test('HF still returns a changed translation',async()=>{
 const r = await invoke('ht','en',fixtures.ht,fixtures.en,{hf:true});
 assert.equal(r.status,200); assert.equal(r.body.translation_text,fixtures.en);
});

test('review regressions: uppercase and unpunctuated CJK phrases are not entities',async()=>{
 for (const text of ['WE NEED HELP NOW','我们今天需要帮助','今日は助けが必要です']) {
  const r = await invoke('ht','en',text,text);
  assert.equal(r.status,502,text); assert.equal(r.body.error,'translation_source_echo');
 }
 for (const text of ['United Nations Headquarters','東京','北京','UNESCO']) {
  const r = await invoke('ht','en',text,text);
  assert.equal(r.status,200,text);
 }
});
test('Azure target metadata is mandatory, including when text differs',async()=>{
 for (const target of [undefined,null,'',17,{},'zz']) {
  const handler = vm.runInNewContext(source+';handler',{Buffer,AbortController,setTimeout,clearTimeout,
   process:{env:{AZURE_TRANSLATOR_KEY:'fake',AZURE_TRANSLATOR_REGION:'fake'}},
   fetch:async()=>({ok:true,json:async()=>[{translations:[{text:'Bonjou',to:target}]}]})});
  let status,body;
  await handler({method:'POST',body:{inputs:'Hello',from:'en',to:'ht'}},
   {setHeader(){},status(s){status=s;return this},json(b){body=b;return this}});
  assert.equal(status,502); assert.equal(body.translation_text,undefined);
 }
});

test('capitalization alone cannot confirm an unchanged entity',async()=>{
 for(const hf of [true,false]) for(const input of ['Mwen Renmen Ou','Please Help Me','Je Vous Aime','Help Me','This Is Unclear']){
  const r=await invoke('ht','en',input,input,{hf});
  assert.equal(r.status,502,input);
  assert.equal(r.body.translation_text,undefined);
 }
});
test('all 380 ordered app routes preserve source and target metadata',async()=>{
 const all=Object.values(languages);
 const routes=new Set();
 for(const from of all) for(const to of all){
  if(from===to) continue;
  const result=await invoke(from,to,fixtures[from],fixtures[to]);
  assert.equal(result.status,200,from+'→'+to);
  assert.equal(result.body.translation_text,fixtures[to]);
  const params=new URL(result.calls[0].url).searchParams;
  assert.equal(params.get('from'),from);
  assert.equal(params.get('to'),to);
  routes.add(from+'→'+to);
 }
 assert.equal(routes.size,380);
});
