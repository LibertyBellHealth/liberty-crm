'use strict';
// Status and referral name in their own server columns: the page reads them from the columns when the
// server sends them (else from the old markers) and sends both fields on save. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, stub } = require('./harness');

test('the columns are read when the server sends them', () => {
  const w = loadApp();
  const c = w.dbRowToClient({ id: 1, notes: 'Zz call back', status: 'Lost', lead_source: 'Referral', referred_by: 'Zz Friend' });
  assert.strictEqual(w.clientStatus(c), 'Lost');
  assert.strictEqual(w.clientNotesText(c), 'Zz call back');
  assert.strictEqual(c.f_leadSource, 'Referral: Zz Friend');
  const both = w.dbRowToClient({ id: 2, notes: '[STATUS:Pending]\nZz', status: 'Active' });
  assert.strictEqual(w.clientStatus(both), 'Active', 'the column wins');
  assert.strictEqual(w.clientNotesText(both), 'Zz');
  const other = w.dbRowToClient({ id: 3, lead_source: 'Datalot', referred_by: 'Zz Stale' });
  assert.strictEqual(other.f_leadSource, 'Datalot', 'only a referral gets a name');
});

test('an older server still works from the markers', () => {
  const w = loadApp();
  const c = w.dbRowToClient({ id: 1, notes: '[STATUS:Pending]\nZz', lead_source: 'Referral: Zz Pal' });
  assert.strictEqual(w.clientStatus(c), 'Pending');
  assert.strictEqual(c.f_leadSource, 'Referral: Zz Pal');
  const none = w.dbRowToClient({ id: 2, notes: 'Zz', status: null });
  assert.strictEqual(w.clientStatus(none), 'Active');
  assert.strictEqual(w.clientNotesText(none), 'Zz');
});

test('a save sends status and referral name as fields', () => {
  const w = loadApp();
  const row = w.clientToDbRow({ f_firstName: 'Zz', f_notes: '[STATUS:Terminated]\nZz', f_leadSource: 'Referral: Zz Friend' });
  assert.strictEqual(row.status, 'Terminated');
  assert.strictEqual(row.referred_by, 'Zz Friend');
  const plain = w.clientToDbRow({ f_firstName: 'Zz', f_notes: 'Zz', f_leadSource: 'Next Gen' });
  assert.strictEqual(plain.status, 'Active');
  assert.strictEqual(plain.referred_by, '');
});

test('four statuses, in the same words everywhere; the old names read as Terminated', () => {
  const w = loadApp();
  const { JSDOM } = require('jsdom');
  const d = new JSDOM(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8')).window.document;
  const names = Array.from(w.CLIENT_STATUSES, (s) => s[0]);
  assert.deepStrictEqual(names, ['Pending', 'Active', 'Terminated', 'Lost']);
  assert.deepStrictEqual(Array.from(d.querySelectorAll('#filterStatus option')).slice(1).map((o) => o.textContent), names);
  assert.deepStrictEqual(Array.from(d.querySelectorAll('#f_status option'), (o) => [o.value, o.textContent.toLowerCase()]),
    Array.from(w.CLIENT_STATUSES, (s) => [s[0], (s[0] + ': ' + s[1]).toLowerCase()]));
  for (const old of ['Cancelled', 'canceled', 'Inactive', 'Deceased']) assert.strictEqual(w.clientStatus(w.dbRowToClient({ id: 1, status: old })), 'Terminated', old);
  assert.ok(!d.getElementById('deleteBtn') && !d.getElementById('deleteBtn2'), 'Delete is not on the form');
});

test('the status is changed from the client page: one field, with the version on screen', async () => {
  const w = loadApp(); const d = w.document; const tick = () => new Promise((r) => setTimeout(r, 0));
  if (!d.getElementById('viewRecord')) d.body.insertAdjacentHTML('beforeend', '<div id="viewRecord"></div>');
  const view = d.getElementById('viewRecord'), sent = [], opened = [], asked = [];
  stub(w, { fetch: (u, o) => { sent.push(JSON.parse(o.body)); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }); },
    loadClients: () => {}, openRecordView: (id) => opened.push(id), loadClientDocs: () => {}, loadClientAudit: () => {}, toast: () => {}, showConfirm: (m, ok, o) => asked.push([m, o]) });
  w.__r = { id: 1, first_name: 'Zzann', status: 'Active', row_version_hex: '00000000000000AB', plans: [], members: [], medications: [], doctors: [] };
  w.renderRecordView(w.__r); view.style.display = ''; w.eval('editingId=1;_recordViewRow=window.__r;_rowVersion="old";_serverRecords=true;clients=[]');
  const pill = view.querySelector('button.rv-status'), menu = d.getElementById('rvStatusMenu');
  w.toggleKebab({ stopPropagation() {} }, 'rvStatusMenu'); assert.ok(menu.classList.contains('open')); assert.strictEqual(pill.getAttribute('aria-expanded'), 'true');
  assert.match(menu.textContent, /TerminatedCancelled with me.*LostCancelled, but not with me/);
  menu.querySelector('[data-set-status="Active"]').click(); await tick();
  assert.strictEqual(sent.length, 0, 'the one it already has does nothing'); assert.ok(!menu.classList.contains('open'));
  menu.querySelector('[data-set-status="Lost"]').click(); await tick(); await tick(); await tick();
  assert.deepStrictEqual(sent, [{ id: 1, expected_version: '00000000000000AB', status: 'Lost' }]);
  assert.deepStrictEqual(opened, [1]);
  assert.match(view.querySelector('#rvMoreMenu button').getAttribute('onclick'), /deleteClient\(\)/); w.deleteClient();
  assert.match(asked[0][0], /change their status instead\. Delete is for duplicates and mistakes/);
  assert.strictEqual(asked[0][1].extraText, 'Change status');
  asked[0][1].onExtra(); await tick(); await tick();
  assert.ok(menu.classList.contains('open'), 'Change status opens the choices');
});
