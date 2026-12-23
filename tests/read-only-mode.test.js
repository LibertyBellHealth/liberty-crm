'use strict';
// Read-only mode for the migration freeze: with READ_ONLY on, no save, delete, import, upload, task or
// setting write may reach the API, whatever part of the UI sends it. Reads and the access log still work.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, resetStorage, formDom } = require('./harness');

const w = loadApp();
let calls;
function recordFetch() {
  calls = [];
  w.fetch = function (url, opts) { calls.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); };
}
afterEach(() => { w.READ_ONLY = false; w.fetch = function () { throw new Error('harness: unexpected network call'); }; });

// Every write path app.js has, read from the source so a new one can't slip past this test.
const SRC = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const WRITE_PATHS = Array.from(new Set((SRC.match(/fetch\(API_BASE\+'\/[a-z/-]+/g) || []).map(m => m.slice("fetch(API_BASE+'".length))));

test('the source scan finds the known write endpoints', () => {
  ['/health-clients', '/health-clients/bulk', '/documents', '/health-tasks', '/settings'].forEach(p =>
    assert.ok(WRITE_PATHS.includes(p) || WRITE_PATHS.some(x => x.startsWith(p)), p));
});

test('read-only refuses every non-GET call to the API except the access log', async () => {
  recordFetch(); w.READ_ONLY = true;
  for (const p of WRITE_PATHS) {
    for (const method of ['POST', 'DELETE', 'PATCH', 'PUT']) {
      const allowed = p === '/audit' || p === '/audit/search';
      const r = w.fetch(w.API_BASE + p + (p.endsWith('/') ? '7' : '') + '?x=1', { method });
      if (!allowed) await assert.rejects(r, /read-only/, method + ' ' + p);
      else await r;
    }
  }
  assert.ok(calls.length > 0 && calls.every(c => /\/audit(\/search)?\?x=1$/.test(c.url)), 'only audit calls reached the network: ' + JSON.stringify(calls));
});

test('the real save, delete, import, upload, task and settings paths are all refused', async () => {
  resetStorage(w); formDom(w); recordFetch(); w.READ_ONLY = true;
  const attempts = {
    save: () => w.saveClientAPI({ f_firstName: 'Zztest' }, 7),
    create: () => w.saveClientAPI({ f_firstName: 'Zztest' }, null),
    delete: () => w.deleteClientAPI(7),
    bulkImport: () => w.fetch(w.API_BASE + '/health-clients/bulk', { method: 'POST', body: '[]' }),
    upload: () => w.fetch(w.API_BASE + '/documents', { method: 'POST', body: 'x' }),
    docDelete: () => w.fetch(w.API_BASE + '/documents?scope=health&id=7', { method: 'DELETE' }),
    task: () => w.fetch(w.API_BASE + '/tasks', { method: 'POST', body: '{}' }),
    taskDelete: () => w.fetch(w.API_BASE + '/tasks/3', { method: 'DELETE' }),
    setting: () => w.fetch(w.API_BASE + '/settings', { method: 'POST', body: '{}' }),
  };
  for (const [name, fn] of Object.entries(attempts)) await assert.rejects(fn(), /read-only/, name);
  assert.strictEqual(calls.length, 0);
});

test('reads and the access log still work in read-only mode', async () => {
  recordFetch(); w.READ_ONLY = true;
  await w.fetch(w.API_BASE + '/health-clients');
  await w.fetch(w.API_BASE + '/health-clients/7', { method: 'GET' });
  await w.fetch(w.API_BASE + '/tasks', { method: 'get' });
  await w.fetch(w.API_BASE + '/audit', { method: 'POST', body: '{}' });
  await w.fetch(w.API_BASE + '/audit/search', { method: 'POST', body: '{}' });
  assert.strictEqual(calls.length, 5);
});

test('sign-in and other sites are not affected', async () => {
  recordFetch(); w.READ_ONLY = true;
  await w.fetch('https://login.microsoftonline.com/x/oauth2/v2.0/token', { method: 'POST' });
  assert.strictEqual(calls.length, 1);
});

test('a lookalike URL that merely starts like the API is still guarded', async () => {
  recordFetch(); w.READ_ONLY = true;
  await assert.rejects(w.fetch(new w.URL(w.API_BASE + '/health-clients').href, { method: 'POST' }), /read-only/);
  await assert.rejects(w.fetch({ url: w.API_BASE + '/tasks' }, { method: 'post' }), /read-only/);
});

test('with read-only off, writes go through as before', async () => {
  recordFetch(); w.READ_ONLY = false;
  await w.saveClientAPI({ f_firstName: 'Zztest' }, 7);
  await w.deleteClientAPI(7);
  assert.deepStrictEqual(calls.map(c => c.method), ['POST', 'DELETE']);
});

test('read-only shows a banner', () => {
  w.READ_ONLY = true;
  w._renderReadOnlyBanner();
  const b = w.document.getElementById('readOnlyBanner');
  assert.ok(b && /read-only/i.test(b.textContent));
  b.remove();
});

test('the shipped default is read-only OFF', () => {
  assert.match(SRC, /\nvar READ_ONLY = false;/);
});
