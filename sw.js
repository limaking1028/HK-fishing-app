const CACHE = 'hk-fishing-v230';  // v230：同步 iOS v1.0.8（AI 自動認魚、62 種魚類百科新增連米、圖片載入提速、相簿揀相與通知優化）
// v180：v102 起 SW 停用（舊版網絡優先快取 index/lib 引起問題）。目前處理魚種相同內置頭像：
//   install 時 預先快取圖片；fetch 對已列出嘅頭像同魚種相用 cache-first；其他請求唔 respondWith，行返瀏覽器正常網絡。
//   activate 時刪走所有舊 cache（包括 v101–v179 留低嘅）。
const FISH_PHOTOS = ["./photos/䱛仔.webp", "./photos/三刀.webp", "./photos/三鬚.webp", "./photos/哨牙妹.webp", "./photos/坑鰜.webp", "./photos/左口.webp", "./photos/星鱸.webp", "./photos/星點泥鯭.webp", "./photos/梳羅.webp", "./photos/沙巴龍躉.webp", "./photos/沙鑽.webp", "./photos/沙鯭.webp", "./photos/油蠟.webp", "./photos/泥鯭.webp", "./photos/海狼.webp", "./photos/火點.webp", "./photos/烏頭.webp", "./photos/煙仔.webp", "./photos/牙點.webp", "./photos/牛廣GT.webp", "./photos/牛鰍.webp", "./photos/白鬚公.webp", "./photos/白鱲.webp", "./photos/盲鰽.webp", "./photos/石剎.webp", "./photos/石狗公.webp", "./photos/石蚌.webp", "./photos/紅衫魚.webp", "./photos/紅鮋.webp", "./photos/細鱗.webp", "./photos/芝麻斑.webp", "./photos/花鱸.webp", "./photos/赤鱲.webp", "./photos/連尖.webp", "./photos/連米.webp", "./photos/金鼓.webp", "./photos/釘公.webp", "./photos/雞泡.webp", "./photos/雞魚.webp", "./photos/青斑.webp", "./photos/馬友.webp", "./photos/魔鬼魚.webp", "./photos/黃立鯧.webp", "./photos/黃腳鱲.webp", "./photos/黃花.webp", "./photos/黑鱲.webp", "./photos/atlas-sea-catfish.webp", "./photos/atlas-chocolate-hind.webp", "./photos/atlas-yellow-grouper.webp", "./photos/atlas-tiger-grouper.webp", "./photos/atlas-leopard-coral-grouper.webp", "./photos/atlas-humpback-grouper.webp", "./photos/atlas-goldlined-seabream.webp", "./photos/atlas-jack-mackerel.webp", "./photos/atlas-sardinella.webp", "./photos/atlas-red-bigeye.webp", "./photos/atlas-needlefish.webp"];

const AVATAR_PHOTOS = ['fish', 'boat', 'rod', 'hook', 'float']
  .map(name => `./assets/avatars/${name}.webp?v=fishport-web-1.4`);
const avatarPaths = new Set(AVATAR_PHOTOS.map(path => new URL(path, self.location.href).href));

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.all([...FISH_PHOTOS, ...AVATAR_PHOTOS].map(u => c.add(u).catch(() => {}))))   // 一張失敗唔阻 install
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
  if (!fishPhoto && !avatarPaths.has(url.href)) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: fishPhoto }).then(r => r || fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  })));
});
