const APP_STORE_URL = 'https://apps.apple.com/hk/app/id6829719028';
const PLAY_STORE_URL = '';

// v153：偵測係咪喺 Google Play 版 App（TWA）入面運行
function isAndroidApp() {
  try {
    if ((document.referrer || '').indexOf('android-app://app.hkfishing.twa') === 0) { sessionStorage.setItem('twa', '1'); return true; }
    if (sessionStorage.getItem('twa') === '1') return true;
  } catch (e) {}
  return /Android/i.test(navigator.userAgent || '') && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
}

function inApp() {
  const capacitor = window.Capacitor;
  return Boolean(isAndroidApp() || window.authLib?.isNativeIOS?.() ||
    (capacitor?.isNativePlatform?.() && capacitor.getPlatform?.() === 'ios'));
}

function isIPhoneBrowser() {
  if (inApp()) return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPod|iPad/i.test(ua) ||
    (/Macintosh/i.test(ua) && /Safari/i.test(ua) && navigator.maxTouchPoints > 1);
}

function downloadTarget(playStoreUrl = PLAY_STORE_URL) {
  if (inApp()) return null;
  if (/Android/i.test(navigator.userAgent || '')) return playStoreUrl || null;
  return APP_STORE_URL;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { APP_STORE_URL, PLAY_STORE_URL, inApp, isIPhoneBrowser, downloadTarget };
}
