const assert = require('node:assert/strict');
const { test } = require('node:test');
const trips = require('../lib/trips');
const myStats = require('../lib/myStats');
global.window = {};
const leaderboard = require('../lib/leaderboard');
delete global.window;

const HOUR = 3600000;
const start = Date.parse('2026-11-27T18:00:00Z');
const iso = at => new Date(at).toISOString();
const trip = { id: 'trip', startedAt: iso(start) };
const fish = { tripId: trip.id, createdAt: iso(start + HOUR), weight: null, species: '泥鯭' };

test('supplement deadline uses the 12h cap on open and late-ended trips', () => {
  assert.equal(trips.autoEndMs(trip), start + 12 * HOUR);
  assert.equal(trips.supplementDeadlineMs(fish, trip), start + 17 * HOUR);
  assert.equal(trips.supplementDeadlineMs(fish, { ...trip, endedAt: iso(start + 13 * HOUR) }), start + 17 * HOUR);
});

test('supplement deadline starts at the later of creation and actual end', () => {
  const ended = { started_at: iso(start), ended_at: iso(start + 2 * HOUR) };
  assert.equal(trips.supplementDeadlineMs(fish, ended), start + 7 * HOUR);
  assert.equal(trips.supplementDeadlineMs({ created_at: iso(start + 3 * HOUR) }, ended), start + 8 * HOUR);
  assert.equal(trips.supplementDeadlineMs(fish), start + 6 * HOUR);
  assert.equal(trips.supplementDeadlineMs({}, ended), start + 7 * HOUR);
});

test('supplement countdown shows whole minutes and marks times after the deadline', () => {
  assert.equal(trips.supplementLeftText(5 * HOUR - 60000), '補資料剩 4 小時 59 分');
  assert.equal(trips.supplementLeftText(HOUR - 60000), '補資料剩 59 分');
  assert.equal(trips.supplementLeftText(0), '補資料剩 0 分');
  assert.equal(trips.supplementLeftText(-1), '已截止');
});

test('missing weights still count as catches without contributing to totals or records', () => {
  const fish2 = { ...fish, weight: 0.623, species: '黑鱲' };
  assert.equal(trips.summarizeTripCatches(trip, [fish]).totalWeight, null);
  const summary = trips.summarizeTripCatches(trip, [fish, fish2]);
  assert.deepEqual([summary.count, summary.speciesCount, summary.totalWeight], [2, 2, 0.623]);
  const stats = myStats.compute([fish, fish2].map(c => ({ ...c, isMine: true, date: '2026-11-28' })), []);
  assert.equal(stats.totalKg, 0.623);
  assert.equal(stats.species.find(x => x.name === fish.species).maxKg, null);
});

test('stats show up to three leading spots and species and the latest calendar months', () => {
  const catches = [
    ['2026-06', '泥鯭', '甲', 2],
    ['2026-07', '黑鱲', '乙', 5],
    ['2026-09', '火點', '丙', 3],
    ['2026-11', '石狗公', '丁', 7],
    ['2026-05', '黃腳鱲', '戊', 1]
  ].flatMap(([month, species, spot, count]) =>
    Array.from({ length: count }, () => ({ isMine: true, date: month + '-01', species, spot }))
  );
  const compute = rows => myStats.compute(rows, [], { nowMs: start });
  const stats = compute(catches);
  assert.deepEqual(stats.spots.map(x => x.name), ['丁', '乙', '丙']);
  assert.deepEqual(stats.species.map(x => x.name), ['石狗公', '黑鱲', '火點']);
  assert.deepEqual(stats.monthly.map(x => [x.key, x.n]), [['2026-09', 3], ['2026-10', 0], ['2026-11', 7]]);
  const empty = [
    { key: '2026-09', label: '9月', n: 0 },
    { key: '2026-10', label: '10月', n: 0 },
    { key: '2026-11', label: '11月', n: 0 }
  ];
  assert.deepEqual(compute(catches.slice(0, 2)).monthly, empty);
  assert.deepEqual(compute([]).monthly, empty);
  assert.deepEqual(compute(catches.filter(c => c.date.startsWith('2026-11'))).monthly,
    [empty[0], empty[1], { ...empty[2], n: 7 }]);
});

test('monthly catches use the Hong Kong calendar across years and exclude demos and other owners', () => {
  const own = { isMine: true };
  const rows = [
    { ...own, date: '2026-11-15' },
    { ...own, date: '2026-12-01' },
    { ...own, date: '2026-12-31' },
    { ...own, date: '2027-01-01', isDemo: true },
    { date: '2027-01-01', isMine: false }
  ];
  const stats = myStats.compute(rows, [], { nowMs: Date.parse('2026-12-31T16:00:00Z') });
  assert.deepEqual(stats.monthly, [
    { key: '2026-11', label: '11月', n: 1 },
    { key: '2026-12', label: '12月', n: 2 },
    { key: '2027-01', label: '1月', n: 0 }
  ]);
});

test('supplement urgency changes immediately below an hour and after expiration', () => {
  for (const [left, urgency] of [[-1, 'closed'], [0, 'soon'], [HOUR - 1, 'soon'],
    [HOUR, 'open'], [5 * HOUR - 60000, 'open']]) {
    assert.equal(trips.supplementUrgency(left), urgency);
  }
});

test('leaderboard accepts omitted weight, rejects zero and negative weights', () => {
  const data = { hasPhoto: true, photoAgeSec: 120, latitude: 22.28, longitude: 114.15, date: '2026-11-28', species: '泥鯭' };
  const check = c => leaderboard.check(c, '2026-11-28');
  assert.deepEqual(check({ ...data, weight: null }), { eligible: true, reasons: [] });
  assert.deepEqual(check({ ...data, weight: 0 }).reasons, ['weight_invalid']);
  assert.deepEqual(check({ ...data, weight: -1 }).reasons, ['weight_invalid']);
  assert.deepEqual(check({ ...data, weight: 2 }), { eligible: true, reasons: [] });
  assert.deepEqual(check({ ...data, weight: null, hasPhoto: false }).reasons, ['no_photo']);
});

test('supplement missing fields use the same checks for complete and partial catches', () => {
  const complete = { weight: 0.65, length: 25, proofPath: 'fixture.jpg' };
  for (const [fields, missing] of [
    [{}, []],
    [{ weight: null }, ['重量']],
    [{ weight: NaN }, ['重量']],
    [{ weight: Infinity }, ['重量']],
    [{ weight: '0.65' }, ['重量']],
    [{ length: 0 }, ['長度']],
    [{ proofPath: '' }, ['磅相']],
    [{ weight: undefined, length: undefined, proofPath: undefined }, ['重量', '長度', '磅相']],
  ]) {
    assert.deepEqual(trips.catchMissingFields({ ...complete, ...fields }), missing);
  }
});

test('trip catch review status uses complete proof, eligibility and explicit approval', () => {
  const completed = { weight: 0.65, proofPath: 'fixture.jpg' };
  for (const [fields, expected] of [
    [{ weight: null }, 'supplement'],
    [{ proofPath: null }, 'supplement'],
    [{ eligible: true }, 'pending'],
    [{ eligible: false, eligibleReason: 'admin_excluded' }, 'rejected'],
    [{ eligible: false, eligibleReason: 'photo_not_fresh' }, null],
    [{ eligible: null }, null],
    [{ lbApproved: true }, 'approved'],
  ]) {
    assert.equal(trips.catchReviewStatus({ ...completed, ...fields }), expected);
  }
});
