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

test('Phase 4.3 Fishing Pulse: weather past_days=1 parsing, 7-day forecast delta, 3-tier hot spot & v239 SQL guards', () => {
  const mig239 = read('supabase/migrations/migration-v239-fishing-pulse.sql');
  const rb239 = read('supabase/migrations/rollback-v239-fishing-pulse.sql');
  assert.ok(mig239.includes('create or replace function public.hk_fishing_pulse()'));
  assert.ok(mig239.includes('having count(*) >= 5 and count(distinct user_id) >= 2'));
  assert.ok(mig239.includes('r.catch_count >= 10 and r.angler_count >= 3'));
  assert.ok(mig239.includes('top_spots_30d'));
  assert.ok(mig239.includes('public.public_spots'));
  assert.ok(mig239.includes('public.founders_excluded'));
  assert.ok(rb239.includes('drop function if exists public.hk_fishing_pulse()'));

  const sandbox = { window: {}, document: {}, localStorage: { getItem: () => null, setItem() {} }, navigator: {}, console };
  vm.runInNewContext(read('lib/weather.js'), sandbox);
  vm.runInNewContext(read('lib/fishing-pulse.js'), sandbox);

  // Verify weather parseWeather keeps daily starting today and extracts yesterday
  const parsed = sandbox.window.weatherLib.parseWeather({
    current: { time: '2027-01-02T10:00', temperature_2m: 21, wind_speed_10m: 8, weather_code: 1, precipitation: 0, pressure_msl: 1016 },
    hourly: {
      time: ['2027-01-01T10:00', '2027-01-02T10:00', '2027-01-02T11:00'],
      temperature_2m: [18, 21, 22],
      precipitation: [5, 0, 0],
      wind_speed_10m: [38, 8, 9],
      wind_direction_10m: [45, 90, 90],
      weather_code: [63, 1, 1]
    },
    daily: {
      time: ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'],
      weather_code: [63, 1, 0, 2, 3, 61, 1, 0],
      temperature_2m_max: [19, 23, 24, 22, 21, 20, 22, 24],
      temperature_2m_min: [15, 18, 19, 17, 16, 15, 17, 18],
      precipitation_probability_max: [85, 10, 5, 20, 30, 75, 15, 10],
      wind_speed_10m_max: [42, 12, 10, 18, 22, 35, 14, 11]
    }
  });
  assert.equal(parsed.yesterday.date, '2027-01-01');
  assert.equal(parsed.daily.length, 7);
  assert.equal(parsed.daily[0].date, '2027-01-02');
  assert.equal(parsed.hours.length, 2);

  const fp = sandbox.window.fishingPulseLib;
  const fc = fp.computeForecast(parsed);
  assert.equal(fc.days.length, 7);
  assert.ok(fc.today.score > fc.yesterdayScore, 'Calm clear today should outscore windy rainy yesterday');
  assert.equal(fc.delta.cls, 'is-up');

  // 3-tier hot spot fallback
  const dummySpots = [{ slug: 'stanley-blake-pier', name_zh: '赤柱卜公碼頭' }, { slug: 'pak-shek-kok-zone', name_zh: '白石角海濱長廊釣魚區（大埔）' }];
  const t1 = fp.resolveHotSpot({ hot_spot_yesterday: { slug: 'pak-shek-kok-zone', name_zh: '白石角', catch_count: 8, angler_count: 3 } }, dummySpots, fc);
  assert.equal(t1.tier, 'yesterday');
  const t2 = fp.resolveHotSpot({ hot_spot_30d: { slug: 'stanley-blake-pier', name_zh: '赤柱', catch_count: 15, angler_count: 5 } }, dummySpots, fc);
  assert.equal(t2.tier, 'month');
  const t3 = fp.resolveHotSpot({}, dummySpots, fc);
  assert.equal(t3.tier, 'weather_pick');

  // 3-tier Top 3 Spots: 30d -> all-time -> cold-start recommended (every item has goldenWindow)
  const sampleSpots = [
    { slug: 'lamma-yung-shue-wan', name_zh: '南丫島榕樹灣', nearest_tide_station: 'QUB', typical_species: ['黃腳鱲', '石狗公'] },
    { slug: 'central-promenade-zone', name_zh: '中環海濱長廊釣魚區', nearest_tide_station: 'QUB', typical_species: ['黃腳鱲', '泥鯭'] },
    { slug: 'tsuen-wan-park-zone', name_zh: '荃灣海濱公園釣魚區', nearest_tide_station: 'TPK', typical_species: ['烏頭', '黃腳鱲'] }
  ];
  const spotsCold = fp.resolveTopSpots({}, sampleSpots, fc);
  assert.equal(spotsCold.mode, 'recommended');
  assert.equal(spotsCold.items.length, 3);
  assert.ok(spotsCold.items.every(x => typeof x.goldenWindow === 'string' && x.goldenWindow.length > 0));
  assert.ok(spotsCold.items.every(x => typeof x.metaText === 'string' && x.metaText.length > 0));

  const spotsSmallLive = fp.resolveTopSpots({
    top_spots_30d: [{ slug: 'tsuen-wan-park-zone', name_zh: '荃灣海濱公園釣魚區', catch_count: 8, angler_count: 3, top_species: ['黃腳鱲'] }]
  }, sampleSpots, fc);
  assert.equal(spotsSmallLive.items[0].badgeText, '熱門實釣', 'Live spot with <20 catches must not show tiny count');

  const spotsAllTime = fp.resolveTopSpots({
    top_spots_30d: [],
    top_spots_all_time: [{ slug: 'central-promenade-zone', name_zh: '中環海濱長廊釣魚區', catch_count: 64, angler_count: 12, top_species: ['黃腳鱲', '泥鯭'] }]
  }, sampleSpots, fc);
  assert.equal(spotsAllTime.mode, 'all_time');
  assert.equal(spotsAllTime.items.length, 3);
  assert.equal(spotsAllTime.items[0].badgeText, '64 條');

  const spotsLive = fp.resolveTopSpots({
    top_spots_30d: [{ slug: 'tsuen-wan-park-zone', name_zh: '荃灣海濱公園釣魚區', catch_count: 28, angler_count: 6, top_species: ['黃腳鱲', '烏頭'] }]
  }, sampleSpots, fc);
  assert.equal(spotsLive.mode, 'live');
  assert.equal(spotsLive.items.length, 3);
  assert.equal(spotsLive.items[0].badgeText, '28 條');
  assert.ok(mig239.includes('top_spots_30d') && mig239.includes('top_spots_all_time') && mig239.includes('top_species_all_time'), 'migration-v239 must return 30d and all_time top spots/species');

  // 3-tier Top 3 species: 30d -> all-time -> seasonal fallback (displays % share, not small counts)
  const seasonal = fp.resolveTopSpecies({ top_species_unlocked: false, all_time_species_unlocked: false }, '2027-01-02');
  assert.equal(seasonal.mode, 'seasonal');
  assert.equal(seasonal.items.length, 3);
  const allTimeSp = fp.resolveTopSpecies({
    top_species_unlocked: false,
    all_time_species_unlocked: true,
    top_species_all_time: [{ species: '黃腳鱲', count: 142, share_pct: 40 }]
  }, '2027-01-02');
  assert.equal(allTimeSp.mode, 'all_time');
  assert.ok(allTimeSp.note.includes('佔比'));
  const live = fp.resolveTopSpecies({ top_species_unlocked: true, sample_catches_30d: 18, top_species_30d: [{ species: '黃腳鱲', count: 8, share_pct: 44 }] }, '2027-01-02');
  assert.equal(live.mode, 'live');
  assert.ok(live.note.includes('佔比'));
});

test('migration-v240 enables whatsapp_share AI +2 bonus, analytics keys, storage cleanup, and Apple Review safe mode (bonus=0)', () => {
  const mig240 = read('supabase/migrations/migration-v240-ai-share-bonus.sql');
  const rb240 = read('supabase/migrations/rollback-v240-ai-share-bonus.sql');
  const dash = read('lib/admin-dashboard.js');
  const adminHtml = read('admin.html');
  const indexHtml = read('index.html');
  assert.ok(mig240.includes("'whatsapp_share'"), 'migration-v240 must allow whatsapp_share bonus type');
  assert.ok(mig240.includes('create or replace function public.ai_identify_claim_bonus'), 'migration-v240 must update ai_identify_claim_bonus RPC');
  assert.ok(mig240.includes('pg_constraint'), 'migration-v240 must drop old check constraint dynamically for idempotency');
  assert.ok(mig240.includes("'ai_share_wa_poster'") && mig240.includes("'ai_share_wa_bonus'"), 'migration-v240 must add AI WhatsApp share analytics keys');
  assert.ok(dash.includes("'ai_share_wa_poster'") && dash.includes("'ai_share_wa_bonus'"), 'admin-dashboard must show AI WhatsApp share analytics keys');
  assert.ok(mig240.includes('bonus_whatsapp_share') && adminHtml.includes('bonus_whatsapp_share'), 'admin overview SQL and UI must include bonus_whatsapp_share');
  assert.ok(mig240.includes('prepare_account_storage_cleanup') && indexHtml.includes("removeFolder('community-post-photos', uid)"), 'account deletion must prepare cleanup and remove community-post-photos');
  assert.ok(!indexHtml.includes("removeFolder('community-photos', uid)"), 'legacy wrong bucket community-photos must be removed');
  assert.ok(mig240.includes('set bonus_unlock_amount = 0'), 'migration-v240 must enable Apple Review safe mode (bonus=0)');
  assert.ok(rb240.includes('create or replace function public.ai_identify_claim_bonus') && rb240.includes('set bonus_unlock_amount = 2'), 'rollback-v240 must restore RPC and bonus_unlock_amount=2');
});

test('push opt-in upgrade removes permanent silence cap and adds Home banner + ai_scan/fishing_pulse triggers', () => {
  const pushSrc = fs.readFileSync(path.join(ROOT, 'lib/push.js'), 'utf8');
  assert.ok(!pushSrc.includes('MAX_PROMPTS'), 'push.js must not have a lifetime MAX_PROMPTS cap');
  assert.ok(!pushSrc.includes("localStorage.getItem('hk-push-asked:'"), 'push.js must not permanently block legacy hk-push-asked users');
  assert.ok(pushSrc.includes('mountHomeBanner') && pushSrc.includes('dismissHomeBanner'), 'push.js must expose Home push banner helpers');
  assert.ok(pushSrc.includes('ai_scan:') && pushSrc.includes('fishing_pulse:'), 'push.js must include ai_scan and fishing_pulse contextual prompt copy');
});

