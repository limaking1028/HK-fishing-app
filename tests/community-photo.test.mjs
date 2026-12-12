import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createHandler } from '../supabase/functions/community-catch-photo/handler.mjs';
const require = createRequire(import.meta.url);
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const origin = 'https://qyijyrcbzalvqiautvjf.supabase.co';
const actor = 'cafebabe-0000-4000-8000-000000000001';
const catchId = 'cafebabe-0000-4000-8000-000000000002';
const id = 'cafebabe-0000-4000-8000-000000000003';
const originalUrl = `${origin}/storage/v1/object/public/catch-photos/${actor}/source.jpg`;
const original = Buffer.from(jpeg.encode({width: 2, height: 1, data: Buffer.from([245,22,22,255,245,22,22,255])},90).data);
// TIFF GPS IFD pointer with a synthetic latitude (1 degree north).
const tiff=Buffer.alloc(80);
tiff.writeUInt16BE(0x4d4d,0); tiff.writeUInt16BE(42,2); tiff.writeUInt32BE(8,4);
tiff.writeUInt16BE(1,8);
function entry(offset,tag,type,count,value) {
  tiff.writeUInt16BE(tag,offset); tiff.writeUInt16BE(type,offset+2);
  tiff.writeUInt32BE(count,offset+4); tiff.writeUInt32BE(value,offset+8);
}
entry(10,0x8825,4,1,26);
tiff.writeUInt16BE(2,26); entry(28,1,2,2,0x4e000000); entry(40,2,5,3,56);
for (const [i,value] of [1,0,0].entries()) {
  tiff.writeUInt32BE(value,56+i*8); tiff.writeUInt32BE(1,60+i*8);
}
const fixtureExif = Buffer.concat([Buffer.from([255,225,0,tiff.length+8]),Buffer.from('Exif\0\0'),tiff]);
const tagged = Buffer.concat([original.subarray(0,2),fixtureExif,original.subarray(2)]);
function setup({url=origin, auth=true}={}) {
  const calls = [];
  let sourceUrl = originalUrl, image = tagged;
  const handler = createHandler({url, publicKey:'test-public', serviceKey:'test-service', jpeg, PNG,
    fetcher:async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      const addr=String(url); calls.push({addr,init,body});
      assert.ok(addr.startsWith(origin+'/'));
      if (addr.endsWith('/auth/v1/user')) return Response.json(auth?{id:actor}:{}, {status:auth?200:401});
      if (addr.endsWith('/rpc/community_catch_source')) {
        assert.deepEqual(body,{p_actor:actor,p_catch:catchId});
        return Response.json({photo_url:sourceUrl,species:'魚',weight:null});
      }
      if (addr===originalUrl) return new Response(image,{headers:{'content-type':'image/jpeg'}});
      if (addr.endsWith('/rpc/community_catch_publish')) return Response.json(id);
      assert.fail('unexpected fetch');
    }});
  const send = async body => {
    const response=await handler(new Request(`${origin}/functions/v1/community-catch-photo`, {
      method:'POST',headers:{Authorization:'Bearer fixture-jwt','Content-Type':'application/json'},body:JSON.stringify({catchId,...body}) }));
    return [response.status,await response.json()];
  };
  return {send,calls,repoint:(s)=>sourceUrl=s,replace:(b)=>image=b};
}
const writes = calls => calls.filter(c=>c.addr.endsWith('/rpc/community_catch_publish'));

test('decodes owned original and re-encodes only pixels; confirmation sends exactly the preview bytes', async()=>{
  const {send,calls}=setup();
  const [status,preview]=await send({action:'preview'});
  assert.equal(status,200);
  assert.deepEqual(Object.keys(preview).sort(),['photo','revision','species','weight']);
  const png=Buffer.from(preview.photo,'base64');
  assert.equal(tagged.includes('Exif'),true); assert.equal(png.includes('Exif'),false);
  assert.deepEqual(PNG.sync.read(png).data,jpeg.decode(original).data);
  assert.equal(writes(calls).length,0);
  assert.deepEqual(await send({action:'publish',revision:preview.revision,caption:'好開心'}),[200,{id}]);
  assert.equal(calls.filter(c=>c.addr===originalUrl).length,2);
  assert.equal(writes(calls)[0].body.p_png,preview.photo);
  assert.equal(writes(calls)[0].body.p_actor,actor);
  assert.equal(writes(calls)[0].body.p_source,originalUrl);
});

test('refuses supplied bytes, changed original and undecodable media without writing', async()=>{
  const {send,calls,replace}=setup();
  const [,preview]=await send({action:'preview'});
  assert.equal((await send({action:'publish',revision:preview.revision,caption:'',p_png:'forged'}))[0],400);
  replace(Buffer.from(jpeg.encode({width:2,height:1,data:Buffer.alloc(8,90)},90).data));
  assert.equal((await send({action:'publish',revision:preview.revision,caption:''}))[0],409);
  replace(Buffer.from([255,216,0,0,255,217]));
  assert.equal((await send({action:'preview'}))[0],422);
  assert.equal(writes(calls).length,0);
});

test('wrong project, missing auth and unexpected Storage paths fail closed', async()=>{
  const wrong=setup({url:'https://example.invalid'});
  assert.equal((await wrong.send({action:'preview'}))[0],503); assert.equal(wrong.calls.length,0);
  const anon=setup({auth:false}); assert.equal((await anon.send({action:'preview'}))[0],401); assert.equal(anon.calls.length,1);
  const other=setup(); other.repoint(originalUrl.replace(actor,catchId));
  assert.equal((await other.send({action:'preview'}))[0],422); assert.equal(other.calls.length,2);
});

// Keep SQL static: this test suite must never connect to a project or execute SQL.
test('draft SQL cannot be applied by an ordinary RPC role', async()=>{
  const sql=await readFile(new URL('../migration-ios-community-test-only.sql',import.meta.url),'utf8');
  assert.match(sql,/revoke all on function public\.community_catch_source[^;]*from public, anon, authenticated/i);
  assert.match(sql,/grant execute on function public\.community_catch_source[^;]*community_catch_publish[^;]*to service_role/i);
});