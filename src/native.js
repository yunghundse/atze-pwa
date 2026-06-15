/* crew. — Native-Bridge (Capacitor)
 *
 * Detect-on-load: in the native iOS app, window.Capacitor is auto-injected
 * by the Capacitor runtime BEFORE this script runs. In the web-PWA on
 * partycrew.app there is no Capacitor — every helper here no-ops gracefully.
 *
 * Exports a global crew.native namespace with safe wrappers:
 *   crew.native.isApp                 → bool, true if running inside the native shell
 *   crew.native.platform              → 'ios' | 'android' | 'web'
 *   crew.native.haptic('light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error')
 *   crew.native.setStatusBarStyle('dark' | 'light')
 *   crew.native.hideSplash()
 *   crew.native.registerPush()        → returns token string (saves to Supabase device_tokens)
 *   crew.native.openUrl(url)          → uses native In-App browser if app, else window.open
 *   crew.native.share({title,text,url})
 *
 * Loaded in clean.html via:
 *   <script type="module" src="src/native.js"></script>
 *
 * Plugins required (declared in native/package.json):
 *   @capacitor/haptics, @capacitor/status-bar, @capacitor/splash-screen,
 *   @capacitor/push-notifications, @capacitor/app, @capacitor/preferences
 */
(function (global) {
  'use strict';

  const cap = global.Capacitor;
  const isApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const platform = cap && cap.getPlatform ? cap.getPlatform() : 'web';

  // Plugin shortcuts (only present when running native)
  const Plugins = (cap && cap.Plugins) || {};
  const Haptics = Plugins.Haptics;
  const StatusBar = Plugins.StatusBar;
  const SplashScreen = Plugins.SplashScreen;
  const PushNotifications = Plugins.PushNotifications;
  const App = Plugins.App;
  const Browser = Plugins.Browser;
  const Share = Plugins.Share;
  const SignInWithApple = Plugins.SignInWithApple;
  const Geolocation = Plugins.Geolocation;

  /* -------------------------------------------------------------------- */
  /* Haptics — silent no-op on web                                        */
  /* -------------------------------------------------------------------- */
  async function haptic(kind) {
    if (!isApp || !Haptics) return;
    try {
      switch (kind) {
        case 'light':   return Haptics.impact({ style: 'LIGHT' });
        case 'medium':  return Haptics.impact({ style: 'MEDIUM' });
        case 'heavy':   return Haptics.impact({ style: 'HEAVY' });
        case 'success': return Haptics.notification({ type: 'SUCCESS' });
        case 'warning': return Haptics.notification({ type: 'WARNING' });
        case 'error':   return Haptics.notification({ type: 'ERROR' });
        default:        return Haptics.selectionStart();
      }
    } catch (e) { /* no-op */ }
  }

  /* -------------------------------------------------------------------- */
  /* Status-Bar control                                                   */
  /* -------------------------------------------------------------------- */
  async function setStatusBarStyle(style /* 'dark' | 'light' */) {
    if (!isApp || !StatusBar) return;
    try {
      await StatusBar.setStyle({ style: style === 'light' ? 'LIGHT' : 'DARK' });
    } catch (e) { /* no-op */ }
  }

  async function hideSplash() {
    if (!isApp || !SplashScreen) return;
    try { await SplashScreen.hide({ fadeOutDuration: 300 }); } catch (e) { /* no-op */ }
  }

  /* -------------------------------------------------------------------- */
  /* Push Notifications — registers token + saves to Supabase             */
  /* -------------------------------------------------------------------- */
  /* Detaillierte Variante: liefert { status, token?, reason? } für präzise Fehlermeldungen.
     status: 'ok' | 'not-native' | 'no-plugin' | 'no-user' | 'denied'
             | 'apns-error' | 'save-error' | 'timeout' | 'error' */
  async function registerPushDetailed(supabase, userId) {
    if (!isApp) return { status: 'not-native' };
    if (!PushNotifications) return { status: 'no-plugin' };
    if (!supabase || !userId) return { status: 'no-user' };
    try {
      const perm = await PushNotifications.checkPermissions();
      let granted = perm.receive === 'granted';
      if (!granted) {
        const req = await PushNotifications.requestPermissions();
        granted = req.receive === 'granted';
      }
      if (!granted) return { status: 'denied' };

      return await new Promise((resolve) => {
        let done = false;
        const finish = (val) => { if (done) return; done = true; try { tokenSub && tokenSub.remove(); } catch (_) {} try { errSub && errSub.remove(); } catch (_) {} resolve(val); };
        const tokenSub = PushNotifications.addListener('registration', async (token) => {
          try {
            const { error } = await supabase
              .from('device_tokens')
              .upsert(
                {
                  user_id: userId,
                  token: token.value,
                  platform: platform || 'ios',
                  app_bundle: 'com.butterbread.synclulu',
                  last_seen: new Date().toISOString(),
                },
                { onConflict: 'token' }
              );
            if (error) { console.error('[native.registerPush] supabase error', error); return finish({ status: 'save-error', reason: error.message || String(error) }); }
          } catch (e) {
            console.error('[native.registerPush] save failed', e);
            return finish({ status: 'save-error', reason: String((e && e.message) || e) });
          }
          finish({ status: 'ok', token: token.value });
        });
        const errSub = PushNotifications.addListener('registrationError', (err) => {
          console.error('[native.registerPush] registrationError', err);
          finish({ status: 'apns-error', reason: (err && (err.error || err.message)) || String(err) });
        });
        /* V16: Listener ZUERST anhängen, DANN registrieren — vorher Race-Condition:
           auf echtem Gerät konnte das 'registration'-Event vor dem Listener feuern → falscher 'timeout' */
        try {
          const rp = PushNotifications.register();
          if (rp && rp.catch) rp.catch((e) => finish({ status: 'apns-error', reason: String((e && e.message) || e) }));
        } catch (e) { finish({ status: 'apns-error', reason: String((e && e.message) || e) }); }
        /* Sicherheitsnetz: falls weder 'registration' noch 'registrationError' feuert */
        setTimeout(() => finish({ status: 'timeout' }), 20000);
      });
    } catch (e) {
      console.error('[native.registerPush] failed', e);
      return { status: 'error', reason: String((e && e.message) || e) };
    }
  }
  /* Kompatibel: gibt Token-String oder null zurück (für bestehende Aufrufer) */
  async function registerPush(supabase, userId) {
    const r = await registerPushDetailed(supabase, userId);
    return (r && r.status === 'ok') ? r.token : null;
  }
  /* Aktuellen Push-Permission-Status lesen: 'granted' | 'denied' | 'prompt' | 'web' */
  async function pushPermission() {
    if (!isApp || !PushNotifications) return 'web';
    try {
      const perm = await PushNotifications.checkPermissions();
      return (perm && perm.receive) || 'prompt';
    } catch (_) { return 'prompt'; }
  }

  function onPushReceived(handler) {
    if (!isApp || !PushNotifications) return () => {};
    const sub = PushNotifications.addListener('pushNotificationReceived', handler);
    return () => sub.remove();
  }

  function onPushTapped(handler) {
    if (!isApp || !PushNotifications) return () => {};
    const sub = PushNotifications.addListener('pushNotificationActionPerformed', handler);
    return () => sub.remove();
  }

  /* -------------------------------------------------------------------- */
  /* Kontakte (optional: nur wenn @capacitor-community/contacts installiert)*/
  /* Gibt null zurück, wenn Plugin/Permission fehlt → kein Build-Zwang.    */
  /* -------------------------------------------------------------------- */
  async function getContacts() {
    const Contacts = Plugins.Contacts;
    if (!isApp || !Contacts) return null;
    try {
      if (typeof Contacts.requestPermissions === 'function') {
        const perm = await Contacts.requestPermissions();
        const st = perm && (perm.contacts || perm.contactsRead || perm.granted);
        if (st && st !== 'granted' && st !== true) return null;
      }
      const res = await Contacts.getContacts({ projection: { name: true, phones: true, emails: true } });
      const list = (res && res.contacts) || [];
      return list.map(function (c) {
        return {
          name: (c.name && (c.name.display || c.name.given)) || '',
          emails: (c.emails || []).map(function (e) { return { address: (e && (e.address || e.value)) || e }; }),
          phones: (c.phones || c.phoneNumbers || []).map(function (p) { return { number: (p && (p.number || p.value)) || p }; })
        };
      });
    } catch (e) {
      console.warn('[native.getContacts]', e);
      return null;
    }
  }

  /* -------------------------------------------------------------------- */
  /* Browser + Share                                                      */
  /* -------------------------------------------------------------------- */
  async function openUrl(url) {
    if (isApp && Browser && Browser.open) {
      try { return Browser.open({ url, presentationStyle: 'popover' }); }
      catch (e) { /* fall through */ }
    }
    global.open(url, '_blank', 'noopener,noreferrer');
  }

  async function share(payload) {
    if (isApp && Share && Share.share) {
      try { return Share.share(payload); } catch (e) { /* fall through */ }
    }
    if (global.navigator && global.navigator.share) {
      try { return global.navigator.share(payload); } catch (e) { /* user cancelled */ }
    }
  }


  /* -------------------------------------------------------------------- */
  /* Sign in with Apple — gibt identityToken + rawNonce für Supabase     */
  /*                                                                      */
  /* Flow:                                                                */
  /*   1. Erzeuge zufälligen rawNonce (32 Bytes hex)                      */
  /*   2. SHA-256-Hash davon → an Apple schicken                          */
  /*   3. Apple liefert identityToken (JWT) — das enthält den hashedNonce */
  /*   4. Wir geben {identityToken, rawNonce} zurück                      */
  /*   5. Caller ruft supabase.auth.signInWithIdToken({                  */
  /*        provider:'apple', token:identityToken, nonce:rawNonce })      */
  /*                                                                      */
  /* Bundle-ID + redirectURI sind im native-iOS-Flow nicht relevant       */
  /* (Apple validiert gegen App-Entitlements), aber das Plugin braucht    */
  /* sie als Parameter. Für die Web-PWA muss eine echte Service-ID +      */
  /* Return-URL bei Apple registriert sein.                               */
  /* -------------------------------------------------------------------- */
  function _hexFromBytes(bytes) {
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function _sha256Hex(text) {
    const enc = new TextEncoder().encode(text);
    const buf = await global.crypto.subtle.digest('SHA-256', enc);
    return _hexFromBytes(new Uint8Array(buf));
  }
  function _randomNonce(byteLen) {
    const a = new Uint8Array(byteLen || 32);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(a);
    else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    return _hexFromBytes(a);
  }

  async function appleSignInAvailable() {
    return !!SignInWithApple;
  }

  /**
   * Trigger the native "Sign in with Apple" sheet.
   * Returns null on user-cancel or unavailable, otherwise:
   *   { identityToken, rawNonce, email, givenName, familyName, user }
   *
   * @param {Object} opts
   * @param {string} opts.clientId    iOS: Bundle-ID; Web: Service-ID
   * @param {string} opts.redirectURI Web only — must match Apple Service config
   */
  async function signInWithApple(opts) {
    if (!SignInWithApple) {
      throw new Error('Sign in with Apple plugin not available');
    }
    opts = opts || {};
    const rawNonce = _randomNonce(32);
    const hashedNonce = await _sha256Hex(rawNonce);
    try {
      const r = await SignInWithApple.authorize({
        clientId: opts.clientId || 'com.butterbread.synclulu',
        redirectURI: opts.redirectURI || '',
        scopes: opts.scopes || 'email name',
        state: opts.state || _randomNonce(8),
        nonce: hashedNonce,
      });
      const res = (r && r.response) || {};
      if (!res.identityToken) return null;
      return {
        identityToken: res.identityToken,
        authorizationCode: res.authorizationCode || null,
        rawNonce: rawNonce,
        email: res.email || null,
        givenName: res.givenName || null,
        familyName: res.familyName || null,
        user: res.user || null,
      };
    } catch (e) {
      // user cancelled or system error — surface as null, not throw
      console.warn('[apple-sign-in]', e);
      return null;
    }
  }

  /* -------------------------------------------------------------------- */
  /* App-State events (background / foreground)                           */
  /* -------------------------------------------------------------------- */
  function onAppState(handler /* (isActive: bool) => void */) {
    if (!isApp || !App) return () => {};
    const sub = App.addListener('appStateChange', (state) => handler(!!state.isActive));
    return () => sub.remove();
  }

  /* -------------------------------------------------------------------- */
  /* Native-only CSS-Polish (injected at boot, no clean.html mutation)    */
  /* -------------------------------------------------------------------- */
  function injectNativeStyles() {
    const css = [
      '/* Native iOS polish — only active when running inside the Capacitor shell */',
      '.cap-ios body, .cap-android body { overscroll-behavior: none; -webkit-touch-callout: none; }',
      '.cap-ios { -webkit-tap-highlight-color: transparent; }',
      '/* Re-allow text selection inside actual text inputs */',
      '.cap-ios input, .cap-ios textarea, .cap-ios [contenteditable="true"] { -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }',
      '/* Hide PWA-only UI when running native (no "Install App" banner inside the app) */',
      '.cap-app .pwa-install-banner, .cap-app .pwa-install-prompt, .cap-app [data-pwa-only] { display: none !important; }',
      '/* Subtle press feedback (replaces missing :hover on touch) */',
      '.cap-ios button:active, .cap-ios a:active, .cap-ios [role="button"]:active { transform: scale(.97); transition: transform .08s ease-out; }',
      '/* Bottom-Padding für Home-Indicator wenn Bottom-Nav vorhanden */',
      '.cap-ios .bottom-nav, .cap-ios [data-bottom-nav] { padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px)); }',
    ].join('\n');
    const style = document.createElement('style');
    style.id = 'cap-native-polish';
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* -------------------------------------------------------------------- */
  /* Quick Actions Bridge                                                 */
  /* AppDelegate.swift fires `window.dispatchEvent('crew:quickAction')`   */
  /* when the user long-presses the home-screen icon and picks an item.   */
  /* We re-dispatch into a stable namespaced API so clean.html stays      */
  /* unaware of native-vs-web specifics.                                  */
  /* -------------------------------------------------------------------- */
  const quickActionHandlers = new Set();
  function onQuickAction(handler) {
    quickActionHandlers.add(handler);
    return () => quickActionHandlers.delete(handler);
  }
  global.addEventListener('crew:quickAction', (e) => {
    const action = (e && e.detail && e.detail.action) || null;
    if (!action) return;
    haptic('medium'); // small tactile confirmation
    quickActionHandlers.forEach((fn) => {
      try { fn(action); } catch (err) { console.warn('[quickAction handler]', err); }
    });
  });

  /* -------------------------------------------------------------------- */
  /* Auto-Wire Haptics — any element with [data-haptic] gets feedback     */
  /* on tap. Use: <button data-haptic="medium">Heimweg starten</button>   */
  /* -------------------------------------------------------------------- */
  function wireAutoHaptics() {
    document.addEventListener('click', (e) => {
      const target = e.target && e.target.closest && e.target.closest('[data-haptic]');
      if (target) haptic(target.getAttribute('data-haptic') || 'medium');
    }, { passive: true, capture: true });
  }

  /* -------------------------------------------------------------------- */
  /* Boot — auto-hide splash + apply Capacitor-only body classes          */
  /* -------------------------------------------------------------------- */
  function applyClass(cls) {
    document.documentElement.classList.add(cls);
    if (document.body) document.body.classList.add(cls);
    else document.addEventListener('DOMContentLoaded', () => document.body && document.body.classList.add(cls));
  }

  /* Build-Marker — zeigt die ECHTE installierte Version/Build in den Settings.
     So sieht Jan auf dem Geraet sofort, ob ein neuer TestFlight-Build wirklich
     angekommen ist (statt zu raten ob ein Commit deployed wurde). */
  async function stampBuildMarker() {
    function paint(text) {
      function set() {
        const el = document.getElementById('build-marker');
        if (el) el.textContent = text;
      }
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', set);
      else set();
    }
    try {
      if (isApp && App && App.getInfo) {
        const info = await App.getInfo();
        paint(`crew. · v${info.version} (Build ${info.build})`);
      } else {
        paint('crew. · web');
      }
    } catch (_) {
      paint('crew.');
    }
  }

  if (isApp) {
    applyClass('cap-app');
    applyClass(`cap-${platform}`);
    applyClass('mode-native');
    setStatusBarStyle('dark');
    injectNativeStyles();
    wireAutoHaptics();
    // Auto-hide splash after first paint + idle (~1s)
    if (document.readyState === 'complete') {
      setTimeout(hideSplash, 800);
    } else {
      global.addEventListener('load', () => setTimeout(hideSplash, 800));
    }
  } else if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]native=1/.test(location.search)) {
    /* Dev-Preview: volle App im Browser — NUR auf localhost mit ?native=1.
       Produktion (partycrew.app) bleibt unverändert beim Wartelisten-Gate. */
    applyClass('mode-native');
    applyClass('dev-preview');
  } else {
    /* Default für Web/PWA: mode-web. Stellt sicher dass die App-Auth-UI
       sauber gegated ist (siehe clean.html .web-only / .app-only CSS). */
    applyClass('mode-web');
  }

  stampBuildMarker();

  /* -------------------------------------------------------------------- */
  /* TODO for next iteration:                                             */
  /* In the auth-flow (after successful login or Supabase                 */
  /* onAuthStateChange === 'SIGNED_IN'), call:                            */
  /*                                                                      */
  /*   crew.native.registerPush(sb, user.id);                             */
  /*                                                                      */
  /* This silently no-ops on web — only fires Push-Permission and saves   */
  /* the device-token to Supabase device_tokens when running native.      */
  /* -------------------------------------------------------------------- */

  /* -------------------------------------------------------------------- */
  /* Location-Service v2 — Single-State-Model                             */
  /*                                                                      */
  /* States (matched mit DB profiles.state):                              */
  /*   'home'    · Ruhig — Crew sieht keine genaue Position               */
  /*   'out'     🚶 Unterwegs — Crew sieht live position                  */
  /*   'open'    💬 Kontakt — Friends sehen + Spot-Crew kann ansprechen   */
  /*   'private' 🤫 Privat — niemand sieht, nicht auf Karte               */
  /*                                                                      */
  /* API:                                                                 */
  /*   crew.location.start(supabase)         → watch + DB-sync starten   */
  /*   crew.location.stop()                                              */
  /*   crew.location.getCurrent()            → {lat,lng,accuracy} | null */
  /*   crew.location.getState()              → 'home'|'out'|'open'|'private' */
  /*   crew.location.setState(newState)      → schreibt via write_my_state RPC */
  /*   crew.location.onChange(handler)       → fixes + state-changes     */
  /*   crew.location.boostForHeimweg(true)   → 10s-Sync statt 30s        */
  /* -------------------------------------------------------------------- */
  const VALID_STATES = ['home', 'out', 'open', 'private'];
  let locState = {
    watchId: null,
    lastLat: null,
    lastLng: null,
    lastAccuracy: null,
    lastFix: 0,
    lastDbWrite: 0,
    state: 'home',              // sync mit DB profiles.state
    boosted: false,             // 10s-DB-Write im Heimweg-Mode
    sb: null,
    handlers: new Set(),
    onAppStateUnsub: null,
  };

  function _locFireChange(payload) {
    locState.handlers.forEach(fn => {
      try { fn(payload); } catch (e) { console.warn('[location.onChange]', e); }
    });
  }

  function _locDist(lat1, lng1, lat2, lng2) {
    if (lat1 == null || lat2 == null) return Infinity;
    const R = 6371000;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  async function _locSyncToDb() {
    if (!locState.sb || locState.lastLat == null) return;
    const now = Date.now();
    const minInterval = locState.boosted ? 10000 : 30000;
    if (now - locState.lastDbWrite < minInterval) return;
    try {
      await locState.sb.rpc('write_my_location', {
        p_lat: locState.lastLat,
        p_lng: locState.lastLng,
        p_accuracy: locState.lastAccuracy || 0,
      });
      locState.lastDbWrite = now;
    } catch (e) {
      console.warn('[location.dbSync]', e);
    }
  }

  /* Fix-Handler: gemeinsam fuer nativen Plugin-Watch und Web-Fallback */
  function _onGeoFix(lat, lng, accuracy) {
    const moved = _locDist(locState.lastLat, locState.lastLng, lat, lng);
    const significantMove = moved > 50; // 50m threshold
    locState.lastLat = lat;
    locState.lastLng = lng;
    locState.lastAccuracy = accuracy;
    locState.lastFix = Date.now();
    // localStorage-Cache via crew.store mit 24h-TTL (Pending-Task #11)
    try {
      window.crew.store.set('crew_last_loc', JSON.stringify({
        lat, lng, source: 'gps', t: Date.now()
      }), 24*3600e3);
    } catch (_) {}
    if (significantMove || moved === Infinity /* first fix */) {
      _locFireChange({ lat, lng, accuracy, mode: locState.mode, kind: 'fix' });
    }
    _locSyncToDb();
  }

  /* Standort-Permission: nativ EINMAL anfragen → iOS merkt sich die Wahl dauerhaft.
     Kein erneutes In-App-Freigeben mehr noetig. Web: Browser fragt selbst (No-Op). */
  let _geoPermAsked = false;
  async function ensureLocationPermission() {
    if (!isApp || !Geolocation) return true;
    try {
      let s = await Geolocation.checkPermissions();
      if (s.location === 'granted' || s.coarseLocation === 'granted') return true;
      if (_geoPermAsked) return false;
      _geoPermAsked = true;
      s = await Geolocation.requestPermissions({ permissions: ['location'] });
      return s.location === 'granted' || s.coarseLocation === 'granted';
    } catch (e) {
      console.warn('[geo.permission]', e && e.message);
      return false;
    }
  }

  async function locStart(supabase) {
    if (locState.watchId !== null) return; // bereits aktiv
    locState.sb = supabase || locState.sb;

    if (isApp && Geolocation) {
      // Nativer Pfad: Capacitor-Geolocation (CLLocationManager) — Permission persistent,
      // keine wiederholten In-App-Abfragen mehr.
      await ensureLocationPermission();
      try {
        locState.watchId = await Geolocation.watchPosition(
          { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 },
          (p, err) => {
            if (err || !p || !p.coords) { if (err) console.warn('[geo.watch native]', err.message || err); return; }
            _onGeoFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
          }
        );
      } catch (e) {
        console.warn('[geo.watch native start]', e && e.message);
      }
    } else if (global.navigator && global.navigator.geolocation) {
      // Web-Fallback (PWA im Browser)
      locState.watchId = global.navigator.geolocation.watchPosition(
        (p) => _onGeoFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
        (err) => console.warn('[location.watchPosition error]', err && err.message),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    } else {
      console.warn('[location.start] geolocation not available');
      return;
    }

    // Sync stop bei Background, start bei Foreground (Battery-Spar)
    if (!locState.onAppStateUnsub) {
      locState.onAppStateUnsub = onAppState((isActive) => {
        if (isActive && locState.watchId === null) {
          locStart(locState.sb); // re-start nach Foreground
        } else if (!isActive && locState.watchId !== null) {
          // Bei Background pausieren — Heimweg-Modus ueberschreibt das per Background-Task
          if (!locState.boosted) locStop();
        }
      });
    }
  }

  function locStop() {
    if (locState.watchId !== null) {
      try {
        if (isApp && Geolocation && typeof locState.watchId === 'string') {
          Geolocation.clearWatch({ id: locState.watchId });
        } else if (global.navigator && global.navigator.geolocation) {
          global.navigator.geolocation.clearWatch(locState.watchId);
        }
      } catch (_) {}
    }
    locState.watchId = null;
  }

  function locGetCurrent() {
    if (locState.lastLat == null) return null;
    return {
      lat: locState.lastLat,
      lng: locState.lastLng,
      accuracy: locState.lastAccuracy,
      fixAge: Date.now() - locState.lastFix,
    };
  }

  function locGetState() { return locState.state; }

  /** State im DB + Lokal setzen. Fired onChange event. */
  async function locSetState(newState) {
    if (!VALID_STATES.includes(newState)) {
      console.warn('[location.setState] invalid:', newState);
      return false;
    }
    if (locState.state === newState) return true;
    const prev = locState.state;
    locState.state = newState;
    try { localStorage.setItem('crew_loc_state', newState); } catch (_) {}
    // DB-Write (best-effort, fail-soft)
    if (locState.sb) {
      try {
        await locState.sb.rpc('write_my_state', { p_state: newState });
      } catch (e) {
        console.warn('[location.setState DB]', e);
      }
    }
    _locFireChange({ state: newState, prev, kind: 'state' });
    return true;
  }

  /** Initial-State aus dem geladenen Profile übernehmen. */
  function locHydrateFromProfile(profile) {
    if (profile && VALID_STATES.includes(profile.state)) {
      locState.state = profile.state;
      _locFireChange({ state: profile.state, kind: 'state' });
    }
  }

  function locOnChange(fn) {
    locState.handlers.add(fn);
    return () => locState.handlers.delete(fn);
  }

  function locBoost(on) {
    locState.boosted = !!on;
  }

  // State-Preference aus localStorage als sofortiger Fallback (vor Profile-Load)
  try {
    const savedState = localStorage.getItem('crew_loc_state');
    if (VALID_STATES.includes(savedState)) locState.state = savedState;
  } catch (_) {}

  /* -------------------------------------------------------------------- */
  /* Public namespace                                                     */
  /* -------------------------------------------------------------------- */
  global.crew = global.crew || {};
  global.crew.native = {
    isApp: isApp,
    platform: platform,
    haptic: haptic,
    setStatusBarStyle: setStatusBarStyle,
    hideSplash: hideSplash,
    registerPush: registerPush,
    registerPushDetailed: registerPushDetailed,
    pushPermission: pushPermission,
    onPushReceived: onPushReceived,
    onPushTapped: onPushTapped,
    getContacts: getContacts,
    openUrl: openUrl,
    share: share,
    onAppState: onAppState,
    onQuickAction: onQuickAction,
    // Sign in with Apple
    appleSignInAvailable: appleSignInAvailable,
    signInWithApple: signInWithApple,
  };

  /* Location-Service v2 (state-based, kein Mode-Toggle mehr) */
  global.crew.location = {
    start: locStart,
    stop: locStop,
    getCurrent: locGetCurrent,
    getState: locGetState,
    setState: locSetState,
    hydrateFromProfile: locHydrateFromProfile,
    onChange: locOnChange,
    boostForHeimweg: locBoost,
    ensurePermission: ensureLocationPermission,
    STATES: VALID_STATES,
  };

  /* ------------------------------------------------------------------ */
  /* Standort-Bruecke: navigator.geolocation nativ auf das Capacitor-     */
  /* Plugin umbiegen. Einmal erlaubt → iOS merkt sich das dauerhaft,      */
  /* kein wiederholtes In-App-Freigeben. Greift fuer ALLE Aufrufe         */
  /* (Onboarding, Live-Sharing, Heimweg, Hotspot-Discovery, …).           */
  /* Web (PWA) bleibt unberuehrt — dort installieren wir nichts.          */
  /* ------------------------------------------------------------------ */
  function installGeoBridge() {
    if (!isApp || !Geolocation || !global.navigator) return;
    const toErr = (e) => ({ code: 1, message: (e && e.message) || 'geo error' });
    const bridge = {
      getCurrentPosition(success, error, opts) {
        ensureLocationPermission()
          .then(() => Geolocation.getCurrentPosition(Object.assign({ enableHighAccuracy: true, timeout: 15000 }, opts || {})))
          .then((p) => { try { if (success) success(p); } catch (_) {} })
          .catch((e) => { try { if (error) error(toErr(e)); } catch (_) {} });
      },
      watchPosition(success, error, opts) {
        const handle = { id: null, cleared: false };
        ensureLocationPermission()
          .then(() => Geolocation.watchPosition(
            Object.assign({ enableHighAccuracy: true, timeout: 15000 }, opts || {}),
            (p, err) => {
              if (err) { try { if (error) error(toErr(err)); } catch (_) {} return; }
              try { if (success) success(p); } catch (_) {}
            }))
          .then((wid) => { handle.id = wid; if (handle.cleared) { try { Geolocation.clearWatch({ id: wid }); } catch (_) {} } })
          .catch((e) => { try { if (error) error(toErr(e)); } catch (_) {} });
        return handle;
      },
      clearWatch(h) {
        try {
          if (h && typeof h === 'object') { if (h.id) Geolocation.clearWatch({ id: h.id }); else h.cleared = true; }
          else if (typeof h === 'string') Geolocation.clearWatch({ id: h });
        } catch (_) {}
      },
    };
    try {
      Object.defineProperty(global.navigator, 'geolocation', { value: bridge, configurable: true });
    } catch (e) {
      try { global.navigator.geolocation = bridge; } catch (_) {}
    }
  }
  installGeoBridge();

  if (isApp) {
    console.log('[crew.native] running on', platform);
  }
})(typeof window !== 'undefined' ? window : globalThis);
