/**
 * Vercel serverless proxy: HuggingFace Inference Endpoint — Haitian Creole → English MT
 * POST body: { "inputs": "text in Haitian Creole" }
 * Response: { "translation_text": "English translation" }
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const url = process.env.HT_MT_URL;
  const key = process.env.HT_KEY;
  if (!url || !key) { res.status(503).json({ error: 'MT endpoint not configured' }); return; }

  let body;
  try {
    body = req.body ?? await new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      req.on('error', reject);
    });
  } catch (e) {
    res.status(400).json({ error: 'Invalid JSON body' }); return;
  }

  const inputs = body?.inputs ?? body?.text;
  if (!inputs) { res.status(400).json({ error: '"inputs" field required' }); return; }

  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ inputs }),
    });

    const data = await r.json();
    if (!r.ok) { res.status(r.status).json(data); return; }

    // HF returns [{ translation_text: '...' }] — flatten to { translation_text }
    const result = Array.isArray(data) ? data[0] : data;
    res.status(200).json(result);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
