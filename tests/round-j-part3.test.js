'use strict';
// Round J part 3 (independent review 2026-12-22): sign-in account, previews, reports, tasks. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, formDom, stub, confirmOk } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));

function msal(w, accounts, active) {
  const calls = [];
  w.msalInstance = {
    getAllAccounts: () => accounts, getActiveAccount: () => active || null, setActiveAccount: (a) => { active = a; },
    acquireTokenSilent: (o) => { calls.push(o.account.username); return o._late || Promise.resolve({ accessToken: 'tok-' + o.account.username, account: o.account, expiresOn: null }); },
  };
  return calls;
}

test('#9 tokens are asked for the account that signed in, never "the first cached one"; a late token after sign-out is dropped', async () => {
  const w = loadApp();
  const A = { homeAccountId: 'a', username: 'agent-a@example.test' }, B = { homeAccountId: 'b', username: 'agent-b@example.test' };
  const calls = msal(w, [A, B], B);
  w.eval("_signedInId='b'");
  await w.refreshApiToken();
  assert.deepStrictEqual(calls, ['agent-b@example.test']);
  assert.strictEqual(w.eval('_apiToken'), 'tok-agent-b@example.test');
  assert.strictEqual(w.currentUserEmail(), 'agent-b@example.test');
  // A refresh still in flight when the user signs out must not put a token back.
  let finish;
  w.msalInstance.acquireTokenSilent = (o) => new Promise((r) => { finish = () => r({ accessToken: 'late', account: o.account }); });
  const p = w.refreshApiToken();
  w.eval('_apiToken=null'); w.clearCRMStorage();
  finish(); await p;
  assert.strictEqual(w.eval('_apiToken'), null, 'a token arrived after sign-out and was kept');
  // A token for another account is refused.
  w.eval("_signedInId='b'");
  w.msalInstance.acquireTokenSilent = () => Promise.resolve({ accessToken: 'wrong', account: A });
  await w.refreshApiToken();
  assert.notStrictEqual(w.eval('_apiToken'), 'wrong');
});

test('#18 the import preview shows only the last four of an SSN, bank or card number', () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="importPreview"></div>');
  stub(w, { _importMappings: () => ({ f_firstName: 'First', f_ssn: 'SSN', f_account: 'Acct' }),
    _importRowToData: (r) => ({ f_firstName: r.First, f_ssn: r.SSN, f_account: r.Acct }) });
  w.eval("csvData=[{First:'Zzann',SSN:'900-12-3456',Acct:'4321'}];");
  w.renderImportPreview();
  const txt = w.document.getElementById('importPreview').textContent;
  assert.ok(!/900-12-3456|900123456/.test(txt), 'full SSN shown');
  assert.match(txt, /••••3456/);
  assert.ok(!/4321/.test(txt), 'a 4-digit account shown whole');
});

test('#23 a typed $0 premium gives a $0.00 total, not a blank one', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.document.getElementById('f_premium').value = '$0.00';
  w.calcTotalMonthly();
  assert.strictEqual(w.document.getElementById('f_totalMonthly').value, '$0.00');
});

test('#24 bulk delete sends the versions from when Delete was clicked', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<input type="checkbox" class="row-cb" data-id="7" checked><button id="bulkDeleteBtn"></button>');
  const sent = [];
  stub(w, { deleteClientAPI: (id, v) => { sent.push(v); return Promise.resolve(); }, loadClients: () => {}, addAuditEntry: () => {}, logActivity: () => {}, toast: () => {} });
  w.eval("clients=[{_id:7,f_firstName:'Zzann',f_rowVersion:'OLD'}];");
  w.bulkDelete();
  w.eval("clients=[{_id:7,f_firstName:'Zzann',f_rowVersion:'NEW'}];");   // a refresh while the dialog is open
  confirmOk(w); await tick(); await tick();
  assert.deepStrictEqual(sent, ['OLD']);
});

test('#27 a report filtered by carrier shows the matching plan\'s carrier and premium', () => {
  const w = loadApp(); resetStorage(w);
  w.eval("clients=[{_id:7,f_firstName:'Zzann',f_lastName:'Zztest',_plans:[{line:'Health',carrier:'Zz Health Co',premium:300,plan_name:'Zz Gold'},{line:'Dental',carrier:'Zz Dent Co',premium:30,plan_name:'Zz Dent'}]}];");
  stub(w, { reportPlans: (c) => c._plans, _currentHealth: (c) => c._plans[0] });
  const out = w.runReportSpec({ carrier: 'Zz Dent Co', columns: ['name', 'carrier', 'premium'] });
  const rows = out.rows || out;
  const r = rows[0];
  assert.strictEqual(w.reportCell('carrier', r), 'Zz Dent Co');
  assert.strictEqual(w.reportCell('premium', r), '$30');
});

test('#30 deleting a task before its create returns waits, then deletes the real record', async () => {
  const w = loadApp(); resetStorage(w);
  let created; const deletes = [];
  stub(w, { fetch: (url, o) => {
    if (o && o.method === 'DELETE') { deletes.push(url); return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) }); }
    return new Promise((r) => { created = () => r({ ok: true, status: 201, json: () => Promise.resolve({ id: 55, row_version: 'AA' }) }); });
  } });
  const t = { id: 1, task: 'Zz call', done: false };
  w.eval('_todos=[]'); w._todos.push(t);
  w.saveTaskAPI(t);
  const del = w._deleteTask(t);
  await tick();
  assert.strictEqual(deletes.length, 0, 'deleted before the id existed');
  created(); await del;
  assert.strictEqual(deletes.length, 1);
  assert.match(deletes[0], /\/tasks\/55/);
});

test('#31 a partly failed task move keeps only the failed ones for next time', async () => {
  const w = loadApp(); resetStorage(w);
  w.localStorage.setItem('crm_todos', JSON.stringify([{ task: 'Zz one' }, { task: 'Zz two' }]));
  stub(w, { toast: () => {}, saveTaskAPI: (t) => (t.task === 'Zz two' ? Promise.reject(new Error('x')) : Promise.resolve()) });
  await w.migrateLegacyTodos();
  assert.deepStrictEqual(JSON.parse(w.localStorage.getItem('crm_todos')).map((t) => t.task), ['Zz two']);
});

test('#19 unticking Medicare with a number on file asks to remove the number too', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const cb = w.document.getElementById('f_hasMedicare'), num = w.document.getElementById('f_medicareNum');
  num.value = '1EG4-TE5-MK73'; cb.checked = false;
  w.toggleMedicare();
  assert.match(w.document.getElementById('confirmMessage').textContent, /Remove the Medicare number/);
  confirmOk(w);
  assert.strictEqual(num.value, '');
});

test('#28 #35 export: searched again first; no columns that can only ever be empty', () => {
  const w = loadApp();
  const keys = w.REPORT_FIELDS.map((f) => f[0]);
  for (const k of ['routing', 'account', 'cardNumber', 'cardExp']) assert.ok(!keys.includes(k), k + ' is offered but never filled');
  assert.match(w.exportAdvSearchExcel.toString(), /runAdvSearch\(\)/);
});

test('#33 the spreadsheet script shows positions, not file names', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'tools', 'applications_to_spreadsheet.py'), 'utf8');
  assert.ok(!/print\(f'  could not open: \{name\}'\)/.test(src));
  assert.match(src, /could not open: PDF #\{pos\}/);
});

test('#20 a county lookup that finds nothing keeps the saved county', async () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  const sel = w.document.getElementById('f_resCounty');
  sel.innerHTML = '<option value="Zzwayne" selected>Zzwayne</option>';
  w.document.getElementById('f_resZip').value = '48201';
  stub(w, { fetch: () => Promise.reject(new Error('down')), stillOnRef: () => true });
  w.fetchCountiesForPlaces([{ latitude: 1, longitude: 2 }], 'res', '', w.recordRef(), '48201');
  await tick(); await tick(); await tick();
  assert.strictEqual(sel.value, 'Zzwayne');
});

test('#29 the contact-log form is locked while a note saves, so nothing typed meanwhile is lost', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<form id="zzcl"><select name="kind"><option>Call</option></select><select name="direction"><option value=""></option></select><input name="contacted_at" value="2026-12-22"><textarea name="note">Zz first</textarea><button>Add</button></form>');
  let done;
  stub(w, { fetch: () => new Promise((r) => { done = () => r({ ok: true, status: 201, json: () => Promise.resolve({ contact_id: 1 }) }); }), toast: () => {}, _clRefresh: () => {} });
  w.eval("editingId=7;_recordViewRow={contacts:[]};");
  const form = w.document.getElementById('zzcl');
  w.addContactLog(form);
  assert.strictEqual(form.querySelector('textarea').disabled, true);
  done(); await tick(); await tick();
  assert.strictEqual(form.querySelector('textarea').disabled, false);
});
