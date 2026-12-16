// Haitian Creole audio must never silently use a French voice.
// Configure a verified Haitian-Creole-capable voice and enable explicitly;
// no keys or voice IDs are stored in this repository.
export default async function handler(req, res) {
  // loquivox.app redirects to www.loquivox.app: both origins must be allowed, otherwise the
  // browser blocks the Creole audio response (CORS) and Creole is silent.
  const origins = ['https://loquivox.app', 'https://www.loquivox.app', 'https://cp-app-rho.vercel.app'];
  const origin = req.headers.origin || '';
  if (origins.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const text = req.method === 'POST' ? req.body?.text : req.query?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 1200) {
    return res.status(400).json({ error: 'Text required (maximum 1200 characters)' });
  }
  // TTS is an external paid service: no accidental billing on deployment.
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_HT_VOICE_ID;
  if (process.env.HT_TTS_ENABLED !== 'true' || !apiKey || !voiceId) {
    return res.status(503).json({ error: 'Haitian Creole voice is not configured' });
  }
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(voiceId)) {
    return res.status(503).json({ error: 'Haitian Creole voice configuration invalid' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg',
      },
      body: JSON.stringify({
        text: text.trim(),
        model_id: process.env.ELEVENLABS_HT_MODEL_ID || 'eleven_multilingual_v2',
      }),
    });
    if (!response.ok) return res.status(502).json({ error: 'Creole voice provider unavailable' });
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('audio/')) {
      return res.status(502).json({ error: 'Invalid Creole voice response' });
    }
    const data = await response.arrayBuffer();
    if (!data.byteLength) return res.status(502).json({ error: 'Empty Creole audio response' });
    res.setHeader('Content-Type', 'audio/mpeg');
    return res.status(200).send(Buffer.from(data));
  } catch (_) {
    return res.status(502).json({ error: 'Creole voice temporarily unavailable' });
  } finally {
    clearTimeout(timeout);
  }
}
