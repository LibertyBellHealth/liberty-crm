'use strict';
// Round F (M18): an export or a file open still in flight when you sign out is dropped. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));

function held() { let release; const p = new Promise((r) => { release = r; }); return { p, release }; }

test('an export whose log lands after sign-out downloads nothing', async () => {
  const w = loadApp(); resetStorage(w);
  const h = held();
  stub(w, { _postAuditRecord: () => h.p });
  let went = 0;
  const done = w._logThen('export', 'zz export', () => { went++; });
  w.clearCRMStorage();
  h.release(true); await done; await tick();
  assert.strictEqual(went, 0);
  stub(w, { _postAuditRecord: () => Promise.resolve(true) });
  await w._logThen('export', 'zz export', () => { went++; });
  assert.strictEqual(went, 1, 'a new session exports normally');
});

test('a file link that arrives after sign-out is never opened', async () => {
  const w = loadApp(); resetStorage(w);
  const tab = { closed: 0, location: { href: 'about:blank' }, close() { this.closed++; } };
  const h = held();
  stub(w, { open: () => tab, toast: () => {},
    fetch: () => h.p.then(() => ({ ok: true, status: 200, json: () => Promise.resolve({ url: 'https://store.example/zz.pdf?sas' }) })) });
  const done = w.openClientDoc(42, 'd_zz.pdf');
  w.clearCRMStorage();
  h.release(); await done; await tick();
  assert.strictEqual(tab.location.href, 'about:blank');
  assert.strictEqual(tab.closed, 1);
});
