const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '../lib/share-download.js'), 'utf8');
const appStore = 'https://apps.apple.com/hk/app/id6829719028';
const playStore = 'https://play.google.com/store/apps/details?id=app.hkfishing.twa';
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1';
const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15';
const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) Chrome/131.0.0.0 Mobile Safari/537.36';

function device(userAgent, { touches = 0, referrer = '', twa, standalone = false, capacitor, authLib } = {}) {
  const storage = new Map(twa ? [['twa', twa]] : []);
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    navigator: { userAgent, maxTouchPoints: touches },
    document: { referrer },
    sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    window: { Capacitor: capacitor, authLib, matchMedia: query => ({ matches: query === '(display-mode: standalone)' && standalone }) },
  });
  return module.exports;
}

for (const [name, ua, options, app, ios, defaultTarget, configuredTarget] of [
  ['iPhone Safari', iphone, {}, false, true, appStore, appStore],
  ['iPod', iphone.replace('iPhone', 'iPod'), {}, false, true, appStore, appStore],
  ['iPadOS Safari', ipad, { touches: 5 }, false, true, appStore, appStore],
  ['Android Chrome', android, {}, false, false, null, playStore],
  ['Android TWA referrer', android, { referrer: 'android-app://app.hkfishing.twa' }, true, false, null, null],
  ['Android TWA session', android, { twa: '1' }, true, false, null, null],
  ['Android TWA standalone', android, { standalone: true }, true, false, null, null],
  ['Desktop Safari', ipad, {}, false, false, appStore, appStore],
  ['Desktop Chrome', 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0', {}, false, false, appStore, appStore],
  ['iOS Capacitor', iphone, { capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } }, true, false, null, null],
  ['Capacitor web', iphone, { capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }, false, true, appStore, appStore],
  ['Incomplete Capacitor bridge', iphone, { capacitor: { isNativePlatform: () => true } }, false, true, appStore, appStore],
]) {
  test(name, () => {
    const api = device(ua, options);
    assert.equal(api.APP_STORE_URL, appStore);
    assert.equal(api.PLAY_STORE_URL, '');
    assert.equal(api.inApp(), app);
    assert.equal(api.isIPhoneBrowser(), ios);
    assert.equal(api.downloadTarget(), defaultTarget);
    assert.equal(api.downloadTarget(playStore), configuredTarget);
  });
}

test('Native iOS auth detection works with an incomplete Capacitor bridge', () => {
  const api = device(iphone, {
    capacitor: { isNativePlatform: () => true },
    authLib: { isNativeIOS: () => true },
  });
  assert.equal(api.inApp(), true);
  assert.equal(api.downloadTarget(), null);
});
