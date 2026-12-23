'use strict';
// Someone on Medicare gets their own client and stays in the household. Made-up data.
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


const MBI = '1EG4-TE5-MK72';
const H = Object.assign(clone(V2), { masked: true, own_clients: [], household_of: null, medicare_num: MBI, has_medicare: true, medicare_a_eff: '2026-01-01', dob: '1960-01-02',
  doctors_json: JSON.stringify([{ name: 'Dr Zzone' }, { name: 'Dr Zztwo' }]), medications_json: JSON.stringify([{ name: 'Zzmed', mg: '5mg' }]) });
H.ssn = '\u2022\u2022\u2022-\u2022\u2022-2222';
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const val = (w, id) => w.document.getElementById(id).value;
const box = (w) => w.document.getElementById('ownMedicareModal');

test('from the household menu: pick their doctors, the page is filled in, saved as staying', async () => {
  const w = loadApp(); const calls = setup(w, H); await open(w);
  click(w, menu(w, rows(w)[1]).querySelector('[data-own-medicare]')); await settle();
  assert.match(box(w).textContent, /Zzspouse Zztest gets their own client page.*stays in this household/);
  const picks = box(w).querySelectorAll('[data-pick]');
  assert.ok(Array.from(picks).every((p) => !p.checked), 'nothing is assumed to be theirs');
  picks[1].checked = true; picks[2].checked = true;
  click(w, box(w).querySelector('[data-own-start]')); await settle();
  assert.strictEqual(box(w), null);
  assert.deepStrictEqual([val(w, 'f_firstName'), val(w, 'f_dob'), val(w, 'f_phone'), val(w, 'f_ssn')], ['Zzspouse', '1981-01-02', '(555) 010-0001', '']);
  assert.ok(w.document.getElementById('f_hasMedicare').checked);
  const data = w.getFormData();
  assert.deepStrictEqual(clone(data.doctors.map((d) => d.name)), ['Dr Zztwo']);
  assert.deepStrictEqual(clone(data.meds.map((m) => m.name)), ['Zzmed']);
  assert.match(w.document.getElementById('moveFromNote').textContent, /They stay in the household of Zzann Zztest, and the two pages/);
  w.saveClient(); await settle();
  const sent = calls.posts.filter((p) => p.from_member)[0];
  assert.deepStrictEqual(sent.from_member, { client_id: 7, member_id: 32, expected_version: V2.row_version_hex, stays: true });
  assert.ok(!sent.ssn);
  assert.ok(calls.toasts.some((t) => /own Medicare client and is still in the household/.test(t)));
});

test('the main person too, with their Medicare number and dates', async () => {
  const w = loadApp(); const calls = setup(w, H); await open(w);
  w.startOwnMedicare(null); await settle();
  assert.match(box(w).textContent, /as its main person/);
  click(w, box(w).querySelector('[data-own-start]')); await settle();
  assert.deepStrictEqual([val(w, 'f_firstName'), val(w, 'f_medicareNum'), val(w, 'f_medicareA'), val(w, 'f_ssn')], ['Zzann', MBI, '2026-01-01', ''], 'a hidden SSN is never typed in');
  w.saveClient(); await settle();
  assert.strictEqual(calls.posts.filter((p) => p.from_member)[0].from_member.member_id, null);
});

test('unsaved changes stop it; cancelling leaves the household open', async () => {
  const w = loadApp(); const calls = setup(w, H); await open(w);
  w.markFormDirty(); w.startOwnMedicare(32); await settle();
  assert.strictEqual(box(w), null); assert.match(calls.toasts.pop(), /Save your changes first/);
  w.clearFormDirty(); w.startOwnMedicare(32); await settle();
  click(w, box(w).querySelector('[data-own-cancel]'));
  assert.strictEqual(box(w), null); assert.strictEqual(val(w, 'f_firstName'), 'Zzann');
});

test('once they have one: linked in the form with no second Medicare box, and nothing about Medicare is sent', async () => {
  const w = loadApp(); setup(w, Object.assign(clone(H), { own_clients: [{ client_id: 50, member_id: 32 }] })); await open(w);
  const row = rows(w)[1];
  assert.strictEqual(row.querySelector('[data-medicare-toggle]'), null);
  assert.strictEqual(row.querySelector('[data-open-client]').getAttribute('data-open-client'), '50');
  const m = menu(w, row);
  assert.ok(m.querySelector('[data-own-medicare]').hidden && m.querySelector('[data-member-move]').hidden);
  assert.ok(!('has_medicare' in w._collectRecords().members[1]));
});

test('the client page links both ways, offers it to someone near 65, and says who is still on the plan', async () => {
  const w = loadApp(); setup(w, V2);
  const show = (r) => { w.__row = clone(r); w.eval('editingId=7;_recordViewRow=__row;renderRecordView(__row);'); return w.document.getElementById('viewRecord'); };
  let v = show(H);
  assert.deepStrictEqual(Array.from(v.querySelectorAll('[data-own-medicare]')).map((b) => b.dataset.ownMedicare), [''], 'the main person only: the others are young and not on Medicare');
  const plan = { plan_id: 1, line: 'Health', plan_name: 'Zzplan', covers: { applicant: true, member_ids: [32] } };
  v = show(Object.assign(clone(H), { plans: [plan], own_clients: [{ client_id: 50, member_id: null }, { client_id: 51, member_id: 32 }] }));
  assert.deepStrictEqual(Array.from(v.querySelectorAll('.own-client a')).map((a) => a.dataset.openClient), ['50', '51']);
  assert.match(v.querySelector('.rv-own-note').textContent, /Zzann Zztest, Zzspouse Zztest/);
  v = show(Object.assign(clone(H), { household_of: { client_id: 3, name: 'Zz <b>' } }));
  assert.match(v.querySelector('.rv-came-from').textContent, /Also in the household of Zz <b>/);
  assert.strictEqual(v.querySelectorAll('[data-own-medicare]').length, 0);
});

test('sensitive boxes are hidden without being password boxes, and show while you are in them', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!/type=["']password/.test(html), 'Chrome offers to save a password box');
  assert.strictEqual((html.match(/class="masked"/g) || []).length, 6);
  assert.ok(!/type="password"/.test(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8')));
  const w = loadApp(), el = w.document.createElement('input'); el.className = 'masked';
  w.focusReveal(el); assert.ok(!el.classList.contains('masked'));
  w.blurReveal(el); assert.ok(el.classList.contains('masked'));
});
