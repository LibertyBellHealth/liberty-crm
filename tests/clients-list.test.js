'use strict';
// Phase 4 slice 2: the clients list. Search finds household members by name or birthday and says who
// matched; a status filter; optional columns remembered on this computer. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage } = require('./harness');

const ROWS = [
  { id: 1, first_name: 'Zzann', last_name: 'Zztest', dob: '1970-01-02', phone: '5551112222', status: 'Active', plan_carrier: 'Zz Carrier', lead_source: 'Datalot',
    household: [{ first_name: 'Zzkiddo', last_name: 'Zztest', relation: 'Child', dob: '2001-03-04' }] },
  { id: 2, first_name: 'Zzbob', last_name: 'Zzother', dob: '1980-05-06', status: 'Lost', household: [] },
];
function setup(w) {
  resetStorage(w);
  const html = (id, h) => { if (!w.document.getElementById(id)) w.document.body.insertAdjacentHTML('beforeend', h); };
  html('clientTable', '<table id="clientTable"><thead><tr><th data-col="name">Name</th></tr></thead><tbody id="clientTableBody"></tbody></table><div id="emptyState"></div>');
  ['searchInput', 'searchSSN4'].forEach((id) => html(id, '<input id="' + id + '">'));
  ['filterAgent', 'filterPlan', 'filterSpecial', 'filterRenewed', 'filterLeadSource'].forEach((id) => html(id, '<select id="' + id + '"><option value=""></option></select>'));
  html('filterStatus', '<select id="filterStatus"><option value=""></option><option>Active</option><option>Lost</option></select>');
  html('clientColMenu', '<div id="clientColMenu"></div>');
  w.__rows = ROWS;
  w.eval('clients=__rows.map(dbRowToClient);_clientFilteredCache=clients.slice();_clientPageSize=25;_clientPage=1;');
}
function search(w, q, status) {
  w.document.getElementById('searchInput').value = q;
  w.document.getElementById('filterStatus').value = status || '';
  w.filterClients();
  return Array.from(w.document.querySelectorAll('#clientTableBody tr')).map((tr) => tr.querySelector('td:nth-child(2)').textContent);
}

test('searching a household member finds the household and says who matched', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(search(w, 'zzkiddo'), ['Zzann ZztestHousehold: Zzkiddo Zztest (Child)']);
  assert.deepStrictEqual(search(w, '3/4/2001'), ['Zzann ZztestHousehold: Zzkiddo Zztest (Child)'], 'by birthday');
  assert.deepStrictEqual(search(w, '2001-03-04'), ['Zzann ZztestHousehold: Zzkiddo Zztest (Child)']);
  assert.deepStrictEqual(search(w, '01/02/1970'), ['Zzann Zztest'], 'the applicant\'s own birthday, no member note');
  assert.deepStrictEqual(search(w, 'zzann'), ['Zzann Zztest']);
  assert.deepStrictEqual(search(w, '5/6/1999'), []);
});

test('the top search and quick search find members too and show who', () => {
  const w = loadApp(); setup(w);
  const r = w._searchClients('zzkiddo');
  assert.deepStrictEqual(Array.from(r, (c) => c._id + ''), ['1']);
  assert.match(w._searchRowsHtml(r, 0, 'h', 'p', 'zzkiddo'), /Household: Zzkiddo Zztest \(Child\)/);
  assert.deepStrictEqual(Array.from(w._searchClients('03/04/2001'), (c) => c._id + ''), ['1']);
  assert.deepStrictEqual(Array.from(w._searchClients('1/2/1970'), (c) => c._id + ''), ['1'], 'the applicant\'s birthday typed with slashes');
  assert.doesNotMatch(w._searchRowsHtml(w._searchClients('zzann'), 0, 'h', 'p', 'zzann'), /Household:/);
});

test('status filter', () => {
  const w = loadApp(); setup(w);
  assert.deepStrictEqual(search(w, '', 'Lost'), ['Zzbob Zzother']);
  assert.deepStrictEqual(search(w, '', 'Active'), ['Zzann Zztest']);
  w.clearFilters();
  assert.strictEqual(w.document.getElementById('filterStatus').value, '');
});

test('extra columns: Status shows by default, others can be turned on, and the choice is kept', () => {
  const w = loadApp(); setup(w);
  search(w, '');
  const heads = () => Array.from(w.document.querySelectorAll('#clientTable thead th.extra-col'), (t) => t.textContent);
  assert.deepStrictEqual(heads(), ['Status']);
  w.renderClientColMenu();
  const box = w.document.querySelector('[data-col-toggle="carrier"]');
  box.checked = true; box.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.deepStrictEqual(heads(), ['Status', 'Carrier']);
  const firstRow = Array.from(w.document.querySelectorAll('#clientTableBody tr:first-child td.extra-col'), (t) => t.textContent);
  assert.deepStrictEqual(firstRow, ['Active', 'Zz Carrier']);
  assert.deepStrictEqual(JSON.parse(w.localStorage.getItem('lch_client_cols')), ['status', 'carrier']);
  w.toggleClientCol('status', false);
  assert.deepStrictEqual(heads(), ['Carrier'], 'the default can be turned off');
  assert.ok(w.eval('_KEEP_ON_SIGNOUT').test('lch_client_cols'), 'kept after sign-out');
});

test('a member name is escaped in the list and the search box', () => {
  const w = loadApp(); setup(w);
  w.eval('clients[0].household=[{first_name:"Zz<img src=x>",dob:""}]');
  search(w, 'zz<img');
  assert.ok(!w.document.querySelector('#clientTableBody img'));
  assert.doesNotMatch(w._searchRowsHtml(w._searchClients('zz<img'), 0, 'h', 'p', 'zz<img'), /<img/);
  w.eval('clients[0].f_planCarrier="<img src=y>"');
  w.toggleClientCol('carrier', true);
  assert.ok(!w.document.querySelector('#clientTableBody img'), 'extra columns too');
});
