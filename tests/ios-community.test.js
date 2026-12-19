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

test('SQL checks the owner-controlled project marker bound to the current database before changes', () => {
  const sql = fs.readFileSync('migration-ios-community-test-only.sql','utf8');
  const bootstrapPath = 'supabase/preflight/fishport-community-test-marker.sql';
  const guard = sql.split(/create schema/i)[0];
  const marker = 'fishport:test-project=qyijyrcbzalvqiautvjf;database-oid=';
  assert.match(guard, /pg_catalog\.obj_description\(n\.oid,\s*'pg_namespace'\)/i);
  assert.match(guard, /n\.nspname\s*=\s*'fishport_test_guard'/i);
  assert.match(guard, /n\.nspowner\s*=\s*d\.datdba/i);
  assert.match(guard, /current_database\(\)/i);
  assert.match(guard, /pg_catalog\.pg_has_role\(current_user,\s*d\.datdba,\s*'USAGE'\)/i);
  assert.ok(guard.includes(`'${marker}' || d.oid::text`));
  assert.match(guard, /raise exception/i);
  assert.doesNotMatch(sql, /current_setting|ALTER DATABASE|SET LOCAL|create schema fishport_test_guard|comment on schema/i);
  const bootstrap = fs.readFileSync(bootstrapPath,'utf8');
  assert.match(bootstrap.split(/create schema/i)[0], /pg_catalog\.pg_has_role\(current_user,\s*database_owner,\s*'USAGE'\)/i);
  assert.match(bootstrap, /CREATE SCHEMA fishport_test_guard AUTHORIZATION %I/i);
  assert.match(bootstrap, /revoke all on schema fishport_test_guard from public, anon, authenticated, service_role/i);
  assert.match(bootstrap, /COMMENT ON SCHEMA fishport_test_guard IS %L/i);
  assert.ok(bootstrap.includes(`'${marker}' || database_oid::text`));
  assert.doesNotMatch(bootstrap, /alter database|set local|create schema if not exists/i);
});

test('ordinary accounts cannot write photo bytes', () => {
  const sql = fs.readFileSync('migration-ios-community-test-only.sql','utf8');
  assert.match(sql, /grant execute on function public\.community_catch_source[^;]+to service_role;/i);
  assert.doesNotMatch(sql, /grant execute[^;]+community_catch_publish[^;]+to authenticated;/i);
});
