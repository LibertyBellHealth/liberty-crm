'use strict';
// The server now refuses a second copy of a patient (same first name, last name, DOB) unless told
// the operator chose to keep it. These pin the two places that choice is made.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, confirmOk, stub: stubBase, formDom } = require('./harness');
// These tests stand in for a server without the whole-file check (the live one before Round D):
// it refuses the empty check, and the import goes ahead as before.
// Every server now has the whole-file check (dry_run=1); these tests are about what happens after it passes.
const stub = (w, o) => {
  if (o && o.fetch) {
    const f = o.fetch;
    o.fetch = (url, opts) => (/dry_run=1/.test(String(url))
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ dry_run: true, ok: true, row_errors: [], duplicates: [] }) })
      : f(url, opts));
  }
  if (o && o._importBatch) {
    const ib = o._importBatch;
    o._importBatch = (rows, mapping, dup, dry) => (dry ? Promise.resolve({ dry_run: true, ok: true, row_errors: [], duplicates: [] }) : ib(rows, mapping, dup, dry));
  }
  return stubBase(w, o);
};

const settle = () => new Promise((r) => setTimeout(r, 0));
const res = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });

function newClientForm(responses) {
  const w = loadApp();
  resetStorage(w);
  formDom(w);
  w.eval('editingId=null;_fullRecordFailed=false;_fullRecordLoading=false;_recordsStale=false;');
  w.document.getElementById('f_firstName').value = 'Jane';
  w.document.getElementById('f_lastName').value = 'Doe';
  const posts = [], toasts = [], opened = [];
  stub(w, {
    showView: () => {}, loadClients: () => {}, aiTrack: () => {}, addAuditEntry: () => {},
    toast: (m) => toasts.push(String(m)),
    editClient: (id) => opened.push(id),
    fetch: (url, opt) => {
      if (/\/health-clients$/.test(String(url)) && opt && opt.method === 'POST') {
        posts.push(JSON.parse(opt.body));
        return responses.shift()();
      }
      throw new Error('unexpected fetch ' + url);
    },
  });
  return { w, posts, toasts, opened };
}

test('a duplicate on save asks the operator instead of failing, and "Save anyway" says so', async () => {
  const { w, posts } = newClientForm([
    () => res(409, { error: 'A patient with the same first name, last name and date of birth is already in the CRM.', duplicate_of: 5 }),
    () => res(201, { id: 12 }),
  ]);
  w.saveClient();
  await settle(); await settle();
  assert.strictEqual(w.document.getElementById('confirmModal').style.display, 'flex', 'the choice must be offered');
  assert.strictEqual(posts[0].allow_duplicate, undefined, 'the first save must not pre-approve a duplicate');
  assert.strictEqual(w.document.getElementById('f_firstName').value, 'Jane', 'the form is left intact');
  confirmOk(w);
  await settle(); await settle();
  assert.strictEqual(posts.length, 2);
  assert.strictEqual(posts[1].allow_duplicate, true);
});

test('"Open existing record" goes to the patient the server named', async () => {
  const { w, opened } = newClientForm([() => res(409, { error: 'dup', duplicate_of: 5 })]);
  w.saveClient();
  await settle(); await settle();
  w.document.getElementById('confirmExtraBtn').dispatchEvent(new w.Event('click'));
  assert.deepStrictEqual(opened, [5]);
});

test('an ordinary edit conflict (409 without duplicate_of) is still a conflict, not a duplicate prompt', async () => {
  const { w, toasts } = newClientForm([() => res(409, { error: 'This client was changed by someone else.' })]);
  w.document.getElementById('confirmModal').style.display = 'none';
  w.saveClient();
  await settle(); await settle();
  assert.notStrictEqual(w.document.getElementById('confirmModal').style.display, 'flex');
  assert.ok(toasts.some((t) => /changed by someone else/.test(t)));
});

function importer(reply) {
  const w = loadApp();
  resetStorage(w);
  if (!w.document.getElementById('importStatus')) {
    w.document.body.insertAdjacentHTML('beforeend', '<span id="importStatus"></span>');
  }
  const urls = [];
  stub(w, {
    loadClients: () => {}, toast: () => {}, logActivity: () => {},
    _importRowToData: (r) => r, clientToDbRow: (d) => d,
    fetch: (url, opt) => { urls.push(String(url)); return reply(JSON.parse(opt.body)); },
  });
  return { w, urls };
}
const rows = (n) => Array.from({ length: n }, (_, i) => { const r = { first_name: 'P' + i }; Object.defineProperty(r, '_line', { value: i + 2 }); return r; });

test('"Import all anyway" tells the server; a normal import does not', async () => {
  const { w, urls } = importer((b) => res(201, { inserted: b.length }));
  w._doImportClients(rows(2), {}, true);
  await settle(); await settle();
  w._doImportClients(rows(2), {});
  await settle(); await settle();
  assert.match(urls[0], /\/health-clients\/bulk\?allow_duplicates=1$/);
  assert.match(urls[1], /\/health-clients\/bulk$/);
});

test('a batch the server refuses as duplicates names the file lines, and a retry keeps the choice', async () => {
  let calls = 0;
  const { w, urls } = importer(() => (calls++ === 0
    ? res(409, { error: '1 patient is already in the CRM.', inserted: 0, duplicates: [{ index: 2, duplicate_of: 5 }] })
    : res(201, { inserted: 3 })));
  w._doImportClients(rows(3), {}, true);
  await settle(); await settle(); await settle();
  assert.match(w.document.getElementById('importStatus').textContent, /Duplicates: line 4/);
  w.retryFailedImportRows();
  await settle(); await settle();
  assert.match(urls[1], /allow_duplicates=1/, 'the retry must not silently drop "Import anyway"');
});
