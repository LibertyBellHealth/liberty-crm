'use strict';
// The look (brand pass, 2026-12-22): no emojis, no off-brand colors, and nothing hidden by the new layout.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loadApp } = require('./harness');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{231A}-\u{23FF}\u{FE0F}]/u;

test('no emojis on any screen, typed or written as a number code', () => {
  ['index.html', 'app.js', 'styles.css'].forEach((f) => {
    const src = read(f).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)));
    src.split('\n').forEach((line, i) => assert.ok(!EMOJI.test(line), f + ':' + (i + 1) + ' ' + line.trim().slice(0, 80)));
  });
});

test('the old navy and blue are gone', () => {
  ['index.html', 'app.js', 'styles.css'].forEach((f) => {
    assert.doesNotMatch(read(f), /#(1a3a5c|185fa5|1a6fc4|1a2b45|dbeafe|28a745)\b/i, f);
  });
});

test('every logo file the page asks for exists', () => {
  const files = read('index.html').match(/brand\/[\w-]+\.svg/g);
  assert.ok(files.length >= 3);
  files.forEach((f) => assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f));
});

test('every dashboard group has a place in a section', () => {
  const w = loadApp().window;
  const js = read('app.js');
  const groups = js.slice(js.indexOf('function dashboardGroups('), js.indexOf('var _dashOpen=null;'));
  const keys = Array.from(groups.matchAll(/\{key:'(\w+)'/g), (m) => m[1]);
  assert.strictEqual(keys.length, 9);
  const placed = w.eval('_DASH_SECTIONS.reduce(function(a,s){return a.concat(s.keys);},[]).join()').split(',');
  assert.deepStrictEqual(placed, keys);
});

test('More filters opens, and says how many hidden filters are on', () => {
  const w = loadApp().window;
  const d = w.document;
  d.body.insertAdjacentHTML('beforeend', '<button id="moreFiltersBtn"></button><div id="moreFilters" hidden></div>');
  if (!d.getElementById('filterRenewed')) d.body.insertAdjacentHTML('beforeend', '<input id="filterRenewed">');
  if (!d.getElementById('searchSSN4')) d.body.insertAdjacentHTML('beforeend', '<input id="searchSSN4">');
  w.eval('toggleMoreFilters()');
  assert.strictEqual(d.getElementById('moreFilters').hidden, false);
  assert.strictEqual(d.getElementById('moreFiltersBtn').getAttribute('aria-expanded'), 'true');
  d.getElementById('searchSSN4').value = '1234';
  w.eval('_markMoreFilters()');
  assert.strictEqual(d.getElementById('moreFiltersBtn').textContent, 'More filters (1)');
  d.getElementById('searchSSN4').value = '';
  w.eval('_markMoreFilters()');
  assert.strictEqual(d.getElementById('moreFiltersBtn').textContent, 'More filters');
});

test('every filter the code reads is still on the clients page', () => {
  const html = read('index.html');
  ['searchInput', 'searchSSN4', 'filterAgent', 'filterPlan', 'filterSpecial', 'filterRenewed', 'filterLeadSource', 'filterStatus']
    .forEach((id) => assert.strictEqual(html.split('id="' + id + '"').length, 2, id));
});
