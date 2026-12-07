/**
 * Vercel serverless proxy: Haitian Creole TTS
 * Primary: HuggingFace SpeechT5 TTS endpoint (HT_TTS_URL + HT_KEY)
 * Fallback: Azure TTS with fr-FR-VivienneMultilingualNeural voice
 * Keys stay server-side in Vercel env vars — never exposed to the browser.
 */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  const text = req.query.text ?? req.body?.text;
  if (!text) { res.status(400).json({ error: 'text required' }); return; }

  const hfUrl = process.env.HT_TTS_URL;
  const hfKey = process.env.HT_KEY;

  // --- Primary: HuggingFace SpeechT5 ---
  if (hfUrl && hfKey) {
    try {
      const r = await fetch(hfUrl, {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + hfKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputs: text }),
      });
      if (r.ok) {
        const buf = await r.arrayBuffer();
        res.setHeader('Content-Type', r.headers.get('content-type') || 'audio/wav');
        res.send(Buffer.from(buf));
        return;
      }
      // Non-OK — fall through to Azure
      console.warn('HF TTS failed (' + r.status + '), falling back to Azure');
    } catch (e) {
      console.warn('HF TTS error:', e.message, '— falling back to Azure');
    }
  }

  // --- Fallback: Azure TTS ---
  try {
    const cpHeaders = { 'Content-Type': 'application/json' };
    if (process.env.CP_APP_KEY) cpHeaders['X-CP-App-Key'] = process.env.CP_APP_KEY;
    const tokenRes = await fetch('https://cp-server-kdbg.onrender.com/api/token', { headers: cpHeaders });
    if (!tokenRes.ok) { res.status(502).json({ error: 'token fetch failed' }); return; }
    const { token, region } = await tokenRes.json();

    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const ssml = `<speak version='1.0' xml:lang='fr-FR'><voice name='fr-FR-VivienneMultilingualNeural'>${escaped}</voice></speak>`;

    const r = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
        'User-Agent': 'Loquivox',
      },
      body: ssml,
    });

    if (!r.ok) { res.status(r.status).json({ error: 'Azure TTS error' }); return; }
    const buf = await r.arrayBuffer();
    res.setHeader('Content-Type', 'audio/mpeg');
    res.send(Buffer.from(buf));
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
