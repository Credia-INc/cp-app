/**
 * Vercel serverless proxy: ElevenLabs instant voice cloning (enrollment)
 * POST /api/voice-enroll?consent=true
 * Body: multipart/form-data with fields: name, files (60-90s of the speaker's own voice)
 * Returns: { voice_id }
 * Consent is REQUIRED (the speaker must have agreed to have their voice cloned).
 * The ElevenLabs key stays server-side.
 */
export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) { res.status(503).json({ error: 'ElevenLabs not configured' }); return; }

  const consent = new URL(req.url, 'http://x').searchParams.get('consent');
  if (consent !== 'true') { res.status(400).json({ error: 'consent=true required' }); return; }

  const ct = req.headers['content-type'] || '';
  if (!ct.startsWith('multipart/form-data')) {
    res.status(400).json({ error: 'multipart/form-data required (fields: name, files)' }); return;
  }

  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await fetch('https://api.elevenlabs.io/v1/voices/add', {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': ct },
      body: Buffer.concat(chunks),
    });
    const text = await r.text();
    res.status(r.status).setHeader('Content-Type', 'application/json').send(text);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
