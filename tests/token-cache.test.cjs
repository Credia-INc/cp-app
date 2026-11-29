'use strict';
// WP-1 / issue #63 — run with node --test tests/token-cache.test.cjs
// No real network or Azure credentials required.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const remote = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function createHarness(mode, responses) {
  const calls = [];
  let now = 100000;
  const clock = class extends Date { static now() { return now; } };
  const mockFetch = async (url, options) => {
    calls.push({ url, options });
    const value = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (value instanceof Error) throw value;
    return {
      ok: (value.status ?? 200) >= 200 && (value.status ?? 200) < 300,
      status: value.status ?? 200,
      json: async () => value.json ?? { token: 'token-' + calls.length, region: 'westus2' }
    };
  };
  const win = { addEventListener() {} };
  const ctx = {
    window: win, Date: clock, AbortController, setTimeout, clearTimeout,
    fetch: mockFetch, console,
    CP_TOKEN_URL: 'https://cp-app-rho.vercel.app/api/token'
  };
  if (mode === 'remote') {
    vm.runInNewContext(remote, ctx, { filename: 'cp-remote.js' });
    return { get: () => win.CPToken.get(), calls, advance: ms => { now += ms; } };
  }
  const from = html.indexOf('let _cpTokenCache = ');
  const to = html.indexOf('// Speech recognition language codes', from);
  assert.ok(from >= 0 && to > from, 'Two-Way token function is present');
  vm.runInNewContext(html.slice(from, to) + '\nthis.__getToken = getCpToken;', ctx);
  return { get: () => ctx.__getToken(), calls, advance: ms => { now += ms; } };
}

for (const mode of ['remote', 'two-way']) {
  test(mode + ': reuse token for consecutive phrases, then refresh at 8 minutes', async () => {
    const h = createHarness(mode, [
      { json: { token: 'first', region: 'eastus' } },
      { json: { token: 'second', region: 'eastus' } }
    ]);
    assert.equal((await h.get()).token, 'first');
    assert.equal((await h.get()).token, 'first');
    h.advance(8 * 60 * 1000 - 1);
    assert.equal((await h.get()).token, 'first');
    assert.equal(h.calls.length, 1);
    h.advance(1);
    assert.equal((await h.get()).token, 'second');
    assert.equal(h.calls.length, 2);
    assert.ok(h.calls.every(c => c.url.endsWith('/api/token')));
  });

  test(mode + ': retry failed first request and cache successful recovery', async () => {
    const h = createHarness(mode, [{ status: 503 }, { json: { token: 'recovered', region: 'canadacentral' } }]);
    const result = await h.get();
    assert.equal(result.token, 'recovered');
    assert.equal(result.region, 'canadacentral');
    assert.equal(result.isKey, false);
    assert.equal((await h.get()).token, 'recovered');
    assert.equal(h.calls.length, 2);
  });

  test(mode + ': two unsuccessful requests report service unavailable', async () => {
    const h = createHarness(mode, [{ status: 503 }, { status: 503 }]);
    await assert.rejects(h.get(), /Translation service unavailable/);
    assert.equal(h.calls.length, 2);
  });
}

test('conference token path is compatible with Remote Call implementation', () => {
  const meet = fs.readFileSync(path.join(__dirname, '..', 'cp-meet.js'), 'utf8');
  assert.match(remote, /window\.CPToken\s*=\s*\{\s*get:\s*getAzureToken\s*\}/);
  assert.match(meet, /async function azureCreds\(\)\s*\{[\s\S]*?return window\.CPToken\.get\(\)/);
  assert.doesNotMatch(meet, /window\.fetch\s*=\s*enveloppe/);
});

test('script load order maintains audio protections', () => {
  const r = html.indexOf('<script src="cp-remote.js"></script>');
  const m = html.indexOf('<script src="cp-meet.js"></script>');
  const evt = html.indexOf('CPRemote.on(');
  assert.ok(r >= 0 && m > r && evt > m);
});
