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
  // Accept both field names: { inputs|text, to|target, from }
  const to = body?.to || body?.target || 'en';
  const from = body?.from || 'ht';
  if (typeof inputs !== 'string' || !inputs.trim() || typeof from !== 'string' || typeof to !== 'string') { res.status(400).json({ error: '"inputs" field required' }); return; }

  const canFallback = from === 'ht' && to === 'en' && hfUrl && hfKey;
  try {
    if (azKey && azRegion) {
      const r = await fetch(`${azEndpoint}/translate?api-version=3.0&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': azKey,
          'Ocp-Apim-Subscription-Region': azRegion,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([{ Text: inputs }]),
      });
      if (r.ok) {
        const j = await r.json();
        const translation = j?.[0]?.translations?.[0];
        if (translation?.to === to && typeof translation.text === 'string' && translation.text.trim()) {
          res.status(200).json({ translation_text: translation.text }); return;
        }
        if (!canFallback) { res.status(502).json({ error: 'Invalid translation response' }); return; }
      }
      if (!r.ok && !canFallback) { res.status(502).json({ error: 'Translation provider unavailable' }); return; }
      // else fall through to HF (ht->en only)
    }

    if (!canFallback) { res.status(503).json({ error: 'Requested language pair unavailable' }); return; }
    const r = await fetch(hfUrl, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + hfKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs }),
    });
    const data = await r.json();
    if (!r.ok) { res.status(r.status).json(data); return; }
    const translation = (Array.isArray(data) ? data[0] : data)?.translation_text;
    if (typeof translation !== 'string' || !translation.trim()) { res.status(502).json({ error: 'Invalid translation response' }); return; }
    res.status(200).json({ translation_text: translation });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
