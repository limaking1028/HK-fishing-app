// Supabase Edge Function: send-push
// Sends real iOS APNs push notifications whenever a new row is inserted into
// public.community_notifications (via Supabase Database Webhook).
//
// Required Supabase Secrets:
//   APNS_TEAM_ID     - Apple Developer 10-char Team ID
//   APNS_KEY_ID      - APNs Auth Key 10-char Key ID
//   APNS_PRIVATE_KEY - Contents of AuthKey_XXXXXXXXXX.p8 (newlines or \n escaped)
//   APNS_BUNDLE_ID   - app.hkfishing.ios
//   APNS_ENV         - "production" (App Store / TestFlight) or "sandbox" (Xcode debug)
//   PUSH_WEBHOOK_SECRET - Optional shared secret checked via x-push-secret header

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const APNS_TEAM_ID = Deno.env.get('APNS_TEAM_ID') ?? '';
const APNS_KEY_ID = Deno.env.get('APNS_KEY_ID') ?? '';
const APNS_PRIVATE_KEY = (Deno.env.get('APNS_PRIVATE_KEY') ?? '').replace(/\\n/g, '\n');
const APNS_BUNDLE_ID = Deno.env.get('APNS_BUNDLE_ID') ?? 'app.hkfishing.ios';
const APNS_ENV = (Deno.env.get('APNS_ENV') ?? 'production').toLowerCase();
const PUSH_WEBHOOK_SECRET = Deno.env.get('PUSH_WEBHOOK_SECRET') ?? '';

// Likes stay in-app bell only (avoid noisy push fatigue).
const PUSH_KINDS = new Set([
  'carpool_request',
  'carpool_confirmed',
  'carpool_declined',
  'carpool_cancelled',
  'carpool_withdrawn',
  'carpool_reminder',
  'carpool_reschedule',
  'carpool_boat_inquiry',
  'carpool_boat_status',
  'comment',
  'reply',
  'lb_approved',
  'lb_rejected',
  'record_broken',
  'overtaken'
]);

function categoryForKind(kind: string): 'carpool' | 'community' | 'leaderboard' {
  if (kind.startsWith('carpool_')) return 'carpool';
  if (kind === 'comment' || kind === 'reply') return 'community';
  return 'leaderboard';
}

function buildPayload(row: Record<string, unknown>) {
  const kind = String(row.kind || '');
  const meta = String(row.carpool_meta || row.body || '').trim();
  const actor = String(row.actor_name || '釣友').trim();
  const carpoolId = row.carpool_id ? String(row.carpool_id) : '';
  const postId = row.post_id ? String(row.post_id) : '';

  let title = '釣港通知';
  let body = meta || '你有新通知，點擊查看。';
  let data: Record<string, string> = { view: 'community', communityTab: 'feed' };

  if (kind === 'carpool_request') {
    title = '拼船新申請';
    body = `${actor} 申請加入拼船：${meta || '點擊查看詳情'}`;
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_confirmed') {
    title = '✓ 已確認留位';
    body = `${meta || '拼船團'}：團長已確認你嘅拼船位，現可查看聯絡方法`;
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_declined') {
    title = '拼船申請更新';
    body = `${meta || '拼船團'}：拼船申請未獲確認`;
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_cancelled') {
    title = '拼船團取消／異動';
    body = meta || '你參與嘅拼船團有異動，請查看詳情';
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_withdrawn') {
    title = '團員退出拼船';
    body = `${actor} 已退出拼船：${meta || '點擊查看餘位'}`;
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_reminder') {
    title = '出發集合提醒';
    body = meta || '團長發出咗集合提醒，點擊查看詳情';
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_reschedule') {
    title = '改期／天氣通知';
    body = meta || '團長發出咗改期或天氣通知，請盡快查看';
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_boat_inquiry') {
    title = '新夾船檔期查詢';
    body = `${actor} 正夾你嘅船：${meta || '請確認當日檔期'}`;
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'carpool_boat_status') {
    title = '船家已回覆檔期';
    body = meta || '船家回覆咗夾船檔期，點擊查看';
    data = { view: 'community', communityTab: 'carpool', carpoolId };
  } else if (kind === 'comment' || kind === 'reply') {
    title = kind === 'reply' ? '釣港圈新回覆' : '釣港圈新留言';
    body = `${actor}：${meta || '回覆咗你嘅動態'}`;
    data = { view: 'community', communityTab: 'feed', postId };
  } else if (kind === 'lb_approved') {
    title = '漁獲已上榜';
    body = meta || '你提交嘅漁獲已通過審核並上榜！';
    data = { view: 'leaderboard', lbType: 'biggest', lbPeriod: 'all' };
  } else if (kind === 'lb_rejected') {
    title = '漁獲審核更新';
    body = meta || '你嘅漁獲審核有更新，請查看詳情';
    data = { view: 'my' };
  } else if (kind === 'record_broken' || kind === 'overtaken') {
    title = kind === 'record_broken' ? '紀錄被打破' : '排名被超越';
    body = meta || '有人刷新咗排行榜紀錄，去睇下！';
    data = { view: 'leaderboard', lbType: 'biggest', lbPeriod: 'all' };
  }

  return { title, body, data };
}

function base64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

let cachedJwt: { token: string; exp: number } | null = null;

async function getApnsJwt(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedJwt && cachedJwt.exp > now + 60) return cachedJwt.token;

  const pem = APNS_PRIVATE_KEY
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const keyBytes = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes.buffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const enc = new TextEncoder();
  const header = base64Url(enc.encode(JSON.stringify({ alg: 'ES256', kid: APNS_KEY_ID })));
  const claims = base64Url(enc.encode(JSON.stringify({ iss: APNS_TEAM_ID, iat: now })));
  const unsigned = `${header}.${claims}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cryptoKey, enc.encode(unsigned))
  );
  const token = `${unsigned}.${base64Url(sig)}`;
  cachedJwt = { token, exp: now + 3000 };
  return token;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }
  if (PUSH_WEBHOOK_SECRET && req.headers.get('x-push-secret') !== PUSH_WEBHOOK_SECRET) {
    return new Response('Unauthorized', { status: 401 });
  }
  if (!APNS_TEAM_ID || !APNS_KEY_ID || !APNS_PRIVATE_KEY) {
    return Response.json({ skipped: 'apns_not_configured' }, { status: 200 });
  }

  let bodyJson: Record<string, unknown>;
  try {
    bodyJson = await req.json();
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 });
  }

  const row = (bodyJson.record as Record<string, unknown>) || bodyJson;
  const kind = String(row.kind || '');
  const userId = String(row.user_id || '');
  if (!userId || !PUSH_KINDS.has(kind)) {
    return Response.json({ skipped: 'non_push_kind', kind }, { status: 200 });
  }

  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false }
  });

  const { data: pref } = await sb
    .from('notification_prefs')
    .select('enabled, carpool, community, leaderboard')
    .eq('user_id', userId)
    .maybeSingle();

  if (!pref?.enabled) {
    return Response.json({ skipped: 'user_disabled' }, { status: 200 });
  }
  const cat = categoryForKind(kind);
  if (pref[cat] === false) {
    return Response.json({ skipped: `category_disabled:${cat}` }, { status: 200 });
  }

  const { data: tokens } = await sb
    .from('device_tokens')
    .select('token, platform, token_type')
    .eq('user_id', userId)
    .eq('enabled', true)
    .eq('token_type', 'apns');

  if (!tokens?.length) {
    return Response.json({ skipped: 'no_apns_tokens' }, { status: 200 });
  }

  const { title, body, data } = buildPayload(row);
  const jwt = await getApnsJwt();
  const host = APNS_ENV === 'sandbox'
    ? 'https://api.sandbox.push.apple.com'
    : 'https://api.push.apple.com';

  const apnsBody = JSON.stringify({
    aps: {
      alert: { title, body },
      sound: 'default'
    },
    ...data
  });

  const results: Array<{ token: string; status: number }> = [];
  for (const t of tokens) {
    const res = await fetch(`${host}/3/device/${t.token}`, {
      method: 'POST',
      headers: {
        authorization: `bearer ${jwt}`,
        'apns-topic': APNS_BUNDLE_ID,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json'
      },
      body: apnsBody
    });
    results.push({ token: String(t.token).slice(0, 8) + '...', status: res.status });
    if (res.status === 410 || res.status === 400) {
      await sb.from('device_tokens').update({ enabled: false }).eq('token', t.token);
    }
  }

  return Response.json({ sent: results.length, results }, { status: 200 });
});
