'use strict';
// Run with node --test tests/token-guard.test.cjs. No external services.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const extract = (start, end) => {
  const from = code.indexOf(start), to = code.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'server guard source markers must exist');
  return code.slice(from, to);
};
const limiter = extract('function checkRateLimit(ip) {', '// Prune stale entries');
const guard = extract('function guardToken(req, res, next) {', '// ── Azure JWT issuer');

function setup(secret = 'example-key', limit = 20) {
  const context = {
    CP_APP_KEY: secret,
    ALLOWED_ORIGINS: ['https://loquivox.app', 'https://cp-app-rho.vercel.app'],
    rateLimits: new Map(),
    Date,
  };
  vm.runInNewContext(limiter + '\n' + guard, context);
  function request(headers = {}, address = '127.0.0.1') {
    let status = null, payload = null, allowed = false;
    const res = { status(n) { status = n; return this; }, json(x) { payload = x; return this; } };
    context.guardToken({ headers, socket: { remoteAddress: address } }, res, () => { allowed = true; });
    return { status, payload, allowed };
  }
  return request;
}

test('missing app secret fails closed even with trusted origin', () => {
  const request = setup(undefined);
  // Undefined uses the test default; specify empty string to represent no secret.
  const absent = setup('');
  assert.equal(absent({ origin: 'https://loquivox.app' }).status, 503);
  assert.equal(request({ origin: 'https://loquivox.app' }).status, 403);
});

test('trusted Origin alone never authenticates client', () => {
  const request = setup();
  assert.equal(request({ origin: 'https://loquivox.app' }).status, 403);
});

test('correct server key is accepted with no browser Origin', () => {
  const request = setup();
  assert.equal(request({ 'x-cp-app-key': 'example-key' }).allowed, true);
});

test('invalid key rejected even if Origin is trusted', () => {
  const request = setup();
  assert.equal(request({ origin: 'https://loquivox.app', 'x-cp-app-key': 'bad' }).status, 403);
});

test('lookalike Origin is rejected even if key is valid', () => {
  const request = setup();
  assert.equal(request({ origin: 'https://loquivox.app.evil.example', 'x-cp-app-key': 'example-key' }).status, 403);
});

test('untrusted X-Forwarded-For cannot bypass socket-based rate limiting', () => {
  const request = setup();
  for (let i = 0; i < 20; i++) {
    assert.equal(request({ 'x-cp-app-key': 'example-key', 'x-forwarded-for': '203.0.113.' + i }).allowed, true);
  }
  assert.equal(request({ 'x-cp-app-key': 'example-key', 'x-forwarded-for': '198.51.100.22' }).status, 429);
});
