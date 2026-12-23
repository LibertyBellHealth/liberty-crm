'use strict';
// Phase 3 slice 7: the "Needs information" hint (never blocks), Print / Save PDF without SSNs or payment
// details, and the Quick Lead choice for a new client. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n) => { for (let i = 0; i < (n || 4); i++) await tick(); };
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
const clone = (o) => JSON.parse(JSON.stringify(o));

function setup(w, row) {
  resetStorage(w); formDom(w);
  const add = (id, html) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', html); };
  add('formTitle', '<div id="formTitle"></div>');
  add('deleteBtn', '<button id="deleteBtn"></button>');
  add('deleteBtn2', '<button id="deleteBtn2"></button>');
  add('viewForm', '<div id="viewForm"><div class="form-card"><div class="form-actions"></div></div></div>');
  add('viewRecord', '<div id="viewRecord" style="display:none"></div>');
  add('healthPlanRec', '<div id="healthPlanRec"></div>');
  add('pastPlansForm', '<div id="pastPlansForm"></div>');
  add('ancilTypeSelect', '<select id="ancilTypeSelect"><option value=""></option></select>');
  if (!w.document.getElementById('quickLeadModal')) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const m = html.match(/<div id="quickLeadModal"[\s\S]*?<\/textarea><\/div>[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)[0];
    w.document.body.insertAdjacentHTML('beforeend', m);
  }
  const calls = { posts: [], toasts: [], audits: [], printed: 0 };
  stub(w, {
    showView: (v) => { w.document.getElementById('viewRecord').style.display = v === 'record' ? 'block' : 'none'; },
    aiTrack: () => {}, trackRecentRecord: () => {}, loadCarriersToSelect: () => {}, loadClients: () => {},
    addAuditEntry: (n, what, id) => calls.audits.push({ what, id }),
    _postAuditRecord: (b) => { calls.audits.push({ what: b.action, id: b.client_id }); return Promise.resolve(calls.auditOk !== false); },
    toast: (m) => calls.toasts.push(String(m)), restoreCounty: () => {}, wireCopyableFields: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {},
    print: () => { calls.printed++; calls.atPrint = { cls: w.document.body.classList.contains('printing'), html: w.document.getElementById('printArea').innerHTML }; },
    fetch: (url, o) => {
      if (o && o.method === 'POST') { calls.posts.push(JSON.parse(o.body)); return resp(201, { id: 99 }); }
      const r = clone(row); if (/masked=1/.test(String(url))) r.masked = true; return resp(200, r);
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Zzann"}];editingId=null;_readViewSupported=null;_formDirty=false;_saveInFlight=false;');
  return calls;
}
const FULL = {
  id: 7, first_name: 'Zzann', last_name: 'Zztest', dob: '1980-02-03', ssn: '•••-••-2222', phone: '(555) 010-0001', res_address: '1 Zz St', res_zip: '48201',
  agent: 'Zz Agent', lead_source: 'Datalot', account_num: '••••6789', card_number: '••••1111', routing: '••••0015', notes: 'Zz likes mornings',
  row_version_hex: 'AA', records_v2: true, members_json: '[]', ancil_plans_json: '[]',
  members: [{ member_id: 31, first_name: 'Zzkid', last_name: 'Zztest', dob: '2012-08-09', ssn: '•••-••-4444' }],
  plans: [{ plan_id: 3, line: 'Health', plan_name: 'Zz Gold', carrier: 'Zz Health', premium: 185, effective_date: '2027-01-01', plan_year: 2027, covers: { applicant: true, member_ids: [31] }, history: [] },
    { plan_id: 4, line: 'Dental', plan_name: 'Zz Dental', carrier: 'Zz Teeth', premium: 30, history: [] }],
  past_plans: [], contacts: [],
};
async function openRead(w) { w.editClient(7); await ticks(); }
const needs = (w) => { const n = w.document.querySelector('.rv-needs'); return n ? Array.from(n.querySelectorAll('a')).map((a) => a.textContent) : []; };

test('a complete application has no hint; what is missing is listed, each linking to its section', async () => {
  const w = loadApp();
  setup(w, FULL);
  await openRead(w);
  assert.deepStrictEqual(needs(w), []);
  const r = clone(FULL);
  r.dob = null; r.ssn = ''; r.phone = ''; r.res_zip = ''; r.account_num = ''; r.card_number = ''; r.agent = ''; r.lead_source = '';
  r.members[0].dob = null; r.members[0].first_name = 'Zz<img src=x>';
  r.plans[0].effective_date = null; r.plans[0].plan_year = null;
  setup(w, r);
  await openRead(w);
  assert.deepStrictEqual(needs(w), ['Date of birth', 'SSN', 'Date of birth for Zz<img src=x> Zztest', 'Phone or email', 'Residential address',
    'Health plan effective date', 'Plan year', 'Payment method (bank or card)', 'Agent', 'Lead source']);
  assert.ok(!w.document.querySelector('.rv-needs img'), 'escaped');
  assert.strictEqual(w.document.querySelector('.rv-needs a').getAttribute('data-jump'), 'household');
  const cardOnly = clone(FULL); cardOnly.account_num = '';
  setup(w, cardOnly);
  await openRead(w);
  assert.deepStrictEqual(needs(w), [], 'a card alone is a payment method');
  r.plans = r.plans.filter((p) => p.line !== 'Health'); r.email = 'zz@example.com';
  setup(w, r);
  await openRead(w);
  assert.ok(needs(w).includes('Health plan') && !needs(w).includes('Phone or email'));
});

test('a lost or cancelled client needs nothing', async () => {
  const w = loadApp();
  const r = clone(FULL); r.ssn = ''; r.notes = '[Status: Lost] Zz';
  setup(w, r);
  await openRead(w);
  const status = w.document.querySelector('.rv-status').textContent;
  if (status === 'Lost') assert.deepStrictEqual(needs(w), []);
  else assert.fail('the test note did not set the status (got ' + status + ')');
});

test('print shows the application on two pages, without SSNs or bank and card details, and is logged', async () => {
  const w = loadApp();
  const calls = setup(w, Object.assign(clone(FULL), { notes: 'Zz <b>likes</b> mornings' }));
  await openRead(w);
  await w.printRecord();
  assert.strictEqual(calls.printed, 1);
  assert.strictEqual(calls.atPrint.cls, true, 'only the print area shows while printing');
  const h = calls.atPrint.html;
  for (const s of ['Zz Gold', 'Zz Dental', 'Zzkid Zztest', '1 Zz St', 'Zz Agent', 'not printed']) assert.ok(h.includes(s), s);
  for (const s of ['2222', '4444', '6789', '1111', '0015', '•']) assert.ok(!h.includes(s), 'leaves out ' + s);
  assert.ok(h.includes('&lt;b&gt;likes'), 'escaped');
  assert.strictEqual((h.match(/class="pr-page/g) || []).length, 2);
  assert.match(calls.audits[calls.audits.length - 1].what, /Printed/);
  w.dispatchEvent(new w.Event('afterprint'));
  assert.strictEqual(w.document.body.classList.contains('printing'), false);
  assert.strictEqual(w.document.getElementById('printArea').innerHTML, '', 'nothing left in the page');
});

test('a quick lead needs a name, then saves as a Pending client through the normal Save', async () => {
  const w = loadApp();
  const calls = setup(w, FULL);
  w.openQuickLead();
  w.saveQuickLead();
  assert.ok(calls.toasts.some((t) => /Add a name/.test(t)));
  assert.strictEqual(calls.posts.length, 0);
  const set = (id, v) => { w.document.getElementById(id).value = v; };
  set('ql_first', 'Zzlead'); set('ql_phone', '5550100099'); set('ql_source', 'Next Gen'); set('ql_note', 'Zz wants a quote');
  w.saveQuickLead(); await ticks(6);
  const b = calls.posts[0];
  assert.ok(b, 'saved');
  assert.strictEqual(b.id, undefined, 'a new client');
  assert.strictEqual(b.first_name, 'Zzlead');
  assert.strictEqual(b.phone, '(555) 010-0099');
  assert.strictEqual(b.lead_source, 'Next Gen');
  assert.match(b.notes, /Pending/);
  assert.match(b.notes, /Zz wants a quote/);
  assert.strictEqual(String(b.lead_date).slice(0, 10), w.fmtToday());
  assert.strictEqual(w.document.getElementById('quickLeadModal').style.display, 'none');
});

test('a quick lead with a new lead source adds it to the shared list', async () => {
  const w = loadApp();
  const calls = setup(w, FULL), typed = [];
  w.eval('_lists.lead_source=[{id:1,list:"lead_source",name:"Next Gen"}];_listsState="ready";');
  stub(w, { _listQuiet: (list, name) => { typed.push([list, name]); return Promise.resolve(); } });
  w.openQuickLead();
  w.document.getElementById('ql_first').value = 'Zzlead';
  w.document.getElementById('ql_source').value = 'Zz New Vendor';
  w.saveQuickLead(); await ticks(6);
  assert.ok(calls.posts[0], 'saved');
  assert.deepStrictEqual(typed, [['lead_source', 'Zz New Vendor']]);
  w.eval('_listsState="";');
});
