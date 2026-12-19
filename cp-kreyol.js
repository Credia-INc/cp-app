// Haitian Creole uses recorded speech and text translation. Audio playback
// stays in cp-meet.js so a translation is never spoken or translated twice.
(() => {
  'use strict';
  const api = ['loquivox.app', 'www.loquivox.app'].includes(window.location?.hostname)
    ? 'https://cp-app-rho.vercel.app' : '';

  async function post(path, body, type, field, signal) {
    const response = await fetch(api + path, {
      method: 'POST', headers: { 'Content-Type': type }, body, signal
    });
    const value = response.ok && (await response.json())[field];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(field === 'text' ? 'No Creole speech recognized. Check the service and retry.'
        : 'Creole translation unavailable.');
    }
    return value.trim();
  }

  window.CPTranslation = {
    async translate(text, from, to, signal) {
      if (typeof text !== 'string' || !text.trim() || !from || !to || from === to)
        throw new Error('Select different source and target languages');
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, {once:true});
      const timer = setTimeout(abort, 15000);
      try {
        const r = await fetch(api + '/api/ht-mt', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({inputs:text,from,to}), signal:controller.signal
        });
        if (!r.ok) throw new Error('Translation unavailable (' + r.status + ')');
        const data = await r.json();
        if (typeof data?.translation_text !== 'string' || !data.translation_text.trim())
          throw new Error('Empty translation response');
        if (controller.signal.aborted) throw new Error('Translation cancelled');
        return data.translation_text;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
  };
  const { translate } = window.CPTranslation;

  // Isolate per-language failures. Never copy another language into a missing slot.
  async function translateTurn(text, targets, signal, source = 'ht') {
    const codes = [...new Set(targets)].filter(code => code && code !== source).slice(0, 6);
    const results = await Promise.allSettled(codes.map(code => translate(text, source, code, signal)));
    const translations = new Map();
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') translations.set(codes[i], result.value);
    });
    if (translations.size < codes.length && !signal.aborted) {
      window.showToast?.('Translation unavailable for ' + codes.filter(c => !translations.has(c)).join(', '));
    }
    return translations;
  }

  // A turn ends on tap or after ten seconds. Cancelling while the browser
  // asks for permission must also release a stream that arrives later.
  function record({ auto = false, onDetectionUnavailable, targets, onStart, onSend, onResult, onError }) {
    const controller = new AbortController();
    const { signal } = controller;
    let stream, recorder, timer;
    const chunks = [];
    function release() {
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
    }
    function cancel() {
      controller.abort();
      if (recorder?.state === 'recording') recorder.stop();
      release();
    }
    function finish() {
      if (recorder?.state !== 'recording') return false;
      recorder.stop();
      onSend?.();
      return true;
    }
    function fail(error) {
      if (signal.aborted) return;
      cancel();
      onError(error);
    }
    async function processTurn() {
      release();
      if (signal.aborted) return;
      const audio = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type });
      if (audio.size < 100) throw new Error('No audio recorded.');
      let text, source = 'ht';
      if (auto) {
        // Fall back for the next turn only. Never retransmit this recording
        // with a guessed source or send it to a different provider.
        let result;
        const deadline = new AbortController();
        const abort = () => deadline.abort();
        signal.addEventListener('abort', abort, { once:true });
        const timeout = setTimeout(abort, 30000);
        try {
          const response = await fetch(api + '/api/ht-asr?detect=1', {
            method:'POST', headers:{'Content-Type':audio.type}, body:audio, signal:deadline.signal
          });
          if (response.status === 422) result = null;
          else {
            if (!response.ok) throw new Error('Detection unavailable');
            result = await response.json();
            if (!result?.language || typeof result.text !== 'string' || !result.text.trim())
              throw new Error('Invalid detection response');
          }
        } catch {
          if (signal.aborted) return;
          onDetectionUnavailable?.();
          throw new Error('Auto-detection unavailable. Check the selected language and record again.');
        } finally {
          clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
        }
        if (!result) throw new Error('Language unclear or unsupported. Repeat or select manually.');
        source = result.language;
        text = result.text;
      } else {
        text = await post('/api/ht-asr', audio, audio.type, 'text', signal);
      }
      if (signal.aborted) return;
      const translations = await translateTurn(text, targets(source), signal, source);
      if (!signal.aborted) onResult(text, translations, source);
    }
    async function start() {
      if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia)
        throw new Error('Recording unavailable. Use HTTPS and allow microphone access.');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      if (signal.aborted) return release();
      const mimeType = ['audio/webm', 'audio/mp4', 'audio/ogg'].find(t => MediaRecorder.isTypeSupported(t));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = () => fail(new Error('Recording failed.'));
      recorder.onstop = () => processTurn().catch(fail);
      recorder.start();
      timer = setTimeout(finish, 10000);
      onStart?.();
    }
    start().catch(fail);
    return { finish, cancel };
  }

  // Speech SDK recognizes the actual source only. Submit final sentences to
  // text translation in order; interim words never trigger paid translations.
  function toCreole(creds, locale, from) {
    const cfg = SpeechSDK.SpeechConfig.fromAuthorizationToken(creds.token, creds.region);
    cfg.speechRecognitionLanguage = locale;
    const rec = new SpeechSDK.SpeechRecognizer(cfg, SpeechSDK.AudioConfig.fromDefaultMicrophoneInput());
    const controller = new AbortController();
    let queue = Promise.resolve();
    const adapter = {
      startContinuousRecognitionAsync(ok, fail) { rec.startContinuousRecognitionAsync(ok, fail); },
      stopContinuousRecognitionAsync(done) {
        controller.abort();
        rec.stopContinuousRecognitionAsync(done, done);
      },
      close() { controller.abort(); rec.close(); },
      set authorizationToken(value) { rec.authorizationToken = value; }
    };
    rec.recognizing = (_, e) => adapter.recognizing?.(adapter, e);
    rec.canceled = (_, e) => adapter.canceled?.(adapter, e);
    rec.recognized = (_, { result }) => {
      if (result.reason !== SpeechSDK.ResultReason.RecognizedSpeech || !result.text) return;
      const { signal } = controller;
      queue = queue.then(async () => {
        if (signal.aborted) return;
        const text = result.text;
        const ht = await translate(text, from, 'ht', signal);
        if (!signal.aborted) adapter.recognized?.(adapter, { result: {
          text, reason: SpeechSDK.ResultReason.TranslatedSpeech, translations: new Map([['ht', ht]])
        } });
      }).catch(error => {
        if (!signal.aborted) adapter.canceled?.(adapter, {
          reason: SpeechSDK.CancellationReason.Error, errorDetails: error.message
        });
      });
    };
    return adapter;
  }
  window.CPKreyol = { record, translate, toCreole };
})();
