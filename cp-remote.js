/**
 * cp-remote.js — Appel traduit à distance pour Loquivox
 * À inclure dans index.html : <script src="cp-remote.js"></script>
 *
 * Dépend du SDK Azure Speech déjà chargé par l'app (SpeechSDK).
 *
 * Public API:
 *   CPRemote.create(opts)          — create a room, returns Promise<{room}>
 *   CPRemote.join(code, opts)      — join a room, returns Promise<{room}>
 *   CPRemote.startSpeaking()       — begin STT + translation broadcast
 *   CPRemote.stopSpeaking()        — stop STT
 *   CPRemote.startAudioStream()    — stream raw microphone audio to room (original voice)
 *   CPRemote.stopAudioStream()     — stop audio streaming
 *   CPRemote.setLanguage(code, speechCode)
 *   CPRemote.leave()               — disconnect
 *   CPRemote.on(cb)                — event callback: (type, data) => {}
 *   CPRemote.room                  — current room code
 *   CPRemote.peers                 — current participants array
 *
 * Events emitted via on(cb):
 *   joined          — {room, participants}
 *   roster          — {participants}
 *   partial         — {text}  (your own interim speech, local only)
 *   final           — {original, translations}  (your own final speech, local only)
 *   utterance       — {srcLang, original, translations}  (from server)
 *   partial_utterance — {srcLang, original, translations}  (interim, from server)
 *   audio_chunk     — {data, mimeType, isFirst, seq}  (raw audio from speaker)
 *   audio_started   — {mimeType}
 *   audio_error     — {error}
 *   invite          — {room}  (auto-detected join from URL hash)
 *   closed          — {}
 *   error           — {error}
 */
(function () {
  const CP_SERVER_URL = 'https://cp-server-kdbg.onrender.com';
  const WS_URL = CP_SERVER_URL.replace(/^http/, 'ws') + '/ws';
  // CORS proxy on Vercel — browser can fetch this without CORS errors
  const CP_TOKEN_URL = 'https://cp-app-rho.vercel.app/api/token';

  const state = {
    ws: null,
    room: null,
    selfId: null,
    myName: 'Guest',
    myLang: 'en',
    mySpeechLang: 'en-US',
    peers: [],
    recognizer: null,
    targetCodes: [],
    speechSession: 0,
    restartTimer: null,
    speakingRequested: false,
    ttsQueue: Promise.resolve(),
    ttsEnabled: true,
    myVoiceId: null,   // cloned voice of THIS speaker, shared only if they opted in
    onEvent: () => {},
  };

  // ── Azure token ──────────────────────────────────────────────────
  // Returns {token, region, isKey:false} — token is always served by the CP server.
  // Everyone shares the same Azure key via the server; no per-user key required.

  let _tokenCache = { token: null, region: null, exp: 0 };

  async function getAzureToken() {
    const now = Date.now();
    if (_tokenCache.token && now < _tokenCache.exp) {
      return { token: _tokenCache.token, region: _tokenCache.region, isKey: false };
    }
    // Fast path — serveur déjà réveillé
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch(CP_TOKEN_URL, { signal: ctrl.signal });
      clearTimeout(tid);
      if (r.ok) {
        const j = await r.json();
        _tokenCache = { token: j.token, region: j.region, exp: Date.now() + 8 * 60 * 1000 };
        return { ...j, isKey: false };
      }
    } catch (_) {}
    // Serveur peut-être en réveil — nouvelle tentative, fenêtre 45 s
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 45000);
      const r = await fetch(CP_TOKEN_URL, { signal: ctrl.signal });
      clearTimeout(tid);
      if (r.ok) {
        const j = await r.json();
        _tokenCache = { token: j.token, region: j.region, exp: Date.now() + 8 * 60 * 1000 };
        return { ...j, isKey: false };
      }
    } catch (_) {}
    throw new Error('Translation service unavailable. Please try again in a moment.');
  }

  // Compatibility: cp-meet.js obtains tokens through the Remote Call manager.
  window.CPToken = { get: getAzureToken };

  function makeSpeechTranslationConfig({ token, region, isKey }) {
    return isKey
      ? SpeechSDK.SpeechTranslationConfig.fromSubscription(token, region)
      : SpeechSDK.SpeechTranslationConfig.fromAuthorizationToken(token, region);
  }

  function makeSpeechConfig({ token, region, isKey }) {
    return isKey
      ? SpeechSDK.SpeechConfig.fromSubscription(token, region)
      : SpeechSDK.SpeechConfig.fromAuthorizationToken(token, region);
  }

  // Deterministic Azure target selection: support only known translation
  // outputs, avoid roster-order changes, and never substitute French for Kreyol.
  const AZURE_TARGETS = new Set([
    'en', 'fr', 'es', 'pt', 'de', 'ru', 'it', 'ja',
    'ko', 'ar', 'hi', 'nl', 'pl', 'sv', 'tr', 'sw', 'el', 'vi', 'zh-Hans'
  ]);
  let htRecording = null;
  function remoteTargetCodes() {
    const requested = [...new Set(state.peers.map(p => p.lang).filter(code =>
      AZURE_TARGETS.has(code) && code !== state.myLang))].sort();
    const fallback = ['en', 'fr', 'es', 'pt', 'de', 'ru']
      .filter(code => code !== state.myLang);
    return [...new Set([...requested, ...fallback])].slice(0, 6);
  }
  function remoteTargetsChanged() {
    const next = remoteTargetCodes();
    return next.length !== state.targetCodes.length ||
      next.some((code, i) => code !== state.targetCodes[i]);
  }
  function restartRemoteSpeaking() {
    if (htRecording || state.myLang === 'ht' || !state.speakingRequested || !remoteTargetsChanged()) return;
    if (state.restartTimer !== null) clearTimeout(state.restartTimer);
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      if (htRecording || state.myLang === 'ht' || !state.speakingRequested || !remoteTargetsChanged()) return;
      stopSpeaking(true);
      startSpeaking().catch(error => state.onEvent('error', { error: error.message }));
    }, 300);
  }

  // ── WebSocket connection ─────────────────────────────────────────
  function connect(action, opts = {}) {
    return new Promise((resolve, reject) => {
      if (state.ws) {
        stopSpeaking();
        window.CPRemote.stopAudioStream();
        state.ws.close();
        state.room = state.selfId = null;
        state.peers = [];
      }
      const ws = new WebSocket(WS_URL);
      state.ws = ws;

      ws.onopen = () => {
        if (state.ws !== ws) return;
        ws.send(JSON.stringify({
          type: action,
          room: opts.room,
          name: state.myName,
          lang: state.myLang,
        }));
      };

      ws.onmessage = (ev) => {
        if (state.ws !== ws) return;
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }

        if (m.type === 'joined') {
          state.room = m.room;
          state.selfId = m.selfId || null;
          state.peers = m.participants.filter(p =>
            p.id ? p.id !== state.selfId : p.name !== state.myName);
          state.onEvent('joined', m);
          resolve(m);
        } else if (m.type === 'roster') {
          state.peers = m.participants.filter(p =>
            p.id ? p.id !== state.selfId : p.name !== state.myName);
          state.onEvent('roster', m);
          // Restart only if actual, supported Azure targets change.
          restartRemoteSpeaking();
        } else if (m.type === 'utterance') {
          // Final translated utterance from any room participant
          state.onEvent('utterance', m);
          speakTranslation(m);
        } else if (m.type === 'partial_utterance') {
          // Interim/streaming translation for instant preview
          state.onEvent('partial_utterance', m);
        } else if (m.type === 'audio_chunk') {
          // Raw audio from the speaker for original voice playback
          state.onEvent('audio_chunk', m);
        } else if (m.type === 'signal' || m.type === 'chat') {
          // WebRTC SDP/ICE signaling and translated chat: sender identity
          // is stamped by server and must be scoped to the same room.
          state.onEvent(m.type, m);
        } else if (m.type === 'error') {
          state.onEvent('error', m);
          reject(new Error(m.error));
        }
      };

      ws.onclose = () => {
        reject(new Error('Connection closed before joining'));
        if (state.ws !== ws) return;
        state.ws = null;
        stopSpeaking();
        window.CPRemote.stopAudioStream();
        state.room = null;
        state.peers = [];
        state.selfId = null;
        state.onEvent('closed', {});
      };
      ws.onerror = () => reject(new Error('Cannot connect to Loquivox conference server'));
    });
  }

  // ── STT + translation → broadcast to room ───────────────────────
  function publish(original, translations, srcLang = state.myLang) {
    state.onEvent('final', { original, translations, srcLang });
    if (state.ws?.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({
        type: 'utterance', srcLang, original, translations,
        voiceId: state.myVoiceId || undefined
      }));
    }
  }

  async function startSpeaking(auto = false) {
    const session = ++state.speechSession;
    state.speakingRequested = true;
    if(state.restartTimer !== null) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
    }
    if (auto || state.myLang === 'ht' || state.mySpeechLang === 'fr-HT') {
      htRecording?.cancel();
      htRecording = CPKreyol.record({
        auto,
        onDetectionUnavailable(){
          if(session === state.speechSession) state.onEvent('detectionUnavailable', {});
        },
        targets: () => state.peers.map(p => p.lang).filter(code => AZURE_TARGETS.has(code) || code === 'ht'),
        onStart: () => state.onEvent('creoleStatus', { label: auto ? 'Tap to detect (10s max)' : 'Tap to translate Kreyòl (10s max)' }),
        onSend: () => state.onEvent('creoleStatus', { label: 'Translating… Tap to cancel' }),
        onResult(text, values, source) {
          if (session !== state.speechSession) return;
          if (auto) window.showToast?.('Detected: ' + source);
          publish(text, Object.fromEntries(values), source);
          stopSpeaking();
        },
        onError(error) {
          if (session !== state.speechSession) return;
          stopSpeaking();
          window.showToast?.(error.message);
        }
      });
      return;
    }
    let creds;
    try { creds = await getAzureToken(); }
    catch(error) {
      if(session === state.speechSession) {
        state.speakingRequested = false;
        state.onEvent('error', { error: error.message });
      }
      throw error;
    }
    if(!state.speakingRequested || session !== state.speechSession) return;
    const cfg = makeSpeechTranslationConfig(creds);
    cfg.speechRecognitionLanguage = state.mySpeechLang;

    const targets = remoteTargetCodes();
    state.targetCodes = [...targets];
    targets.forEach(l => cfg.addTargetLanguage(l));

    const audio = SpeechSDK.AudioConfig.fromDefaultMicrophoneInput();
    const rec = new SpeechSDK.TranslationRecognizer(cfg, audio);
    state.recognizer = rec;

    // Interim results → instant preview for attendees
    rec.recognizing = (_s, e) => {
      if(rec !== state.recognizer || session !== state.speechSession) return;
      const text = e.result.text;
      state.onEvent('partial', { text });

      // Broadcast partial translation so attendees see text as you speak
      if (state.ws?.readyState === WebSocket.OPEN && text) {
        const pt = {};
        targets.forEach(l => {
          const t = e.result.translations.get(l);
          if (t) pt[l] = t;
        });
        if (Object.keys(pt).length > 0) {
          state.ws.send(JSON.stringify({
            type: 'partial_utterance',
            srcLang: state.myLang,
            original: text,
            translations: pt,
          }));
        }
      }
    };

    // Final recognized sentence → broadcast with full translations
    let pending = Promise.resolve();
    rec.recognized = (_s, e) => {
      if(rec !== state.recognizer || session !== state.speechSession) return;
      if (e.result.reason !== SpeechSDK.ResultReason.TranslatedSpeech || !e.result.text) return;
      const translations = {};
      targets.forEach(l => { translations[l] = e.result.translations.get(l); });
      const text = e.result.text;
      const source = state.myLang;
      const needsHt = state.peers.some(p => p.lang === 'ht');
      pending = pending.then(async () => {
        if (session !== state.speechSession) return;
        if (needsHt) {
          try { translations.ht = await CPKreyol.translate(text, source, 'ht'); }
          catch { if (session === state.speechSession) window.showToast?.('Kreyòl translation unavailable'); }
        }
        if (session === state.speechSession) publish(text, translations);
      });
    };

    rec.canceled = (_sender, event) => {
      if(rec !== state.recognizer || session !== state.speechSession) return;
      if(event?.reason === SpeechSDK.CancellationReason.Error) {
        stopSpeaking();
        state.onEvent('error', { error: 'Speech recognition stopped unexpectedly' });
      }
    };
    rec.startContinuousRecognitionAsync(
      () => {},
      error => {
        if(rec !== state.recognizer || session !== state.speechSession) return;
        stopSpeaking();
        state.onEvent('error', { error: String(error || 'Speech recognition could not start') });
      }
    );
  }

  function stopSpeaking(preserveRequest = false) {
    ++state.speechSession;
    if (htRecording) {
      htRecording.cancel();
      htRecording = null;
      state.onEvent('creoleStatus', { label: 'Tap to speak', done: true });
    }
    if(!preserveRequest) state.speakingRequested = false;
    if(state.restartTimer !== null) {
      clearTimeout(state.restartTimer);
      state.restartTimer = null;
    }
    const old = state.recognizer;
    state.recognizer = null;
    state.targetCodes = [];
    if(old) {
      try { old.stopContinuousRecognitionAsync(() => old.close()); }
      catch(_) { try { old.close(); } catch(_) {} }
    }
  }

  // ── Original voice streaming ─────────────────────────────────────
  let mediaRecorder = null;
  let audioStream = null;
  let _rekeyInterval = null;   // periodic MediaRecorder restart for late joiners

  let captureId = 0;
  async function startAudioStream() {
    stopAudioStream();
    const id = captureId, socket = state.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 24000 }
      });

      if (id !== captureId || socket !== state.ws || socket.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      audioStream = stream;
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
        .find(t => MediaRecorder.isTypeSupported(t)) || 'audio/webm';

      // Starts (or restarts) the MediaRecorder — chunkIndex resets to 0 so
      // receivers get a fresh isFirst=true init segment with every re-key.
      function startRecorder() {
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
          mediaRecorder.stop();
        }
        let chunkIndex = 0;
        mediaRecorder = new MediaRecorder(audioStream, { mimeType, audioBitsPerSecond: 24000 });

        const recorder = mediaRecorder;
        mediaRecorder.ondataavailable = async (e) => {
          if (e.data.size === 0 || state.ws?.readyState !== WebSocket.OPEN) return;
          const buf = await e.data.arrayBuffer();
          if (id !== captureId || recorder !== mediaRecorder || socket !== state.ws || socket.readyState !== WebSocket.OPEN) return;
          const bytes = new Uint8Array(buf);
          let binary = '';
          bytes.forEach(b => { binary += String.fromCharCode(b); });
          const base64 = btoa(binary);

          state.ws.send(JSON.stringify({
            type: 'audio_chunk',
            from: state.myName,   // sender identity so receivers route per-speaker
            data: base64,
            mimeType,
            isFirst: chunkIndex === 0,
            seq: chunkIndex,
          }));
          chunkIndex++;
        };

        mediaRecorder.start(200); // 200ms chunks → ~4 per second, low latency
      }

      startRecorder();
      state.onEvent('audio_started', { mimeType });

      // Re-key every 10 s: restarts the recorder so a new isFirst=true init
      // segment is broadcast — any device that joined in the last 10 s will
      // receive the codec header and can begin decoding immediately.
      _rekeyInterval = setInterval(() => {
        if (state.ws?.readyState === WebSocket.OPEN && audioStream?.active) {
          startRecorder();
        }
      }, 10000);
      return true;
    } catch (err) {
      if (id !== captureId) return false;
      stopAudioStream();
      console.warn('[CPRemote] Audio stream error:', err);
      state.onEvent('audio_error', { error: err.message });
    }
  }

  function stopAudioStream() {
    ++captureId;
    if (_rekeyInterval) { clearInterval(_rekeyInterval); _rekeyInterval = null; }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
      mediaRecorder = null;
    }
    if (audioStream) {
      audioStream.getTracks().forEach(t => t.stop());
      audioStream = null;
    }
  }

  // ── Shared AudioContext (unlocked on first user interaction) ────
  // iOS/Android block audio until a user gesture — this context is
  // created on first use and exposed so index.html can unlock it too.
  let _audioCtx = null;
  function getAudioCtx() {
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (_audioCtx.state === 'suspended') _audioCtx.resume().catch(() => {});
    return _audioCtx;
  }
  // Expose for index.html to pre-unlock on first tap
  window._getRemoteAudioCtx = getAudioCtx;

  // ── TTS: play received translation through speakers ──────────────
  const HT_TTS_URL = 'https://cp-app-rho.vercel.app/api/ht-tts';
  const VOICE_TTS_URL = 'https://cp-app-rho.vercel.app/api/voice-tts';

  const TTS_VOICES = {
    fr: 'fr-FR-VivienneMultilingualNeural', en: 'en-US-GuyNeural',
    es: 'es-MX-JorgeNeural',   de: 'de-DE-ConradNeural',
    pt: 'pt-BR-AntonioNeural',  ar: 'ar-SA-HamedNeural',
    zh: 'zh-CN-YunxiNeural', 'zh-Hans': 'zh-CN-YunxiNeural',    ja: 'ja-JP-KeitaNeural',
    ko: 'ko-KR-InJoonNeural',   ru: 'ru-RU-DmitryNeural',
    hi: 'hi-IN-MadhurNeural',   it: 'it-IT-DiegoNeural',
    nl: 'nl-NL-MaartenNeural',  pl: 'pl-PL-MarekNeural',
    sv: 'sv-SE-MattiasNeural',  tr: 'tr-TR-AhmetNeural',
    sw: 'sw-KE-RafikiNeural',   el: 'el-GR-NestorasNeural',
    vi: 'vi-VN-NamMinhNeural',
  };

  // Revue ChatGPT: bound playback completion, including missing onended.
  function playRemoteSource(source) {
    return new Promise((resolve) => {
      let done = false;
      let timer;
      const finish = (failed, startFailed = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        source.onended = null;
        if (failed) { try { source.stop(); } catch (_) {} }
        try { source.disconnect(); } catch (_) {}
        if (failed) console.warn('[CPRemote] Playback interrupted');
        resolve(!startFailed);
      };
      source.onended = () => finish(false);
      timer = setTimeout(() => finish(true), source.buffer.duration * 1000 + 2000);
      try { source.start(0); } catch (_) { finish(true, true); }
    });
  }

  function speakTranslation(m) {
    if (!state.ttsEnabled) return;
    const lang = state.myLang;
    const text = m.translations?.[lang];
    if (!text) return;

    // Queue TTS so overlapping utterances play in order
    state.ttsQueue = state.ttsQueue.then(() => new Promise(async (resolve) => {
      try {
        const ctx = getAudioCtx(); // always use pre-unlocked AudioContext
          // Speaker's own cloned voice (sent only when the speaker opted in)
          if (m.voiceId && lang !== 'ht') {
            try {
              const pr = await fetch(VOICE_TTS_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text, voice_id: m.voiceId }),
              });
              if (pr.ok) {
                const pdec = await ctx.decodeAudioData((await pr.arrayBuffer()).slice(0));
                const psrc = ctx.createBufferSource();
                psrc.buffer = pdec;
                psrc.connect(ctx.destination);
                if (await playRemoteSource(psrc)) {
                  resolve();
                  return;
                }
              }
            } catch (_) { /* fall back to the standard voice below */ }
          }
          if (lang === 'ht') {
            // Never pronounce Haitian Creole using a French Azure voice.
            const r = await fetch(HT_TTS_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text }),
            });
            if (!r.ok) {
              console.warn('[CPRemote] Haitian Creole audio unavailable:', r.status);
              resolve();
              return;
            }
            const data = await r.arrayBuffer();
            const decoded = await ctx.decodeAudioData(data.slice(0));
            const src = ctx.createBufferSource();
            src.buffer = decoded;
            src.connect(ctx.destination);
            await playRemoteSource(src);
            resolve();
            return;
          }
          // Azure TTS REST API — bypass SDK's internal AudioContext (which starts suspended)
          const voice = Object.hasOwn(TTS_VOICES, lang) ? TTS_VOICES[lang] : null;
          if (!voice) { console.warn('[CPRemote] TTS language unavailable'); resolve(); return; }
          const locale = voice.split('-').slice(0, 2).join('-');
          const creds = await getAzureToken();
          const escaped = text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
          const ssml = `<speak version='1.0' xml:lang='${locale}'><voice name='${voice}'>${escaped}</voice></speak>`;
          const r = await fetch(`https://${creds.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
            method: 'POST',
            headers: {
              'Authorization': 'Bearer ' + creds.token,
              'Content-Type': 'application/ssml+xml',
              'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
              'User-Agent': 'Loquivox',
            },
            body: ssml,
          });
          if (!r.ok) { console.warn('[CPRemote] TTS HTTP', r.status); resolve(); return; }
          const buf = await r.arrayBuffer();
          const decoded = await ctx.decodeAudioData(buf.slice(0));
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(ctx.destination);
          await playRemoteSource(src);
          resolve();
      } catch (err) {
        console.warn('[CPRemote] TTS error:', err);
        resolve();
      }
    }));
  }

  // ── Change language mid-call ─────────────────────────────────────
  function setLanguage(shortCode, speechCode) {
    if (state.myLang !== shortCode && state.speakingRequested) {
      stopSpeaking();
      state.onEvent('creoleStatus', { label: 'Tap to speak', done: true });
    }
    state.myLang = shortCode;
    state.mySpeechLang = speechCode;
    state.ws?.send(JSON.stringify({ type: 'lang', lang: shortCode }));
  }

  // ── Public API ───────────────────────────────────────────────────
  window.CPRemote = {
    create:          (o) => { Object.assign(state, mapOpts(o)); return connect('create'); },
    join:            (code, o) => { Object.assign(state, mapOpts(o)); return connect('join', { room: code }); },
    startSpeaking,
    finishTurn: () => htRecording?.finish(),
    stopSpeaking,
    startAudioStream,
    stopAudioStream,
    setLanguage,
    leave:           () => { stopSpeaking(); window.CPRemote.stopAudioStream(); state.ws?.close(); },
    on:              (cb) => { state.onEvent = cb; },
    setTTS:          (v) => { state.ttsEnabled = !!v; },
    setVoiceId:      (id) => { state.myVoiceId = id || null; },
    sendRaw:         (obj) => state.ws?.send(JSON.stringify(obj)),
    get room()       { return state.room; },
    get peers()      { return state.peers; },
    get selfId()     { return state.selfId; },
  };

  function mapOpts(o = {}) {
    return {
      myName:       o.name       || 'Guest',
      myLang:       o.lang       || 'en',
      mySpeechLang: o.speechLang || 'en-US',
    };
  }

  // Auto-join via shared link …/#join=K7Q2
  window.addEventListener('load', () => {
    // Wake Render server proactively (free tier sleeps after 15 min inactivity)
    fetch(CP_TOKEN_URL, { method: 'HEAD' }).catch(() => {});
    const match = location.hash.match(/join=([A-Za-z0-9]{4})/i);
    if (match) state.onEvent('invite', { room: match[1].toUpperCase() });
  });
})();
