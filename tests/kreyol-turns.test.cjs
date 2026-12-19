'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(fetch) {
  let timer, released = false, sdk;
  class Recorder {
    static isTypeSupported(type) { return type === 'audio/mp4'; }
    constructor(stream, options) { this.mimeType = options.mimeType; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob([new Uint8Array(150)]) });
      this.onstop();
    }
  }
  const window = { MediaRecorder: Recorder };
  const stream = { getTracks: () => [{ stop() { released = true; } }] };
  const mediaDevices = { getUserMedia: async () => stream };
  const SpeechSDK = {
    SpeechConfig: { fromAuthorizationToken: () => ({}) },
    AudioConfig: { fromDefaultMicrophoneInput: () => ({}) },
    ResultReason: { RecognizedSpeech: 1, TranslatedSpeech: 2 },
    CancellationReason: { Error: 3 },
    SpeechRecognizer: class {
      constructor(cfg) { sdk = this; this.config = cfg; }
      stopContinuousRecognitionAsync(done) { done(); }
      close() {}
    }
  };
  vm.runInNewContext(read('cp-kreyol.js'), {
    window, navigator: { mediaDevices }, SpeechSDK, location: { hostname: 'www.loquivox.app' },
    AbortController, Blob, MediaRecorder: Recorder, fetch,
    setTimeout(fn, ms) { if (ms === 15000 || ms === 30000) return 2; assert.equal(ms, 10000); timer = fn; return 1; },
    clearTimeout(id) { if (id === 1) timer = null; }
  });
  return { ...window.CPKreyol, mediaDevices, stream, timeout: () => timer(),
    released: () => released, sdk: () => sdk };
}
const result = data => ({ ok: true, json: async () => data });

test('automatic end releases microphone and translates once per requested language', async () => {
  const calls = [];
  const h = setup(async (url, opts) => {
    assert.equal(opts.method, 'POST');
    if (url.endsWith('/ht-asr')) {
      assert.ok(h.released());
      assert.equal(opts.body.type, 'audio/mp4');
      return result({ text: 'Bonjou' });
    }
    const body = JSON.parse(opts.body);
    calls.push(body);
    return body.to === 'fr' ? result({ translation_text: 'Bonjour' }) : { ok: false };
  });
  let output;
  h.record({ targets: () => ['fr', 'ht', 'es', 'fr'], onError: assert.fail,
    onResult(text, map) { output = [text, ...map]; } });
  await tick();
  h.timeout();
  await tick();
  assert.deepEqual(calls.map(o => [o.inputs, o.from, o.to]), [['Bonjou','ht','fr'], ['Bonjou','ht','es']]);
  assert.equal(output[0], 'Bonjou');
  assert.deepEqual(Object.fromEntries(output.slice(1)), { fr: 'Bonjour' });
});

test('leaving before microphone permission releases the late stream', async () => {
  const h = setup(assert.fail);
  let permit;
  h.mediaDevices.getUserMedia = () => new Promise(resolve => { permit = resolve; });
  const turn = h.record({ onStart: assert.fail, onError: assert.fail });
  turn.cancel();
  permit(h.stream);
  await tick();
  assert.ok(h.released());
});

test('a cancelled turn cannot translate a late ASR result', async () => {
  let respond;
  const h = setup(() => new Promise(resolve => { respond = resolve; }));
  const turn = h.record({ targets: assert.fail, onResult: assert.fail, onError: assert.fail });
  await tick();
  assert.equal(turn.finish(), true);
  assert.equal(turn.finish(), false);
  turn.cancel();
  respond(result({ text: 'Bonjou' }));
  await tick();
  assert.ok(h.released());
});

test('source-only recognition sends original Spanish to HT once and cancels queued phrases', async () => {
  const calls = [];
  const h = setup(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return result({ translation_text: 'Bonjou' });
  });
  const adapter = h.toCreole({}, 'es-ES', 'es');
  const received = [];
  adapter.recognized = (_, e) => {
    received.push(e.result.translations.get('ht'));
    adapter.stopContinuousRecognitionAsync(() => adapter.close());
  };
  assert.equal(h.sdk().config.speechRecognitionLanguage, 'es-ES');
  for (const text of ['Hola', 'Adiós']) h.sdk().recognized(null, { result: { reason: 1, text } });
  await tick();
  assert.deepEqual(calls, [{ inputs: 'Hola', from: 'es', to: 'ht' }]);
  assert.deepEqual(received, ['Bonjou']);
});

test('room language wins over the previously saved remote preference', () => {
  const code = read('cp-meet.js');
  const R = { create: o => o, join: (_, o) => o };
  const S = {};
  vm.runInNewContext(code.slice(code.indexOf('function installLangOnJoin('),
    code.indexOf('/* Two-Way et Conference vivent')) + '\ninstallLangOnJoin(R);',
    { R, S, chosenSpeak: () => ({ lang: 'fr', speechLang: 'fr-FR' }), unlockAudio() {} });
  assert.equal(R.join('ABCD', { lang: 'ht', speechLang: 'ht-HT' }).lang, 'ht');
  assert.equal(S.myLang, 'ht');
  assert.equal(R.create({}).lang, 'fr');
});

test('failed text translation never speaks the source as Haitian Creole', async () => {
  const h = setup(async () => ({ ok: false }));
  const adapter = h.toCreole({}, 'fr-FR', 'fr');
  let failure;
  adapter.recognized = assert.fail;
  adapter.canceled = (_, event) => { failure = event; };
  h.sdk().recognized(null, { result: { reason: 1, text: 'Bonjour' } });
  await tick();
  assert.equal(failure.reason, 3);
  assert.match(failure.errorDetails, /translation unavailable/i);
});

for (const status of [422,503,200,0]) test('detection failure '+status+' never resends the recording',async()=>{
  let calls=0,manual=0,errors=0;
  const h=setup(async()=>{
    calls++;
    if(!status) throw Error('offline');
    return {ok:status===200,status,json:async()=>({text:'missing language'})};
  });
  const turn=h.record({auto:true,onDetectionUnavailable(){manual++},onError(){errors++},
    targets(){assert.fail('no target without a language')},onResult(){assert.fail('no guessed source')}});
  await tick();
  turn.finish();
  await tick();
  assert.equal(errors,1);
  assert.equal(calls,1);
  assert.equal(manual,status===422?0:1);
  assert.ok(h.released());
});
