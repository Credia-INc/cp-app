const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('function toggleMic(){');
const end = html.indexOf('\nfunction ', start + 20);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);
function setup() {
  let resolve;
  const permission = new Promise(r => { resolve = r; });
  const c = {remoteMode:false,isListening:false,isListeningB:false,
    twoWayAutoRunning:false,twoWaySessionId:0,activeSpeaker:'A',
    window:{},getRCAudioCtx(){},starts:0,activated:0};
  c.startListening = c.startListeningB = async () => {
    c.starts++;
    const id = c.twoWaySessionId;
    await permission;
    if(c.twoWayAutoRunning && id === c.twoWaySessionId) c.activated++;
  };
  c.stopListening = () => { c.isListening=false; };
  c.stopListeningB = () => { c.isListeningB=false; };
  vm.createContext(c);
  vm.runInContext(source,c);
  return {c,resolve};
}
test('second tap cancels pending microphone session instead of starting another', async () => {
  const {c,resolve}=setup();
  c.toggleMic();
  assert.equal(c.starts,1);
  c.toggleMic();
  assert.equal(c.twoWayAutoRunning,false);
  assert.equal(c.starts,1);
  resolve();
  await Promise.resolve();
  assert.equal(c.activated,0);
});
test('stop cancels an active session even between recognition turns', () => {
  const {c}=setup();
  c.twoWayAutoRunning=true;
  c.twoWaySessionId=7;
  c.toggleMic();
  assert.equal(c.twoWaySessionId,8);
  assert.equal(c.twoWayAutoRunning,false);
  assert.equal(c.starts,0);
});
