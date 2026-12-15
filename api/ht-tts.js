/**
 * api/ht-tts.js — Text-to-speech créole.
 * Voix clonée ElevenLabs (« Wisnique — Kreyòl ») en priorité ;
 * repli Azure fr-CA-JeanNeural LOGGÉ si ElevenLabs indisponible
 * (invariant AGENTS.md : pas de substitution française silencieuse).
 * La clé ElevenLabs reste côté serveur (env Vercel).
 */
async function elevenLabs(text) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const voiceId = process.env.ELEVENLABS_HT_VOICE_ID || '0BjpGLzyNqS3NCBg9ELs';
  const modelId = process.env.ELEVENLABS_HT_MODEL_ID || 'eleven_turbo_v2_5';
  if (!apiKey) return null;
  const r = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId + '?output_format=mp3_44100_128', {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
    body: JSON.stringify({
      text: text,
      model_id: modelId,
      voice_settings: { stability: 0.45, similarity_boost: 0.85, style: 0.0, use_speaker_boost: true }
    })
  });
  if (!r.ok) {
    let detail = '';
    try { detail = await r.text(); } catch (e) {}
    console.warn('[ht-tts] ElevenLabs error', r.status, detail);
    return null;
  }
  return Buffer.from(await r.arrayBuffer());
}

async function azureFallback(text) {
  const cpHeaders = { 'Content-Type': 'application/json' };
  if (process.env.CP_APP_KEY) cpHeaders['X-CP-App-Key'] = process.env.CP_APP_KEY;
  const tokenRes = await fetch('https://cp-server-kdbg.onrender.com/api/token', { headers: cpHeaders });
  if (!tokenRes.ok) return null;
  const { token, region } = await tokenRes.json();
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ssml = "<speak version='1.0' xml:lang='fr-CA'><voice name='fr-CA-JeanNeural'>" + escaped + "</voice></speak>";
  const r = await fetch("https://" + region + ".tts.speech.microsoft.com/cognitiveservices/v1", {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
      'User-Agent': 'Loquivox'
    },
    body: ssml
  });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  const text = req.query.text || (req.body && req.body.text);
  if (!text) { res.status(400).json({ error: 'text required' }); return; }

  try {
    let audio = await elevenLabs(text);
    if (!audio) {
      console.warn('[ht-tts] repli Azure fr-CA-JeanNeural (ElevenLabs indisponible)');
      audio = await azureFallback(text);
    }
    if (!audio) { res.status(502).json({ error: 'TTS unavailable' }); return; }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.send(audio);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
