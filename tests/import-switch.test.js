'use strict';
// The client import's on/off switch (the server enforces it; the screen shows it).
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, confirmOk } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const ok = (body) => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(body) });
function app(settings, onPost) {
  const w = loadApp(); resetStorage(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('importSwitchState', '<p id="importSwitchState"></p>');
  add('importSwitchBtn', '<button id="importSwitchBtn"></button>');
  add('importLockedNote', '<div id="importLockedNote" style="display:none"></div>');
  add('importDropZone', '<div id="importDropZone"></div>');
  const posts = [], toasts = [];
  w.eval('_apiToken="t";_importEnabled=null;_importSwitchStored=null;');
  stub(w, { toast: (m) => toasts.push(m), logActivity: () => {},
    fetch: (url, o) => { if (o && o.method === 'POST') { posts.push(JSON.parse(o.body)); return onPost ? onPost() : ok({}); } return ok(settings); } });
  return { w, posts, toasts };
}

test('switched off: the import page says so and offers no file picker', async () => {
  const { w } = app({ import_enabled: false });
  await w._readImportSwitch(); await tick();
  assert.strictEqual(w.document.getElementById('importLockedNote').style.display, 'block');
  assert.strictEqual(w.document.getElementById('importDropZone').style.display, 'none');
  assert.match(w.document.getElementById('importSwitchBtn').textContent, /Switch import on/);
});

test('never switched: the import is on, and switching it off says it replaces nothing', async () => {
  const { w, posts } = app({});
  await w._readImportSwitch(); await tick();
  assert.strictEqual(w.document.getElementById('importDropZone').style.display, '');
  w.toggleImportSwitch(); await tick(); await tick();
  assert.deepStrictEqual(posts, [{ scope: 'health', import_enabled: false, _expected: { import_enabled: null } }]);
  assert.strictEqual(w.eval('_importEnabled'), false);
});

test('switching it back on asks first, and names what it replaces', async () => {
  const { w, posts } = app({ import_enabled: false });
  await w._readImportSwitch(); await tick();
  w.toggleImportSwitch();
  assert.strictEqual(posts.length, 0, 'nothing sent before the confirm');
  confirmOk(w); await tick(); await tick();
  assert.deepStrictEqual(posts, [{ scope: 'health', import_enabled: true, _expected: { import_enabled: false } }]);
});

test('a non-agent is told only an agent can switch it', async () => {
  const { w, toasts } = app({}, () => Promise.resolve({ ok: false, status: 403, headers: { get: () => null }, json: () => Promise.resolve({ error: 'x' }) }));
  await w._readImportSwitch(); await tick();
  w.toggleImportSwitch(); await tick(); await tick(); await tick();
  assert.ok(toasts.some((t) => /Only an agent/.test(t)), JSON.stringify(toasts));
  assert.notStrictEqual(w.eval('_importEnabled'), false);
});
