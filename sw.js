'use strict';
/* ネットがなくても開けるようにする（service worker）
 * - ネットにつながるときは、いつも新しいファイルを取りに行き、取れたものを保存する
 * - つながらないときだけ、保存しておいたファイルを使う（一度開いた教材も使える）
 * ファイルを足したら PRECACHE にも足し、CACHE の数字を1つ上げる */
const CACHE = 'eitango-25';
const PRECACHE = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'src/app.js', 'src/ui/html.js', 'src/ui/feedback.js', 'src/ui/wrap.js', 'src/ui/sheet-pdf.js', 'src/core/pdf.js', 'src/core/check.js', 'src/core/choices.js', 'src/core/share.js', 'src/core/qr.js', 'src/core/weak.js', 'src/core/progress.js', 'src/core/result.js',
  'src/core/datasets.js', 'src/core/normalize.js', 'src/core/print.js', 'src/core/quiz.js',
  'src/core/random.js', 'src/core/range.js', 'src/core/webmcp.js', 'src/core/wordbook.js',
  'data/base.json',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res.ok) {
      const u = new URL(req.url); u.search = '';
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? 'index.html' : u.href, copy));
    }
    return res;
  }).catch(async () => {
    const c = await caches.open(CACHE);
    if (req.mode === 'navigate') return (await c.match('index.html')) || (await c.match('./'));
    return (await c.match(req, { ignoreSearch: true })) || Response.error();
  }));
});
