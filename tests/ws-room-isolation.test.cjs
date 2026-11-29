'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const code = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

function start() {
  let wss;
  const app = () => {};
  app.use = () => {};
  app.get = () => {};
  const server = { listen(port, cb) { cb(); } };
  const MockWebSocket = { OPEN: 1 };
  class MockWSS extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      wss = this;
    }
  }
  const ctx = {
    require(name) {
      if (name === 'express') return () => app;
      if (name === 'ws') return { WebSocketServer: MockWSS, WebSocket: MockWebSocket };
      if (name === 'http') return { createServer: () => server };
      if (name === 'https') return {};
      if (name === 'crypto') return require('node:crypto');
      throw new Error('Unexpected module ' + name);
    },
    process: { env: { CP_APP_KEY: 'test-only', AZURE_REGION: 'westus2' } },
    console: { log() {}, warn() {}, error() {} },
    setInterval() {},
    Date, Map, Set,
  };
  vm.runInNewContext(code, ctx, { filename: 'server.js' });
  function socket() {
    const ws = new EventEmitter();
    ws.readyState = 1;
    ws.messages = [];
    ws.send = value => ws.messages.push(JSON.parse(value));
    ws.say = message => ws.emit('message', JSON.stringify(message));
    wss.emit('connection', ws);
    return ws;
  }
  return { socket, wss };
}
const last = (ws, type) => [...ws.messages].reverse().find(m => m.type === type);
const create = (ws, name) => {
  ws.say({ type: 'create', name, lang: 'fr' });
  return last(ws, 'joined').room;
};

test('WebSocket enforces max payload without changing existing protocol', () => {
  const { wss } = start();
  assert.equal(wss.options.path, '/ws');
  assert.equal(wss.options.maxPayload, 1024 * 1024);
});

test('socket switching rooms leaves the previous roster and relay', () => {
  const { socket } = start();
  const hostA = socket(), guest = socket(), hostB = socket();
  const a = create(hostA, 'A');
  guest.say({ type: 'join', room: a, name: 'Guest', lang: 'en' });
  const b = create(hostB, 'B');
  const before = guest.messages.length;
  guest.say({ type: 'join', room: b, name: 'Guest', lang: 'en' });
  assert.ok(last(hostA, 'roster').participants.every(p => p.name !== 'Guest'));
  hostA.say({ type: 'utterance', original: 'private A', translations: {} });
  assert.equal(guest.messages.filter(m => m.original === 'private A').length, 0);
  hostB.say({ type: 'utterance', original: 'allowed B', translations: {} });
  assert.equal(guest.messages.filter(m => m.original === 'allowed B').length, 1);
  assert.ok(guest.messages.length > before);
});

test('create while in room cleans up previous membership', () => {
  const { socket } = start();
  const host = socket(), guest = socket();
  const old = create(host, 'Host');
  guest.say({ type: 'join', room: old, name: 'Guest', lang: 'en' });
  const fresh = create(guest, 'Guest');
  assert.notEqual(old, fresh);
  assert.ok(last(host, 'roster').participants.every(p => p.name !== 'Guest'));
  host.say({ type: 'partial_utterance', original: 'old room' });
  assert.equal(guest.messages.filter(m => m.original === 'old room').length, 0);
});

test('invalid joins keep existing room membership intact', () => {
  const { socket } = start();
  const host = socket(), guest = socket();
  const room = create(host, 'Host');
  guest.say({ type: 'join', room, name: 'Guest' });
  guest.say({ type: 'join', room: 'ZZZZZZ', name: 'Guest' });
  assert.equal(last(guest, 'error').error, 'Room not found');
  host.say({ type: 'utterance', original: 'still joined' });
  assert.equal(guest.messages.filter(m => m.original === 'still joined').length, 1);
});

test('disconnect cleans roster and room membership', () => {
  const { socket } = start();
  const host = socket(), guest = socket();
  const room = create(host, 'Host');
  guest.say({ type: 'join', room, name: 'Guest' });
  guest.emit('close');
  assert.ok(last(host, 'roster').participants.every(p => p.name !== 'Guest'));
  host.say({ type: 'audio_chunk', data: 'AA==' });
  assert.equal(guest.messages.filter(m => m.type === 'audio_chunk').length, 0);
});

test('malformed or non-object messages are ignored without dropping the room', () => {
  const { socket } = start();
  const host = socket(), guest = socket();
  const room = create(host, 'Host');
  guest.say({ type: 'join', room, name: 'Guest' });
  guest.emit('message', 'null');
  guest.emit('message', '[]');
  guest.emit('message', 'not-json');
  guest.say({ type: 'join', room: { malformed: true }, name: 'Guest' });
  assert.equal(last(guest, 'error').error, 'Room not found');
  host.say({ type: 'utterance', original: 'still secure' });
  assert.equal(guest.messages.filter(m => m.original === 'still secure').length, 1);
});

test('repeated room guesses are limited per socket without affecting valid members', () => {
  const { socket } = start();
  const host = socket(), attacker = socket();
  const room = create(host, 'Host');
  for (let i = 0; i < 8; i++) {
    attacker.say({ type: 'join', room: 'ZZZZ', name: 'Guest' });
    assert.equal(last(attacker, 'error').error, 'Room not found');
  }
  attacker.say({ type: 'join', room, name: 'Guest' });
  assert.equal(last(attacker, 'error').error, 'Too many join attempts');
  assert.equal(last(attacker, 'joined'), undefined);

  const invited = socket();
  invited.say({ type: 'join', room, name: 'Invited' });
  assert.equal(last(invited, 'joined').room, room);
  host.say({ type: 'utterance', original: 'permitted' });
  assert.equal(invited.messages.filter(m => m.original === 'permitted').length, 1);
  assert.equal(attacker.messages.filter(m => m.original === 'permitted').length, 0);
});
