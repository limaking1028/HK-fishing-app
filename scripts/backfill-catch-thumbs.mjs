#!/usr/bin/env node
/**
 * One-time backfill script for Supabase Free tier:
 * Generates lightweight 240px JPEG thumbnails for existing catch-photos
 * at `{userId}/thumbs/{filename}` so leaderboard & feed cards load 20-50x faster.
 *
 * Usage:
 *   npm install --no-save sharp
 *   SUPABASE_URL="https://<ref>.supabase.co" \
 *   SUPABASE_SERVICE_ROLE_KEY="<service_role_key>" \
 *   node scripts/backfill-catch-thumbs.mjs
 */

import sharp from 'sharp';

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = 'catch-photos';
const THUMB_EDGE = 240;
const THUMB_QUALITY = 78;

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const headers = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`
};

async function listFolder(prefix = '') {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } })
  });
  if (!res.ok) throw new Error(`list(${prefix}) failed: ${res.status}`);
  return res.json();
}

async function run() {
  const roots = await listFolder('');
  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const folder of roots) {
    if (!folder.name || folder.id) continue; // only user folders
    const uid = folder.name;
    const files = await listFolder(uid);
    const existingThumbs = new Set(
      (await listFolder(`${uid}/thumbs`).catch(() => [])).map(f => f.name)
    );

    for (const f of files) {
      if (!f.id || !/\.(jpe?g|png|webp)$/i.test(f.name)) continue;
      if (existingThumbs.has(f.name)) { skipped++; continue; }

      const origPath = `${uid}/${f.name}`;
      const thumbPath = `${uid}/thumbs/${f.name}`;
      try {
        const dl = await fetch(`${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${encodeURI(origPath)}`);
        if (!dl.ok) { failed++; continue; }
        const buf = Buffer.from(await dl.arrayBuffer());
        const thumbBuf = await sharp(buf)
          .rotate()
          .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
          .toBuffer();

        const up = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(thumbPath)}`, {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'image/jpeg',
            'Cache-Control': '31536000',
            'x-upsert': 'true'
          },
          body: thumbBuf
        });
        if (!up.ok) throw new Error(`upload ${up.status}`);
        created++;
        if (created % 20 === 0) console.log(`Progress: created=${created}, skipped=${skipped}, failed=${failed}`);
      } catch (err) {
        failed++;
        console.warn(`Failed ${origPath}:`, err.message);
      }
    }
  }
  console.log(`Done! created=${created}, skipped=${skipped}, failed=${failed}`);
}

run().catch(err => { console.error(err); process.exit(1); });
