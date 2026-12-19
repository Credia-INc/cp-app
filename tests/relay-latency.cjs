// Mesure locale uniquement. Démarrer cp-server sur le port 18800 au préalable.
// Deux clients WebSocket, sans capture, fournisseur ou appel distant.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const url = 'ws://127.0.0.1:18800/ws';

async function receive(socket, type) {
  const signal = AbortSignal.timeout(3000);
  for (;;) {
    const [data] = await once(socket, 'message', { signal });
    const event = JSON.parse(data);
    if (event.type === type) return event;
  }
}
async function run() {
  const count = Number(process.argv[2] || 100);
  assert(Number.isInteger(count) && count >= 1 && count <= 100000);
  const a = new WebSocket(url);
  const b = new WebSocket(url);
  try {
    await Promise.all([once(a, 'open'), once(b, 'open')]);
    a.send(JSON.stringify({ type: 'create', name: 'A', lang: 'ht' }));
    const { room } = await receive(a, 'joined');
    b.send(JSON.stringify({ type: 'join', name: 'B', room, lang: 'fr' }));
    assert.equal((await receive(b, 'joined')).participants.length, 2);
    const samples = [];
    for (let i = 0; i < count; i++) {
      const [sender, receiver, srcLang, to] = i % 2 ? [a,b,'ht','fr'] : [b,a,'fr','ht'];
      const message = { type: 'utterance', srcLang, original: String(i), translations: { [to]: String(i) } };
      const start = performance.now();
      sender.send(JSON.stringify(message));
      const actual = await receive(receiver, 'utterance');
      samples.push(performance.now() - start);
      assert.equal(actual.srcLang, srcLang);
      assert.equal(actual.original, message.original);
      assert.deepEqual(actual.translations, message.translations);
    }
    samples.sort((x,y) => x-y);
    const percentile = p => samples[Math.ceil(count * p) - 1];
    console.log('Relais local, envoi → réception (ms)', {
      n: samples.length, p50: percentile(.50), p95: percentile(.95), p99: percentile(.99)
    });
  } finally { a.terminate(); b.terminate(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
