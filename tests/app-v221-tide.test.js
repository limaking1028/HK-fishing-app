const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

process.env.TZ = 'Asia/Hong_Kong';
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tideData = read('index.html').match(/id="tide-data-json" type="application\/json">([^<]+)<\/script>/)[1];
const window = { dispatchEvent() {} };
vm.runInNewContext(read('lib/tides.js'), {
  window,
  document: { getElementById: () => ({textContent: tideData}) },
  fetch: async file => ({ ok: true, json: () => JSON.parse(read(file)) }),
  Event
});
const { tideRangeInfo, nextTideInfo, tideAwayText } = window.tidesLib;

test('tide ranges use the same thresholds and missing-data labels for all disclosures', () => {
  for (const [day, cls, text] of [
    [undefined, 'none', '暫無預報'],
    [{hasData: false}, 'none', '暫無預報'],
    [{hasData: true, complete: false, range: null}, 'none', '只得單一潮'],
    [{hasData: true, complete: true, range: 0.99}, 'sm', '小潮 0.99m'],
    [{hasData: true, complete: true, range: 1}, 'md', '中潮 1.00m'],
    [{hasData: true, complete: true, range: 1.5}, 'lg', '大潮 1.50m']
  ]) {
    const result = tideRangeInfo(day);
    assert.deepEqual([result.cls, result.text], [cls, text]);
  }
});

test('next tide selects the earliest event across midnight and formats its delay', () => {
  const now = Date.parse('2026-12-31T23:55:00+08:00');
  const nextLow = {ms: now + 35 * 60000, height: 0.5};
  const nextHigh = {ms: now + 400 * 60000, height: 2.5};
  const early = nextTideInfo({nextLow, nextHigh}, now);
  assert.deepEqual([early.type, early.ms, early.height, tideAwayText(early.minutesAway)],
    ['low', nextLow.ms, 0.5, '35 分鐘後']);
  assert.equal(nextTideInfo({nextLow: null, nextHigh}, now).type, 'high');
  assert.equal(tideAwayText(nextTideInfo({nextLow: null, nextHigh}, now).minutesAway), '7 小時後');
  assert.equal(nextTideInfo({nextLow, nextHigh: null}, now).type, 'low');
  assert.equal(nextTideInfo({nextLow: null, nextHigh: null}, now), null);
  assert.equal(tideAwayText(0.5), '即將');
  assert.equal(tideAwayText(60), '1 小時後');
});

test('all 12 stations have November and cross-year data and handle dates outside coverage', async () => {
  const tides = window.tidesLib;
  await tides.ready;
  const stations = tides.getAllStations();
  assert.equal(stations.length, 12);
  for (const [date, available] of [
    ['2026-11-15T11:30:00+08:00', true],
    ['2026-11-28T16:00:00+08:00', true],
    ['2026-12-31T23:30:00+08:00', true],
    ['2027-12-31T23:30:00+08:00', null],
    ['2028-01-03T11:30:00+08:00', false]
  ]) {
    tides.setNowForTest(Date.parse(date));
    for (const {code} of stations) {
      const now = tides.now();
      const forecast = tides.getForecastDays(code, now, 5);
      const current = tides.getCurrentTide(code, now);
      const next = nextTideInfo(current, now);
      assert.equal(forecast.length, 5);
      assert.ok(forecast.every(day => !/NaN|undefined/.test(tideRangeInfo(day).text)), code);
      if (available === true) {
        assert.ok(forecast.every(day => day.hasData), code + ' ' + date);
        for (const day of forecast) {
          if (day.complete) assert.ok(Number.isFinite(day.range), code + ' ' + date);
          else assert.equal(tideRangeInfo(day).text, '只得單一潮', code + ' ' + date);
        }
        assert.ok(Number.isFinite(current.height) && next && Number.isFinite(next.minutesAway), code + ' ' + date);
      } else {
        assert.ok(forecast.slice(1).every(day => tideRangeInfo(day).text === '暫無預報'), code);
        if (available === false) {
          assert.equal(current.height, null, code);
          assert.equal(next, null, code);
        }
      }
    }
  }
  assert.equal(tideRangeInfo(tides.getForecastDays('QUB', Date.parse('2026-11-28T16:00:00+08:00'), 5)[1]).text, '中潮 1.07m');
});
