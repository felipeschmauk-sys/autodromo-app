// ── Service worker: deliberadamente mínimo ────────────────────
//
// Antes interceptaba las navegaciones así:
//
//   fetch(req).catch(() => caches.match("/"))
//
// y ahí estaba el problema. Si la red fallaba un instante Y la caché no tenía
// "/" guardado, `respondWith` se resolvía con `undefined` y el navegador
// mostraba "This page couldn't load", sin reintentar. El 19-12-2026, en
// Codegua, varios teléfonos de pilotos terminaron en esa pantalla en plena
// jornada: sin banderas, sin nada.
//
// Y lo que compraba a cambio era casi nada: solo guardaba "/" y el manifiesto,
// nunca el JavaScript de la app, así que sin red igual no podía funcionar. Peor
// todavía: el "/" guardado apunta a archivos con nombre de un despliegue viejo,
// que ya no existen en el servidor, así que servirlo deja la app en blanco.
//
// Sin handler de fetch, una recarga es una recarga normal del navegador: si hay
// red, carga; si no, el navegador muestra SU pantalla de error, con su botón de
// reintentar, y se recupera solo cuando vuelve la señal.
const CACHE_NAME = "autodromo-v2";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Se borran TODAS las cachés anteriores, incluida la que guardaba el "/"
  // viejo que dejaba la app en blanco.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
