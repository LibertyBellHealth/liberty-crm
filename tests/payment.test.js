'use strict';
// Phase 3 slice 5: card and bank numbers copied from the edit form go through the logged copy when they
// are the saved values; the section order follows the application PDF; mother's maiden name is masked.
// Made-up numbers only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

function setup(w, { server = true } = {}) {
  resetStorage(w); formDom(w);
  const calls = { posts: [], clip: [], toasts: [] };
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { calls.clip.push(t); return Promise.resolve(); } } });
  stub(w, { toast: (m) => calls.toasts.push(String(m)), restoreCounty: () => {},
    fetch: (url, opts) => { calls.posts.push({ url: String(url), body: JSON.parse((opts && opts.body) || '{}') }); return resp(200, { value: '4111111111111111' }); } });
  w.eval('editingId=7;_readViewSupported=' + (server ? 'true' : 'false') + ';');
  w.setFormData({ f_cardNumber: '4111111111111111', f_routing: '011000015', f_account: '000123456', f_cardExp: '12/29', members: [], doctors: [], meds: [], ancilPlans: [] });
  w.eval('editingId=7;_rowVersion="00000000000000AA";');
  return calls;
}
const btn = (w) => { const b = w.document.createElement('button'); w.document.body.appendChild(b); return b; };

test('a saved card or bank number is copied through the server, which logs it', async () => {
  const w = loadApp();
  const calls = setup(w);
  w.formatCardNumber(w.document.getElementById('f_cardNumber'));   // shown with spaces in the form
  w.copyField('f_cardNumber', btn(w)); await tick(); await tick();
  assert.strictEqual(calls.posts.length, 1);
  assert.match(calls.posts[0].url, /\/health-clients\/7\/reveal$/);
  assert.deepStrictEqual(calls.posts[0].body, { field: 'card_number', expected_version: '00000000000000AA' });
  assert.ok(calls.toasts.some((t) => /logged/.test(t)));
  for (const [id, field] of [['f_routing', 'routing'], ['f_account', 'account_num'], ['f_cardExp', 'card_exp']]) {
    w.copyField(id, btn(w)); await tick();
    assert.strictEqual(calls.posts[calls.posts.length - 1].body.field, field, id);
  }
});

test('a number typed here and not saved is copied straight away; so is everything on an older server or a new client', async () => {
  const w = loadApp();
  let calls = setup(w);
  w.document.getElementById('f_account').value = '000999999';
  w.copyField('f_account', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0);
  assert.deepStrictEqual(calls.clip, ['000999999']);

  calls = setup(w, { server: false });
  w.copyField('f_routing', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0, 'no logged copy on a server without one');
  assert.deepStrictEqual(calls.clip, ['011000015']);

  calls = setup(w);
  w.clearForm();
  w.eval('editingId=null;');
  w.document.getElementById('f_routing').value = '011000015';
  w.copyField('f_routing', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0, 'a new client has nothing saved yet');
});

test('the form follows the application PDF: payment, then agent, then income; maiden name is masked', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const at = (s) => { const i = html.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at('id="f_cardNumber"') < at('id="f_agent"'));
  assert.ok(at('id="f_agent"') < at('id="f_primaryEmployer"'));
  assert.ok(at('id="f_primaryEmployer"') < at('id="doctorsContainer"'));
  assert.ok(at('id="doctorsContainer"') < at('id="medsContainer"'));
  assert.match(html.match(/<input id="f_mothersMaiden"[^>]*>/)[0], /type="password"/);
});

test('the read view shows the older date fields only where a client still has them', async () => {
  for (const [extra, shown] of [[{}, false], [{ dental_pay_date: '2026-03-01' }, true]]) {
    const w = loadApp(); setup(w);
    const add = (id, h) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', h); };
    ['formTitle', 'viewRecord', 'healthPlanRec', 'pastPlansForm'].forEach((id) => add(id, '<div id="' + id + '"></div>'));
    const row = Object.assign({ id: 7, first_name: 'Zzann', masked: true, plans: [], members: [], past_plans: [], row_version_hex: 'AA', members_json: '[]', ancil_plans_json: '[]' }, extra);
    stub(w, { showView: () => {}, aiTrack: () => {}, addAuditEntry: () => {}, trackRecentRecord: () => {}, loadClientDocs: () => {}, loadClientAudit: () => {}, fetch: () => resp(200, row) });
    w.eval('clients=[{_id:7,f_firstName:"Zzann"}];_readViewSupported=null;');
    w.editClient(7); await tick(); await tick();
    const t = w.document.getElementById('rv-dates').textContent;
    assert.ok(t.includes('Health pay date'), 'the current fields stay');
    assert.strictEqual(t.includes('Dental pay date'), shown);
    assert.strictEqual(t.includes('Ancillary effective'), false);
  }
});

test('what was loaded for one client never decides a copy for the next one', async () => {
  const w = loadApp();
  const calls = setup(w);
  // The next client's form arrives without bank numbers; the agent types the same routing number.
  w.setFormData({ f_firstName: 'Zzother', members: [], doctors: [], meds: [], ancilPlans: [] });
  w.document.getElementById('f_routing').value = '011000015';
  w.copyField('f_routing', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0, 'copied as typed, not fetched from the server');
  assert.deepStrictEqual(calls.clip, ['011000015']);
});

test('a new client copies as typed, whatever was loaded before, and clearing the form forgets it', async () => {
  const w = loadApp();
  let calls = setup(w);
  w.eval('editingId=null;');
  w.copyField('f_routing', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0, 'no saved client to fetch from');
  assert.deepStrictEqual(calls.clip, ['011000015'], 'and it is copied');
  calls = setup(w);
  w.clearForm();
  w.eval('editingId=7;');
  w.document.getElementById('f_routing').value = '011000015';
  w.copyField('f_routing', btn(w)); await tick();
  assert.strictEqual(calls.posts.length, 0, 'cleared');
});
