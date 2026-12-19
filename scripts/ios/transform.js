// 正式版推送 UI 暫時關閉；下次大更新只改此行為 true（測試版永遠開啟）。
const PROD_PUSH_UI = false;
const IOS_LAYOUT = `<style id="hkf-ios-layout">
:root {
  --hkf-device-top: env(safe-area-inset-top, 0px);
  --hkf-device-left: env(safe-area-inset-left, 0px);
  --hkf-device-right: env(safe-area-inset-right, 0px);
  --hkf-banner-height: 0px;
}
#app {
  min-height: calc(100vh - var(--hkf-banner-height));
  min-height: calc(100dvh - var(--hkf-banner-height));
}
#app > #header,
html.ui-glass-strong #app:not(:has(> #name-modal:not([hidden]))) > #header {
  top: var(--hkf-banner-height);
  padding-top: calc(12px + var(--hkf-device-top) - var(--hkf-safe-top, 0px));
  padding-left: max(16px, var(--hkf-device-left));
  padding-right: max(16px, var(--hkf-device-right));
}
#app > #bottom-nav, #app > #main {
  padding-left: var(--hkf-device-left);
  padding-right: var(--hkf-device-right);
}
#name-modal .settings-bar {
  padding-left: max(var(--ui-space-3), var(--hkf-device-left));
  padding-right: max(var(--ui-space-3), var(--hkf-device-right));
}
#name-modal .settings-content {
  padding-left: max(var(--ui-space-4), var(--hkf-device-left));
  padding-right: max(var(--ui-space-4), var(--hkf-device-right));
}
.login-screen {
  top: var(--hkf-banner-height);
  padding: calc(24px + var(--hkf-device-top) - var(--hkf-safe-top, 0px))
    max(24px, var(--hkf-device-right)) max(24px, var(--safe-bottom)) max(24px, var(--hkf-device-left));
  overflow-y: auto;
  align-items: safe center;
}
</style>`;
const TEST_BANNER_LAYOUT = `<style id="hkf-test-layout">
body[data-hkf-env="test"] {
  --hkf-safe-top: var(--hkf-device-top);
  --hkf-banner-height: calc(var(--hkf-safe-top) + 28px);
  padding-top: var(--hkf-banner-height);
}
#hkf-test-banner {
  position: fixed;
  inset: 0 0 auto;
  height: var(--hkf-banner-height);
  z-index: 2147483647;
  background: linear-gradient(#082638 0 var(--hkf-safe-top), #ffd600 var(--hkf-safe-top));
  color: #111;
  text-align: center;
  font-size: 16px;
  line-height: 20px;
  font-weight: bold;
  padding: calc(var(--hkf-safe-top) + 4px) max(8px, var(--hkf-device-right)) 4px max(8px, var(--hkf-device-left));
  pointer-events: none;
}
body[data-hkf-env="test"] .modal-overlay { top: var(--hkf-banner-height); }
body[data-hkf-env="test"] .pz-close { top: calc(12px + var(--hkf-banner-height)); }
</style>`;
// Checked transformations over current sources. A changed anchor fails the build.
function replace(source, from, to) {
  if (!source.includes(from)) throw new Error('iOS source anchor changed: ' + from.slice(0, 70));
  return source.replace(from, to);
}
function storage(s) { return s.replace(/\b(?:window\.)?localStorage\b/g, 'HKF.local').replace(/\b(?:window\.)?sessionStorage\b/g, 'HKF.session'); }
function transform(file, source, manifest) {
  let s = source;
  const test = manifest.env === 'test';
  const pushUi = test || PROD_PUSH_UI;
  if (file === 'index.html') {
    if (!pushUi) {
      // Remove whole notification sections from prod DOM; retain the shared push module.
      for (const [name, pattern] of [
        ['push-explain', /^  <div class="modal-overlay" id="push-explain"[^>]*>[\s\S]*?^  <\/div>\n/gm],
        ['通知 settings group', /<section class="settings-group">\s*<h2>通知<\/h2>[\s\S]*?<\/section>/g]
      ]) {
        const sections = s.match(pattern);
        if (sections?.length !== 1) throw new Error('Expected one push UI section: ' + name);
        s = s.replace(pattern, '');
      }
    }
    const start = s.indexOf('  // 強制清除舊 Service Worker');
    const end = s.indexOf('  // Load network dependencies only for the app.', start);
    if (start < 0 || end < 0) throw new Error('Missing SW cleanup anchor');
    s = s.slice(0, start) + '  // iOS: preserve all existing registrations and caches.\n' + s.slice(end);
    s = s.replace(/const SB_URL\s*= '[^']*';/, 'const SB_URL = HKF.manifest.url;')
      .replace(/const SB_KEY\s*= '[^']*';/, 'const SB_KEY = HKF.manifest.anonKey;');
    const clients = /window\.supabase\.createClient\(SB_URL, SB_KEY, \{\s*auth: \{[^\n]+flowType: ([^\n]+?) \}\s*\}\)/g;
    const matches = s.match(clients) || [];
    if (matches.length !== 2) throw new Error('Expected both index client paths');
    s = s.replace(clients, 'HKF.createClient(window.supabase, $1)');
    s = replace(s, "Object.keys(localStorage).filter(k => /^(hk[_-]fishing|sb-)/.test(k)).forEach(k => localStorage.removeItem(k));", 'HKF.clearOwner();');
    s = s.replace(/state.user = (data|user|profile|userProfile|null);/g, '$& HKF.setOwner(state.user && state.user.id);');
    s = replace(s, '  state.user = userProfile; HKF.setOwner(state.user && state.user.id);', '  state.user = userProfile; HKF.setOwner(state.user && state.user.id);\n  tallyLoadLocal();');
    // Legacy storage is not even read by test; retain normal prod migration.
    if (test) {
      s = replace(s, 'const migrated = await withTimeout(migrateLocalCatches(),', 'const migrated = await withTimeout(Promise.resolve(0),');
      for (const [id, text] of [['auth-google-btn','Google：測試環境未啟用'], ['auth-apple-btn','Apple：測試環境未啟用']]) {
        const re = new RegExp('(<button[^>]+id="' + id + '"[^>]*>)[\\s\\S]*?(</button>)');
        s = s.replace(re, '$1' + text + '$2');
        s = replace(s, 'id="' + id + '"', 'disabled id="' + id + '"');
      }
      for (const id of ['auth-tab-register', 'auth-forgot-btn']) s = replace(s, 'id="' + id + '"', 'disabled title="測試環境未啟用" id="' + id + '"');
      s = s.replace('用電郵登入／註冊 ›', '用電郵及密碼登入 ›');
      s = replace(s, '<body', '<body data-hkf-env="test"');
      s = s.replace(/(<body[^>]*>)/, '$1<div id="hkf-test-banner" role="status">測試環境</div>');
    }
    s = replace(s, '</head>', IOS_LAYOUT + (test ? TEST_BANNER_LAYOUT : '') + '\n</head>');
    s = s.replace(/^.*切換到新項目.*$/m, '// Environment supplied by iOS build manifest.');
    s = storage(s);
    // First synchronous script validates the manifest before app code can run.
    const appVersion = s.match(/const APP_VERSION = '([^']+)';/)[1];
    s = replace(s, '<head>', '<head>\n<script>window.HKF_BUILD=' + JSON.stringify({env:manifest.env,ref:manifest.ref,pushUi}) + ';</script>\n<script src="./hkf-env.js"></script>\n<script src="./lib/hkf-runtime.js?v=' + appVersion + '"></script>');
  } else if (file === 'lib/auth.js') {
    s = replace(s, "const IOS_AUTH_REDIRECT = 'app.hkfishing.ios://auth-callback';", 'const IOS_AUTH_REDIRECT = ' + JSON.stringify('app.hkfishing.ios://' + (test ? 'auth-test-callback' : 'auth-callback')) + ';');
    s = replace(s, "if (!url || url.indexOf(IOS_AUTH_REDIRECT) !== 0) return false;", `if (!url) return false;
    try { const u = new URL(url), expected = new URL(IOS_AUTH_REDIRECT);
      if (u.protocol !== expected.protocol || u.host !== expected.host || u.pathname !== expected.pathname || u.username || u.password) return false;
      ${test ? "if (u.hash || u.searchParams.has('access_token') || u.searchParams.has('refresh_token')) return false;" : ''}
    } catch (_) { return false; }`);
    s = replace(s, `window.sb = window.supabase.createClient(url, key, {
        auth: { persistSession: true, autoRefreshToken: true, storage: window.localStorage, flowType: authFlowType() }
      });`, 'window.sb = HKF.createClient(window.supabase, authFlowType());');
    if (test) for (const fn of ['sendMagicLink(email)', 'verifyCode(email, code)', 'signUpWithPassword(email, password)', 'sendPasswordReset(email)', 'signInWithGoogle()', 'signInWithApple()']) {
      s = replace(s, 'async function ' + fn + ' {', 'async function ' + fn + ' {\n    throw new Error("測試環境未啟用");');
    }
    s = storage(s);
  } else if (file === 'sw.js') {
    s = replace(s, "const CACHE = 'hk-fishing-v226';", `const CACHE_PREFIX = 'hkf:${manifest.env}:${manifest.ref}:';\nconst CACHE = CACHE_PREFIX + 'photos-v199';`);
    s = replace(s, 'keys.filter(k => k !== CACHE)', 'keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE)');
    s = replace(s, 'caches.match(e.request, { ignoreSearch: fishPhoto })', 'caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: fishPhoto }))');
  } else if (file.endsWith('.js')) s = storage(s);
  if (file === 'index.html' && communityEnabled(manifest)) s = community(s);
  return s;
}
function communityEnabled({env, ref}) { return env === 'test' && ref === 'qyijyrcbzalvqiautvjf'; }
function community(s) {
  s = replace(s, '</head>', `<script src="./lib/hkf-community.js"></script>
<style>
#hkf-community { width:min(92vw,32rem); max-height:76dvh; margin:auto; padding:1rem; border:1px solid #527182; border-radius:1rem; background:#102d3c; color:white; overflow:auto; }
#hkf-community::backdrop { background:#071723c4; }
#hkf-community p { overflow-wrap:anywhere; margin:.5rem 0; }
#hkf-community img { display:block; width:100%; max-height:35dvh; object-fit:contain; }
#hkf-community input { width:100%; font-size:16px; min-height:44px; }
#hkf-community button { min-height:44px; }
#hkf-community article { padding:.5rem 0; border-bottom:1px solid #527182; }
.hkf-community-actions { display:flex; flex-wrap:wrap; gap:.5rem; margin:.75rem 0; }
</style></head>`);
  s = replace(s, '</body>', '<dialog id="hkf-community" aria-labelledby="hkf-community-title"></dialog></body>');
  s = replace(s, "function renderMyView() {", `function communityOn() {
  const cap = window.Capacitor;
  return HKF.manifest.env === 'test' && cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios';
}
document.addEventListener('DOMContentLoaded', () => {
  if (communityOn()) window.HKFCommunity.mount({getDb: () => sb, getUser: () => state.user?.id});
});
function renderMyView() {`);
  s = replace(s, 'filtered.map(c => renderCatchCard(c, myRankings))', 'filtered.map(c => renderCatchCard(c, myRankings, communityOn() && !!state.user))');
  s = replace(s, 'function renderCatchCard(c, rankings) {', 'function renderCatchCard(c, rankings, community = false) {');
  s = replace(s, `>分享</button>'+(c.isMine`, `>分享</button>'+(community && c.isMine && !c.imported && c.photoUrl && /^[0-9a-f-]{36}$/i.test(c.id) ? '<button type="button" class="catch-tag" data-community-catch="'+escapeHtml(c.id)+'">分享到釣港</button>' : '')+(c.isMine`);
  return replace(s, 'view.innerHTML = accountHtml + subTabsHtml + splitPromptHtml()', `view.innerHTML = accountHtml + subTabsHtml + (communityOn() && state.user ? '<button type="button" class="btn btn-outline" data-community-feed>釣友魚獲</button>' : '') + splitPromptHtml()`);
}
module.exports = {transform, communityEnabled};
