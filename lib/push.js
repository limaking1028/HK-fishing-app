/* Push registration is optional: never requests permission during startup. */
(function () {
  'use strict';
  const enabled = () => window.HKF_BUILD?.pushUi !== false;
  let ctx, uid, prefs, nativeReady, currentToken, pendingRoute, legacy = false;
  const types = ['carpool', 'community', 'leaderboard'];
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function pushRoute(data) {
    data = data || {};
    const view = ['community', 'leaderboard', 'map', 'trips', 'my', 'home'].includes(data.view) ? data.view : 'community';
    const out = { view };
    if (view === 'community') {
      out.communityTab = ['feed', 'stories', 'leaderboard', 'carpool'].includes(data.communityTab) ? data.communityTab : 'feed';
      if (UUID_RE.test(String(data.carpoolId || ''))) out.carpoolId = String(data.carpoolId);
      if (UUID_RE.test(String(data.postId || ''))) out.postId = String(data.postId);
    } else if (view === 'leaderboard') {
      out.lbType = ['biggest', 'quantity', 'species'].includes(data.lbType) ? data.lbType : 'biggest';
      out.lbPeriod = data.lbPeriod === 'quarter' ? 'month' : (['all', 'month', 'year'].includes(data.lbPeriod) ? data.lbPeriod : 'all');
    } else if (view === 'map') {
      if (['QUB', 'TPK', 'CCH', 'TAO', 'SPW', 'TBT', 'SAI', 'KCQ', 'LAM', 'CHK', 'TCT', 'PEN'].includes(data.station)) out.station = data.station;
    }
    return out;
  }
  const native = () => window.Capacitor?.getPlatform?.() === 'ios';
  const plugin = () => window.Capacitor?.Plugins?.PushNotifications;
  const supported = () => enabled() && (native() ? !!plugin() : 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
  const checked = async p => { const r = await p; if (r.error) throw r.error; return r.data; };
  const quiet = fn => Promise.resolve().then(fn).catch(() => {});
  const MAX_PROMPTS = 3;
  const SAME_REASON_COOLDOWN_MS = 7 * 86400 * 1000;
  const NEW_REASON_COOLDOWN_MS = 24 * 3600 * 1000;
  const CARPOOL_NEW_REASON_COOLDOWN_MS = 3600 * 1000;
  const MY_CARD_DISMISS_MS = 14 * 86400 * 1000;
  function readPromptMeta() {
    try {
      const raw = localStorage.getItem('hk-push-prompt:' + uid);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) { return null; }
  }
  function remember(reason) {
    try {
      localStorage.setItem('hk-push-asked:' + uid, '1');
      if (reason) {
        const prev = readPromptMeta() || { count: 0, lastAt: 0, reasons: [] };
        const reasons = Array.isArray(prev.reasons) ? prev.reasons.slice() : [];
        if (!reasons.includes(reason)) reasons.push(reason);
        localStorage.setItem('hk-push-prompt:' + uid, JSON.stringify({
          count: (Number(prev.count) || 0) + 1,
          lastAt: Date.now(),
          reasons
        }));
      }
    } catch (_) {}
  }
  function canPromptReason(reason) {
    try {
      const meta = readPromptMeta();
      if (!meta) {
        if (localStorage.getItem('hk-push-asked:' + uid)) return false;
        return true;
      }
      if ((Number(meta.count) || 0) >= MAX_PROMPTS) return false;
      const elapsed = Date.now() - (Number(meta.lastAt) || 0);
      const reasons = Array.isArray(meta.reasons) ? meta.reasons : [];
      if (reasons.includes(reason)) return elapsed >= SAME_REASON_COOLDOWN_MS;
      const waitMs = String(reason || '').startsWith('carpool_')
        ? CARPOOL_NEW_REASON_COOLDOWN_MS
        : NEW_REASON_COOLDOWN_MS;
      return elapsed >= waitMs;
    } catch (_) { return false; }
  }
  function route(data) {
    if (!enabled()) return;
    const clean = pushRoute(data);
    if (!uid) { pendingRoute = clean; return; }
    ctx.navigate(clean);
  }
  async function storeToken(token, type) {
    if (!enabled()) return;
    const owner = uid;
    if (!owner || !prefs?.enabled) return;
    await checked(ctx.sb.rpc('push_register_device', {
      p_token: token, p_platform: native() ? 'ios' : (document.referrer.startsWith('android-app:') ? 'android' : 'web'), p_token_type: type
    }));
    if (uid === owner) currentToken = token;
  }
  async function initNative() {
    if (!enabled()) return;
    if (nativeReady) return nativeReady;
    nativeReady = (async () => {
      const p = plugin();
      await p.addListener('registration', t => quiet(() => storeToken(t.value, 'apns')));
      await p.addListener('registrationError', () => message('未能登記通知，請稍後喺設定再試。'));
      await p.addListener('pushNotificationActionPerformed', a => route(a.notification.data));
    })();
    return nativeReady;
  }
  async function permissionState() {
    if (!enabled()) return 'denied';
    if (native()) return (await plugin().checkPermissions()).receive || 'prompt';
    return Notification.permission;
  }
  async function permission() {
    return (await permissionState()) === 'granted';
  }
  async function register(ask) {
    if (!enabled()) return false;
    if (!uid || !supported()) return false;
    if (native()) {
      await initNative();
      if (ask && !await permission()) await plugin().requestPermissions();
      if (!await permission()) return false;
      await plugin().register();
      return true;
    }
    if (ask && Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission !== 'granted') return false;
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      const key = await checked(ctx.sb.rpc('push_public_config'));
      if (!key) { message('通知尚未設定完成，請稍後再試。'); return false; }
      const encoded = key.replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '='));
      subscription = await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0))});
    }
    await storeToken(JSON.stringify(subscription.toJSON()), 'webpush');
    return true;
  }
  function message(text) { const el = document.getElementById('push-status'); if (el) el.textContent = text; }
  function clearInlineBanners() {
    document.querySelectorAll('.my-push-card, .com-push-banner').forEach(el => el.remove());
  }
  async function needsInlineOptIn() {
    if (!enabled() || !native() || !uid || !supported()) return false;
    try {
      if (prefs?.enabled && await permission()) return false;
      return true;
    } catch (_) { return false; }
  }
  function isMyCardDismissed() {
    try {
      const ts = Number(localStorage.getItem('hk-push-my-dismiss:' + uid) || 0);
      return ts > 0 && (Date.now() - ts) < MY_CARD_DISMISS_MS;
    } catch (_) { return false; }
  }
  function dismissMyCard() {
    if (!uid) return;
    try { localStorage.setItem('hk-push-my-dismiss:' + uid, String(Date.now())); } catch (_) {}
    document.querySelectorAll('.my-push-card').forEach(el => el.remove());
  }
  async function mountMyCard(root) {
    const slot = (root || document).querySelector?.('#my-push-card-slot');
    if (!slot) return;
    if (!enabled() || !native() || !uid || !supported() || isMyCardDismissed()) {
      slot.innerHTML = '';
      return;
    }
    const owner = uid;
    if (!await needsInlineOptIn()) {
      if (slot.isConnected) slot.innerHTML = '';
      return;
    }
    if (uid !== owner || !slot.isConnected || isMyCardDismissed()) return;
    slot.innerHTML = '<div class="my-push-card ui-glass-card" role="region" aria-label="開啟推送通知">'
      + '<span class="my-push-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg></span>'
      + '<div class="my-push-copy"><strong>未開啟推送通知</strong><span>拼船確認、釣港圈回覆同上榜結果即時通知</span></div>'
      + '<button type="button" class="btn btn-primary my-push-cta" data-push-enable>開啟</button>'
      + '<button type="button" class="my-push-close" aria-label="暫時收起" data-push-dismiss>×</button>'
      + '</div>';
    slot.querySelector('[data-push-enable]')?.addEventListener('click', () => enable());
    slot.querySelector('[data-push-dismiss]')?.addEventListener('click', () => dismissMyCard());
  }
  async function mountBellBanner(panel) {
    if (!panel || !panel.isConnected) return;
    const owner = uid;
    if (!await needsInlineOptIn()) return;
    if (uid !== owner || !panel.isConnected || panel.querySelector('.com-push-banner')) return;
    const body = panel.querySelector('.com-dialog-body') || panel;
    const bar = document.createElement('div');
    bar.className = 'com-push-banner';
    bar.innerHTML = '<div class="com-push-banner-copy"><strong>開啟手機推送</strong><span>有人留言、拼船確認或上榜即刻通知你</span></div>'
      + '<button type="button" class="btn btn-primary com-push-banner-btn">開啟</button>';
    bar.querySelector('button').onclick = async () => {
      const ok = await enable();
      if (ok && bar.isConnected) bar.remove();
    };
    body.prepend(bar);
  }
  function paint() {
    if (!enabled()) return;
    for (const key of ['enabled', ...types]) {
      const el = document.getElementById('push-' + key);
      if (el) { el.checked = !!prefs?.[key]; el.disabled = !uid || !prefs || !supported() || (key !== 'enabled' && !prefs.enabled) || (legacy && key !== 'enabled'); }
    }
    if (!legacy && !supported()) message('呢個裝置暫時唔支援通知。');
  }
  async function refresh() {
    if (!enabled()) return;
    if (!uid) return;
    const owner = uid;
    let row, oldSchema = false;
    try {
      try {
        row = await checked(ctx.sb.from('notification_prefs').select(['enabled', ...types].join(',')).eq('user_id', owner).maybeSingle());
      } catch (error) {
        const detail = String(error?.message || '');
        const missingColumn = ['42703', 'PGRST204', 'PGRST200'].includes(error?.code)
          || (/column/i.test(detail) && /does not exist/i.test(detail));
        if (!missingColumn) throw error;
        row = await checked(ctx.sb.from('notification_prefs').select('enabled').eq('user_id', owner).maybeSingle());
        oldSchema = true;
      }
    } catch (error) {
      if (uid === owner) { prefs = null; legacy = false; paint(); message('通知設定未能完成，請稍後再試。'); }
      throw error;
    }
    if (owner !== uid) return;
    legacy = oldSchema;
    if (legacy) message('分類開關稍後開放');
    else if (['分類開關稍後開放', '通知設定已儲存。', '通知設定未能完成，請稍後再試。'].includes(document.getElementById('push-status')?.textContent)) message('');
    prefs = {enabled: false, ...Object.fromEntries(types.map(key => [key, true])), ...row};
    paint();
    if (prefs.enabled) clearInlineBanners();
    else quiet(() => mountMyCard(document));
  }
  async function change(key, value) {
    if (!enabled()) return false;
    if (!uid || (legacy && key !== 'enabled')) return false;
    if (!prefs) {
      if (key !== 'enabled' || !value) return false;
      prefs = {enabled: false, ...Object.fromEntries(types.map(k => [k, true]))};
    }
    const owner = uid;
    try {
      if (key === 'enabled' && value) {
        remember();
        // Permission must stay in the user's click call stack (Safari/iOS).
        const granted = native() ? (await plugin().requestPermissions()).receive === 'granted' : (await Notification.requestPermission()) === 'granted';
        if (!granted) {
          const hint = native() ? '請到 iPhone 設定 → 釣港 → 通知 開啟權限' : '請到系統／瀏覽器設定開啟通知。';
          message(hint);
          ctx?.toast?.(hint, 3500);
          paint();
          return false;
        }
      }
      const next = {...prefs, [key]: value};
      const writable = legacy ? ['enabled'] : ['enabled', ...types];
      await checked(ctx.sb.from('notification_prefs').upsert({user_id: owner, ...Object.fromEntries(writable.map(k => [k, next[k]])), updated_at: new Date().toISOString()}));
      if (uid !== owner) return false;
      prefs = next;
      if (key === 'enabled') {
        if (value) {
          if (!await register(false)) { paint(); return false; }
          clearInlineBanners();
          ctx?.toast?.('已開啟推送通知');
        } else {
          await checked(ctx.sb.from('device_tokens').update({enabled: false}).eq('user_id', owner));
          if (native()) await plugin()?.unregister();
          else if ('serviceWorker' in navigator) await (await navigator.serviceWorker.ready).pushManager.getSubscription().then(s => s?.unsubscribe());
          quiet(() => mountMyCard(document));
        }
      }
      message('通知設定已儲存。');
      paint();
      return true;
    } catch (_) {
      message('通知設定未能完成，請稍後再試。');
      ctx?.toast?.('通知設定未能完成，請稍後再試。', 2800);
      paint();
      return false;
    }
  }
  const PROMPT_COPY = {
    carpool_create: {
      title: '開啟拼船通知，唔會漏接申請',
      desc: '有釣友申請加入、船家回覆檔期，或者團員變動時會第一時間通知你。'
    },
    carpool_apply: {
      title: '開啟通知，確認留位即刻話你知',
      desc: '團長確認留位、發出集合提醒或天氣改期時會即時推送通知，隨時可喺設定關閉。'
    },
    community_post: {
      title: '開啟通知，有人回覆動態即刻話你知',
      desc: '釣友喺你嘅釣港圈動態留言或回覆時會即時通知你，隨時可喺設定調整。'
    },
    community_comment: {
      title: '開啟通知，唔會錯過釣友回覆',
      desc: '有人回覆你嘅留言、拼船確認或魚獲上榜時都會即時通知你，隨時可喺設定關閉。'
    },
    catch: {
      title: '開啟通知，上榜或紀錄被破即刻話你知',
      desc: '漁獲獲批上榜、釣港圈有人留言，或者拼船有更新時都會通知你，隨時可喺設定調整。'
    }
  };
  async function promptIfEligible(reason) {
    if (!enabled()) return;
    if (!uid || !supported()) return;
    const owner = uid;
    try {
      const perm = await permissionState();
      if (prefs?.enabled && perm === 'granted') return;
      if (perm === 'denied') return;
    } catch (_) { return; }
    if (uid !== owner) return;
    if (!canPromptReason(reason || 'catch')) return;
    if (document.querySelector('dialog[open]')) return;
    const modal = document.getElementById('push-explain');
    if (!modal || modal.classList.contains('show')) return;
    remember(reason || 'catch');
    const copy = PROMPT_COPY[reason] || PROMPT_COPY.catch;
    const titleEl = modal.querySelector('#push-explain-title');
    const descEl = modal.querySelector('.push-explain-desc');
    if (titleEl) titleEl.textContent = copy.title;
    if (descEl) descEl.textContent = copy.desc;
    modal.classList.add('show');
  }
  async function afterCatch() {
    return promptIfEligible('catch');
  }
  function enable() {
    if (!enabled()) return;
    document.getElementById('push-explain')?.classList.remove('show');
    return change('enabled', true);
  }
  async function logout() {
    if (!enabled()) return;
    const owner = uid;
    uid = null; prefs = null;
    document.getElementById('push-explain')?.classList.remove('show');
    clearInlineBanners();
    try {
      if (owner && currentToken) await checked(ctx.sb.from('device_tokens').delete().eq('user_id', owner).eq('token', currentToken));
    } finally {
      currentToken = null;
      if (native()) await plugin()?.unregister();
      else if ('serviceWorker' in navigator) await (await navigator.serviceWorker.ready).pushManager.getSubscription().then(s => s?.unsubscribe());
      paint();
    }
  }
  window.pushLib = {
    isEnabled: enabled,
    init(options) { if (!enabled()) return; ctx = options; },
    login(id) {
      if (!enabled()) return;
      uid = id; prefs = null; legacy = false;
      quiet(async () => {
        try {
          if (native() && supported()) await initNative();
          await refresh();
          if (prefs?.enabled && supported() && await permission()) await register(false);
        } catch (_) { /* Optional registration cannot block notification navigation. */ }
        if (pendingRoute) { const r = pendingRoute; pendingRoute = null; route(r); }
        else { const q = new URLSearchParams(location.search); if (q.has('view')) route(Object.fromEntries(q)); }
      });
    },
    refresh() { quiet(refresh); }, change, afterCatch, promptIfEligible, logout,
    mountMyCard, mountBellBanner, dismissMyCard,
    enable,
    dismiss() { if (!enabled()) return; remember(); document.getElementById('push-explain')?.classList.remove('show'); }
  };
})();
