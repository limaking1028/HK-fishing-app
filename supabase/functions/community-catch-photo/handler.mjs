import { Buffer } from 'node:buffer';

const PROJECT_ORIGIN = 'https://qyijyrcbzalvqiautvjf.supabase.co';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
const headers = { 'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info, x-region',
  'Access-Control-Allow-Methods':'POST, OPTIONS', 'Cache-Control':'no-store' };
const json = (status, body) => Response.json(body, {status,headers});
class Rejected extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

async function limitedBody(stream, limit, type) {
  if (!stream) throw new Rejected(400, type);
  const reader = stream.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw new Rejected(413, type);
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(parts, size);
}

function renderPng(bytes, jpeg, PNG) {
  const bad = () => { throw new Rejected(422, 'photo_decode'); };
  try {
    let image;
    if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
      if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii',12,16) !== 'IHDR') bad();
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      // pngjs's interlaced path uses unbounded inflation. Accept only non-interlaced PNG.
      if (!width || !height || Math.max(width,height)>4096 || width*height>8000000 || bytes[28]!==0) bad();
      image = PNG.sync.read(bytes, {checkCRC:true});
    } else if (bytes[0]===255 && bytes[1]===216) {
      if (bytes.at(-2)!==255 || bytes.at(-1)!==217) bad();
      image = jpeg.decode(bytes, {useTArray:true,tolerantDecoding:false,maxResolutionInMP:8,maxMemoryUsageInMB:64});
    } else bad();
    const {width:w,height:h,data} = image;
    if (!w || !h || Math.max(w,h)>4096 || w*h>8000000 || data.length!==w*h*4) bad();
    const scale = Math.min(1,480/Math.max(w,h));
    const width = Math.max(1,Math.round(w*scale)), height = Math.max(1,Math.round(h*scale));
    const pixels = Buffer.alloc(width*height*4);
    for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
      const src=4*(Math.floor(y*h/height)*w+Math.floor(x*w/width));
      const dst=4*(y*width+x);
      const a=data[src+3];
      for (let c=0;c<3;c++) pixels[dst+c]=Math.round((a*data[src+c]+255*(255-a))/255);
      pixels[dst+3]=255;
    }
    // Never pass through chunks (EXIF, text, profiles) or an input filename.
    const png = PNG.sync.write({width,height,data:pixels},{colorType:2,inputColorType:6});
    if (png.length>1048576) bad();
    return png.toString('base64');
  } catch (_) { bad(); }
}

function sourceUrl(raw, actor) {
  const prefix=`${PROJECT_ORIGIN}/storage/v1/object/public/catch-photos/${actor}/`;
  if (typeof raw !== 'string' || !raw.startsWith(prefix) || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(raw.slice(prefix.length))) {
    throw new Rejected(422,'photo_source');
  }
  return raw;
}

async function revisionOf(id, snapshot, photo) {
  const bytes = new TextEncoder().encode(JSON.stringify([id,snapshot.species,snapshot.weight,snapshot.photo_url,photo]));
  return Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
}

export function createHandler({url,publicKey,serviceKey,jpeg,PNG,fetcher=fetch}) {
  const call = (endpoint, init) => fetcher(endpoint, {...init,redirect:'error',signal:AbortSignal.timeout(12000)});
  async function rpc(name, args) {
    const reply = await call(`${PROJECT_ORIGIN}/rest/v1/rpc/${name}`, {method:'POST', headers:{
      apikey:serviceKey,Authorization:`Bearer ${serviceKey}`,'Content-Type':'application/json'},body:JSON.stringify(args)});
    const data = await reply.json();
    if (!reply.ok) {
      const codes = {CM001:[404,'not_owned'],CM002:[409,'source_changed'],CM003:[409,'already_posted'],
        CM004:[403,'not_allowed'],CM005:[422,'content_invalid']};
      throw new Rejected(...(codes[data?.code] ?? [503,'unavailable']));
    }
    return data;
  }
  return async req => {
    if (url !== PROJECT_ORIGIN || !publicKey || !serviceKey) return json(503,{error:'unavailable'});
    if (req.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (req.method !== 'POST') return json(405,{error:'method'});
    const bearer = req.headers.get('authorization');
    if (!bearer || bearer.length>8192 || !/^Bearer [A-Za-z0-9_.-]+$/i.test(bearer)) return json(401,{error:'auth'});
    try {
      let body;
      try { body = JSON.parse((await limitedBody(req.body,4096,'invalid_request')).toString('utf8')); }
      catch (err) { if (err instanceof Rejected) throw err; throw new Rejected(400,'invalid_request'); }
      const action = body?.action;
      const allowed = action==='publish' ? ['action','catchId','revision','caption'] : ['action','catchId'];
      if (!body || !['preview','publish'].includes(action) || typeof body.catchId!=='string' || !UUID.test(body.catchId) ||
          Object.keys(body).some(key=>!allowed.includes(key))) throw new Rejected(400,'invalid_request');
      if (action==='publish' && (typeof body.revision!=='string' || !/^[0-9a-f]{64}$/.test(body.revision) ||
          typeof body.caption!=='string' || [...body.caption].length>140 || /[\r\n]/.test(body.caption))) {
        throw new Rejected(400,'invalid_request');
      }
      const user = await call(`${PROJECT_ORIGIN}/auth/v1/user`,{headers:{apikey:publicKey,Authorization:bearer}});
      if (!user.ok) throw new Rejected(user.status>=500?503:401,user.status>=500?'unavailable':'auth');
      const {id} = await user.json();
      if (typeof id !== 'string' || !UUID.test(id)) throw new Rejected(401,'auth');
      const catchId=body.catchId.toLowerCase(), actor=id.toLowerCase();
      const snapshot = await rpc('community_catch_source',{p_actor:actor,p_catch:catchId});
      const raw = await call(sourceUrl(snapshot.photo_url,actor),{cache:'no-store'});
      if (!raw.ok) throw new Rejected(422,'photo_source');
      const photo = renderPng(await limitedBody(raw.body,8*1024*1024,'photo_size'),jpeg,PNG);
      const revision = await revisionOf(catchId,snapshot,photo);
      if (action==='preview') return json(200,{species:snapshot.species,weight:snapshot.weight,photo,revision});
      if (revision !== body.revision) throw new Rejected(409,'source_changed');
      const postId = await rpc('community_catch_publish',{p_actor:actor,p_catch:catchId,p_species:snapshot.species,
        p_weight:snapshot.weight,p_source:snapshot.photo_url,p_png:photo,p_caption:body.caption.trim()});
      return json(200,{id:postId});
    } catch (err) {
      if (err instanceof Rejected) return json(err.status,{error:err.message});
      return json(503,{error:'unavailable'});
    }
  };
}
