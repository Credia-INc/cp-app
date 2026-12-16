/* cp-kreyol.js — Vraie voix créole clonée.
 * Enveloppe speakCallTTS et speakConf : pour la cible créole (ht),
 * traduit le texte en kreyòl via /api/ht-mt puis le fait dire par la
 * voix clonée ElevenLabs via /api/ht-tts. Aucune modification du script
 * principal : chargé après lui par une seule balise script dans index.html.
 * Repli : si la chaîne créole échoue, on retombe sur le comportement d'origine.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  async function toKreyol(frText) {
    try {
      const r = await fetch('/api/ht-mt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs: frText, from: 'fr', to: 'ht' })
      });
      if (!r.ok) return null;
      const j = await r.json();
      return (j && j.translation_text) ? j.translation_text : null;
    } catch (e) { console.warn('[kreyol mt]', e); return null; }
  }

  const origCall = window.speakCallTTS;
  if (typeof origCall === 'function') {
    window.speakCallTTS = async function (text, langCode, creds, onDone) {
      if (langCode === 'ht' && text) {
        try {
          const ctx = (typeof getRCAudioCtx === 'function') ? getRCAudioCtx() : null;
          const kreyol = (await toKreyol(text)) || text;
          const tts = await fetch('/api/ht-tts?text=' + encodeURIComponent(kreyol));
          if (tts.ok && ctx) {
            const buf = await tts.arrayBuffer();
            const decoded = await ctx.decodeAudioData(buf.slice(0));
            const src = ctx.createBufferSource();
            src.buffer = decoded;
            src.connect(ctx.destination);
            src.onended = function () { if (onDone) onDone(); };
            src.start(0);
            return;
          }
        } catch (e) { console.warn('[kreyol call]', e); }
      }
      return origCall.call(this, text, langCode, creds, onDone);
    };
  }

  const origConf = window.speakConf;
  if (typeof origConf === 'function') {
    window.speakConf = function (text, code) {
      if (code === 'ht' && text) {
        (async function () {
          try {
            const kreyol = (await toKreyol(text)) || text;
            const a = new Audio('/api/ht-tts?text=' + encodeURIComponent(kreyol));
            a.play().catch(function () {});
          } catch (e) { console.warn('[kreyol conf]', e); }
        })();
        return;
      }
      return origConf.call(this, text, code);
    };
  }
})();
