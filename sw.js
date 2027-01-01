const CACHE = 'hk-fishing-v231';  // v231：V1.9（首頁 AI 即時認魚、30+ 公開釣點地圖、67 張魚圖完整快取、外置潮汐數據瘦身）
// v180+：SW 只預快取魚種／圖鑑圖、內置頭像與外置靜態潮汐數據檔；index.html 維持網絡優先。
const FISH_PHOTOS = ["./photos/atlas-blotched-fantail-ray.webp","./photos/atlas-bonito.webp","./photos/atlas-cardinalfish.webp","./photos/atlas-chocolate-hind.webp","./photos/atlas-croaker.webp","./photos/atlas-emperor.webp","./photos/atlas-goldlined-seabream.webp","./photos/atlas-humpback-grouper.webp","./photos/atlas-jack-mackerel.webp","./photos/atlas-leopard-coral-grouper.webp","./photos/atlas-mangrove-red-snapper.webp","./photos/atlas-needlefish.webp","./photos/atlas-puffer.webp","./photos/atlas-red-bigeye.webp","./photos/atlas-red-seabream.webp","./photos/atlas-sardinella.webp","./photos/atlas-sea-catfish.webp","./photos/atlas-spotted-puffer.webp","./photos/atlas-stonefish.webp","./photos/atlas-striped-eel-catfish.webp","./photos/atlas-tiger-grouper.webp","./photos/atlas-waspfish.webp","./photos/atlas-weedy-stingfish.webp","./photos/atlas-wrasse.webp","./photos/atlas-yellow-grouper.webp","./photos/atlas-youlap.webp","./photos/blotched-fantail-ray.webp","./photos/mangrove-red-snapper.webp","./photos/sabah-hybrid-grouper-illustration.webp","./photos/spotted-puffer.webp","./photos/star-snapper-illustration.webp","./photos/striped-eel-catfish.webp","./photos/weedy-stingfish.webp","./photos/三刀.webp","./photos/三鬚.webp","./photos/左口.webp","./photos/星鱸.webp","./photos/星點泥鯭.webp","./photos/沙鑽.webp","./photos/沙鯭.webp","./photos/泥鯭.webp","./photos/海狼.webp","./photos/火點.webp","./photos/烏頭.webp","./photos/牙點.webp","./photos/牛廣GT.webp","./photos/牛鰍.webp","./photos/白鬚公.webp","./photos/白鱲.webp","./photos/盲鰽.webp","./photos/石剎.webp","./photos/石狗公.webp","./photos/紅衫魚.webp","./photos/細鱗.webp","./photos/芝麻斑.webp","./photos/花鱸.webp","./photos/連米.webp","./photos/金鼓.webp","./photos/釘公.webp","./photos/雞魚.webp","./photos/青斑.webp","./photos/馬友.webp","./photos/魔鬼魚.webp","./photos/黃立鯧.webp","./photos/黃腳鱲.webp","./photos/黃花.webp","./photos/黑鱲.webp"];

const AVATAR_PHOTOS = ['fish', 'boat', 'rod', 'hook', 'float']
  .map(name => `./assets/avatars/${name}.webp?v=v231`);
const STATIC_DATA = ['./lib/tide-data.js?v=2027'];
const precachePaths = new Set([...AVATAR_PHOTOS, ...STATIC_DATA].map(path => new URL(path, self.location.href).href));

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all([...FISH_PHOTOS, ...AVATAR_PHOTOS, ...STATIC_DATA].map(u => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const fishPhoto = url.pathname.includes('/photos/') && url.pathname.endsWith('.webp');
  if (!fishPhoto && !precachePaths.has(url.href)) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: fishPhoto }).then(r => r || fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  })));
});
