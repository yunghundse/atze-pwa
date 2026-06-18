/* crew. Service Worker v7 — PWA + Push.
   V26-FIX: App-Shell NETWORK-FIRST — vorher cache-first mit festem Cache-Namen,
   dadurch lieferte der SW nach jedem Update weiter die ALTE App aus.
   V27-FIX: Shell-Fallback auf /index.html (native Shell heisst index.html, nicht
   clean.html) + Cache-Bump v6→v7 erzwingt Loeschung alter Caches beim activate.
   V28-FIX: Cache-Bump v7→v8 — neuer Build (Crew-Nachrichten + lokale Fonts)
   loescht alte Caches sicher, damit nie mehr die alte App ausgeliefert wird.
   V29-FIX: Cache-Bump v8→v9 — Build mit Voice-Playback-Fix (iOS-Geste) +
   sauber abgerundeten Onboarding-Bildern.
   V30-FIX: Cache-Bump v9→v10 — crew+ Vollbild (Header+Zurück), öffentlicher
   Feed, „Offen für Connects" nur noch in crew+.
   V31-FIX: Cache-Bump v10→v11 — Crew-Tab neu geordnet (Chats+Freunde oben),
   Freunde-Nachricht-Button poliert, crew+ Vernetzen-Button.
   V32-FIX: Cache-Bump v11→v12 — Voice-Bug (doppelte uploadVoice → undefined)
   behoben, Profilbild-Tap im Chat öffnet Profil.
   V33-FIX: Cache-Bump v12→v13 — crew+ Matching (Tinder-Style Swipe-Deck,
   get_match_candidates/swipe_user/get_my_matches).
   V34-FIX: Cache-Bump v13→v14 — crew+ eigene Leiste (Für dich / Feed / Crews),
   Crew-Suche + „Crew gründen".
   V35-FIX: Cache-Bump v14→v15 — Heimweg komplett raus, Home-Badge größer,
   Online-Status an echte Präsenz gekoppelt, Push-Diagnose-Logging.
   V36-FIX: Cache-Bump v15→v16 — Connect-Profil (mehrere Fotos + Bio),
   Match-Deck blättert Fotos, Push beidseitiger Environment-Retry.
   V37-FIX: Cache-Bump v16→v17 — Push-Token wird bei jedem Start aufgefrischt
   (kein Hängenbleiben veralteter Tokens mehr). */
const CACHE = 'crew-v17';
const ASSETS = [
  '/index.html',
  '/manifest.json',
  '/img/brand/icon-192.png',
  '/img/brand/icon-512.png',
  '/img/onboarding/optimized/welcome.jpg'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS).catch(() => null)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname.includes('supabase.co') || url.hostname.includes('jsdelivr.net') || url.hostname.includes('unpkg.com')) return;
  if (url.hostname.includes('basemaps.cartocdn.com') || url.hostname.includes('qrserver.com')) return;
  const isShell = e.request.mode === 'navigate'
    || url.pathname.endsWith('.html') || url.pathname === '/'
    || url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
  if (isShell){
    /* Network-first: frischer Build gewinnt IMMER; Cache nur als Offline-Fallback */
    e.respondWith(
      fetch(e.request).then(res => {
        if (res && res.status === 200 && url.origin === location.origin){
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return res;
      }).catch(() => caches.match(e.request).then(hit => hit || caches.match('/index.html')).then(hit => hit || caches.match('/clean.html')))
    );
    return;
  }
  /* Statische Assets (Bilder etc.): cache-first ist ok */
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res && res.status === 200 && url.origin === location.origin){
        const clone = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, clone));
      }
      return res;
    }).catch(() => caches.match('/index.html').then(hit => hit || caches.match('/clean.html'))))
  );
});

self.addEventListener('push', e => {
  let data = {};
  try { data = e.data.json(); } catch(_) {}
  const title = data.title || 'crew.';
  const opts = {
    body: data.body || '',
    icon: '/img/brand/icon-192.png',
    badge: '/img/brand/favicon-32.png',
    data: data.payload || {},
    tag: data.tag || 'crew',
    requireInteraction: data.urgent || false,
    vibrate: data.urgent ? [200, 100, 200, 100, 200] : [100]
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link_to) || '/clean.html';
  const url = link.startsWith('http') ? link : (location.origin + '/clean.html' + (link.startsWith('?') ? link : ''));
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then(clientList => {
      for (const c of clientList){
        if (c.url.includes('clean.html')) { c.focus(); return c.navigate(url); }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});
