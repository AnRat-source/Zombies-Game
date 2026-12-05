const CACHE='cityfall-static-v25';
const BUILD='20261205-manhattanoperation';
const APP_SHELL=['./','./index.html',`./manifest.webmanifest?v=${BUILD}`,`./assets/style.css?v=${BUILD}`,`./assets/game.js?v=${BUILD}`,`./assets/polygon-mesh.js?v=${BUILD}`,`./assets/wasm-sim.js?v=${BUILD}`,`./assets/nyc-shore-data.js?v=${BUILD}`,`./assets/nyc-road-data.js?v=${BUILD}`,`./assets/app-install.js?v=${BUILD}`,'./assets/icons/cityfall-siege-192.png','./assets/icons/cityfall-siege-512.png','./assets/icons/cityfall-siege-180.png','./assets/icons/cityfall-siege.ico','./wasm/pkg/cityfall_wasm_bg.wasm'];
const OPENFREEMAP_SHELL=['./assets/openfreemap-manhattan.css?v='+BUILD,'./assets/openfreemap-manhattan.js?v='+BUILD,'./assets/vendor/maplibre-gl-6.20.0/maplibre-gl.mjs','./assets/vendor/maplibre-gl-6.20.0/maplibre-gl-worker.mjs','./assets/vendor/maplibre-gl-6.20.0/maplibre-gl.css','./assets/maps/manhattan-openfree/style.json'];
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll([...APP_SHELL,...OPENFREEMAP_SHELL])).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET'||new URL(event.request.url).origin!==self.location.origin)return;
 // Prefer a fresh deploy whenever online. The cached shell is only a fallback,
 // so GitHub Pages UI fixes do not remain pinned behind an old service worker.
 event.respondWith(fetch(event.request).then(response=>{
  const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));return response;
 }).catch(()=>caches.match(event.request).then(hit=>hit||caches.match('./index.html'))));
});
