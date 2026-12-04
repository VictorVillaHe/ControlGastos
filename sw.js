/* ControlGastos — Service Worker (caché básica para uso offline/PWA).
   IMPORTANTE: el nombre del caché es la versión de la app. Hay que subirlo
   en CADA publicación (v1, v2, v3...): si sw.js no cambia, el navegador no
   detecta la actualización y los dispositivos que ya abrieron la app se
   quedan para siempre con la versión vieja en caché (eso pasó con v2). */
var CACHE_NAME = 'controlgastos-v12';
var ASSETS = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      /* v11: pedir cada archivo a la red (cache:'reload') en vez de
         cache.addAll. Al publicar v9 y v10 con minutos de diferencia, el
         CDN de GitHub Pages / el caché HTTP aún servían copias viejas de
         app.js y styles.css, y el SW nuevo instaló una mezcla: index.html
         nuevo con app.js y styles.css viejos. El teléfono se quedó con el
         picker en una columna (regla vieja) y el botón de Etiqueta sin
         listener (el JS viejo no lo conoce). Con 'reload' la instalación
         siempre guarda los archivos actuales; si alguna descarga falla,
         la instalación falla como antes y sigue el SW viejo. */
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
      return Promise.all(keys.filter(function (k) { return k !== CACHE_NAME; }).map(function (k) { return caches.delete(k); }));
    })
  );
  self.clients.claim();
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(function (cached) {
      return cached || fetch(event.request).then(function (resp) {
        // Solo cacheamos respuestas válidas del mismo origen.
        if (resp && resp.ok && new URL(event.request.url).origin === self.location.origin) {
          var copy = resp.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
        }
        return resp;
      }).catch(function () { return cached; });
    })
  );
});
