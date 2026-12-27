import { createPrivateKey, sign } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const APP_ID = '6829719028';
const APPLE = 'https://api.appstoreconnect.apple.com';
const dayOffset = (day, amount) => new Date(Date.parse(day) + amount * 86400000).toISOString().slice(0, 10);
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') && Number.isFinite(Date.parse(day)) && dayOffset(day, 0) === day;
const required = key => {
  if (!process.env[key]) throw new Error('Missing setting '+key);
  return process.env[key];
};

function appleToken() {
  const now = Math.floor(Date.now()/1000);
  const base = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = base({alg:'ES256', kid:required('APPLE_KEY_ID'), typ:'JWT'});
  const payload = base({iss:required('APPLE_ISSUER_ID'), iat:now, exp:now+600, aud:'appstoreconnect-v1'});
  const key = createPrivateKey(required('APPLE_PRIVATE_KEY'));
  const signature = sign('sha256', Buffer.from(header+'.'+payload), {key, dsaEncoding:'ieee-p1363'});
  return header+'.'+payload+'.'+signature.toString('base64url');
}

async function createReportRequests() {
  const existing = await appleList('/v1/apps/'+APP_ID+'/analyticsReportRequests?limit=200');
  for (const type of ['ONGOING','ONE_TIME_SNAPSHOT']) {
    let request = existing.find(r => r.attributes.accessType === type && !r.attributes.stoppedDueToInactivity);
    if (!request) {
      const response = await fetch(APPLE+'/v1/analyticsReportRequests', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
        headers:{Authorization:'Bearer '+appleToken(), 'Content-Type':'application/json'},
        body:JSON.stringify({data:{type:'analyticsReportRequests', attributes:{accessType:type},
          relationships:{app:{data:{type:'apps',id:APP_ID}}}}})
      });
      if (!response.ok) throw new Error('Apple report creation returned HTTP '+response.status+' for '+type);
      request = (await response.json()).data;
    }
    if (!request?.id) throw new Error('Missing Apple request ID for '+type);
    console.log(type+' '+request.id);
  }
}

async function appleList(path) {
  const result = [];
  const visited = new Set();
  let next = path;
  while (next) {
    const url = new URL(next, APPLE);
    if (url.origin !== APPLE || visited.has(url.href)) throw new Error('Invalid Apple pagination');
    visited.add(url.href);
    const res = await fetch(url, {headers:{Authorization:'Bearer '+appleToken()}, redirect:'error', signal:AbortSignal.timeout(30000)});
    if (!res.ok) throw Object.assign(new Error('Apple Analytics API returned HTTP '+res.status+' for '+url.pathname.split('/').at(-1)), {status:res.status});
    const body = await res.json();
    if (!Array.isArray(body.data)) throw new Error('Apple Analytics response did not contain a list');
    result.push(...body.data);
    next = body.links?.next;
  }
  return result;
}

export function addSegment(totals, text, processingDay, appId = APP_ID) {
  if (!validDay(processingDay)) throw new Error('Invalid Apple processing date');
  const [header, ...lines] = text.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  const columns = header.split('\t').map(s => s.trim().replaceAll('\u00a0',' '));
  const [date, id, kind, count] = ['Date','App Apple Identifier','Download Type','Counts'].map(key => columns.indexOf(key));
  if ([date,id,kind,count].some(n => n < 0)) throw new Error('Unexpected App Store Downloads header');
  for (const line of lines) {
    if (!line) continue;
    const fields = line.split('\t');
    if (fields.length !== columns.length || fields[id] !== appId || !validDay(fields[date])) {
      throw new Error('Unexpected App Store Downloads row or app identifier');
    }
    const day = fields[date];
    if (day > dayOffset(processingDay, -2)) continue;
    const prior = totals.get(day) ?? 0;
    const downloadType = fields[kind].toLowerCase().replaceAll('\u00a0',' ').trim();
    const n = downloadType === 'first-time download' ? Number(fields[count]) : 0;
    if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(prior+n) ||
        (downloadType === 'first-time download' && !/^\d+$/.test(fields[count]))) throw new Error('Invalid Apple download count');
    totals.set(day, prior+n);
  }
}

export function replacePartitions(result, totals, processingDay) {
  for (const [day, count] of totals) {
    if (!result.has(day) || result.get(day).processing_day <= processingDay) {
      result.set(day, {day, processing_day:processingDay, first_time_total:count});
    }
  }
}

async function downloadSegment(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('Invalid Apple download link');
  let data;
  try {
    const res = await fetch(url, {signal:AbortSignal.timeout(30000)});
    if (!res.ok) throw new Error();
    data = Buffer.from(await res.arrayBuffer());
  } catch {
    throw new Error('Apple report segment download failed');
  }
  return data[0] === 0x1f && data[1] === 0x8b
    ? gunzipSync(data, {maxOutputLength:32*1024*1024}).toString('utf8') : data.toString('utf8');
}

async function readReport(request, result, since) {
  const reports = await appleList('/v1/analyticsReportRequests/'+encodeURIComponent(request)+'/reports?limit=200');
  const standard = reports.filter(r => /^app (?:store )?downloads standard$/i.test(r.attributes?.name ?? ''));
  if (!standard.length) return 0;
  if (standard.length !== 1) throw new Error('More than one standard App Store Downloads report');
  const instances = await appleList('/v1/analyticsReports/'+encodeURIComponent(standard[0].id)+'/instances?filter%5Bgranularity%5D=DAILY&limit=200');
  const daily = instances.filter(i => !since || i.attributes.processingDate >= since)
    .sort((a,b) => a.attributes.processingDate.localeCompare(b.attributes.processingDate));
  let complete = 0;
  for (const instance of daily) {
    const processingDay = instance.attributes.processingDate;
    const segments = await appleList('/v1/analyticsReportInstances/'+encodeURIComponent(instance.id)+'/segments?limit=200');
    if (!segments.length) continue;
    const partition = new Map();
    for (const segment of segments) addSegment(partition, await downloadSegment(segment.attributes.url), processingDay);
    replacePartitions(result, partition, processingDay);
    complete += partition.size;
  }
  return complete;
}

const FIRST_TIME_SALES_TYPES = new Set(['1', '1F', '1T', 'F1']);

export function parseSalesSummary(text, reportDay, appId = APP_ID) {
  if (!validDay(reportDay)) throw new Error('Invalid Apple sales report date');
  const [header, ...lines] = String(text || '').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (!header) return 0;
  const columns = header.split('\t').map(s => s.trim().replaceAll('\u00a0', ' '));
  const [idCol, typeCol, unitsCol] = ['Apple Identifier', 'Product Type Identifier', 'Units']
    .map(key => columns.indexOf(key));
  if ([idCol, typeCol, unitsCol].some(n => n < 0)) {
    throw new Error('Unexpected App Store Sales Summary header');
  }
  let sum = 0;
  for (const line of lines) {
    if (!line) continue;
    const fields = line.split('\t');
    if (fields.length < columns.length) continue;
    if ((fields[idCol] || '').trim() !== appId) continue;
    const prodType = (fields[typeCol] || '').trim();
    if (!FIRST_TIME_SALES_TYPES.has(prodType)) continue;
    const rawUnits = (fields[unitsCol] || '').trim();
    if (!/^\d+$/.test(rawUnits)) continue;
    const n = Number(rawUnits);
    if (!Number.isSafeInteger(n) || n < 0) continue;
    sum += n;
  }
  return Math.max(0, sum);
}

async function readSalesDaily(result) {
  const vendor = (process.env.APPLE_VENDOR_NUMBER || '').trim();
  if (!vendor) return 0;
  const todayUtc = new Date().toISOString().slice(0, 10);
  let added = 0;
  for (const offset of [-1, -2, -3, -4]) {
    const day = dayOffset(todayUtc, offset);
    if (result.has(day)) continue;
    try {
      const qs = new URLSearchParams({
        'filter[frequency]': 'DAILY',
        'filter[reportDate]': day,
        'filter[reportSubType]': 'SUMMARY',
        'filter[reportType]': 'SALES',
        'filter[vendorNumber]': vendor
      });
      const res = await fetch(APPLE + '/v1/salesReports?' + qs.toString(), {
        headers: { Authorization: 'Bearer ' + appleToken(), Accept: 'application/a-gzip' },
        redirect: 'error',
        signal: AbortSignal.timeout(30000)
      });
      if (res.status === 404) continue;
      if (!res.ok) {
        console.warn('Apple Sales report skipped for ' + day + ': HTTP ' + res.status);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const tsv = buf[0] === 0x1f && buf[1] === 0x8b
        ? gunzipSync(buf, { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8')
        : buf.toString('utf8');
      const count = parseSalesSummary(tsv, day);
      result.set(day, { day, processing_day: todayUtc, first_time_total: count });
      added++;
    } catch (error) {
      console.warn('Apple Sales report skipped for ' + day + ': ' + (error?.message || 'unknown error'));
    }
  }
  return added;
}

async function postDays(days, snapshotReady) {
  const key = required('SUPABASE_ANON_KEY');
  const res = await fetch(new URL('/rest/v1/rpc/sync_apple_downloads', required('SUPABASE_URL')), {
    method:'POST', redirect:'error',
    headers:{apikey:key, 'Content-Type':'application/json'},
    body:JSON.stringify({p_token:required('STORE_SYNC_TOKEN'), p_days:days, p_snapshot_ready:snapshotReady}),
    signal:AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error('Apple aggregate storage returned HTTP '+res.status);
  return res.json();
}

async function main() {
  const initialized = await postDays([], false);
  const data = new Map();
  let snapshotDays = 0;
  try {
    snapshotDays = await readReport(required('APPLE_SNAPSHOT_REQUEST_ID'), data);
  } catch (error) {
    if (!initialized || ![404,410].includes(error.status)) throw error;
  }
  if (!initialized && !snapshotDays) {
    console.log('Waiting for Apple to deliver the initial historical snapshot.');
    return;
  }
  const since = dayOffset(new Date().toISOString().slice(0,10), -30);
  await readReport(required('APPLE_ONGOING_REQUEST_ID'), data, since);
  const salesFilled = await readSalesDaily(data);
  if (data.size) await postDays([...data.values()], snapshotDays > 0);
  console.log('Apple finalized daily partitions processed: '+data.size+(salesFilled?' (sales filled: '+salesFilled+')':''));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const task = process.argv.includes('--setup') ? createReportRequests : main;
  task().catch(error => { console.error(error.message); process.exitCode = 1; });
}
