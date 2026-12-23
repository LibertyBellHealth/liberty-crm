'use strict';
// Phase 3 slice 3: the household row's "⋯" menu (Move to own application, Remove), the move flow, the
// household links on the read view, CHIP, Yes/No marital and live ages. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const clone = (o) => JSON.parse(JSON.stringify(o));

function shell(w) {
  formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm" style="display:block"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
  w.document.getElementById('viewRecord').style.display = 'none';
}
function setup(w, record) {
  resetStorage(w); shell(w);
  const calls = { toasts: [], posts: [], opened: [] };
  stub(w, {
    showView: (v) => { w.document.getElementById('viewRecord').style.display = v === 'record' ? 'block' : 'none'; },
    aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {},
    loadCarriersToSelect: () => {}, loadClients: () => {}, toast: (m) => calls.toasts.push(String(m)),
    restoreCounty: () => {}, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {},
    fetch: (url, opts) => {
      if (opts && opts.method === 'POST') { calls.posts.push(JSON.parse(opts.body)); return resp(201, { id: 99 }); }
      return resp(200, clone(record));
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Zzann",f_lastName:"Zztest"}];editingId=null;_readViewSupported=null;_formDirty=false;_saveInFlight=false;');
  w.history.replaceState(null, '', '#');
  return calls;
}
async function open(w) { w._openClient(7); await tick(); await tick(); await tick(); }
const click = (w, el) => el.dispatchEvent(new w.Event('click', { bubbles: true }));
const rows = (w) => Array.from(w.document.querySelectorAll('#membersContainer .member-row-data'));
const menu = (w, row) => { click(w, row.querySelector('[data-row-menu]')); return row.querySelector('.row-menu-pop'); };

const V2 = {
  id: 7, first_name: 'Zzann', last_name: 'Zztest', row_version_hex: '00000000000000AA', records_v2: true, ssn: '900-11-2222',
  phone: '(555) 010-0001', email: 'zz@example.com', agent: 'Zz Agent', lead_source: 'Datalot', res_address: '1 Zz St', res_city: 'Zzton', res_state: 'MI', res_zip: '48201',
  members_json: '[]', ancil_plans_json: '[]',
  members: [
    { member_id: 31, first_name: 'Zzkid', last_name: 'Zztest', relation: 'Child', married: 'No', gender: 'F', tobacco: 'No', dob: '2000-06-07', ssn: '900-44-4444', insured: 'CHIP' },
    { member_id: 32, first_name: 'Zzspouse', last_name: 'Zztest', relation: 'Spouse', dob: '1981-01-02', ssn: '' },
  ],
  plans: [], past_plans: [],
};

test('each household row has one "⋯" menu: Move to own application and Remove', async () => {
  const w = loadApp();
  setup(w, V2);
  await open(w);
  const r = rows(w)[1];
  assert.strictEqual(r.querySelectorAll('button:not(.secret-show)').length, 6, 'the menu button, its four items (own Medicare client, Move, Replace, Remove), and the same choice by the Medicare tick');
  const pop = menu(w, r);
  assert.strictEqual(pop.hidden, false);
  const mv = pop.querySelector('[data-member-move]');
  assert.strictEqual(mv.hidden, false);
  assert.strictEqual(mv.disabled, false);
  click(w, pop.querySelector('[data-member-remove]'));
  assert.match(w.document.getElementById('confirmMessage').textContent, /Remove this household member/);
  confirmOk(w);
  assert.deepStrictEqual(rows(w).map((x) => x.querySelector('[data-field="firstName"]').value), ['Zzkid']);
});

test('Move fills a new application from the person and the household; Save names who is moving', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  const msg = w.document.getElementById('confirmMessage').textContent;
  assert.match(msg, /Zzkid Zztest leaves this household and their SSN is copied over/);
  assert.match(msg, /Plans are not moved/);
  confirmOk(w);
  const f = (id) => w.document.getElementById(id).value;
  assert.strictEqual(w.eval('editingId'), null, 'a new client');
  assert.deepStrictEqual([f('f_firstName'), f('f_lastName'), f('f_dob'), f('f_marital'), f('f_gender'), f('f_insured')],
    ['Zzkid', 'Zztest', '2000-06-07', 'No', 'F', 'CHIP']);
  assert.deepStrictEqual([f('f_phone'), f('f_agent'), f('f_resAddress'), f('f_resZip'), f('f_leadSource')],
    ['(555) 010-0001', 'Zz Agent', '1 Zz St', '48201', 'Datalot']);
  assert.strictEqual(f('f_ssn'), '', 'the SSN is not put in the page');
  assert.strictEqual(rows(w).length, 0, 'the household is not copied');
  assert.match(w.document.getElementById('moveFromNote').textContent, /household of Zzann Zztest/);
  w.saveClient(); await tick(); await tick(); await tick();
  const b = calls.posts[0];
  assert.strictEqual(b.id, undefined);
  assert.deepStrictEqual(b.from_member, { client_id: 7, member_id: 31, expected_version: '00000000000000AA' });
  assert.ok(!JSON.stringify(b).includes('900-44-4444'));
  assert.deepStrictEqual([b.plans, b.members], [[], []], 'sent as records; plans are not moved');
  assert.ok(calls.toasts.some((t) => /Zzkid Zztest now has their own application and has left the household of Zzann Zztest/.test(t)));
  assert.strictEqual(w.eval('_moveFrom'), null);
});

test('Move waits for unsaved changes, needs a saved household record, and is gone once the form is left', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  w.markFormDirty();
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  assert.ok(calls.toasts.some((t) => /Save your changes first/.test(t)));
  assert.notStrictEqual(w.document.getElementById('confirmModal').style.display, 'flex');
  w.clearFormDirty();
  w.addMemberRow({ firstName: 'Zznew' });
  const pop = menu(w, rows(w)[2]);
  assert.strictEqual(pop.querySelector('[data-member-move]').disabled, true, 'not saved yet');
  w.moveMemberToOwn(rows(w)[2]);
  assert.ok(calls.toasts.some((t) => /Save this client first/.test(t)));
  w.clearFormDirty();
  rows(w)[2].remove();
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  confirmOk(w);
  assert.ok(w.eval('_moveFrom'));
  w.startNewApp('health');
  assert.strictEqual(w.eval('_moveFrom'), null, 'a different new application is not a move');
  assert.strictEqual(w.document.getElementById('moveFromNote'), null);
});

test('an older server: the menu has Remove only', async () => {
  const w = loadApp();
  setup(w, { id: 7, first_name: 'Zzann', row_version_hex: 'AB', members_json: JSON.stringify([{ firstName: 'Zzkid' }]) });
  await open(w);
  assert.strictEqual(menu(w, rows(w)[0]).querySelector('[data-member-move]').hidden, true);
});

test('the read view links each side of a move, escaped, and opens the other client', async () => {
  const w = loadApp();
  const masked = Object.assign(clone(V2), { masked: true, ssn: '•••-••-2222',
    came_from: { client_id: 5, name: 'Zzmom <img src=x onerror=alert(1)>', moved_at: '2026-12-19T10:00:00Z' },
    moved_members: [{ member_id: 30, name: 'Zzolder', moved_at: '2026-12-01T10:00:00Z', to_client_id: 12 }] });
  setup(w, masked);
  const opened = [];
  w.editClient(7); await tick(); await tick();
  const hh = w.document.getElementById('rv-household');
  assert.match(hh.querySelector('.rv-came-from').textContent, /Came from the household of Zzmom/);
  assert.ok(!hh.querySelector('img'), 'escaped');
  assert.match(hh.querySelector('.rv-hh-history').textContent, /Zzolder moved to their own application/);
  stub(w, { editClient: (id) => opened.push(String(id)) });
  click(w, hh.querySelector('.rv-hh-history [data-open-client]'));
  click(w, hh.querySelector('.rv-came-from [data-open-client]'));
  assert.deepStrictEqual(opened, ['12', '5']);
});

test('age follows the date of birth; CHIP is an Insured choice; Married is Yes or No', async () => {
  const w = loadApp();
  setup(w, V2);
  w.setFormData({ f_dob: '1975-04-05', f_age: '40', members: [], doctors: [], meds: [], ancilPlans: [] });
  assert.strictEqual(w.document.getElementById('f_age').value, String(w.ageFromDob('1975-04-05')));
  w.setFormData({ f_dob: '', f_age: '40', members: [], doctors: [], meds: [], ancilPlans: [] });
  assert.strictEqual(w.document.getElementById('f_age').value, '40', 'no DOB: the stored age stays');
  const opts = (sel) => Array.from(sel.options).map((o) => o.value);
  assert.deepStrictEqual(opts(w.document.getElementById('f_marital')), ['', 'Yes', 'No']);
  assert.ok(opts(w.document.getElementById('f_insured')).includes('CHIP'));
  w.addMemberRow({});
  assert.ok(opts(rows(w)[rows(w).length - 1].querySelector('[data-field="insured"]')).includes('CHIP'));
});

test('typing while the new application saves: the next save never becomes a second move', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  confirmOk(w);
  w.saveClient();
  w.eval('_formEditSeq++');
  await tick(); await tick(); await tick();
  assert.ok(calls.posts[0].from_member);
  assert.strictEqual(w.eval('editingId'), 99);
  assert.strictEqual(w.document.getElementById('moveFromNote'), null);
  // Saved as records: the form doesn't hold the new IDs, so it asks for a reopen rather than a second move.
  w.saveClient(); await tick(); await tick(); await tick();
  assert.strictEqual(calls.posts.length, 1, 'never a second move');
  assert.ok(calls.toasts.some((t) => /Reopen this client/.test(t)));
});

test('after saving a new client, its read view opens even before the list has reloaded', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  const gets = [];
  stub(w, { fetch: (url, opts) => {
    if (opts && opts.method === 'POST') { calls.posts.push(JSON.parse(opts.body)); return resp(201, { id: 99 }); }
    gets.push(String(url));
    return resp(200, Object.assign(clone(V2), { id: 99, masked: true, first_name: 'Zzkid' }));
  } });
  await open(w);
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  confirmOk(w);
  assert.strictEqual(w.location.hash, '', 'the address no longer names the household');
  w.eval('_readViewSupported=true;');
  w.saveClient(); await tick(); await tick(); await tick(); await tick();
  assert.strictEqual(w.eval('editingId'), 99, 'not left on a filled-in new form a second Save would duplicate');
  assert.match(gets[gets.length - 1], /\/health-clients\/99\?masked=1$/);
  assert.strictEqual(w.document.getElementById('viewRecord').style.display, 'block');
});

test('a billing address is saved as [BILL], and one saved as [BILLING] reads as billing again', async () => {
  const w = loadApp();
  setup(w, V2);
  const host = w.document.getElementById('__formDom');
  if (!w.document.getElementById('f_addressType')) host.insertAdjacentHTML('beforeend', '<select id="f_addressType"><option value="Mailing">Mailing</option><option value="Billing">Billing</option><option value="Both">Both</option></select>');
  w.setFormData({ f_billAddress: '[BILLING] PO Box 9', f_billCity: 'Zzton', members: [], doctors: [], meds: [], ancilPlans: [] });
  assert.strictEqual(w.document.getElementById('f_addressType').value, 'Billing');
  assert.strictEqual(w.document.getElementById('f_billAddress').value, 'PO Box 9');
  assert.strictEqual(w.getFormData().f_billAddress, '[BILL] PO Box 9');
  w.document.getElementById('f_addressType').value = 'Both';
  assert.strictEqual(w.getFormData().f_billAddress, '[BOTH] PO Box 9');
  const masked = Object.assign(clone(V2), { masked: true, bill_address: '[BILLING] PO Box 9', bill_city: 'Zzton' });
  stub(w, { fetch: () => resp(200, masked) });
  w.editClient(7); await tick(); await tick();
  const txt = w.document.getElementById('rv-contact').textContent;
  assert.ok(txt.includes('Billing address') && txt.includes('PO Box 9') && !txt.includes('[BILLING]'));
});

test('a moved person retyped as someone else needs "Yes, same person" before saving (Round D)', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  click(w, menu(w, rows(w)[0]).querySelector('[data-member-move]'));
  confirmOk(w);
  w.document.getElementById('f_firstName').value = 'Zzkiddo';
  const sent = [];
  stub(w, { fetch: (url, o) => {
    if (!o || !o.body) return resp(200, clone(V2));   // the read view reloading after the save
    const b = JSON.parse(o.body); sent.push(b);
    return sent.length === 1
      ? resp(409, { error: 'Not saved: the first name on this application no longer match Zzkid Zztest, the household member being moved. Is it still the same person?', identity_mismatch: true })
      : resp(201, { id: 99, last_name_changed: { was: 'Zztest' } });
  } });
  w.saveClient(); await tick(); await tick(); await tick();
  assert.match(w.document.getElementById('confirmMessage').textContent, /no longer match Zzkid Zztest[\s\S]*start a separate new client instead/);
  assert.strictEqual(sent[0].from_member.identity_confirmed, undefined);
  confirmOk(w); await tick(); await tick(); await tick();
  assert.strictEqual(sent.length, 2);
  // The yes names the exact values it was given for (Round J #4).
  assert.strictEqual(sent[1].from_member.identity_confirmed.first_name, 'Zzkiddo');
  assert.ok(calls.toasts.some((t) => /now has their own application/.test(t)), calls.toasts.join(' | '));
  assert.ok(calls.toasts.some((t) => /Note: the last name was Zztest in the household/.test(t)), 'a new last name is pointed out (Round G, M10)');
});

test('a household member SSN that is not 9 digits stops the save, named by member (Round D)', async () => {
  const w = loadApp();
  const calls = setup(w, V2);
  await open(w);
  const ssn = rows(w)[1].querySelector('[data-field="ssn"]');
  ssn.value = '900-55-555';
  w.saveClient(); await tick(); await tick(); await tick();
  assert.strictEqual(calls.posts.length, 0);
  assert.ok(calls.toasts.some((t) => /Not saved: Household member 2 \(Zzspouse\) SSN must be 9 digits/.test(t)), calls.toasts.join(' | '));
  assert.ok(!calls.toasts.join(' ').includes('900-55-555'));
});
