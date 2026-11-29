'use strict';

// Run: node --test tests/token-cache.test.cjs
// Exercises the actual cp-remote.js cache through a minimal browser-like VM.
// No network calls, Azure credentials, or production services are needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');

function harness(responses) {
  let now = 100_000;
  const calls = [];
  const clock = class extends Date { static now() { return now; } };
  const window = {
    addEventListener() {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      const entry = responses[Math.min(calls.length - 1, responses.length - 1)];
      if (entry instanceof Error) throw entry;
      return {
        status: entry.status ?? 200,
        ok: (entry.status ?? 200) >= 200 && (entry.status ?? 200) < 300,
        json: async () => entry.json ?? { token: 'token-' + calls.length, region: 'westus2' },
      };
    },
  };
  const context = {
    window, fetch: window.fetch, Date: clock, AbortController,
    setTimeout, clearTimeout, console,
  };
  vm.runInNewContext(source, context, { filename: 'cp-remote.js' });
  return { get: () => window.CPToken.get(), calls, advance: ms => { now += ms; } };
}

test('parallel requests share one fetch and return identical credentials', async () => {
  const h = harness([{}]);
  const values = await Promise.all(Array.from({ length: 12 }, () => h.get()));
  assert.equal(h.calls.length, 1);
  assert.ok(values.every(v => v.token === values[0].token && v.region === 'westus2'));
  assert.ok(values.every(v => v.isKey === false));
});

test('cache lasts eight minutes and refreshes after expiry', async () => {
  const h = harness([{ json: { token: 'first', region: 'westus2' } }, { json: { token: 'second', region: 'westus2' } }]);
  assert.equal((await h.get()).token, 'first');
  h.advance(8 * 60_000 - 1);
  assert.equal((await h.get()).token, 'first');
  assert.equal(h.calls.length, 1);
  h.advance(1);
  assert.equal((await h.get()).token, 'second');
  assert.equal(h.calls.length, 2);
});

test('403 is rejected without retry and no cached token', async () => {
  const h = harness([{ status: 403 }]);
  await assert.rejects(h.get(), /HTTP 403/);
  assert.equal(h.calls.length, 1);
});

test('503 retries once and successful response is cached', async () => {
  const h = harness([{ status: 503 }, { json: { token: 'recovered', region: 'canadacentral' } }]);
  assert.equal((await h.get()).token, 'recovered');
  assert.equal((await h.get()).region, 'canadacentral');
  assert.equal(h.calls.length, 2);
});

test('malformed token does not get cached and cannot trigger a retry storm', async () => {
  const h = harness([{ json: { token: '', region: 'westus2' } }]);
  await assert.rejects(h.get(), /Invalid token response/);
  assert.equal(h.calls.length, 1);
});

test('rejected fetches do not permanently poison the shared promise', async () => {
  const h = harness([new Error('network down'), new Error('network down'), { json: { token: 'back', region: 'westus2' } }]);
  await assert.rejects(h.get(), /network down/);
  assert.equal((await h.get()).token, 'back');
  assert.equal(h.calls.length, 3);
});

test('all three UI entry points use the same token manager', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const meet = fs.readFileSync(path.join(__dirname, '..', 'cp-meet.js'), 'utf8');
  assert.match(source, /window\.CPToken\s*=\s*\{\s*get:\s*cachedCpAzureToken\s*\}/);
  assert.match(index, /async function getCpToken\(\)\s*\{\s*return window\.CPToken\.get\(\)/);
  assert.match(meet, /async function azureCreds\(\)\s*\{[\s\S]*?return window\.CPToken\.get\(\)/);
  assert.doesNotMatch(meet, /window\.fetch\s*=\s*enveloppe/);
});

test('index loads token manager before conference module and app setup', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const remote = index.indexOf('<script src="cp-remote.js"></script>');
  const meet = index.indexOf('<script src="cp-meet.js"></script>');
  const listener = index.indexOf('CPRemote.on(');
  assert.ok(remote > -1 && meet > remote && listener > meet);
});
