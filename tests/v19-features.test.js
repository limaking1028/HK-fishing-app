'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Phase 3 slimming: index.html removes 500KB inline tide JSON and sw.js caches all 67 fish/atlas webp + tide-data.js', () => {
  const html = read('index.html');
  assert.ok(!html.includes('id="tide-data-json"'), 'index.html should not contain inline tide-data-json');
  assert.ok(html.includes('./lib/tide-data.js?v=2027'), 'index.html should load external lib/tide-data.js');
  assert.ok(Buffer.byteLength(html) < 700_000, 'index.html should stay slim (<700KB)');

  const sw = read('sw.js');
  assert.ok(sw.includes('./lib/tide-data.js?v=2027'), 'sw.js should cache tide-data.js');
  const spMatch = html.match(/const FISH_SPECIES = \[([\s\S]*?)\];/)[1];
  const refs = [
    ...[...spMatch.matchAll(/"?photo"?\s*:\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...spMatch.matchAll(/"?atlasIllustration"?\s*:\s*['"]([^'"]+)['"]/g)].map(m => m[1])
  ];
  const unique = [...new Set(refs)];
  const missing = unique.filter(r => !sw.includes('./' + r + '.webp'));
  assert.deepEqual(missing, [], 'All 67 fish/atlas images must be cached in sw.js');
});

test('Phase 3 analytics: restored carpool/AI entry tracking and V1.9 funnel keys synced across SQL and admin dashboard', () => {
  const comm = read('lib/community.js');
  assert.ok(comm.includes("carpool_from_home") && comm.includes("carpool_from_community") && comm.includes("carpool_from_merchant"));
  const col = read('lib/ai-collector.js');
  assert.ok(col.includes("trackEntryClick('ai_from_home')"));

  const mig = read('supabase/migrations/migration-v237-entry-analytics-v19.sql');
  const rb = read('supabase/migrations/rollback-v237-entry-analytics-v19.sql');
  const dash = read('lib/admin-dashboard.js');
  for (const key of ['ai_home_open', 'ai_home_to_record', 'ai_home_donate_sample', 'map_public_spot_open', 'map_spot_start_trip', 'map_spot_nav']) {
    assert.ok(mig.includes(`'${key}'`), `migration-v237 missing ${key}`);
    assert.ok(rb.includes(`'${key}'`), `rollback-v237 missing ${key}`);
    assert.ok(dash.includes(`'${key}'`), `admin-dashboard missing ${key}`);
  }
});

test('Phase 4.1 Home AI Quick Scan: adoptExternalResult populates record session without re-calling AI', () => {
  const sandbox = {
    window: {},
    document: { getElementById: () => null, createElement: () => ({ setAttribute() {}, style: {} }), body: { appendChild() {} } },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: {},
    console
  };
  vm.runInNewContext(read('lib/ai-identify.js'), sandbox);
  let appliedIdx = null;
  let fetchCalled = 0;
  sandbox.fetch = () => { fetchCalled++; throw new Error('Should not fetch on adoptExternalResult'); };
  sandbox.window.aiIdentifyLib.init({
    sb: {},
    getUser: () => ({ id: 'u1' }),
    getSpecies: () => [{ name: '黃腳鱲' }, { name: '泥鯭' }, { name: '其他', custom: true }],
    applySpeciesIndex: (idx) => { appliedIdx = idx; },
    isTutorial: () => false
  });
  sandbox.window.aiIdentifyLib.adoptExternalResult({
    file: { name: 'fish.jpg' },
    logId: 'log-123',
    result: { log_id: 'log-123', candidates: [{ species_name: '黃腳鱲', in_catalog: true, confidence: 'high' }] },
    candidate: { species_name: '黃腳鱲', in_catalog: true, confidence: 'high' }
  });
  const st = sandbox.window.aiIdentifyLib.getState();
  assert.equal(fetchCalled, 0);
  assert.equal(appliedIdx, 0);
  assert.equal(st.session.status, 'result');
  assert.equal(st.session.logId, 'log-123');
  assert.equal(st.session.appliedSpecies, '黃腳鱲');
});

test('Phase 4.2 Public Spots Map: 30 curated fallback spots match migration-v238 seed & valid HK coordinates/stations', () => {
  const sandbox = { window: {}, document: {}, localStorage: { getItem: () => null, setItem() {} }, navigator: {}, console };
  vm.runInNewContext(read('lib/spots-map.js'), sandbox);
  const spots = sandbox.window.spotsMapLib.getFallbackSpots();
  assert.equal(spots.length, 30, 'Should have 30 curated HK public spots');

  const tideData = JSON.parse(read('lib/tide-data.json'));
  const validStations = new Set(Object.keys(tideData.stations));
  const mig = read('supabase/migrations/migration-v238-public-spots.sql');
  const rb = read('supabase/migrations/rollback-v238-public-spots.sql');

  for (const s of spots) {
    assert.ok(s.lat >= 22.15 && s.lat <= 22.56, `${s.slug} lat out of HK bounds: ${s.lat}`);
    assert.ok(s.lng >= 113.85 && s.lng <= 114.45, `${s.slug} lng out of HK bounds: ${s.lng}`);
    assert.ok(validStations.has(s.nearest_tide_station), `${s.slug} invalid tide station: ${s.nearest_tide_station}`);
    assert.ok(mig.includes(`'${s.slug}'`), `migration-v238 missing seed slug ${s.slug}`);
  }

  // Verify privacy threshold & admin guards in SQL
  assert.ok(mig.includes('st.total_catches >= 10'), 'SQL must enforce >= 10 catches threshold');
  assert.ok(mig.includes('st.distinct_anglers >= 3'), 'SQL must enforce >= 3 distinct anglers threshold');
  assert.ok(mig.includes("coalesce(c.is_test, false) = false"), 'SQL must exclude test catches');
  assert.ok(mig.includes('public.founders_excluded'), 'SQL must exclude test accounts');
  assert.ok(rb.includes('drop table if exists public.public_spots'), 'Rollback must drop public_spots');
});
