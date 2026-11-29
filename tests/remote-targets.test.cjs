'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'cp-remote.js'), 'utf8');

function harness() {
  const from = source.indexOf('const AZURE_TARGETS =');
  const to = source.indexOf('// ── WebSocket connection', from);
  assert.ok(from > 0 && to > from, 'target helper source must exist');
  const state = { peers: [], myLang: 'en', targetCodes: [], speakingRequested: false, restartTimer: null };
  const tasks = [];
  let stops=0,starts=0;
  const ctx = {
    state, Set, clearTimeout() {},
    setTimeout(fn) { tasks.push(fn); return tasks.length; },
    stopSpeaking() { stops++; state.targetCodes=[]; },
    startSpeaking() { starts++; return Promise.resolve(); }
  };
  vm.runInNewContext(source.slice(from, to) +
    '\nthis.targetCodes = remoteTargetCodes; this.changed = remoteTargetsChanged; this.restart = restartRemoteSpeaking;',ctx);
  return { ctx,state,tasks,get stops(){return stops;},get starts(){return starts;} };
}

test('roster with unsupported Haitian Creole does not trigger a phantom restart', () => {
  const h=harness();
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'ht'}];
  assert.equal(h.ctx.changed(),false);
  h.state.speakingRequested=true;
  h.ctx.restart();
  assert.equal(h.tasks.length,0);
});

test('roster order and duplicate languages do not cause restart', () => {
  const h=harness();
  h.state.peers=[{lang:'fr'},{lang:'es'},{lang:'fr'}];
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'es'},{lang:'fr'}];
  assert.equal(h.ctx.changed(),false);
});

test('new supported language restarts once; only six Azure targets are requested', () => {
  const h=harness();
  h.state.targetCodes=Array.from(h.ctx.targetCodes());
  h.state.peers=[{lang:'ja'},{lang:'fr'},{lang:'de'},{lang:'ar'},{lang:'ko'},{lang:'it'},{lang:'ru'},{lang:'ht'}];
  assert.equal(Array.from(h.ctx.targetCodes()).length,6);
  assert.equal(h.ctx.changed(),true);
  h.state.speakingRequested=true;
  h.ctx.restart();
  assert.equal(h.tasks.length,1);
  h.tasks[0]();
  assert.equal(h.stops,1);
  assert.equal(h.starts,1);
});

test('stale results and recognizer stop callbacks cannot affect new sessions', () => {
  assert.match(source,/if\(rec !== state\.recognizer \|\| session !== state\.speechSession\) return/);
  assert.match(source,/const old = state\.recognizer;\s*state\.recognizer = null;/);
  assert.match(source,/stopContinuousRecognitionAsync\(\(\) => old\.close\(\)\)/);
  assert.match(source,/if\(!state\.speakingRequested \|\| session !== state\.speechSession\) return/);
});

test('unavailable Azure token and recognizer startup errors surface visibly', () => {
  assert.match(source,/try \{ creds = await getAzureToken\(\); \}/);
  assert.match(source,/state\.speakingRequested = false;\s*state\.onEvent\('error'/);
  assert.match(source,/rec\.canceled = \(_sender, event\) =>/);
  assert.match(source,/rec\.startContinuousRecognitionAsync\(\s*\(\) => \{\},\s*error =>/);
  assert.match(source,/state\.onEvent\('error', \{ error: String\(error \|\| 'Speech recognition could not start'\) \}\)/);
});
