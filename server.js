/**
 * cp-server — Communication Properly WebSocket + token server
 * Secure version: Origin check + X-CP-App-Key + rate limiting
 *
 * Env vars required on Render:
 *   AZURE_KEY     — Azure Speech subscription key
 *   AZURE_REGION  — e.g. westus2
 *   CP_APP_KEY    — secret shared with Vercel (Layer 2)
 *   PORT          — set automatically by Render
 */

const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const http    = require('http');
const https   = require('https');
const { randomInt, randomUUID } = require('crypto');

const app    = express();
const server = http.createServer(app);

// ── Config ──────────────────────────────────────────────────────────
const AZURE_KEY    = process.env.AZURE_KEY;
const AZURE_REGION = process.env.AZURE_REGION || 'westus2';
const CP_APP_KEY   = process.env.CP_APP_KEY;          // Layer 2 secret
const PORT         = process.env.PORT || 3000;

// Vercel proxy + loquivox.app are the only allowed callers
const ALLOWED_ORIGINS = [
  'https://loquivox.app',
  'https://cp-app-rho.vercel.app',
];

// ── Layer 3: in-memory rate limiter ─────────────────────────────────
// Max 20 token requests per IP per 60 seconds
const rateLimits = new Map(); // ip → { count, resetAt }

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateLimits.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimits.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count++;
  return true;
}

// Prune stale entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, e] of rateLimits) {
    if (now > e.resetAt) rateLimits.delete(ip);
  }
}, 5 * 60_000);

// ── CORS ─────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CP-App-Key');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Security guard for /api/token ────────────────────────────────────
// A browser-supplied Origin/Referer is NOT authentication. Only trusted
// server-to-server callers (e.g. Vercel proxy) may supply X-CP-App-Key.
// CORS restrictions remain defense-in-depth, never an access credential.
function guardToken(req, res, next) {
  if (!CP_APP_KEY) {
    return res.status(503).json({ error: 'Token service not configured' });
  }
  const provided = req.headers['x-cp-app-key'];
  if (typeof provided !== 'string' || provided !== CP_APP_KEY) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  // If supplied, Origin must match one of the exact known origins; do not
  // accept lookalike hosts such as "loquivox.app.attacker.example".
  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  // X-Forwarded-For is only trustworthy behind a configured reverse proxy.
  // Use the socket peer until a trusted-proxy policy is explicitly set up.
  const ip = req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: 'Rate limit exceeded. Try again in a moment.' });
  }
  next();
}

// ── Azure JWT issuer ─────────────────────────────────────────────────
function fetchAzureToken() {
  return new Promise((resolve, reject) => {
    const req = https.request({
      method:   'POST',
      hostname: `${AZURE_REGION}.api.cognitive.microsoft.com`,
      path:     '/sts/v1.0/issueToken',
      headers:  {
        'Ocp-Apim-Subscription-Key': AZURE_KEY,
        'Content-Type':   'application/x-www-form-urlencoded',
        'Content-Length': '0',
      },
    }, (r) => {
      let data = '';
      r.on('data', c => (data += c));
      r.on('end', () => {
        if (r.statusCode === 200) resolve(data);
        else reject(new Error(`Azure STS HTTP ${r.statusCode}: ${data}`));
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ── HTTP routes ──────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

app.get('/api/token', guardToken, async (_req, res) => {
  if (!AZURE_KEY) {
    return res.status(503).json({ error: 'AZURE_KEY not configured' });
  }
  try {
    const token = await fetchAzureToken();
    res.json({ token, region: AZURE_REGION });
  } catch (err) {
    console.error('[token]', err.message);
    res.status(502).json({ error: 'Token service temporarily unavailable' });
  }
});

// ── WebSocket room engine ────────────────────────────────────────────
// rooms: Map<code, Set<ws>>  — each ws carries .name .lang .currentRoom
const rooms = new Map();

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += CODE_CHARS[randomInt(CODE_CHARS.length)];
  }
  return rooms.has(code) ? makeRoomCode() : code;
}

function broadcast(room, msg, exclude) {
  const data = JSON.stringify(msg);
  for (const ws of room) {
    if (ws !== exclude && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

function rosterPayload(room) {
  return {
    type:         'roster',
    participants: [...room].map(ws => ({ id: ws.id, name: ws.name, lang: ws.lang, hand: !!ws.hand, voice: !!ws.voice, video: !!ws.video })),
  };
}

// A connection must belong to at most one room, even if it reuses its socket.
function leaveRoom(ws) {
  const previous = ws.currentRoom;
  ws.currentRoom = null;
  if (!previous) return;
  const room = rooms.get(previous);
  if (!room) return;
  room.delete(ws);
  if (room.size === 0) rooms.delete(previous);
  else broadcast(room, rosterPayload(room), null);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 * 1024 });

wss.on('connection', (ws) => {
  ws.id          = randomUUID();
  ws.hand        = false;
  ws.voice       = false;
  ws.video       = false;
  ws.signalWindowStart = Date.now();
  ws.signalCount = 0;
  ws.name        = 'Guest';
  ws.lang        = 'en';
  ws.currentRoom = null;
  // Rate-limit room lookup attempts per connection. This is only a first
  // defense; distributed attempts across sockets need gateway/IP throttling.
  ws.joinWindowStart = Date.now();
  ws.joinAttempts = 0;

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;

    switch (m.type) {
      case 'create': {
        leaveRoom(ws);
        const code = makeRoomCode();
        ws.name        = m.name || 'Guest';
        ws.lang        = m.lang || 'en';
        ws.currentRoom = code;
        const room = new Set([ws]);
        rooms.set(code, room);
        ws.send(JSON.stringify({
          type:         'joined',
          room:         code,
          selfId:       ws.id,
          participants: [{ id: ws.id, name: ws.name, lang: ws.lang, hand: false, voice: false, video: false }],
        }));
        break;
      }

      case 'join': {
        const now = Date.now();
        if (now - ws.joinWindowStart >= 60_000) {
          ws.joinWindowStart = now;
          ws.joinAttempts = 0;
        }
        if (++ws.joinAttempts > 8) {
          ws.send(JSON.stringify({ type: 'error', error: 'Too many join attempts' }));
          return;
        }
        const code = typeof m.room === 'string' ? m.room.toUpperCase().trim() : '';
        if (!/^[A-Z2-9]{4}$/.test(code)) {
          ws.send(JSON.stringify({ type: 'error', error: 'Room not found' }));
          return;
        }
        const room = rooms.get(code);
        if (!room) {
          ws.send(JSON.stringify({ type: 'error', error: 'Room not found' }));
          return;
        }
        leaveRoom(ws);
        ws.name        = m.name || 'Guest';
        ws.lang        = m.lang || 'en';
        ws.currentRoom = code;
        room.add(ws);
        const participants = rosterPayload(room).participants;
        ws.send(JSON.stringify({ type: 'joined', room: code, selfId: ws.id, participants }));
        broadcast(room, rosterPayload(room), ws);   // tell existing members
        break;
      }

      case 'lang': {
        ws.lang = m.lang || ws.lang;
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (room && room.has(ws)) broadcast(room, rosterPayload(room), null);
        break;
      }

      case 'state': {
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (!room || !room.has(ws)) return;
        if (typeof m.hand === 'boolean') ws.hand = m.hand;
        if (typeof m.voice === 'boolean') ws.voice = m.voice;
        if (typeof m.video === 'boolean') ws.video = m.video;
        broadcast(room, rosterPayload(room), null);
        break;
      }

      case 'signal': {
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (!room || !room.has(ws) || typeof m.to !== 'string') return;
        if (!['offer','answer','ice','bye','meet'].includes(m.kind)) return;
        const now = Date.now();
        if (now - ws.signalWindowStart >= 60_000) {
          ws.signalWindowStart = now;
          ws.signalCount = 0;
        }
        if (++ws.signalCount > 120) return;
        // A recipient must belong to this same room. Never trust 'from' from
        // the client: bind sender identity to its authenticated socket ID.
        const recipient = [...room].find(p => p.id === m.to);
        if (recipient && recipient !== ws && recipient.readyState === WebSocket.OPEN) {
          recipient.send(JSON.stringify({
            type: 'signal', from: ws.id, kind: m.kind,
            payload: m.payload || null
          }));
        }
        break;
      }

      case 'chat': {
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (!room || !room.has(ws) || typeof m.text !== 'string' || m.text.length > 4000) return;
        broadcast(room, {
          type: 'chat', fromId: ws.id, name: ws.name, srcLang: ws.lang,
          text: m.text, translations: m.translations && typeof m.translations === 'object'
            && !Array.isArray(m.translations) ? m.translations : {}
        }, ws);
        break;
      }

      case 'audio_chunk': {
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (!room || !room.has(ws) || typeof m.data !== 'string') return;
        // Override untrusted 'from' with stable server-assigned participant ID.
        broadcast(room, { ...m, from: ws.id, fromId: ws.id }, ws);
        break;
      }

      case 'utterance':
      case 'partial_utterance': {
        const room = ws.currentRoom ? rooms.get(ws.currentRoom) : null;
        if (room && room.has(ws)) broadcast(room, m, ws);   // members only
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => leaveRoom(ws));

  ws.on('error', (err) => console.warn('[ws error]', err.message));
});

// ── Start ────────────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`cp-server listening on port ${PORT}`);
  console.log(`Security layers: Origin=${ALLOWED_ORIGINS.join(',')} | AppKey=${CP_APP_KEY ? 'SET' : 'NOT SET'} | RateLimit=20/min`);
});
