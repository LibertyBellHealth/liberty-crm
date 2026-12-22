'use strict';
// Round M: a Medicare or Medicaid number that can't be read is named in plain words. Made-up data.
const { test } = require('node:test');
const assert = require('node:assert');
const { loadApp, resetStorage, stub } = require('./harness');

test('the read view names an unreadable Medicare or Medicaid number in plain words', () => {
  const w = loadApp(); resetStorage(w);
  stub(w, { loadClientDocs: () => {}, loadClientAudit: () => {} });
  w.document.body.insertAdjacentHTML('beforeend', '<div id="viewRecord"></div>');
  w.renderRecordView({ id: 7, first_name: 'Zz', last_name: 'Test', unreadable_fields: ['medicare_num', 'medicaid_num'], masked: true, plans: [], past_plans: [], members: [] });
  const d = w.document.getElementById('viewRecord');
  const warn = Array.from(d.querySelectorAll('.rv-warn')).map((e) => e.textContent).join(' ');
  assert.match(warn, /Medicare number, Medicaid number\. They are still stored/);
  assert.ok(!/medicare_num/.test(warn));
});
