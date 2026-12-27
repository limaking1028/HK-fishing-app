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
  const remember = () => { try { localStorage.setItem('hk-push-asked:' + uid, '1'); } catch (_) {} };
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
  async function permission() {
    if (!enabled()) return false;
    if (native()) return (await plugin().checkPermissions()).receive === 'granted';
    return Notification.permission === 'granted';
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
  }
  async function change(key, value) {
    if (!enabled()) return;
    if (!uid || !prefs || (legacy && key !== 'enabled')) return;
    const owner = uid;
    try {
      if (key === 'enabled' && value) {
        remember();
        // Permission must stay in the user's click call stack (Safari/iOS).
        const granted = native() ? (await plugin().requestPermissions()).receive === 'granted' : (await Notification.requestPermission()) === 'granted';
        if (!granted) { message('請到系統／瀏覽器設定開啟通知。'); paint(); return; }
      }
      const next = {...prefs, [key]: value};
      const writable = legacy ? ['enabled'] : ['enabled', ...types];
      await checked(ctx.sb.from('notification_prefs').upsert({user_id: owner, ...Object.fromEntries(writable.map(k => [k, next[k]])), updated_at: new Date().toISOString()}));
      if (uid !== owner) return;
      prefs = next;
      if (key === 'enabled') {
        if (value && !await register(false)) { paint(); return; }
        else if (!value) {
          await checked(ctx.sb.from('device_tokens').update({enabled: false}).eq('user_id', owner));
          if (native()) await plugin()?.unregister();
          else if ('serviceWorker' in navigator) await (await navigator.serviceWorker.ready).pushManager.getSubscription().then(s => s?.unsubscribe());
        }
      }
      message('通知設定已儲存。');
    } catch (_) { message('通知設定未能完成，請稍後再試。'); }
    paint();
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
    catch: {
      title: '開啟通知，上榜或紀錄被破即刻話你知',
      desc: '漁獲獲批上榜、釣港圈有人留言，或者拼船有更新時都會通知你，隨時可喺設定調整。'
    }
  };
  async function promptIfEligible(reason) {
    if (!enabled()) return;
    if (!uid || !supported()) return;
    const owner = uid;
    try { if (prefs?.enabled && await permission()) return; } catch (_) { return; }
    if (uid !== owner) return;
    try { if (localStorage.getItem('hk-push-asked:' + uid)) return; } catch (_) { return; }
    remember(); // Closing or declining is final; Settings always remains available.
    const modal = document.getElementById('push-explain');
    if (!modal) return;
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
  async function logout() {
    if (!enabled()) return;
    const owner = uid;
    uid = null; prefs = null;
    document.getElementById('push-explain')?.classList.remove('show');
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
    enable() { if (!enabled()) return; document.getElementById('push-explain')?.classList.remove('show'); return change('enabled', true); },
    dismiss() { if (!enabled()) return; remember(); document.getElementById('push-explain')?.classList.remove('show'); }
  };
})();
