/**
 * Vercel serverless proxy: HuggingFace Inference Endpoint — Haitian Creole ASR
 * Receives audio (multipart or raw binary), forwards to HF, returns transcript.
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const url = process.env.HT_ASR_URL;
  const key = process.env.HT_KEY;
  if (!url || !key) { res.status(503).json({ error: 'ASR endpoint not configured' }); return; }

  try {
    // Forward the raw body (audio bytes) directly to the HF endpoint
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);

    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + key,
        'Content-Type': req.headers['content-type'] || 'audio/wav',
      },
      body,
    });

    const text = await r.text();
    res.status(r.ok ? 200 : r.status)
       .setHeader('Content-Type', 'application/json')
       .send(text);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
