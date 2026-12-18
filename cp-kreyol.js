/* Translation only. Callers supply the actual source and target; already
 * translated text goes directly to the existing CPAudio engine, never through
 * another MT/TTS wrapper. No independent Audio or AudioContext is created. */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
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
        const r = await fetch('/api/ht-mt', {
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
})();
