const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { transform } = require('../scripts/ios/transform');
const html = fs.readFileSync('index.html','utf8');

const fixture = { env:'test', ref:'qyijyrcbzalvqiautvjf' };
test('community enabled only for sealed iOS test artifact; existing share stays separate', () => {
  const demo = transform('index.html', html, fixture);
  assert.ok(demo.includes('data-community-catch'), 'missing community entry');
  assert.ok(demo.includes('data-share-id'));
  assert.ok(demo.includes('hkf-community.js'));
  for (const env of [{env:'prod', ref:'lucizjohiycxdynrkjus'}, {env:'test',ref:'wrong'}]) {
    assert.ok(!transform('index.html', html, env).includes('hkf-community.js'));
  }
});

function api() { return require('../scripts/ios/community'); }
const id = 'cafebabe-0000-4000-8000-000000000001';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4ioAAAAASUVORK5CYII=', 'base64');
test('PNG from canvas is reduced to IHDR, IDAT and IEND, excluding EXIF/text and trailing data', () => {
  const tag = Buffer.concat([Buffer.from([0,0,0,3]), Buffer.from('eXIfGPS'), Buffer.alloc(4)]);
  const input = Buffer.concat([png.subarray(0,33), tag, png.subarray(33)]);
  assert.deepEqual(Buffer.from(api().stripPng(input)), png);
  assert.throws(() => api().stripPng(Buffer.concat([input, Buffer.from('trailing')])), /PNG/);
  assert.throws(() => api().stripPng(Buffer.from('not PNG')), /PNG/);
});

test('preview reads without publishing; confirmation sends only the approved snapshot fields', async () => {
  const calls = [];
  const photoUrl = 'https://qyijyrcbzalvqiautvjf.supabase.co/storage/v1/object/public/catch-photos/owner/path.png';
  const client = api().createClient({rpc: async (name,args) => {calls.push([name,args]); return {data:name==='community_catch_preview' ? {species:'黃腳鱲',weight:1.25,photo_url:photoUrl,notes:'PRIVATE',latitude:22} : id};}},
    async () => png.toString('base64'));
  const draft = await client.preview(id);
  assert.deepEqual(calls, [['community_catch_preview',{p_catch:id}]]);
  assert.deepEqual(Object.keys(draft).sort(), ['id','photo','photoUrl','species','weight']);
  const postId=await client.publish(draft,' 好開心 ');
  assert.equal(postId,id);
  assert.deepEqual(calls[1], ['community_catch_publish',{p_catch:id,p_species:'黃腳鱲',p_weight:1.25,p_source:photoUrl,p_png:png.toString('base64'),p_caption:'好開心'}]);
});

test('photo error fails closed and raw network error is not shown', async () => {
  const client = api().createClient({rpc: async () => ({error:{message:'PRIVATE'}})}, async()=>{throw Error('do not fetch')});
  await assert.rejects(client.preview(id), error => !error.message.includes('PRIVATE'));
});
