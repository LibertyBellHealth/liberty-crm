'use strict';
// Round 1 of the 2026-12-18 code review: record lifecycle, form state and list fixes. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub, formDom, confirmOk } = require('./harness');
const tick = () => new Promise((r) => setTimeout(r, 0));
const resp = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

function shell(w) {
  formDom(w);
  if (!w.document.getElementById('formTitle')) {
    w.document.body.insertAdjacentHTML('beforeend',
      '<div id="formTitle"></div><button id="deleteBtn"></button><button id="deleteBtn2"></button>' +
      '<select id="ancilTypeSelect"><option value=""></option><option>Dental</option><option>Vision</option></select>' +
      '<div id="viewForm"><div class="form-card"><input id="lockProbe"><div class="form-actions"></div></div></div>');
  }
}
function stubs(w, extra) {
  const calls = { views: [], toasts: [], audits: [] };
  stub(w, Object.assign({
    showView: (v) => calls.views.push(v), aiTrack: () => {}, addAuditEntry: (n, a) => calls.audits.push(a),
    trackRecentRecord: () => {}, loadCarriersToSelect: () => {}, loadClients: () => {},
    toast: (m) => calls.toasts.push(String(m)), restoreCounty: () => {}, wireCopyableFields: () => {},
  }, extra || {}));
  return calls;
}

test('a new application drops the previous client\'s documents, history and tasks, and uploads need the open client', async () => {
  const w = loadApp(); resetStorage(w); shell(w);
  const posts = [];
  stubs(w, {
    fetch: (url, opts) => {
      url = String(url);
      if (opts && opts.method === 'POST' && url.indexOf('/documents') >= 0) { posts.push(opts.body.get('clientId')); return resp(200, {}); }
      if (url.indexOf('/health-clients/') >= 0) return resp(200, { id: 7, first_name: 'Ann', row_version_hex: 'aa' });
      return resp(200, []);
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Ann",f_lastName:"Alpha"}];_todos=[{id:1,task:"call",clientId:7}];');
  w._openClient(7); await tick(); await tick();
  assert.ok(w.document.getElementById('docFileInput'));
  const staleInput = w.document.getElementById('docFileInput');
  w.startNewApp('health');
  ['clientDocsSection', 'clientAuditSection', 'clientTodoSection'].forEach((id) =>
    assert.strictEqual(w.document.getElementById(id), null, id + ' survived into the new application'));
  Object.defineProperty(staleInput, 'files', { value: [new w.File(['x'], 'b.png')] });
  w.uploadClientDoc('7'); await tick();
  assert.deepStrictEqual(posts, [], 'a file was filed under the previous client');
});

test('edits made while a save is in flight stay on screen and unsaved', async () => {
  const w = loadApp(); resetStorage(w); shell(w);
  let release, sends = 0;
  const calls = stubs(w, { saveClientAPI: () => { sends++; return new Promise((r) => { release = () => r({ id: 9, row_version: 'bb' }); }); } });
  w.eval('editingId=null;_fullRecordLoading=false;_fullRecordFailed=false;');
  w.clearForm();
  w.document.getElementById('f_firstName').value = 'Bea'; w.markFormDirty();
  w.saveClient();
  w.saveClient(); // double click
  assert.strictEqual(sends, 1, 'a second click sent a second save');
  w.document.getElementById('f_phone').value = '555-010-9999'; w.markFormDirty();
  release(); await tick(); await tick();
  assert.strictEqual(w.eval('_formDirty'), true, 'the later edit was marked saved');
  assert.deepStrictEqual(calls.views, [], 'left the form with an unsaved edit');
  assert.strictEqual(String(w.eval('editingId')), '9', 'the new client has no id, so the next save would create a copy');
  // New clients are saved as records: the later edit is made again after reopening, not by a second Save.
  assert.match(calls.toasts.join(' '), /Save again|make that change again/);
});

test('a save with no edits in flight still finishes and leaves the form', async () => {
  const w = loadApp(); resetStorage(w); shell(w);
  const calls = stubs(w, { saveClientAPI: () => Promise.resolve({ id: 9, row_version: 'bb' }) });
  w.eval('editingId=null;_fullRecordLoading=false;_fullRecordFailed=false;');
  w.clearForm(); w.document.getElementById('f_firstName').value = 'Bea'; w.markFormDirty();
  w.saveClient(); await tick(); await tick();
  assert.strictEqual(w.eval('_formDirty'), false);
  assert.deepStrictEqual(calls.views, ['record'], 'back to the read view of the saved client');
});

test('the form is locked while a record loads, and a stale load of the same client is ignored', async () => {
  const w = loadApp(); resetStorage(w); shell(w);
  const pending = [];
  stubs(w, {
    fetch: (url) => {
      if (String(url).indexOf('/health-clients/') >= 0) return new Promise((r) => pending.push((phone) => r({ ok: true, json: () => Promise.resolve({ id: 7, first_name: 'Di', phone, row_version_hex: 'aa' }) })));
      return resp(200, []);
    },
  });
  w.eval('clients=[{_id:7,f_firstName:"Di"},{_id:8,f_firstName:"Ed"}];');
  w._openClient(7);
  assert.strictEqual(w.document.getElementById('lockProbe').disabled, true, 'editable before the full record arrived');
  w._openClient(8); w._openClient(7);
  pending[2]('555-010-2222'); await tick(); await tick();
  assert.strictEqual(w.document.getElementById('lockProbe').disabled, false, 'still locked after it loaded');
  pending[0]('555-010-1111'); await tick(); await tick(); // the first open of 7 answers last
  assert.strictEqual(w.document.getElementById('f_phone').value, '555-010-2222', 'an older load overwrote the newer one');
});

test('a record with an unreadable household list cannot be saved', async () => {
  const w = loadApp(); resetStorage(w); shell(w);
  let saved = false;
  const calls = stubs(w, {
    saveClientAPI: () => { saved = true; return Promise.resolve({}); },
    fetch: (url) => String(url).indexOf('/health-clients/') >= 0
      ? resp(200, { id: 7, first_name: 'Fay', members_json: '"legacy"', doctors_json: '[{"name":"Dr Z"}]', row_version_hex: 'aa' })
      : resp(200, []),
  });
  w.eval('clients=[{_id:7,f_firstName:"Fay"}];');
  w._openClient(7); await tick(); await tick();
  w.saveClient(); await tick();
  assert.strictEqual(saved, false, 'saved over a list it could not read');
  assert.match(calls.toasts.join(' '), /household members/);
  assert.deepStrictEqual(Array.from(w.dbRowToClient({ doctors_json: '{bad' })._unreadable), ['doctors']);
  assert.strictEqual(w.dbRowToClient({})._unreadable.length, 0);
});

test('removing a row, pasting medications and adding a plan mark the form changed', () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.clearForm(); w.addMedRow({ name: 'Zz' });
  w.clearFormDirty();
  w.confirmRemoveRow(w.document.querySelector('#medsContainer .med-row-data button'), 'x'); confirmOk(w);
  assert.strictEqual(w.eval('_formDirty'), true, 'remove');
  w.clearFormDirty();
  if (!w.document.getElementById('medsPasteInput')) w.document.body.insertAdjacentHTML('beforeend', '<div id="medsPasteModal"></div><textarea id="medsPasteInput"></textarea>');
  w.document.getElementById('medsPasteInput').value = 'Qq 5mg daily';
  w.importPastedMeds();
  assert.strictEqual(w.eval('_formDirty'), true, 'paste');
  w.clearFormDirty();
  w.document.getElementById('ancilTypeSelect').value = 'Vision'; w.addAncilRow();
  assert.strictEqual(w.eval('_formDirty'), true, 'add plan');
  w.clearFormDirty(); w.addAncilRow({ type: 'Dental' });
  assert.strictEqual(w.eval('_formDirty'), false, 'loading a stored plan is not an edit');
});

test('unchecking the mailing address removes it on save', () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.clearForm();
  w.setFormData({ f_firstName: 'Gus', f_billAddress: '[BILL] 1 Test Rd', f_billZip: '49999', f_billCity: 'Testville' });
  assert.strictEqual(w.document.getElementById('f_diffMailing').checked, true);
  assert.strictEqual(w.clientToDbRow(w.getFormData()).same_address, 0);
  w.document.getElementById('f_diffMailing').checked = false; w.toggleMailingAddress();
  assert.strictEqual(w.document.getElementById('f_diffMailing').checked, true, 'removed without asking');
  confirmOk(w);
  const row = w.clientToDbRow(w.getFormData());
  assert.strictEqual(row.bill_address, ''); assert.strictEqual(row.bill_zip, ''); assert.strictEqual(row.same_address, 1);
});

test('a stored Total Monthly is kept on open; editing a premium recomputes it', () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.clearForm(); w.setFormData({ f_firstName: 'Hal', f_totalMonthly: '$200.00' });
  assert.strictEqual(w.getFormData().f_totalMonthly, '$200.00');
  w.document.getElementById('f_premium').value = '$150.00'; w.calcTotalMonthly();
  assert.strictEqual(w.getFormData().f_totalMonthly, '$150.00');
  w.clearForm(); w.setFormData({ f_firstName: 'Ida', f_premium: '$80.00' });
  assert.strictEqual(w.getFormData().f_totalMonthly, '$80.00', 'no stored total: computed as before');
});

test('a saved county survives a ZIP+4 or missing ZIP, and an old ZIP answer cannot win', async () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.restoreCounty = w.eval('restoreCounty'); // undo the shared stub; this test needs the real one
  for (const zip of ['48201-1234', '']) {
    w.clearForm(); w.setFormData({ f_firstName: 'Jo', f_resZip: zip, f_resCounty: 'Wayne' });
    assert.strictEqual(w.getFormData().f_resCounty, 'Wayne', 'zip ' + JSON.stringify(zip));
  }
  const answers = {};
  w.fetch = (url) => new Promise((r) => { answers[String(url).slice(-5)] = () => r({ ok: true, json: () => Promise.resolve({ places: [{ 'place name': url.endsWith('48201') ? 'Detroit' : 'Ann Arbor', 'state abbreviation': 'MI' }] }) }); });
  w.clearForm();
  const z = w.document.getElementById('f_resZip');
  const ref = w.recordRef();
  z.value = '48201'; w.lookupZip(z, 'res', ref);
  z.value = '48104'; w.lookupZip(z, 'res', ref);
  answers['48104'](); await tick(); answers['48201'](); await tick();
  assert.strictEqual(w.document.getElementById('f_resCity').value, 'Ann Arbor');
});

test('page size "All" shows every client', () => {
  const w = loadApp(); resetStorage(w);
  if (!w.document.getElementById('clientCount')) w.document.body.insertAdjacentHTML('beforeend', '<div id="clientCount"></div><div id="clientPageControls"></div><div id="emptyState"></div>');
  stub(w, { applyClientColWidths: () => {} });
  w.eval('clients=[{_id:1,f_firstName:"A"},{_id:2,f_firstName:"B"},{_id:3,f_firstName:"C"}];_clientPageSize=Infinity;_clientPage=1;');
  w.renderClientTable(w.eval('clients.slice()'));
  assert.strictEqual(w.document.querySelectorAll('#clientTableBody tr').length, 3);
});

test('switching clients clears the card-type autofill marker; clearing a DOB clears the age', () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.clearForm();
  const cn = w.document.getElementById('f_cardNumber'), ct = w.document.getElementById('f_cardType');
  cn.value = '4111'; w.autoDetectCardType(cn);
  assert.strictEqual(ct.dataset.autofilled, '1');
  w.clearForm(); w.setFormData({ f_firstName: 'Kay', f_cardType: 'Amex' });
  cn.value = ''; w.autoDetectCardType(cn);
  assert.strictEqual(ct.value, 'Amex', 'the previous client\'s marker erased this client\'s card type');
  w.document.getElementById('f_dob').value = '1970-01-01'; w.calcAge();
  assert.notStrictEqual(w.document.getElementById('f_age').value, '');
  w.document.getElementById('f_dob').value = ''; w.calcAge();
  assert.strictEqual(w.document.getElementById('f_age').value, '');
});

test('the Total Monthly Premium card counts ancillary plans', () => {
  const w = loadApp(); resetStorage(w);
  w.eval('clients=[{_id:1,f_premium:"$100.00",f_totalMonthly:"$130.00"},{_id:2,f_premium:"$50.00"}];');
  w.document.body.insertAdjacentHTML('beforeend', '<div id="reportTiles"></div><h3 id="reportTitle"></h3><table><thead id="reportTableHead"></thead><tbody id="reportTableBody"></tbody></table>');
  w.runReportScreen();
  assert.match(w.document.getElementById('reportTiles').textContent, /\$180/);
});

test('a document list error is not shown as "no documents"; failed upload names survive the refresh', async () => {
  const w = loadApp(); resetStorage(w);
  w.eval('editingId=55');
  w.document.body.insertAdjacentHTML('beforeend', '<div id="clientDocsSection"></div>');
  w.fetch = () => resp(500, { error: 'x' });
  w.loadClientDocs(55); await tick(); await tick();
  assert.match(w.document.getElementById('clientDocsSection').textContent, /Could not load/);
  w.fetch = (u, o) => {
    if (o && o.method === 'POST') return o.body.get('file').name === 'bad.pdf' ? resp(500, { error: 'boom' }) : resp(200, {});
    return resp(200, [{ name: 'good.pdf', url: 'https://x/good.pdf' }]);
  };
  w.renderClientDocs(55, []);
  Object.defineProperty(w.document.getElementById('docFileInput'), 'files', { value: [new w.File(['a'], 'good.pdf'), new w.File(['b'], 'bad.pdf')] });
  w.uploadClientDoc(55); await tick(); await tick(); await tick();
  assert.match(w.document.getElementById('docUploadStatus').textContent, /bad\.pdf/);
});

test('bulk delete reports a partial failure, refreshes, and logs only the deletes that happened', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.getElementById('clientTableBody').innerHTML = '<input type="checkbox" class="row-cb" data-id="1" checked><input type="checkbox" class="row-cb" data-id="2" checked>';
  w.document.body.insertAdjacentHTML('beforeend', '<button id="bulkDeleteBtn" style="display:inline-block"></button>');
  let reloaded = false; const audited = [], toasts = [];
  stub(w, {
    deleteClientAPI: (id) => (id === '2' ? Promise.reject(new Error('fail')) : Promise.resolve()),
    loadClients: () => { reloaded = true; }, addAuditEntry: (n, a, id) => audited.push(String(id)),
    logActivity: () => {}, toast: (m) => toasts.push(m),
  });
  w.eval('clients=[{_id:"1",f_firstName:"A"},{_id:"2",f_firstName:"B"}];');
  w.bulkDelete(); confirmOk(w); await tick(); await tick();
  assert.deepStrictEqual(audited, ['1']);
  assert.ok(reloaded);
  assert.match(toasts.join(' '), /1 of 2/);
});

test('ticking a new task before it has saved does not create a second copy', async () => {
  const w = loadApp(); resetStorage(w);
  w.document.body.insertAdjacentHTML('beforeend', '<div id="todoListContainer"></div><div id="todoEmpty"></div><div id="todoAddSection"></div><input id="todoTaskInput" value="Call"><input id="todoDueInput"><select id="todoPriorityInput"><option>normal</option></select><input id="todoClientInput"><input id="todoClientId">');
  const posts = []; let first;
  w.fetch = (u, o) => {
    if (o && o.method === 'POST' && /tasks/.test(u)) {
      posts.push(JSON.parse(o.body));
      if (posts.length === 1) return new Promise((r) => { first = () => r({ ok: true, status: 200, json: () => Promise.resolve({ id: 900 }) }); });
      return resp(200, { id: 900 });
    }
    return resp(200, {});
  };
  w.saveTodo();
  w.toggleTodo(w.eval('_todos[0]').id);
  await tick(); first(); await tick(); await tick();
  assert.strictEqual(posts.length, 2);
  assert.strictEqual(posts[1].id, 900, 'the toggle was sent as a new task');
  assert.strictEqual(posts[1].done, 1);
});

test('call-notes paste keeps household names and every child', () => {
  const w = loadApp(); resetStorage(w);
  const txt = ['Name: Ann Q Test', 'DOB: 01/02/1980', 'Spouse', 'Name: Bob Test', 'DOB: 03/04/1981',
    'Child 1', 'Name: Cy Test', 'DOB: 2010-01-01', 'Child 5', 'Name: Di Test', 'DOB: 2015-01-01',
    'Child 12', 'Name: Ed Test', 'DOB: 2016-01-01'].join('\n');
  const p = w.parseDiscoveryText(txt);
  assert.deepStrictEqual(Array.from(p.members, (m) => m.relation + ':' + m.firstName + ' ' + m.lastName),
    ['Spouse:Bob Test', 'Child:Cy Test', 'Child:Di Test', 'Child:Ed Test']);
  assert.strictEqual(p.data.f_firstName, 'Ann');
});

test('stored text in household and plan rows cannot inject markup', () => {
  const w = loadApp(); resetStorage(w); shell(w); stubs(w);
  w.clearForm();
  w.addMemberRow({ firstName: 'Lu', married: '</select><img id="pwn1" src=x>' });
  w.addAncilRow({ type: 'Vision" autofocus onfocus="x" data-x="', planName: 'P' });
  assert.strictEqual(w.document.getElementById('pwn1'), null);
  const t = w.document.querySelector('#ancilContainer [data-field="type"]');
  assert.strictEqual(t.hasAttribute('onfocus'), false);
  assert.strictEqual(t.value, 'Vision" autofocus onfocus="x" data-x="', 'the value itself is kept as text');
  assert.strictEqual(w.document.querySelector('#membersContainer [data-field="married"]').value, '</select><img id="pwn1" src=x>');
});

test('an upload box left from another client refuses to upload', async () => {
  const w = loadApp(); resetStorage(w);
  const posts = [];
  w.fetch = (u, o) => { if (o && o.method === 'POST') posts.push(o.body.get('clientId')); return resp(200, []); };
  w.document.body.insertAdjacentHTML('beforeend', '<div id="clientDocsSection"></div>');
  w.eval('editingId=7'); w.renderClientDocs(7, []);
  w.eval('editingId=8'); // another client is now open, the old box still on screen
  Object.defineProperty(w.document.getElementById('docFileInput'), 'files', { value: [new w.File(['x'], 'b.png')] });
  w.uploadClientDoc(7); await tick();
  assert.deepStrictEqual(posts, []);
});
