/* ControlGastos — Service Worker (caché básica para uso offline/PWA).
   IMPORTANTE: el nombre del caché es la versión de la app. Hay que subirlo
   en CADA publicación (v1, v2, v3...): si sw.js no cambia, el navegador no
   detecta la actualización y los dispositivos que ya abrieron la app se
   quedan para siempre con la versión vieja en caché (eso pasó con v2). */
var CACHE_NAME = 'controlgastos-v45';
var PLOTLY_CACHE = 'controlgastos-plotly-v32';
var ASSETS = [
  './',
  './index.html',
  './dashboard.html',
  './firebase-config.js',
  './app.js',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png'
];
/* v14: el SDK de Firebase se carga por import dinámico desde este CDN. Sin
   caché en tiempo de ejecución, la app no arrancaría sin internet después
   de la primera instalación. Se guarda con cache-first la primera vez que
   se descarga (a través del SW, es decir, desde la segunda apertura). */
var FIREBASE_CDN = 'https://www.gstatic.com/firebasejs/13.4.0/';
/* v32 (G7): Plotly viene de CDN y el Dashboard debe funcionar sin internet.
   Se cachea en tiempo de ejecución con stale-while-revalidate en su propia
   caché versionada (no se mete el .js de ~1 MB en el repo). */
var PLOTLY_CDN = 'https://cdn.plot.ly/';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(ASSETS.map(function (u) {
        return fetch(u, { cache: 'reload' }).then(function (resp) {
          if (!resp || !resp.ok) throw new Error('No se pudo cachear ' + u);
          return cache.put(u, resp);
        });
      }));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME && k !== PLOTLY_CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function offlineFallback() {
  return new Response('', { status: 503, statusText: 'Offline' });
}

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  var url = event.request.url;
  if (url.indexOf(PLOTLY_CDN) === 0) {
    // Plotly (CDN): stale-while-revalidate en su propia caché. Si hay copia
    // guardada se sirve al instante y se revalida en segundo plano; si no
    // hay copia y no hay red, cae al 503 y el Dashboard avisa sin romperse.
    event.respondWith(
      caches.open(PLOTLY_CACHE).then(function (cache) {
        return cache.match(event.request).then(function (cached) {
          var net = fetch(event.request).then(function (resp) {
            if (resp && resp.ok) cache.put(event.request, resp.clone());
            return resp;
          }).catch(function () { return cached || offlineFallback(); });
          return cached || net;
        });
      })
    );
    return;
  }
  if (url.indexOf(FIREBASE_CDN) === 0) {
    event.respondWith(
      caches.match(event.request).then(function (cached) {
        if (cached) return cached;
        return fetch(event.request).then(function (resp) {
          if (resp && resp.ok) {
            var copy = resp.clone();
            caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
          }
          return resp;
        }).catch(offlineFallback);
      })
    );
    return;
  }
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(function (cached) {
      return cached || fetch(event.request).then(function (resp) {
        // Solo cacheamos respuestas válidas del mismo origen.
        if (resp && resp.ok && new URL(event.request.url).origin === self.location.origin) {
          var copy = resp.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
        }
        return resp;
      }).catch(function () { return cached || offlineFallback(); });
    })
  );
});