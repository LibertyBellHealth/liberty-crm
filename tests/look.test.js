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
  assert.strictEqual(keys.length, 10);
  const placed = w.eval('_DASH_SECTIONS.reduce(function(a,s){return a.concat(s.keys);},[]).join()').split(',');
  assert.deepStrictEqual(placed, keys);
});

test('Clients and Reports share one Filters button, panel and tags', () => {
  const w = loadApp().window; const d = w.document;
  const { JSDOM } = require('jsdom'); const real = new JSDOM(read('index.html')).window.document;
  ['clientChips', 'moreFilters', 'moreFiltersBtn', 'searchSSN4', 'filterPlan', 'filterYear', 'filterSpecial', 'filterLeadSource', 'filterStatus', 'filterAgent', 'searchInput', 'reportFilters'].forEach((id) => { let o; while ((o = d.getElementById(id))) o.remove(); });
  d.body.append(d.importNode(real.querySelector('#viewClients .search-bar'), true), d.importNode(real.getElementById('clientChips'), true));
  d.body.insertAdjacentHTML('beforeend', '<div id="reportFilters"></div>');
  w.eval('clients=[];filterClients=_markMoreFilters;runReportScreen=_markReportFilters;_reportSpec=null');
  const btn = d.getElementById('moreFiltersBtn'), panel = d.getElementById('moreFilters'), chips = d.getElementById('clientChips');
  w._markMoreFilters();
  assert.strictEqual(btn.textContent, 'Filters'); assert.ok(chips.hidden);
  w.toggleFilterPanel('moreFilters');
  assert.strictEqual(panel.hidden, false); assert.strictEqual(btn.getAttribute('aria-expanded'), 'true');
  d.getElementById('searchSSN4').click(); assert.strictEqual(panel.hidden, false, 'a click inside keeps it open');
  d.body.click(); assert.strictEqual(panel.hidden, true); assert.strictEqual(btn.getAttribute('aria-expanded'), 'false');
  d.getElementById('searchSSN4').value = '1234'; d.getElementById('filterSpecial').value = 'turning65'; w._markMoreFilters();
  assert.strictEqual(btn.textContent, 'Filters2');
  assert.deepStrictEqual(Array.from(chips.querySelectorAll('.fchip'), (c) => c.textContent), ['Turning 65', 'SSN ends in 1234']);
  chips.querySelector('[data-chip="searchSSN4"]').click();
  assert.strictEqual(d.getElementById('searchSSN4').value, ''); assert.strictEqual(chips.querySelectorAll('.fchip').length, 1);
  w.renderReportCards();
  const tags = () => Array.from(d.querySelectorAll('#reportChips .fchip'), (c) => c.textContent);
  assert.deepStrictEqual(tags(), []); assert.ok(d.getElementById('reportFilterPanel').hidden);
  w.toggleFilterPanel('reportFilterPanel');
  w.setReportFilter('from', '2027-01-01'); w.setReportFilter('scope', 'history'); w.setReportFilter('zip', '48');
  assert.strictEqual(tags().length, 3);
  w.renderReportCards();
  assert.ok(!d.getElementById('reportFilterPanel').hidden, 'a refresh leaves it open');
  assert.strictEqual(tags()[0], 'Include past plans');
  d.querySelector('#reportChips [data-chip="scope"]').click();
  assert.strictEqual(w.eval('_reportSpec.scope'), 'current'); assert.deepStrictEqual(tags(), ['Effective from 01/01/2027', 'ZIP: 48']);
  const fields = Array.from(d.querySelectorAll('#reportFilters [data-rp]'), (e) => e.getAttribute('data-rp')).sort();
  assert.deepStrictEqual(fields, Array.from(w._REPORT_FIELDS).filter((k) => k !== 'application' || w._appTrackSupported).sort(), 'no filter was lost');
  w.eval('_reportSpec=null');
});

test('every filter the code reads is still on the clients page', () => {
  const html = read('index.html');
  ['searchInput', 'searchSSN4', 'filterAgent', 'filterPlan', 'filterSpecial', 'filterYear', 'filterLeadSource', 'filterStatus']
    .forEach((id) => assert.strictEqual(html.split('id="' + id + '"').length, 2, id));
});

test('New Client is a menu of four working choices that opens, closes and leaves nothing behind', () => {
  const html = read('index.html');
  const menu = html.slice(html.indexOf('id="newClientBtn"'), html.indexOf('id="appPdfInput"'));
  const calls = Array.from(menu.matchAll(/onclick="closeKebab\(\);([^"]+);"/g), (m) => m[1]);
  assert.deepStrictEqual(calls, ['startNewApp()', 'openQuickLead()', "document.getElementById('appPdfInput').click()", 'openDiscoveryPasteModal()']);
  assert.match(html, /id="appPdfInput"[^>]*onchange="newClientFromPdf\(event\)"/);
  assert.doesNotMatch(read('app.js') + html, /viewNew|showView\('new'\)/);
  const w = loadApp().window;
  const d = w.document;
  ['startNewApp', 'openQuickLead', 'openDiscoveryPasteModal', 'newClientFromPdf'].forEach((f) => assert.strictEqual(typeof w[f], 'function', f));
  ['clientKebabMenu', 'newClientMenu'].forEach((id) => { const o = d.getElementById(id); if (o) o.remove(); });
  d.body.insertAdjacentHTML('beforeend', '<div class="kebab-wrap"><div class="kebab-menu" id="clientKebabMenu"></div></div>' +
    '<div class="kebab-wrap"><button id="tb" aria-expanded="false"></button><div class="kebab-menu" id="newClientMenu"></div></div>');
  const open = () => Array.from(d.querySelectorAll('.kebab-menu.open'), (m) => m.id).join();
  const ev = { stopPropagation() {} };
  w.toggleKebab(ev);
  assert.strictEqual(open(), 'clientKebabMenu');
  w.toggleKebab(ev, 'newClientMenu');
  assert.strictEqual(open(), 'newClientMenu', 'only one menu at a time');
  assert.strictEqual(d.getElementById('tb').getAttribute('aria-expanded'), 'true');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(open(), '');
  assert.strictEqual(d.getElementById('tb').getAttribute('aria-expanded'), 'false');
  w.toggleKebab(ev, 'newClientMenu');
  d.body.click();
  assert.strictEqual(open(), '', 'a click elsewhere closes it');
});
