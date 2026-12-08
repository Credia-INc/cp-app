/**
 * Vercel serverless proxy: ElevenLabs TTS — personal/multilingual voice
 * POST body: { text: "...", voice_id: "..." (optional, defaults to Wisnique Kreyòl voice) }
 * Returns audio/mpeg
 * Keys stay server-side — never exposed to the browser.
 */
const DEFAULT_VOICE_ID = '0BjpGLzyNqS3NCBg9ELs'; // Wisnique — Kreyòl, multilingual
const MODEL_ID         = 'eleven_multilingual_v2';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST required' }); return; }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) { res.status(503).json({ error: 'ElevenLabs not configured' }); return; }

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

  const text     = body?.text;
  const voiceId  = body?.voice_id || DEFAULT_VOICE_ID;
  if (!text) { res.status(400).json({ error: '"text" field required' }); return; }

  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: 'POST',
      headers: {
        'xi-api-key':   apiKey,
        'Content-Type': 'application/json',
        'Accept':       'audio/mpeg',
      },
      body: JSON.stringify({
        text,
        model_id: MODEL_ID,
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
    });

    if (!r.ok) {
      const err = await r.text();
      res.status(r.status).json({ error: err || 'ElevenLabs error' }); return;
    }

    const buf = await r.arrayBuffer();
    res.setHeader('Content-Type', 'audio/mpeg');
    res.send(Buffer.from(buf));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
