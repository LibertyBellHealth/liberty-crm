'use strict';
// Round O: Medicare details for each household member, and where each consent is kept. Made-up data.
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
const change = (w, el) => el.dispatchEvent(new w.Event('change', { bubbles: true }));
const f = (row, n) => row.querySelector('[data-field="' + n + '"]');
const tickBox = (row) => row.querySelector('[data-medicare-toggle]');
const WITH = clone(V2);
Object.assign(WITH.members[1], { has_medicare: true, medicare_num: MBI, medicare_a_eff: '2020-02-01', medicare_b_eff: '2020-03-01' });
const sent = (w) => w._collectRecords().members;

test('a member with Medicare opens with the details showing; one without has only the tick box', async () => {
  const w = loadApp(); setup(w, WITH); await open(w);
  const [kid, spouse] = rows(w);
  assert.strictEqual(tickBox(kid).checked, false);
  assert.strictEqual(kid.querySelector('.member-medicare-fields').hidden, true);
  assert.strictEqual(tickBox(spouse).checked, true);
  assert.strictEqual(spouse.querySelector('.member-medicare-fields').hidden, false);
  assert.deepStrictEqual(['medicareNum', 'medicareA', 'medicareB'].map((n) => f(spouse, n).value), [MBI, '2020-02-01', '2020-03-01']);
});

test('ticking Medicare on someone new points to their own client; details already here still save', async () => {
  const w = loadApp(); setup(w, WITH); await open(w);
  const [kid, spouse] = rows(w);
  tickBox(kid).checked = true; change(w, tickBox(kid));
  assert.strictEqual(kid.querySelector('.member-medicare-fields').hidden, false);
  assert.strictEqual(f(kid, 'medicareNum'), null, 'no second place to type the number');
  assert.ok(kid.querySelector('.member-medicare [data-own-medicare]'));
  f(spouse, 'medicareA').value = '2026-01-01';
  const pick = (m) => [m.member_id, m.has_medicare, m.medicare_num, m.medicare_a_eff, m.medicare_b_eff];
  assert.deepStrictEqual(clone(sent(w).map(pick)), [[31, true, '', '', ''], [32, true, MBI, '2026-01-01', '2020-03-01']]);
});

test('unticking with details on file asks first; yes clears them, no keeps them', async () => {
  const w = loadApp(); setup(w, WITH); await open(w);
  const spouse = rows(w)[1];
  let ask = null; stub(w, { showConfirm: (msg, ok, o) => { ask = { msg, ok, o }; } });
  tickBox(spouse).checked = false; change(w, tickBox(spouse));
  assert.match(ask.msg, /Zzspouse Zztest/);
  ask.o.onCancel();
  assert.strictEqual(tickBox(spouse).checked, true);
  assert.strictEqual(f(spouse, 'medicareNum').value, MBI);
  tickBox(spouse).checked = false; change(w, tickBox(spouse)); ask.ok();
  const m = sent(w)[1];
  assert.deepStrictEqual([m.has_medicare, m.medicare_num, m.medicare_a_eff, m.medicare_b_eff], [false, '', '', '']);
  assert.strictEqual(spouse.querySelector('.member-medicare-fields').hidden, true);
});

test('a number the server could not read is not erased by a save that leaves it blank', async () => {
  const bad = clone(WITH); Object.assign(bad.members[1], { medicare_num: null, medicare_unreadable: true });
  const w = loadApp(); setup(w, bad); await open(w);
  const spouse = rows(w)[1];
  assert.match(f(spouse, 'medicareNum').placeholder, /could not be read/);
  assert.ok(!('medicare_num' in sent(w)[1]));
  f(spouse, 'medicareNum').value = MBI;
  assert.strictEqual(sent(w)[1].medicare_num, MBI);
});

test('moving someone out fills in their Medicare on the new application', async () => {
  const w = loadApp(); setup(w, WITH); await open(w);
  const row = rows(w)[1];
  click(w, menu(w, row).querySelector('[data-member-move]'));
  confirmOk(w); await tick();
  const v = (id) => w.document.getElementById(id);
  assert.deepStrictEqual([v('f_hasMedicare').checked, v('f_medicareNum').value, v('f_medicareA').value, v('f_medicareB').value], [true, MBI, '2020-02-01', '2020-03-01']);
});

const CONSENTS = [{ consent_id: 5, member_id: 32, member_name: 'Zzspouse Zztest', kind: 'Medicare', consent_date: '2026-12-01', stored_in: 'HealthSherpa Medicare', note: 'Zz <b>text</b>' }];
const READ = Object.assign(clone(WITH), { masked: true, consents: CONSENTS });
function read(record, answer) {
  const w = loadApp(); setup(w, V2);
  const posts = [], toasts = [];
  stub(w, { toast: (m) => toasts.push(String(m)), fetch: (url, o) => { posts.push({ url: String(url), body: o && o.body ? JSON.parse(o.body) : null }); return (answer || (() => resp(201, { consent_id: 6 })))(); } });
  w.eval('editingId=7;clients=[{_id:7,f_firstName:"Zzann",f_consentCount:1},{_id:8,f_firstName:"Zzbob",f_consentCount:0}];');
  w.__row = clone(record);
  w.eval('_recordViewRow=__row;renderRecordView(__row);');
  const box = w.document.getElementById('rv-consents'), form = box && box.querySelector('[data-consent-add]');
  return { w, posts, toasts, box, form, items: () => Array.from(w.document.querySelectorAll('#rv-consents li')).map((l) => l.textContent),
    count: (id) => w.eval('clients.filter(function(c){return c._id===' + id + ';})[0].f_consentCount'),
    set: (n, v) => { form.querySelector('[name="' + n + '"]').value = v; },
    submit: async () => { form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); await tick(); await tick(); await tick(); } };
}

test('the client page shows each member\'s Medicare and each consent, with typed text as text', () => {
  const r = read(READ), text = r.w.document.getElementById('viewRecord').textContent;
  assert.match(text, /Medicare: Zzspouse Zztest/);
  assert.ok(text.includes(MBI) && !text.includes('Medicare: Zzkid'));
  assert.match(r.items()[0], /Medicare Scope of Appointment · signed 12\/01\/2026 · Zzspouse Zztest · kept in HealthSherpa Medicare/);
  assert.match(r.items()[0], /Zz <b>text<\/b>/);
  assert.ok(!r.box.querySelector('.cl-note b'));
  assert.match(r.w.buildPrintHtml(r.w.__row), /Household Medicare/);
});

test('recording a consent sends who, type, date and place, and updates the page and the dashboard count', async () => {
  const r = read(READ);
  await r.submit();
  assert.strictEqual(r.posts.length, 0, 'no date, nothing sent');
  const kind = r.form.querySelector('[name="kind"]'), place = r.form.querySelector('[name="stored_in"]');
  kind.value = 'Medicare'; change(r.w, kind); assert.strictEqual(place.value, 'HealthSherpa Medicare');
  kind.value = 'Marketplace'; change(r.w, kind); assert.strictEqual(place.value, 'HealthSherpa');
  r.set('consent_date', '2026-12-05');
  await r.submit();
  assert.match(r.posts[0].url, /\/health-clients\/7\/consents$/);
  assert.deepStrictEqual(r.posts[0].body, { kind: 'Marketplace', consent_date: '2026-12-05', stored_in: 'HealthSherpa', note: null, member_id: null });
  assert.match(r.items()[0], /Marketplace consent · signed 12\/05\/2026 · Zzann Zztest/);
  assert.strictEqual(r.items().length, 2);
  assert.strictEqual(r.count(7), 2);
});

test('"Other" needs a note; a refusal keeps the list and the count', async () => {
  const r = read(READ, () => resp(409, { error: 'That person is no longer in the household.' }));
  r.set('consent_date', '2026-12-05'); r.set('stored_in', 'Other');
  await r.submit();
  assert.strictEqual(r.posts.length, 0);
  r.set('note', 'Zz drawer'); r.set('member_id', '32');
  await r.submit();
  assert.strictEqual(r.posts[0].body.member_id, 32);
  assert.ok(r.toasts.some((t) => /Not added: That person is no longer/.test(t)));
  assert.strictEqual(r.items().length, 1);
  assert.strictEqual(r.count(7), 1);
  assert.strictEqual(r.form.querySelector('[name="note"]').disabled, false);
});

test('an answer that arrives after leaving the client changes only that client\'s count', async () => {
  let send; const r = read(READ, () => new Promise((ok) => { send = ok; }));
  r.set('consent_date', '2026-12-05');
  await r.submit();
  r.w.eval('editingId=8;_recordViewRow=null;');
  r.w.document.getElementById('rv-consents').innerHTML = 'Zz other page';
  send(await resp(201, { consent_id: 6 })); await tick(); await tick(); await tick();
  assert.strictEqual(r.w.document.getElementById('rv-consents').textContent, 'Zz other page');
  assert.deepStrictEqual([r.count(7), r.count(8)], [2, 0]);
});

test('removing asks first, then updates the page and the count', async () => {
  const r = read(READ, () => resp(200, { removed: 5 }));
  click(r.w, r.w.document.querySelector('[data-consent-remove="5"]'));
  assert.strictEqual(r.posts.length, 0);
  confirmOk(r.w); await tick(); await tick(); await tick();
  assert.match(r.posts[0].url, /\/consents\/5\/remove$/);
  assert.match(r.box.textContent, /No consent on file/);
  assert.strictEqual(r.count(7), 0);
});

test('an older server shows no consent section and no dashboard box', () => {
  const old = clone(READ); delete old.consents;
  const r = read(old);
  assert.strictEqual(r.box, null);
  const keys = () => r.w.dashboardGroups('2026-12-22').map((g) => g.key);
  assert.ok(keys().includes('consent'));
  r.w.eval('clients.forEach(function(c){delete c.f_consentCount;});');
  assert.ok(!keys().includes('consent'));
});

test('the dashboard lists current clients with no consent at all', () => {
  const w = loadApp(); setup(w, V2);
  w.__rows = [{ id: 1, status: 'Active', consent_count: 0 }, { id: 2, status: 'Active', consent_count: 1 }, { id: 3, status: 'Lost', consent_count: 0 }, { id: 4, status: 'Pending', consent_count: 0 }];
  w.eval('clients=__rows.map(dbRowToClient);_todos=[];');
  const g = w.dashboardGroups('2026-12-22').find((x) => x.key === 'consent');
  assert.deepStrictEqual(Array.from(g.items, (i) => i.clientId), [1, 4]);
});

test('member history names a Medicare change without a number', () => {
  const w = loadApp();
  const html = w._rvMemberHistory([{ first_name: 'Zzspouse', history: [{ changed_at: '2026-12-02T00:00:00Z', previous: { medicare_num_changed: true, medicare_a_eff: '2020-02-01', has_medicare: 'No' } }] }]);
  assert.match(html, /Medicare number changed; Medicare Part A was 02\/01\/2020; Medicare was No/);
});

test('someone on Medicare needs a Scope of Appointment, whatever else is on file; so does a spouse without their own client', () => {
  const w = loadApp(); setup(w, V2);
  const med = { line: 'Health', plan_name: 'Zz', coverage_type: 'Medicare' };
  w.__rows = [{ id: 1, status: 'Active', consent_count: 1, soa_count: 0, plans: [med] }, { id: 2, status: 'Active', consent_count: 1, soa_count: 1, plans: [med] },
    { id: 3, status: 'Active', consent_count: 1, soa_count: 0, has_medicare: 1 }, { id: 4, status: 'Active', consent_count: 1, soa_count: 0 },
    { id: 5, status: 'Active', consent_count: 1, soa_count: 0, soa_members: '[{"member_id":9,"first_name":"Zzsam","last_name":"Zztest"}]' }];
  w.eval('clients=__rows.map(dbRowToClient);_todos=[];');
  const items = () => Array.from((w.dashboardGroups('2026-12-22').find((x) => x.key === 'consent') || { items: [] }).items);
  assert.deepStrictEqual(items().map((i) => i.clientId), [1, 3, 5]);
  assert.match(items()[2].detail, /^Zzsam Zztest: on Medicare, no Scope/);
  w._consentCount(1, 1, { kind: 'Medicare' }); w._consentCount(3, 1, { kind: 'Marketplace' }); w._consentCount(5, 1, { kind: 'Medicare', member_id: '9' });
  assert.deepStrictEqual(items().map((i) => i.clientId), [3]);
});

test('the client page says who has no Scope of Appointment, and starts on that kind', () => {
  const w = loadApp(); setup(w, V2);
  const at = (x) => { const el = w.document.createElement('div'); el.innerHTML = w._rvConsents(Object.assign(clone(V2), { members: [], consents: [] }, x)); return el; };
  assert.match(at({ has_medicare: 1 }).textContent, /no signed Scope of Appointment on file: Zzann Zztest\./);
  assert.strictEqual(at({ has_medicare: 1 }).querySelector('[name="kind"]').value, 'Medicare');
  assert.strictEqual(at({}).querySelector('.rv-warn'), null);
  assert.strictEqual(at({ has_medicare: 1, consents: [{ consent_id: 1, kind: 'Medicare', consent_date: '2026-12-01', stored_in: 'Other', member_id: null }] }).querySelector('.rv-warn'), null);
  const spouse = { member_id: 32, first_name: 'Zzspouse', last_name: 'Zztest', has_medicare: true };
  assert.match(at({ members: [spouse] }).textContent, /on file: Zzspouse Zztest\./);
  assert.strictEqual(at({ members: [spouse], own_clients: [{ client_id: 90, member_id: 32 }] }).querySelector('.rv-warn'), null, 'it belongs on their own client');
});
