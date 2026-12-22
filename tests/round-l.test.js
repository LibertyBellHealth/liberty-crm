'use strict';
// Round L: what the 2026-12-22 signed-in walkthrough found. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp, resetStorage, stub, formDom } = require('./harness');
const ticks = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise((r) => setTimeout(r, 0)); };
const el = (w, id) => w.document.getElementById(id);
function put(w, id, html) { w.document.querySelectorAll('[id="' + id + '"]').forEach((e) => e.remove()); w.document.body.insertAdjacentHTML('beforeend', html); }
const answer = (w, box, v) => { box.value = v; box.dispatchEvent(new w.Event('change', { bubbles: true })); };

function savedHousehold(covers) {
  const w = loadApp(); resetStorage(w); formDom(w);
  put(w, 'healthPlanRec', '<div id="healthPlanRec"></div>');
  el(w, 'membersContainer').innerHTML = ''; el(w, 'ancilContainer').innerHTML = '';
  el(w, 'f_firstName').value = 'Zzparent'; el(w, 'f_insured').value = 'Yes';
  const row = w.addMemberRow({ firstName: 'Zz<b>kid', insured: 'No' });
  w._attachRecords({ health: { plan_id: 5, covers }, others: [], past: [], members: [{ member_id: 31 }] });
  w.eval('_formDirty=false;');
  return { w, row, insured: row.querySelector('[data-field="insured"]'), warn: () => w.document.querySelector('[data-covers-warn]'), covers: () => JSON.parse(el(w, 'healthPlanRec').dataset.covers) };
}
const done = (w) => { el(w, 'membersContainer').innerHTML = ''; w._attachRecords(null); el(w, 'healthPlanRec').remove(); w.eval('_formDirty=false;'); };

test('a saved plan says when someone marked Insured is not on it, and Add puts them on', () => {
  const h = savedHousehold({ applicant: true, member_ids: [] });
  assert.strictEqual(h.warn().textContent, '', 'they agree');
  answer(h.w, h.insured, 'Yes');
  assert.match(h.warn().textContent, /Marked Insured but not on this plan: Zz<b>kid/);
  assert.deepStrictEqual(h.covers().keys, [], 'nothing changes until asked');
  h.w.document.querySelector('[data-covers-fix="add"]').click();
  assert.deepStrictEqual(h.covers(), { applicant: true, keys: ['id:31'] });
  assert.strictEqual(h.warn().textContent, '');
  assert.match(h.w.document.querySelector('[data-covers-toggle]').textContent, /Zzparent, Zz<b>kid/);
  assert.strictEqual(h.w.eval('_formDirty'), true);
  done(h.w);
});

test('a saved plan says when someone marked No or CHIP is still on it; a blank answer says nothing', () => {
  const h = savedHousehold({ applicant: true, member_ids: [31] });
  assert.match(h.warn().textContent, /On this plan but not marked Insured: Zz<b>kid/);
  answer(h.w, h.insured, '');
  assert.strictEqual(h.warn().textContent, '');
  answer(h.w, h.insured, 'CHIP');
  answer(h.w, el(h.w, 'f_insured'), 'No');
  assert.match(h.warn().textContent, /Zzparent, Zz<b>kid/);
  h.w.document.querySelector('[data-covers-fix="off"]').click();
  assert.deepStrictEqual(h.covers(), { applicant: false, keys: [] });
  h.w.document.getElementById('healthPlanRec').dataset.removed = '1';
  answer(h.w, h.insured, 'Yes');
  assert.strictEqual(h.warn().textContent, '', 'a plan on its way out is not checked');
  done(h.w);
});

test('until the first client list arrives the pages say so, never zeros or "No clients found"', async () => {
  const w = loadApp(); resetStorage(w);
  put(w, 'viewDashboard', '<div id="viewDashboard"><div id="dashCards"></div><div id="dashList"></div></div>');
  put(w, 'viewClients', '<div id="viewClients"><table id="clientTable"><thead><tr></tr></thead><tbody id="clientTableBody"></tbody></table><div id="emptyState"><p></p><p>Add</p></div></div>');
  stub(w, { toast: () => {}, renderReportCards: () => {}, renderSidebarRecent: () => {}, fetch: () => Promise.reject(new Error('Zz offline')) });
  w.eval('_lastClientsFetch=0;_clientsLoadFailed=false;_dashOpen=null;');
  w.renderDashboard(); w.renderClientTable([]);
  assert.match(el(w, 'dashList').textContent, /Loading clients/);
  assert.strictEqual(w.document.querySelectorAll('.dash-card').length, 0);
  assert.match(el(w, 'emptyState').textContent, /Loading clients/);
  w.loadClients(); await ticks();
  assert.match(el(w, 'dashList').textContent, /could not be loaded/);
  assert.match(el(w, 'emptyState').textContent, /could not be loaded/);
  stub(w, { fetch: () => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve([]) }) });
  w.loadClients(); await ticks();
  assert.ok(w.document.querySelectorAll('.dash-card').length > 0, 'an office with no clients gets its boxes');
  assert.match(el(w, 'emptyState').textContent, /No clients found/);
  ['viewDashboard', 'viewClients'].forEach((id) => el(w, id).remove());
});

test('a new application counts the applicant, and its short boxes have no copy button over them', () => {
  const w = loadApp(); resetStorage(w); formDom(w);
  w.clearForm();
  assert.strictEqual(el(w, 'memberCount').textContent, '1');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /id="memberCount"[^>]*>1</);
  put(w, 'viewForm', '<div id="viewForm"><div class="field"><input id="f_age"></div><div class="field"><input id="f_firstName"></div></div>');
  w.wireCopyableFields();
  assert.strictEqual(w.document.querySelectorAll('#viewForm .copy-hover-btn').length, 1);
  el(w, 'viewForm').remove();
});
