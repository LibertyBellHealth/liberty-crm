'use strict';
// Round C: privacy. Stored SSNs, the maiden name, card and bank numbers are copied only through the
// logged server step, with the version on screen; sign-out leaves nothing behind; exports and prints
// wait for their audit row; files open through a logged link. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom } = require('./harness');

const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: () => Promise.resolve(body) });
const V = '00000000000000AA';

function setup(w, answer) {
  resetStorage(w); formDom(w);
  const calls = { posts: [], clip: [], toasts: [] };
  Object.defineProperty(w.navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { calls.clip.push(t); return Promise.resolve(); } } });
  stub(w, { toast: (m) => calls.toasts.push(String(m)), restoreCounty: () => {}, _apiToken: 'x',
    fetch: (url, opts) => { calls.posts.push({ url: String(url), body: JSON.parse((opts && opts.body) || '{}') }); return answer ? answer(String(url)) : resp(200, { value: '900-11-2222' }); } });
  w.eval('editingId=7;_readViewSupported=true;');
  w.setFormData({ f_ssn: '•••-••-2222', f_mothersMaiden: '•••••', members: [], doctors: [], meds: [], ancilPlans: [] });
  w.eval('editingId=7;_rowVersion="' + V + '";');
  return calls;
}
const btn = (w) => { const b = w.document.createElement('button'); w.document.body.appendChild(b); return b; };
function memberRow(w, { id, ssn, loaded }) {
  w.addMemberRow({ firstName: 'Zzkid', ssn });
  const rows = w._memberRows(); const row = rows[rows.length - 1];
  if (id) row.dataset.memberId = id;
  row.dataset.ssnLoaded = loaded === undefined ? ssn : loaded;
  return row.querySelector('[data-field="ssn"]');
}

test('the applicant SSN and maiden name, as stored, are copied through the logged step', async () => {
  const w = loadApp(); const calls = setup(w);
  for (const [id, field] of [['f_ssn', 'ssn'], ['f_mothersMaiden', 'mothers_maiden']]) {
    assert.strictEqual(w._copySensitive(w.document.getElementById(id), btn(w)), true);
    await tick(); await tick();
    assert.deepStrictEqual(calls.posts[calls.posts.length - 1].body, { field, expected_version: V });
  }
  assert.ok(calls.clip.every((c) => !/•/.test(c)), 'a mask is never copied');
});

test('a household SSN as stored goes by member id; a mask is never copied; a typed one is the agent\'s own', async () => {
  const w = loadApp(); const calls = setup(w);
  const stored = memberRow(w, { id: 31, ssn: '•••-••-4444' });
  w._copySensitive(stored, btn(w)); await tick(); await tick();
  assert.deepStrictEqual(calls.posts[0].body, { field: 'member_ssn', expected_version: V, member_id: 31 });
  const unsaved = memberRow(w, { ssn: '•••-••-5555' });
  assert.strictEqual(w._copySensitive(unsaved, btn(w)), true);
  assert.strictEqual(calls.posts.length, 1);
  assert.ok(calls.toasts.some((t) => /Save first/.test(t)));
  const typed = memberRow(w, { id: 32, ssn: '900-55-6666', loaded: '•••-••-1111' });
  assert.strictEqual(w._copySensitive(typed, btn(w)), false, 'copied as typed by the page');
  const plain = w.document.createElement('input'); plain.value = 'Zz';
  assert.strictEqual(w._copySensitive(plain, btn(w)), false);
  assert.ok(calls.clip.every((c) => !/•/.test(c)));
});

test('the hover copy button on a sensitive field goes through the logged step', async () => {
  const w = loadApp(); const calls = setup(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="viewForm"><div class="field"><input id="zzMaiden"></div></div>');
  const f = w.document.getElementById('f_mothersMaiden');
  w.document.querySelector('#viewForm .field').replaceChild(f, w.document.getElementById('zzMaiden'));
  w.wireCopyableFields();
  w.document.querySelector('#viewForm .copy-hover-btn').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  await tick(); await tick();
  assert.deepStrictEqual(calls.posts.map((p) => p.body.field), ['mothers_maiden']);
  assert.ok(calls.clip.every((c) => !/•/.test(c)), 'the mask itself is never copied');
});

test('a masked value that is not the stored one is never copied', async () => {
  const w = loadApp(); const calls = setup(w);
  w.eval('_readViewSupported=false');
  w.copyField('f_ssn', btn(w)); await tick();
  assert.deepStrictEqual(calls.clip, []);
  assert.ok(calls.toasts.some((t) => /Reopen/.test(t)));
});

test('without a version on screen nothing is asked for', async () => {
  const w = loadApp(); const calls = setup(w);
  w.eval('_rowVersion=null');
  const b = btn(w); b.setAttribute('data-field', 'ssn');
  w.copySecurely(b); await tick();
  assert.strictEqual(calls.posts.length, 0);
  assert.ok(calls.toasts.some((t) => /Reopen this client/.test(t)));
});

test('the read view names its own version', async () => {
  const w = loadApp(); setup(w);
  if (!w.document.getElementById('viewRecord')) w.document.body.insertAdjacentHTML('beforeend', '<div id="viewRecord"></div>');
  w.document.getElementById('viewRecord').style.display = 'block';
  w.eval('_recordViewRow={row_version_hex:"00000000000000BB"};_rowVersion="' + V + '"');
  assert.strictEqual(w._versionOnScreen(), '00000000000000BB');
  w.document.getElementById('viewRecord').style.display = 'none';
  assert.strictEqual(w._versionOnScreen(), V);
});

test('clicking a masked field selects it, so typing replaces it', () => {
  const w = loadApp(); setup(w);
  const el = w.document.getElementById('f_ssn');
  let selected = 0; el.select = () => { selected++; };
  w.focusReveal(el);
  assert.strictEqual(selected, 1);
  el.value = '900-11-2222'; w.focusReveal(el);
  assert.strictEqual(selected, 1);
});

test('sign-out clears every copy of client data and drops answers still on their way', () => {
  const w = loadApp(); setup(w);
  const ids = ['viewRecord', 'printArea', 'clientDocsSection', 'clientAuditSection', 'deletedClientsList', 'reportTableBody', 'advSearchResults', 'clientTableBody'];
  ids.forEach((id) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', '<div id="' + id + '"></div>'); w.document.getElementById(id).innerHTML = 'Zzann Zztest'; });
  memberRow(w, { id: 31, ssn: '•••-••-4444' });
  w.eval('_recordViewRow={id:7};_formRecords={members:[]};_loadedSecrets={f_ssn:"x"};csvHeaders=["a"];csvData=[["Zz"]];_reportLast={rows:[1]};_advSearchResults=[1];clients=[{_id:7}]');
  const gen = w.eval('_recordGen');
  w.clearCRMStorage();
  assert.strictEqual(w.eval('_recordGen'), gen + 1);
  assert.strictEqual(w.eval('editingId'), null);
  assert.strictEqual(w.eval('_rowVersion'), null);
  for (const v of ['_recordViewRow', '_formRecords', '_reportLast']) assert.strictEqual(w.eval(v), null, v);
  for (const v of ['csvHeaders', 'csvData', '_advSearchResults', 'clients']) assert.strictEqual(w.eval(v + '.length'), 0, v);
  assert.strictEqual(w.eval('Object.keys(_loadedSecrets).length'), 0);
  ids.forEach((id) => assert.strictEqual(w.document.getElementById(id).innerHTML, '', id));
  assert.strictEqual(w.document.querySelectorAll('[data-ssn-loaded]').length, 0);
  assert.ok(w.document.body.classList.contains('signed-out'), 'the screen is hidden while the sign-out page loads');
});

test('an export waits for its audit row; no row, no file', async () => {
  const w = loadApp(); resetStorage(w);
  const files = [], toasts = [];
  let ok = false;
  stub(w, { _apiToken: 'x', toast: (m) => toasts.push(String(m)), dlXLSX: (rows, name) => files.push(name),
    fetch: () => (ok ? resp(200, { ok: true }) : resp(500, {})) });
  w.eval('clients=[{_id:1,f_firstName:"Zzann",f_lastName:"Zztest"}];');
  for (const fn of ['exportExcel', 'exportFullBackup']) {
    await w[fn]();
    assert.strictEqual(files.length, 0, fn + ' wrote a file with no audit row');
  }
  assert.ok(toasts.some((t) => /Nothing was exported/.test(t)));
  ok = true;
  await w.exportExcel();
  assert.deepStrictEqual(files, ['clients.xlsx']);
  stub(w, { fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
  await w.exportFullBackup();
  assert.strictEqual(files.length, 1, 'a lost connection writes nothing either');
  stub(w, { fetch: () => resp(200, { ok: true }), _apiToken: null });
  await w.exportExcel();
  assert.strictEqual(files.length, 1, 'signed out: no audit row, so no file');
});

test('print waits for its audit row; no row, no print', async () => {
  const w = loadApp(); resetStorage(w);
  let printed = 0, ok = false;
  stub(w, { _apiToken: 'x', toast: () => {}, print: () => { printed++; }, buildPrintHtml: () => '<p>Zz</p>',
    fetch: () => (ok ? resp(200, { ok: true }) : resp(500, {})) });
  w.eval('editingId=7;_recordViewRow={id:7,first_name:"Zzann"};');
  await w.printRecord();
  assert.strictEqual(printed, 0);
  assert.strictEqual((w.document.getElementById('printArea') || { innerHTML: '' }).innerHTML, '', 'nothing put in the page');
  ok = true;
  await w.printRecord();
  assert.strictEqual(printed, 1);
});

test('the export log names the filters used, not what was typed in them', () => {
  const w = loadApp();
  const s = w._reportSummary({ name: 'Zzann Zztest', referrer: 'Zz Friend', zip: '48000', county: 'Zzcounty', planName: 'Zz Gold', carrier: 'Zz Blue', state: 'MI' });
  assert.doesNotMatch(s, /Zzann|Zz Friend|48000|Zzcounty|Zz Gold/);
  assert.match(s, /name \(typed\)/);
  assert.match(s, /carrier=Zz Blue/);
  assert.match(s, /state=MI/);
});

test('a file in the list shows its name and opens through the logged step', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="clientDocsSection"></div>');
  const posts = [], toasts = [];
  const opened = { href: null, closed: false, opener: 'x' };
  let answer = resp(200, { url: 'https://store/health/7/d_x.pdf?sas' });
  stub(w, { _apiToken: 'x', toast: (m) => toasts.push(String(m)),
    open: () => ({ set opener(v) { opened.opener = v; }, location: { set href(v) { opened.href = v; } }, close: () => { opened.closed = true; } }),
    fetch: (url, o) => { posts.push({ url: String(url), body: JSON.parse(o.body) }); return answer; } });
  w.renderClientDocs(7, [{ name: 'd_0123456789abcdef0123.pdf', displayName: 'Zzann ID.pdf', size: 2048 }]);
  const a = w.document.querySelector('#clientDocsSection a');
  assert.strictEqual(a.textContent, 'Zzann ID.pdf');
  assert.strictEqual(a.getAttribute('href'), '#');
  a.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); await tick(); await tick(); await tick();
  assert.match(posts[0].url, /\/documents\/open$/);
  assert.deepStrictEqual(posts[0].body, { clientType: 'health', clientId: 7, name: 'd_0123456789abcdef0123.pdf' });
  assert.strictEqual(opened.href, 'https://store/health/7/d_x.pdf?sas');
  assert.strictEqual(opened.opener, null, 'the file tab cannot reach back into the CRM');
  answer = resp(200, { url: 'javascript:alert(1)' });
  opened.href = null;
  a.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); await tick(); await tick(); await tick();
  assert.strictEqual(opened.href, null, 'only an https link is followed');
  answer = resp(500, { error: 'Not opened: the access log could not be written. Try again.' });
  opened.href = null;
  a.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); await tick(); await tick(); await tick();
  assert.strictEqual(opened.href, null);
  assert.strictEqual(opened.closed, true);
  assert.ok(toasts.some((t) => /access log/.test(t)));
});

test('an older server\'s list still opens files by its own link', () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="clientDocsSection"></div>');
  w.renderClientDocs(7, [{ name: 'ID__Zz.pdf', url: 'https://store/x?sas' }]);
  assert.strictEqual(w.document.querySelector('#clientDocsSection a').getAttribute('href'), 'https://store/x?sas');
});
