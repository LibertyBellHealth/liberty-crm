'use strict';
// Lead sources: Next Gen and AWL (owner decision 7), an untouched old list upgraded once, a typed
// source taking the listed spelling, and a new typed source joining the shared list. Made-up data only.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

function setup(w, list, loaded) {
  resetStorage(w);
  const pushed = [];
  stub(w, { _syncedSetItem: (k, v) => { if (k === 'crm_lead_sources') pushed.push(JSON.parse(v)); }, applySettingsToDropdowns: () => {} });
  w.eval('_settingsLeadSources=' + JSON.stringify(list) + ';_settingsLoaded=' + !!loaded + ';');
  return pushed;
}
const list = (w) => JSON.parse(w.eval('JSON.stringify(_settingsLeadSources)'));

test('a new office starts with Next Gen and AWL, in the application\'s order', () => {
  const w = loadApp();
  resetStorage(w);
  w.localStorage.removeItem('crm_lead_sources');
  w.loadSettings();
  assert.deepStrictEqual(list(w).slice(0, 4), ['Next Gen', 'Datalot', 'Insurance Quotes', 'AWL']);
  w.localStorage.setItem('crm_lead_sources', '{"bad":1}');
  w.loadSettings();
  assert.ok(Array.isArray(list(w)) && list(w).includes('AWL'), 'a damaged copy falls back to the defaults');
});

test('the untouched old list is upgraded once; an edited list is left alone', () => {
  const w = loadApp();
  setup(w, ['Insurance Quotes', 'Datalot', 'Smart Financial', 'Referral', 'Other']);
  assert.strictEqual(w._upgradeLeadSources(), true);
  assert.deepStrictEqual(list(w), ['Next Gen', 'Datalot', 'Insurance Quotes', 'AWL', 'Smart Financial', 'Referral', 'Other']);
  assert.strictEqual(w._upgradeLeadSources(), false, 'only once');
  setup(w, ['Datalot', 'Zz Leads', 'Referral']);
  assert.strictEqual(w._upgradeLeadSources(), false);
  assert.deepStrictEqual(list(w), ['Datalot', 'Zz Leads', 'Referral']);
});

test('a typed source takes the listed spelling', () => {
  const w = loadApp();
  setup(w, ['Next Gen', 'AWL', 'Referral']);
  assert.strictEqual(w.canonicalLeadSource('  next gen '), 'Next Gen');
  assert.strictEqual(w.canonicalLeadSource('awl'), 'AWL');
  assert.strictEqual(w.canonicalLeadSource(' Zz New Vendor '), 'Zz New Vendor');
});

test('a new typed source joins the shared list before Referral; known, referral and unsynced ones do not', () => {
  const w = loadApp();
  let pushed = setup(w, ['Next Gen', 'Referral', 'Other'], true);
  w._rememberLeadSource('Zz New Vendor');
  assert.deepStrictEqual(list(w), ['Next Gen', 'Zz New Vendor', 'Referral', 'Other']);
  assert.strictEqual(pushed.length, 1, 'saved to the shared settings');
  for (const v of ['next gen', 'Zz New Vendor', 'Referral: Zz Friend', '', 'x'.repeat(61)]) w._rememberLeadSource(v);
  assert.strictEqual(pushed.length, 1);
  pushed = setup(w, ['Referral'], false);
  w._rememberLeadSource('Zz Other Vendor');
  assert.deepStrictEqual(list(w), ['Referral'], 'not while the shared list could not be read');
  assert.strictEqual(pushed.length, 0);
  setup(w, ['Next Gen'], true);
  w._rememberLeadSource('Zz Vendor');
  assert.deepStrictEqual(list(w), ['Next Gen', 'Zz Vendor'], 'appended when there is no Referral');
});

test('saving a client stores the listed spelling', () => {
  const w = loadApp();
  setup(w, ['Next Gen', 'Referral']);
  const { formDom } = require('./harness');
  formDom(w);
  w.document.getElementById('f_leadSource').value = 'next GEN';
  assert.strictEqual(w.getFormData().f_leadSource, 'Next Gen');
});

test('when the shared settings load with the untouched old list, the new list is saved back', async () => {
  const w = loadApp();
  const pushed = setup(w, ['Referral']);
  stub(w, { fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ lead_sources: ['Insurance Quotes', 'Datalot', 'Smart Financial', 'Referral', 'Other'] }) }),
    loadCarriers: () => {}, loadCustomMeds: () => {} });
  w.eval('_apiToken="zz";_settingsPushInFlight=false;');
  await w.loadSettingsAPI();
  assert.deepStrictEqual(list(w).slice(0, 4), ['Next Gen', 'Datalot', 'Insurance Quotes', 'AWL']);
  assert.ok(pushed.some((l) => l.includes('AWL')), 'pushed to the shared copy');
  w.eval('_apiToken=null;');
});
