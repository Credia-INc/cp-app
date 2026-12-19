/**
 * Vercel serverless proxy: Haitian Creole ASR.
 * Provider order:
 *   1. OpenAI Whisper (language: ht) if OPENAI_API_KEY is set
 *   2. HuggingFace Inference Endpoint if HT_ASR_URL + HT_KEY are set
 * Receives raw audio bytes, returns { text }.
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
// Whisper verbose_json returns English language names. Only expose app codes.
const languages = new Map(Object.entries({
  english:'en', french:'fr', spanish:'es', german:'de', japanese:'ja',
  chinese:'zh-Hans', portuguese:'pt', arabic:'ar', russian:'ru', hindi:'hi',
  korean:'ko', italian:'it', dutch:'nl', polish:'pl', swedish:'sv',
  turkish:'tr', greek:'el', vietnamese:'vi', swahili:'sw',
  'haitian creole':'ht', haitian:'ht'
}));
for (const code of [...languages.values()]) languages.set(code.split('-')[0], code);

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  res.setHeader('Cache-Control', 'private, no-store');
  const maxBytes = 4 * 1024 * 1024;
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!/^audio\/(webm|mp4|wav|x-wav|ogg|mpeg)(;|$)/.test(ct)) return res.status(415).json({ error: 'Unsupported audio type' });
  if (Number(req.headers['content-length']) > maxBytes) return res.status(413).json({ error: 'Audio too large' });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
  const openaiKey = process.env.OPENAI_API_KEY;
  const auto = req.query?.detect === '1';
  if (auto && !openaiKey) return res.status(503).json({error:'Detection unavailable'});
  const hfUrl = process.env.HT_ASR_URL;
  const hfKey = process.env.HT_KEY;
  if (!openaiKey && !(hfUrl && hfKey)) { res.status(503).json({ error: 'ASR not configured' }); return; }

  try {
    const chunks = [];
    let size = 0;
    // Some serverless runtimes already consume the raw stream into a Buffer.
    const source = Buffer.isBuffer(req.body) ? [req.body] : req;
    for await (const chunk of source) {
      size += chunk.length;
      if (size > maxBytes) return res.status(413).json({ error: 'Audio too large' });
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    if (body.length < 100) { res.status(400).json({ error: 'No audio received', bytes: body.length }); return; }

    if (openaiKey) {
      const ext = ct.includes('mp4') ? 'mp4' : ct.includes('wav') ? 'wav' : ct.includes('ogg') ? 'ogg' : ct.includes('mpeg') ? 'mp3' : 'webm';
      const form = new FormData();
      form.append('file', new Blob([body], { type: ct }), 'audio.' + ext);
      form.append('model', 'whisper-1');
      if (auto) form.append('response_format', 'verbose_json');
      else form.append('language', 'ht');
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Authorization': 'Bearer ' + openaiKey },
        body: form,
      });
      if (r.ok) {
        const j = await r.json();
        if (auto) {
          const language = languages.get(String(j.language || '').trim().toLowerCase());
          if (!language || typeof j.text !== 'string' || !j.text.trim() ||
              (j.segments?.length && j.segments.every(s => s.no_speech_prob >= 0.8))) {
            return res.status(422).json({error:'Unrecognized speech or unsupported language'});
          }
          return res.status(200).json({text:j.text.trim(), language});
        }
        res.status(200).json({ text: j.text || '' });
        return;
      }
      console.error('[ht-asr] Whisper failed', r.status);
      if (auto || !(hfUrl && hfKey)) {
        res.status(502).json({ error: 'ASR provider unavailable' });
        return;
      }
      // else fall through to HF
    }

    const r = await fetch(hfUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Authorization': 'Bearer ' + hfKey, 'Content-Type': ct },
      body,
    });
    if (!r.ok) return res.status(502).json({ error: 'ASR provider unavailable' });
    const data = await r.json();
    if (typeof data?.text !== 'string') return res.status(502).json({ error: 'Invalid ASR response' });
    return res.status(200).json({ text: data.text });
  } catch (e) {
    res.status(502).json({ error: 'ASR temporarily unavailable' });
  }
  } finally { clearTimeout(timeout); }
}
