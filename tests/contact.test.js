'use strict';
// Phase 3 slice 4: address & contact. ZIP+4, preferred language, and the second address's purpose kept
// as its own field where the server has one (the old tag still goes along for an older server). Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

function setup(w) {
  resetStorage(w); formDom(w);
  w.eval('_contactFieldsSupported=false;');
  const lang = w.document.getElementById('f_language');
  let box = lang.closest('.field');
  if (!box) { box = w.document.createElement('div'); box.className = 'field'; lang.parentNode.insertBefore(box, lang); box.appendChild(lang); }
  box.style.display = '';
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm"><div class="form-card"></div></div>');
  add('viewRecord', '<div id="viewRecord"></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
  if (!w.document.getElementById('f_addressType')) {
    w.document.getElementById('__formDom').insertAdjacentHTML('beforeend', '<select id="f_addressType"><option value="Mailing">Mailing</option><option value="Billing">Billing</option><option value="Both">Both</option></select>');
  }
  stub(w, { restoreCounty: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {}, toast: () => {} });
  return box;
}
const base = { id: 7, first_name: 'Zzann', last_name: 'Zztest', bill_city: 'Zzton', bill_zip: '48201', members_json: '[]', ancil_plans_json: '[]' };
const load = (w, row) => w.setFormData(Object.assign(w.dbRowToClient(row), { members: [], doctors: [], meds: [], ancilPlans: [] }));
const body = (w) => w.clientToDbRow(w.getFormData());

test('ZIP+4 is shown as 12345-6789 while typing', () => {
  const w = loadApp(); setup(w);
  const z = w.document.getElementById('f_resZip');
  for (const [typed, shown] of [['48201', '48201'], ['482011234', '48201-1234'], ['48201-12345678', '48201-1234'], ['zz48', '48']]) {
    z.value = typed; w.formatZip(z);
    assert.strictEqual(z.value, shown, typed);
  }
  assert.strictEqual(w._zip5('48201-1234'), '48201', 'the city lookup still uses the first five');
});

test('a server with the purpose field: it decides the address type, and it is saved as a field', () => {
  const w = loadApp(); const box = setup(w);
  load(w, Object.assign({}, base, { bill_address: 'PO Box 9', second_address_purpose: 'Both', preferred_language: 'Spanish' }));
  assert.strictEqual(w.document.getElementById('f_addressType').value, 'Both');
  assert.strictEqual(box.style.display, '', 'language box shown');
  assert.strictEqual(w.document.getElementById('f_language').value, 'Spanish');
  const b = body(w);
  assert.strictEqual(b.second_address_purpose, 'Both');
  assert.strictEqual(b.preferred_language, 'Spanish');
  assert.strictEqual(b.bill_address, '[BOTH] PO Box 9', 'the tag still goes along; the server takes it off');
  w.document.getElementById('f_diffMailing').checked = false;
  assert.strictEqual(body(w).second_address_purpose, '', 'no second address, no purpose');
});

test('the field wins over a stale tag; a blank field falls back to the tag', () => {
  const w = loadApp(); setup(w);
  load(w, Object.assign({}, base, { bill_address: '[BILL] PO Box 9', second_address_purpose: 'Mailing', preferred_language: null }));
  assert.strictEqual(w.document.getElementById('f_addressType').value, 'Mailing');
  assert.strictEqual(body(w).bill_address, 'PO Box 9');
  load(w, Object.assign({}, base, { bill_address: '[BILL] PO Box 9', second_address_purpose: null, preferred_language: null }));
  assert.strictEqual(w.document.getElementById('f_addressType').value, 'Billing');
  assert.strictEqual(body(w).second_address_purpose, 'Billing');
});

test('an older server: no language box, and the tag still carries the purpose', () => {
  const w = loadApp(); const box = setup(w);
  load(w, Object.assign({}, base, { bill_address: '[BILL] PO Box 9' }));
  assert.strictEqual(box.style.display, 'none');
  assert.strictEqual(body(w).bill_address, '[BILL] PO Box 9');
  w.clearForm();
  assert.strictEqual(box.style.display, 'none', 'a new client too');
});

test('the read view names the address by its purpose and shows the language only where it is saved', async () => {
  for (const [row, label, lang] of [
    [{ bill_address: 'PO Box 9', second_address_purpose: 'Both', preferred_language: 'Arabic' }, 'Billing & mailing address', true],
    [{ bill_address: '[BILL] PO Box 9' }, 'Billing address', false],
  ]) {
    const w = loadApp(); setup(w);
    const full = Object.assign({ masked: true, records_v2: false, row_version_hex: 'AA', plans: [], members: [], past_plans: [] }, base, row);
    stub(w, { showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, fetch: () => resp(200, full) });
    w.eval('clients=[{_id:7,f_firstName:"Zzann"}];_readViewSupported=null;');
    w.editClient(7); await tick(); await tick();
    const t = w.document.getElementById('rv-contact').textContent;
    assert.ok(t.includes(label) && t.includes('PO Box 9') && !t.includes('['), label);
    assert.strictEqual(t.includes('Preferred language'), lang);
    if (lang) assert.ok(t.includes('Arabic'));
  }
});
