/*
 * 세일레이더 오프라인 지원 (서비스 워커)
 * - 화면 파일: 인터넷을 먼저 쓰고, 안 되면 마지막으로 받은 것을 보여준다.
 * - 하루 한 번 만드는 자료(data/…?v=해시): 주소가 바뀌지 않는 한 내용도 같아서 저장해 둔 것을 바로 쓴다.
 *   새 해시가 오면 같은 파일의 옛 해시는 지운다.
 * - 다른 사이트(지도 타일, OpenStreetMap, 상품 사진)와 /api 는 건드리지 않는다.
 */
const SHELL = 'sale-radar-shell-v1';
const DATA = 'sale-radar-data-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== SHELL && key !== DATA) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  if (url.pathname.includes('/data/') && url.searchParams.has('v')) {
    event.respondWith(cacheFirst(req, url));
  } else {
    event.respondWith(networkFirst(req));
  }
});

async function cacheFirst(req, url) {
  const cache = await caches.open(DATA);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    // 같은 파일의 옛 버전 지우기
    for (const old of await cache.keys()) {
      const u = new URL(old.url);
      if (u.pathname === url.pathname && u.search !== url.search) await cache.delete(old);
    }
    await cache.put(req, res.clone());
  }
  return res;
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(req, { ignoreSearch: req.mode === 'navigate' })) ?? (await cache.match('./'));
    if (hit) return hit;
    throw err;
  }
}
