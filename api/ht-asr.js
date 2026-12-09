/**
 * Vercel serverless proxy: Haitian Creole ASR.
 * Provider order:
 *   1. OpenAI Whisper (language: ht) if OPENAI_API_KEY is set
 *   2. HuggingFace Inference Endpoint if HT_ASR_URL + HT_KEY are set
 * Receives raw audio bytes, returns { text }.
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const openaiKey = process.env.OPENAI_API_KEY;
  const hfUrl = process.env.HT_ASR_URL;
  const hfKey = process.env.HT_KEY;
  if (!openaiKey && !(hfUrl && hfKey)) { res.status(503).json({ error: 'ASR not configured' }); return; }

  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const ct = req.headers['content-type'] || 'audio/webm';
    if (body.length < 100) { res.status(400).json({ error: 'No audio received', bytes: body.length }); return; }

    if (openaiKey) {
      const ext = ct.includes('mp4') ? 'mp4' : ct.includes('wav') ? 'wav' : ct.includes('ogg') ? 'ogg' : 'webm';
      const form = new FormData();
      form.append('file', new Blob([body], { type: ct }), 'audio.' + ext);
      form.append('model', 'whisper-1');
      form.append('language', 'ht');
      const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + openaiKey },
        body: form,
      });
      if (r.ok) {
        const j = await r.json();
        res.status(200).json({ text: j.text || '' });
        return;
      }
      const whisperErr = await r.text();
      console.error('[ht-asr] Whisper failed', r.status, whisperErr.slice(0, 300));
      if (!(hfUrl && hfKey)) {
        res.status(r.status).json({ error: 'whisper_failed', status: r.status, detail: whisperErr.slice(0, 300) });
        return;
      }
      // else fall through to HF
    }

    const r = await fetch(hfUrl, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + hfKey, 'Content-Type': ct },
      body,
    });
    const hfText = await r.text();
    if (!r.ok) console.error('[ht-asr] HF failed', r.status, hfText.slice(0, 300));
    res.status(r.ok ? 200 : r.status)
       .setHeader('Content-Type', 'application/json')
       .send(r.ok ? hfText : JSON.stringify({ error: 'hf_failed', status: r.status, detail: hfText.slice(0, 300) }));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
