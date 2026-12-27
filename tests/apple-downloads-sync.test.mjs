import assert from 'node:assert/strict';
import { addSegment, parseSalesSummary, replacePartitions } from '../scripts/sync-apple-downloads.mjs';

// 1. Existing Analytics Reports TSV parser check (addSegment + replacePartitions)
const analyticsTsv = [
  '\uFEFFDate\tApp Apple Identifier\tDownload Type\tCounts',
  '2026-12-23\t6829719028\tFirst-time download\t42',
  '2026-12-23\t6829719028\tRedownload\t9',
  '2026-12-23\t6829719028\tAuto-update\t100',
  '2026-12-24\t6829719028\tFirst-time download\t18',
  '2026-12-25\t6829719028\tFirst-time download\t7' // within <2 days of processingDay 2026-12-26 -> skipped
].join('\n');

const totals = new Map();
addSegment(totals, analyticsTsv, '2026-12-26');
assert.equal(totals.get('2026-12-23'), 42);
assert.equal(totals.get('2026-12-24'), 18);
assert.equal(totals.has('2026-12-25'), false);

const result = new Map();
replacePartitions(result, totals, '2026-12-26');
assert.equal(result.get('2026-12-23').first_time_total, 42);

// 2. New Sales Reports Summary TSV parser check (parseSalesSummary)
const salesTsv = [
  '\uFEFFProvider\tApple Identifier\tProduct Type Identifier\tUnits\tCountry Code',
  'APPLE\t6829719028\t1\t10\tHK',      // first-time iOS
  'APPLE\t6829719028\t1F\t25\tHK',     // first-time universal
  'APPLE\t6829719028\t1T\t3\tTW',      // first-time iPad
  'APPLE\t6829719028\tF1\t4\tHK',      // first-time macOS/universal
  'APPLE\t6829719028\t7F\t88\tHK',     // update -> excluded
  'APPLE\t6829719028\t3F\t12\tHK',     // redownload -> excluded
  'APPLE\t6829719028\tIA1\t5\tHK',     // IAP -> excluded
  'APPLE\t9999999999\t1F\t999\tHK',    // other app -> excluded
  'APPLE\t6829719028\t1F\t-2\tHK'      // negative/refund -> excluded
].join('\n');

assert.equal(parseSalesSummary(salesTsv, '2026-12-25'), 42);
assert.equal(parseSalesSummary('', '2026-12-25'), 0);

// 3. Invalid header or date rejected
assert.throws(() => parseSalesSummary('Bad\tHeader', '2026-12-25'), /Unexpected App Store Sales Summary header/);
assert.throws(() => parseSalesSummary(salesTsv, '2026-13-40'), /Invalid Apple sales report date/);

console.log('apple-downloads-sync.test.mjs passed');
