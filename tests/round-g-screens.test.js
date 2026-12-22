'use strict';
// Round G screens. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));
const answer = (rows) => ({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(rows) });

test('an older client list arriving after a newer one is ignored (M13)', async () => {
  const w = loadApp(); resetStorage(w);
  const held = [];
  stub(w, { toast: () => {}, renderReportCards: () => {}, renderReminderBanner: () => {}, refreshReferrerDatalist: () => {}, _dashRefresh: () => {}, renderSidebarRecent: () => {},
    fetch: () => new Promise((r) => held.push(r)) });
  w.loadClients(); w.loadClients();
  held[1](answer([{ id: 2, first_name: 'Zznew' }])); await tick(); await tick();
  held[0](answer([{ id: 1, first_name: 'Zzold' }])); await tick(); await tick();
  assert.deepStrictEqual(w.eval('clients.map(function(c){return c.f_firstName;})'), ['Zznew']);
});

test('a client list arriving after sign-out is dropped (M13)', async () => {
  const w = loadApp(); resetStorage(w);
  let release;
  stub(w, { toast: () => {}, fetch: () => new Promise((r) => { release = r; }) });
  w.loadClients();
  w.clearCRMStorage();
  release(answer([{ id: 1, first_name: 'Zzlate' }])); await tick(); await tick();
  assert.strictEqual(w.eval('clients.length'), 0);
});

test('a report filter and the carrier count treat extra spaces the same way (L22)', () => {
  const w = loadApp(); resetStorage(w);
  assert.strictEqual(w._rlo('  Zz   Blue  Cross '), w._carrierKey('Zz Blue Cross'));
  assert.strictEqual(w._planMatches({ carrier: 'Zz  Blue Cross' }, { carrier: 'zz blue cross' }), true);
});
