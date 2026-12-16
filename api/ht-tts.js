/**
 * api/ht-tts.js — Text-to-speech créole, voix clonée ElevenLabs
 * (« Wisnique — Kreyòl »). Invariant AGENTS.md : AUCUNE substitution
 * française. Si ElevenLabs échoue ou n'est pas configuré, on renvoie une
 * erreur — jamais une voix française. La clé reste côté serveur (env Vercel).
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  const text = req.query.text || (req.body && req.body.text);
  if (!text) { res.status(400).json({ error: 'text required' }); return; }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_HT_VOICE_ID || '0BjpGLzyNqS3NCBg9ELs';
  const modelId = process.env.ELEVENLABS_HT_MODEL_ID || 'eleven_turbo_v2_5';
  if (!apiKey) { res.status(503).json({ error: 'Creole TTS not configured' }); return; }
  if (String(text).length > 1200) { res.status(400).json({ error: 'text too long' }); return; }

  try {
    const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: JSON.stringify({
        text: text,
        model_id: modelId,
        voice_settings: { stability: 0.45, similarity_boost: 0.85, style: 0.0, use_speaker_boost: true }
      })
    });
    if (!r.ok) { res.status(502).json({ error: 'Creole TTS provider unavailable' }); return; }
    const buf = await r.arrayBuffer();
    res.setHeader('Content-Type', 'audio/mpeg');
    res.send(Buffer.from(buf));
  } catch (e) {
    res.status(502).json({ error: 'Creole TTS temporarily unavailable' });
  }
}
