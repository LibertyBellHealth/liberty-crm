'use strict';
// Round K: the last findings of the 2026-12-22 review. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n) => { for (let i = 0; i < (n || 5); i++) await tick(); };
const resp = (status, body) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
const el = (w, id) => w.document.getElementById(id);
function put(w, id, html) { w.document.querySelectorAll('[id="' + id + '"]').forEach((e) => e.remove()); w.document.body.insertAdjacentHTML('beforeend', html); }

test('#11 #18 moving an uninsured member: Covers shows what is saved, the note says why, and the SSN hint does not linger', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  put(w, 'healthPlanRec', '<div id="healthPlanRec"></div>');
  put(w, 'viewForm', '<div id="viewForm"><div class="form-card"></div></div>');
  stub(w, { toast: () => {}, showView: () => {}, startNewApp: () => {
    w.clearForm(); el(w, 'membersContainer').innerHTML = '';
    w._attachRecords({ health: null, others: [], past: [], members: [] }); w._renderPlanLine(el(w, 'healthPlanRec')); } });
  el(w, 'membersContainer').innerHTML = '';
  w.eval("editingId=7;_rowVersion='AA';_fullRecordFailed=false;_fullRecordLoading=false;_recordsStale=false;");
  const row = w.addMemberRow({ firstName: 'Zzkid', lastName: 'Zztest', insured: 'No' });
  row.dataset.memberId = '31';
  w.eval('_formDirty=false;');
  w.moveMemberToOwn(row); confirmOk(w);
  assert.strictEqual(w._insuredCovers().applicant, false);
  assert.match(w.document.querySelector('#healthPlanRec [data-covers-toggle]').textContent, /not recorded yet/);
  assert.match(el(w, 'moveFromNote').textContent, /Insured was "No"/);
  assert.match(el(w, 'f_ssn').placeholder, /Copied from the household/);
  w.clearForm();
  assert.strictEqual(el(w, 'f_ssn').placeholder, 'XXX-XX-XXXX');
});

test('#12 removing a contact-log entry keeps the note being typed; adding one clears it', async () => {
  const w = loadApp(); resetStorage(w);
  stub(w, { toast: () => {}, fetch: (u) => resp(200, /remove/.test(u) ? {} : { contact_id: 3 }) });
  w.eval("editingId=7;_recordViewRow={id:7,contacts:[{contact_id:1,kind:'Call',note:'Zz old',contacted_at:'2026-12-01'}]};");
  put(w, 'rv-contact-log', '<div id="rv-contact-log">' + w._rvContactLog(w.eval('_recordViewRow')) + '</div>');
  const note = () => w.document.querySelector('#rv-contact-log [name="note"]');
  note().value = 'Zz half typed';
  w.removeContactLog(1); confirmOk(w); await ticks();
  assert.strictEqual(note().value, 'Zz half typed');
  assert.doesNotMatch(el(w, 'rv-contact-log').textContent, /Zz old/);
  assert.match(el(w, 'rv-contact-log').textContent, /Nothing logged yet/);
  w.addContactLog(w.document.querySelector('#rv-contact-log form')); await ticks();
  assert.strictEqual(note().value, '');
  assert.match(el(w, 'rv-contact-log').textContent, /Zz half typed/);
  assert.doesNotMatch(el(w, 'rv-contact-log').textContent, /Nothing logged yet/);
});

test('#13 a slow ZIP answer never replaces what was typed meanwhile; untouched boxes still fill in', async () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  let answer;
  stub(w, { stillOnRef: () => true, bundledCounties: () => ['Zzone', 'Zztwo'],
    fetch: () => new Promise((r) => { answer = () => r({ json: () => Promise.resolve({ places: [{ 'place name': 'Zzcity', 'state abbreviation': 'MI' }] }) }); }) });
  put(w, 'f_resCounty', '<select id="f_resCounty"><option value=""></option><option>Zztwo</option></select>');
  const zip = el(w, 'f_resZip'); zip.value = '48201'; el(w, 'f_resCity').value = ''; el(w, 'f_resSt').value = '';
  w.lookupZip(zip, 'res', 1);
  el(w, 'f_resCity').value = 'Zztyped'; el(w, 'f_resCounty').value = 'Zztwo';
  answer(); await ticks();
  assert.strictEqual(el(w, 'f_resCity').value, 'Zztyped');
  assert.strictEqual(el(w, 'f_resCounty').value, 'Zztwo');
  assert.strictEqual(el(w, 'f_resSt').value, 'MI');
  w.lookupZip(zip, 'res', 1); answer(); await ticks();
  assert.strictEqual(el(w, 'f_resCity').value, 'Zzcity');
});

test('#14 restoring a possible duplicate asks, then sends the yes', async () => {
  const w = loadApp(); resetStorage(w);
  const sent = [];
  stub(w, { toast: () => {}, loadClients: () => {}, loadDeletedClients: () => {},
    fetch: (u, o) => { sent.push(JSON.parse(o.body)); return sent.length === 1 ? resp(409, { error: 'Not restored: same', duplicate_of: 9 }) : resp(200, {}); } });
  w.restoreDeletedClient(7, 'AA'); await ticks();
  assert.strictEqual(sent.length, 1);
  confirmOk(w); await ticks();
  assert.strictEqual(sent[0].allow_duplicate, undefined);
  assert.strictEqual(sent[1].allow_duplicate, true);
  assert.strictEqual(sent[1].expected_version, 'AA');
});

test('#19 a typed client name links when it is exactly one client; otherwise nothing is saved', () => {
  const w = loadApp(); resetStorage(w);
  for (const id of ['todoTaskInput', 'todoDueInput', 'todoPriorityInput', 'todoClientInput', 'todoClientId', 'todoAssignInput']) put(w, id, '<input id="' + id + '">');
  put(w, 'todoAddSection', '<div id="todoAddSection"></div>');
  const saved = [], toasts = [];
  stub(w, { toast: (m) => toasts.push(m), renderTodos: () => {}, saveTaskAPI: (t) => { saved.push(t); return Promise.resolve(); } });
  w.eval("_todos=[];clients=[{_id:1,f_firstName:'Zzann',f_lastName:'Zzone'},{_id:2,f_firstName:'Zzbob',f_lastName:'Zztwin'},{_id:3,f_firstName:'Zzbob',f_lastName:'Zztwin'}];");
  const go = (name) => { el(w, 'todoTaskInput').value = 'Zz call'; el(w, 'todoClientInput').value = name; el(w, 'todoClientId').value = ''; w.saveTodo(); };
  go(' zzann  ZZONE '); assert.strictEqual(String(saved[0].clientId), '1');
  go('Zzbob Zztwin'); go('Zznobody'); assert.strictEqual(saved.length, 1);
  assert.match(toasts[0], /More than one/); assert.match(toasts[1], /No client has that name/);
  go(''); assert.strictEqual(saved[1].clientId, '');
});

test('#20 a report shows every matching plan\'s premium, in the same order as the carriers', () => {
  const w = loadApp(); resetStorage(w);
  const r = { client: {}, byPlan: true, milestones: [], matching: [{ line: 'Dental', carrier: 'Zz Co', premium: 30, plan_name: 'Zz D' }, { line: 'Vision', carrier: 'Zz Co', premium: 12 }] };
  assert.strictEqual(w.reportCell('premium', r), w.moneyShow(30) + '; ' + w.moneyShow(12));
  assert.strictEqual(w.reportCell('carrier', r), 'Zz Co; Zz Co');
  assert.strictEqual(w.reportCell('planName', r), 'Zz D; \u2014');
  assert.strictEqual(w.reportCell('subsidy', r), '');
});

test('#21 dental waived on the application shows on the overview and the printout, unless a Dental line exists', () => {
  const w = loadApp(); resetStorage(w);
  put(w, 'viewRecord', '<div id="viewRecord"></div>');
  stub(w, { loadClientDocs: () => {}, loadClientAudit: () => {}, renderClientTodos: () => {} });
  const row = (plans) => ({ id: 7, first_name: 'Zzann', last_name: 'Zztest', waive_dental: true, plans, members: [], past_plans: [] });
  w.renderRecordView(row([]));
  assert.match(el(w, 'viewRecord').textContent, /Dental\s*Waived/);
  assert.match(w.buildPrintHtml(row([])), /Waived/);
  const dental = [{ plan_id: 1, line: 'Dental', carrier: 'Zz Co' }];
  w.renderRecordView(row(dental));
  assert.doesNotMatch(el(w, 'viewRecord').textContent, /Waived/);
  assert.doesNotMatch(w.buildPrintHtml(row(dental)), /Waived/);
});

test('#22 a PDF attached or removed moves the open client page\'s version, only for that client and version', () => {
  const w = loadApp(); resetStorage(w);
  w.eval("clients=[];_rowVersion=null;_recordViewRow={id:7,row_version_hex:'AA'};");
  w._carryClientVersion(8, { from: 'AA', to: 'BB' });
  w._carryClientVersion(7, { from: 'CC', to: 'BB' });
  assert.strictEqual(w.eval('_recordViewRow.row_version_hex'), 'AA');
  w._carryClientVersion(7, { from: 'aa', to: 'BB' });
  assert.strictEqual(w.eval('_recordViewRow.row_version_hex'), 'BB');
});

test('#23 the Clients page export says it is everyone, and how many, before making a file', () => {
  const w = loadApp(); resetStorage(w);
  let made = 0;
  stub(w, { exportExcel: () => { made++; }, toast: () => {} });
  w.eval('clients=[{_id:1},{_id:2}];');
  w.askExportAll();
  assert.match(el(w, 'confirmMessage').textContent, /all 2 clients.*not applied/);
  assert.strictEqual(made, 0);
  confirmOk(w);
  assert.strictEqual(made, 1);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /onclick="askExportAll\(\);closeKebab\(\);">Export all clients/);
  assert.doesNotMatch(html, /onclick="exportExcel\(\)/);
});
