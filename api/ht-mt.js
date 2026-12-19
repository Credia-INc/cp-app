// Conservative echo guard, not language identification. Short names, numbers and
// identifiers can legitimately survive translation. Longer prose or a sentence
// must not be presented as translated when the provider only repeats the input.
function isSourceEcho(input, output) {
  const normalize = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const source = normalize(input);
  // Ignorer les différences de casse et de ponctuation, sans effacer les accents.
  const tokens = s => (s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).join(' ');
  if (tokens(source) !== tokens(normalize(output))) return false;
  if (/^(?:https?:\/\/|www\.)\S+$/iu.test(source) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(source)) return false;
  const words = source.match(/\p{L}[\p{L}\p{M}'’-]*/gu) || [];
  const letters = (source.match(/\p{L}/gu) || []).length;
  // Only reviewed multi-word entities may pass unchanged. Title case
  // alone is ambiguous in transcripts, especially without punctuation.
  if (['Jean Pierre Louis', 'United Nations Headquarters', 'New York'].includes(source)) return false;
  if (words.length >= 2 && words.every(word => /^\p{Lu}/u.test(word))) return true;
  // Thai prose commonly has neither spaces nor a terminal full stop.
  const unsegmentedThai = letters >= 12 && /\p{Script=Thai}/u.test(source);
  const unsegmentedCjk = (source.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) || []).length >= 8;
  return unsegmentedCjk || unsegmentedThai || words.length >= 3 || (letters >= 6 && /[.!?。！？؟।]/u.test(source));
}

/**
 * Vercel serverless proxy: Haitian Creole -> target-language machine translation.
 * Provider order:
 *   1. Azure Translator if AZURE_TRANSLATOR_KEY + AZURE_TRANSLATOR_REGION are set
 *   2. HuggingFace Inference Endpoint (Helsinki-NLP ht->en) if HT_MT_URL + HT_KEY are set
 * POST body: { "inputs": "text in Haitian Creole", "to": "en" (optional, default en) }
 * Response: { "translation_text": "..." }
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const azKey = process.env.AZURE_TRANSLATOR_KEY;
  const azRegion = process.env.AZURE_TRANSLATOR_REGION;
  const azEndpoint = (process.env.AZURE_TRANSLATOR_ENDPOINT || 'https://api.cognitive.microsofttranslator.com').replace(/\/$/, '');
  const hfUrl = process.env.HT_MT_URL;
  const hfKey = process.env.HT_KEY;
  if (!(azKey && azRegion) && !(hfUrl && hfKey)) { res.status(503).json({ error: 'MT not configured' }); return; }

  res.setHeader('Cache-Control', 'private, no-store');
  const maxBytes = 32768;
  if (Number(req.headers?.['content-length']) > maxBytes) return res.status(413).json({error:'Request too large'});
  let body;
  try {
    body = req.body;
    if (body == null) {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk); size += bytes.length;
        if (size > maxBytes) return res.status(413).json({error:'Request too large'});
        chunks.push(bytes);
      }
      body = Buffer.concat(chunks).toString();
    }
    if (typeof body === 'string') {
      if (Buffer.byteLength(body) > maxBytes) return res.status(413).json({error:'Request too large'});
      body = JSON.parse(body);
    }
    if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) return res.status(413).json({error:'Request too large'});
  } catch (e) {
    res.status(400).json({ error: 'Invalid JSON body' }); return;
  }

  const inputs = body?.inputs ?? body?.text;
  // Accept both field names: { inputs|text, to|target, from }
  const to = body?.to ?? body?.target ?? 'en';
  const from = body?.from ?? 'ht';
  if (typeof inputs !== 'string' || !inputs.trim() || inputs.length > 5000 || ![from,to].every(x => typeof x === 'string' && /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(x))) return res.status(400).json({error:'Invalid translation request'});
  // Never echo the source back as a translation: from === to (including the
  // default from='ht' with to='ht') is a caller error, not a result.
  if (String(from).toLowerCase() === String(to).toLowerCase()) return res.status(400).json({error:'Source and target languages must differ', requested_from: from, requested_target: to});
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    if (azKey && azRegion) {
      const r = await fetch(`${azEndpoint}/translate?api-version=3.0&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
        method: 'POST', signal: controller.signal,
        headers: {
          'Ocp-Apim-Subscription-Key': azKey,
          'Ocp-Apim-Subscription-Region': azRegion,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([{ Text: inputs }]),
      }).catch(error => {
        // Preserve the shared deadline; only recover transport failures for the configured ht->en fallback.
        if (controller.signal.aborted || !hfUrl || !hfKey || from.toLowerCase() !== 'ht' || to.toLowerCase() !== 'en') throw error;
        return null;
      });
      if (r?.ok) {
        const j = await r.json();
        const t = j?.[0]?.translations?.[0];
        // Translator v3 requires the target code: missing metadata is not proof
        // that the response matches the language requested by this caller.
        const echoedTo = typeof t?.to === 'string' ? t.to.toLowerCase() : null;
        if (typeof t?.text !== 'string' || !t.text.trim() || echoedTo !== to.toLowerCase()) return res.status(502).json({error:'Invalid translation response'});
        if (isSourceEcho(inputs, t.text)) return res.status(502).json({error:'translation_source_echo', requested_from:from, requested_target:to});
        res.status(200).json({ translation_text: t.text });
        return;
      }
      if (!(hfUrl && hfKey)) { res.status(502).json({ error: 'Translation provider unavailable' }); return; }
      // else fall through to HF — only allowed when the request really is ht -> en
    }

    // The HuggingFace fallback only translates Haitian Creole -> English.
    // Never present English as the requested language (AGENTS.md §2: no false results).
    if (String(to).toLowerCase() !== 'en' || String(from).toLowerCase() !== 'ht') {
      res.status(503).json({
        error: 'translation_unavailable',
        detail: 'Azure Translator unavailable and the fallback only translates ht -> en',
        requested_from: from,
        requested_target: to,
      });
      return;
    }

    const r = await fetch(hfUrl, {
      method: 'POST', signal: controller.signal,
      headers: { 'Authorization': 'Bearer ' + hfKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs }),
    });
    const data = await r.json();
    if (!r.ok) return res.status(502).json({error:'Translation provider unavailable'});
    const t = (Array.isArray(data) ? data[0] : data)?.translation_text;
    if (typeof t !== 'string' || !t.trim()) return res.status(502).json({error:'Invalid translation response'});
    if (isSourceEcho(inputs, t)) return res.status(502).json({error:'translation_source_echo', requested_from:from, requested_target:to});
    res.status(200).json({translation_text:t});
  } catch (e) {
    res.status(502).json({ error: 'Translation temporarily unavailable' });
  } finally { clearTimeout(timeout); }
}
