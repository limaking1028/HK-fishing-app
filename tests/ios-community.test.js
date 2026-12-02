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
test('preview is read-only; confirm does not send photo bytes or a source URL', async () => {
  const calls = [];
  const revision = '1'.repeat(64);
  const client = api().createClient({rpc: async () => assert.fail('preview or confirm must not call an old or privileged RPC'),
    functions:{invoke:async (name,{body}) => {calls.push([name,body]); return {data:body.action==='preview' ?
      {species:'黃腳鱲',weight:1.25,photo:png.toString('base64'),revision,photo_url:'PRIVATE',latitude:22} : {id}};}}});
  const draft = await client.preview(id);
  assert.deepEqual(calls, [['community-catch-photo',{action:'preview',catchId:id}]]);
  assert.deepEqual(Object.keys(draft).sort(), ['id','photo','revision','species','weight']);
  assert.equal(await client.publish(draft,' 好開心 '),id);
  assert.deepEqual(calls[1], ['community-catch-photo',{action:'publish',catchId:id,revision,caption:'好開心'}]);
});

test('photo error fails closed and raw network error is not shown', async () => {
  const client = api().createClient({functions:{invoke:async () => ({error:{message:'PRIVATE'}})}});
  await assert.rejects(client.preview(id), error => !error.message.includes('PRIVATE'));
});

test('SQL checks the database-level marker before changes; ordinary accounts cannot write photo bytes', () => {
  const sql = fs.readFileSync('migration-ios-community-test-only.sql','utf8');
  const guard = sql.split(/create schema/i)[0];
  assert.match(guard, /pg_catalog\.pg_db_role_setting/i);
  assert.match(guard, /setrole\s*=\s*0/i);
  assert.match(guard, /current_database\(\)/i);
  assert.match(guard, /raise exception/i);
  assert.match(guard, /fishport_community_project_ref=qyijyrcbzalvqiautvjf/);
  assert.doesNotMatch(guard, /current_setting|ALTER DATABASE|SET LOCAL/i);
  assert.match(sql, /grant execute on function public\.community_catch_source[^;]+to service_role;/i);
  assert.doesNotMatch(sql, /grant execute[^;]+community_catch_publish[^;]+to authenticated;/i);
});
