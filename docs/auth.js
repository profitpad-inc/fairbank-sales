/* ============================================================
   Fairbank: Sign in with HubSpot
   ------------------------------------------------------------
   Loaded synchronously in <head> of every page. Hides the page until
   the rep has a session from the n8n sign-in flow
   (n8n-flows/auth-hubspot.json):

   1. "Sign in with HubSpot" sends the rep to HubSpot's own login and
      consent page, pinned to Fairbank's account (HUB_ID).
   2. HubSpot sends the browser to the n8n flow with a one-time code.
      n8n trades it for a token (with the app's client secret), asks
      HubSpot which account and user the token is for, refuses any
      account but Fairbank's, looks up the rep's HubSpot user record
      (e_user_id, branch, territories) and signs a session token (JWT).
   3. n8n sends the browser back here with the session token in the URL
      fragment (#fb_session=...). This file stores it and strips it from
      the address bar.

   Every fetch() to a PROTECTED webhook gets "Authorization: Bearer
   <session>". Those webhooks check the token's signature and expiry
   (n8n JWT auth), so a call without a valid session is refused by the
   server, not just hidden by this page. The session's claims become
   window.FB_USER (same shape the old password gate used).

   Sessions last 48 hours and slide: every time a page opens (at most
   once every REFRESH_AFTER_S), it asks n8n (auth-refresh.json) for a
   fresh 48-hour token. n8n checks the old token's signature and expiry
   and re-reads the rep from HubSpot, so a rep removed from HubSpot (or
   whose e_user_id was cleared) is signed out on their next open. A
   session left unopened for 48 hours ends and needs HubSpot sign-in.

   Acting as another rep: only logins whose token has the act_as role may
   add ?e_user_id=XXX to a page's URL. The page
   then works as that rep: window.FB_USER holds their e_user_id and the
   rest of their HubSpot user (user-lookup flow), with the real login in
   FB_USER.acting_for. window.FB_USER_READY resolves once that lookup is
   done (at once otherwise); pages boot after it. The session token stays
   the admin's own; n8n does not check the writer against it.

   Setup: CLIENT_ID below is the HubSpot app's client id (public, safe
   here). The client secret lives only in n8n. See README.md.
   ============================================================ */

/* Installable web app (2026-12-09, on request): adds the manifest, home
   screen icon and standalone-mode tags to every page, since every page loads
   this file in <head>. Paths come from this script's own URL, so they work
   on sales.fairbankequipment.com and on a github.io sub-path alike.
   Files: shared/manifest.webmanifest and shared/icons/. No service worker:
   Chrome installs from its menu without one, and none means no stale cache. */
(function () {
  var me = document.currentScript && document.currentScript.src;
  if (!me || !document.head) return;
  var base = me.replace(/[^/]*$/, '') + 'shared/';
  // Installed iPhone app: styles.css gives the bottom bar room above the
  // home indicator (navigator.standalone exists only on iOS).
  if (window.navigator.standalone === true) document.documentElement.classList.add('fb-ios-app');
  function add(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    document.head.appendChild(el);
  }
  if (!document.querySelector('link[rel="manifest"]')) {
    add('link', { rel: 'manifest', href: base + 'manifest.webmanifest' });
  }
  add('link', { rel: 'apple-touch-icon', href: base + 'icons/apple-touch-icon.png' });
  add('meta', { name: 'theme-color', content: '#0e2245' });
  add('meta', { name: 'mobile-web-app-capable', content: 'yes' });
  add('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' });
  add('meta', { name: 'apple-mobile-web-app-title', content: 'Fairbank Sales' });
  add('meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'black' });
  // Install from Settings (2026-12-21, Chris: "in settings, can we have a
  // button to prompt them to install it to the homescreen"). Browsers that
  // can install with one tap (Chrome, Edge, Samsung Internet) fire
  // beforeinstallprompt, often before rail.js has run, so it is kept here
  // on window.fbInstallPrompt and announced with 'fb-install-change';
  // rail.js's Install app row calls its prompt(). Elsewhere (iPhone, Safari,
  // Firefox) the row shows how to install by hand instead.
  window.fbInstallPrompt = null;
  function changed() {
    try { window.dispatchEvent(new Event('fb-install-change')); } catch (e) { /* old browser */ }
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    window.fbInstallPrompt = e;
    changed();
  });
  window.addEventListener('appinstalled', function () {
    window.fbInstallPrompt = null;
    window.fbInstalled = true;
    changed();
  });
})();

(function () {
  'use strict';

  var CLIENT_ID = 'b839eeb0-59fe-4ee0-9515-6fef13f9846d';
  var HUB_ID = '43793456';
  // Must list every scope the HubSpot app marks as required, or HubSpot's
  // consent page shows an error. Sign-in itself only needs 'oauth'.
  var SCOPES = [
    'oauth',
    'crm.objects.contacts.read', 'crm.objects.contacts.write',
    'crm.objects.companies.read', 'crm.objects.companies.write',
    'crm.objects.deals.read', 'crm.objects.deals.write',
  ].join(' ');
  var N8N = 'https://n8n.fairbankequipment.com/webhook/';
  var REDIRECT_URI = N8N + 'e-order-placement/auth/hubspot';
  var REFRESH_URL = N8N + 'e-order-placement/auth/refresh';
  var AUTH_PREFIX = 'e-order-placement/auth/';
  // Renew on open only if the token is older than this (page reloads and
  // tab switches between pages do not each call n8n).
  var REFRESH_AFTER_S = 300;
  // Pages whose content depends on the rep's roles (Executive Dash, NPS
  // Surveys, Users, Contacts, Sales Blitz) load this file with
  // data-wait-roles. There, a session with no roles claim yet (a fresh
  // HubSpot sign-in) holds the page's boot until the role refresh answers,
  // at most WAIT_ROLES_MS, so an exec is not shown "not available" on the
  // first page after signing in (2026-12-21, Chris: "fix it, with a 3
  // second timeout ... only do that for pages that have role restrictions
  // like the exec dash"). Other pages boot at once, as before.
  var WAIT_ROLES = !!(document.currentScript && document.currentScript.hasAttribute('data-wait-roles'));
  var WAIT_ROLES_MS = 3000;
  // Webhook path prefixes that need the session token. Add a prefix
  // only once that webhook uses the same JWT credential in n8n.
  var PROTECTED = ['e-order-placement/', 'sales-outreach/', 'fairbank-product-inquiry'];

  // Who may act as another rep is the act_as role in the session token
  // (the 'roles' row of fairbank_sales_settings, 2026-12-09: the email list
  // that was here moved there only).
  var USER_LOOKUP_URL = N8N + 'e-order-placement/user';

  var KEY_SESSION = 'fb_session';
  var KEY_NONCE = 'fb_nonce';
  // Sign-out diagnostics (2026-12-18, on request: reps are signed out each
  // morning). KEY_DEVICE is a random id kept in this browser's storage, so
  // the login log shows whether two renewals shared storage. KEY_LAST_END
  // records why the last session here ended; the next renewal sends both,
  // plus whether this is the installed app or a browser tab.
  var KEY_DEVICE = 'fb_device';
  var KEY_LAST_END = 'fb_last_end';

  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function lsDel(k) { try { window.localStorage.removeItem(k); } catch (e) { /* private mode */ } }
  function ssGet(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } }
  function ssSet(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  function ssDel(k) { try { window.sessionStorage.removeItem(k); } catch (e) { /* private mode */ } }

  function deviceId() {
    var d = lsGet(KEY_DEVICE);
    if (!d) {
      d = Math.random().toString(36).slice(2, 10);
      lsSet(KEY_DEVICE, d);
    }
    return lsGet(KEY_DEVICE) ? d : 'nostore';
  }

  function appContext() {
    if (window.navigator.standalone === true) return 'app';
    try { if (window.matchMedia('(display-mode: standalone)').matches) return 'app'; } catch (e) { /* old browser */ }
    return 'browser';
  }

  // why: a short code. other: 1 when storage held a different token than
  // this tab's (an old tab ending the session for every tab).
  function noteEnd(why, mine) {
    var stored = lsGet(KEY_SESSION);
    lsSet(KEY_LAST_END, JSON.stringify({
      w: why,
      t: Math.floor(Date.now() / 1000),
      o: stored && mine && stored !== mine ? 1 : 0,
    }));
  }

  // Old password-gate keys.
  lsDel('fb_auth');
  lsDel('fb_user');
  lsDel('fb_e_user_id');

  function b64urlDecode(s) {
    s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = window.atob(s);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function b64urlEncode(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // Reads the claims. The signature is checked by n8n on every call;
  // this only decides whether to show the page.
  function claimsOf(token) {
    try {
      var c = JSON.parse(b64urlDecode(String(token).split('.')[1]));
      if (!c || String(c.hub_id) !== HUB_ID || !c.e_user_id) return null;
      if (!(Number(c.exp) * 1000 > Date.now() + 30000)) return null;
      return c;
    } catch (e) { return null; }
  }

  // True when the stored token is only refused for its age.
  function storedExpired(t) {
    try {
      var c = JSON.parse(b64urlDecode(String(t).split('.')[1]));
      return !(Number(c.exp) * 1000 > Date.now() + 30000);
    } catch (e) { return false; }
  }

  // Roles from the session token (2026-12-07): ['admin', 'exec', 'act_as']
  // as they apply, from the 'roles' row of fairbank_sales_settings (set by
  // auth-refresh). Left off when the token has none (a fresh sign-in before
  // its first refresh, or the row could not be read); rail.js and the act-as
  // check then treat the login as a plain rep (no fallback lists since
  // 2026-12-09).
  function withRoles(u, roles) {
    if (Array.isArray(roles)) u.roles = roles.map(String);
    else delete u.roles;
    return u;
  }

  function userOf(c) {
    return withRoles({
      e_user_id: c.e_user_id,
      name: c.name || '',
      email: c.email || '',
      default_branch: c.default_branch || '',
      // HubSpot e_user_all_territories, split on ";" by n8n. A token from
      // before 2026-10-22 has none until its next refresh.
      territories: Array.isArray(c.territories) ? c.territories.map(String) : [],
      default_territory: c.default_territory || '',  // HubSpot e_user_default_territory
      branch_region: c.branch_region || '',          // HubSpot branch_region
      maximum_price_decrease: c.maximum_price_decrease || '',  // HubSpot maximum_price_decrease (minimum markup)
      hs_user_id: c.hs_user_id || '',
      hs_owner_id: c.hs_owner_id || '',
    }, c.roles);
  }

  // ── Coming back from n8n: #fb_session=...&fb_nonce=... or #fb_auth_error=...
  var gateMessage = '';
  (function readReturn() {
    var h = window.location.hash;
    if (h.indexOf('fb_session=') < 0 && h.indexOf('fb_auth_error=') < 0) return;
    var p = new URLSearchParams(h.slice(1));
    var expected = ssGet(KEY_NONCE);
    ssDel(KEY_NONCE);
    if (p.get('fb_auth_error')) {
      gateMessage = p.get('fb_auth_error');
    } else if (!expected || p.get('fb_nonce') !== expected) {
      // Not a sign-in this tab started: ignore the token.
      gateMessage = 'Sign-in could not be confirmed. Try again.';
    } else if (!claimsOf(p.get('fb_session'))) {
      gateMessage = 'Sign-in returned an unusable session. Try again.';
    } else {
      lsSet(KEY_SESSION, p.get('fb_session'));
    }
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (e) { window.location.hash = ''; }
  })();

  var token = lsGet(KEY_SESSION);
  var claims = token ? claimsOf(token) : null;
  if (token && !claims) noteEnd(storedExpired(token) ? 'expired_at_open' : 'bad_at_open', token);
  if (!claims) { lsDel(KEY_SESSION); token = null; }

  // ?e_user_id=XXX on an admin login: the rep to act as (upper case), or
  // '' when there is none, it is the admin's own id or this is not an admin.
  function actAsIdFor(c) {
    // The token's act_as role only.
    if (!Array.isArray(c.roles) || c.roles.indexOf('act_as') < 0) return '';
    var q = new URLSearchParams(window.location.search.replace(/^\?/, '').replace(/\?/g, '&'));
    var id = String(q.get('e_user_id') || '').trim().toUpperCase();
    return id && id !== String(c.e_user_id || '').toUpperCase() ? id : '';
  }

  // The rep acted as: their id until user-lookup answers, then their
  // HubSpot user. Null when not acting as anyone.
  var actAs = null;
  if (claims && actAsIdFor(claims)) {
    actAs = {
      e_user_id: actAsIdFor(claims), name: actAsIdFor(claims), email: '', default_branch: '',
      territories: [], default_territory: '', branch_region: '', maximum_price_decrease: '', hs_user_id: '', hs_owner_id: '',
    };
  }

  // The page's user: the login's own, or the rep acted as (with the real
  // login kept in acting_for).
  function pageUser(c) {
    var u = userOf(c);
    if (!actAs) return u;
    var real = withRoles({ e_user_id: u.e_user_id, name: u.name, email: u.email }, u.roles);
    // The page shows the acted-as rep's roles (from user-lookup), never the
    // admin's own; until the lookup answers (or if it sends none) roles are
    // left off and rail.js falls back to its lists for that rep.
    return withRoles(Object.assign(u, actAs, { acting_for: real }), actAs.roles);
  }

  var user = claims ? pageUser(claims) : null;

  window.FB_USER = user;
  window.FB_USER_READY = Promise.resolve();
  window.fbSignOut = function () {
    noteEnd('signout', token);
    lsDel(KEY_SESSION);
    window.location.reload();
  };

  // ── Session token on every protected webhook call ────────────
  function isProtected(url) {
    if (url.indexOf(N8N) !== 0) return false;
    var rest = url.slice(N8N.length);
    if (rest.indexOf(AUTH_PREFIX) === 0) return false;
    return PROTECTED.some(function (p) { return rest.indexOf(p) === 0; });
  }

  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (!isProtected(url)) return nativeFetch(input, init);
    if (!token || !claimsOf(token)) {
      endSession('Your session ended. Sign in again.', 'stale_call');
      return Promise.reject(new Error('Signed out. Sign in again.'));
    }
    init = Object.assign({}, init);
    var headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('Authorization', 'Bearer ' + token);
    init.headers = headers;
    return nativeFetch(input, init).then(function (res) {
      // n8n refuses a bad or expired token before the flow runs.
      if (res.status === 401 || res.status === 403) endSession('Your session ended. Sign in again.', 'call_' + res.status);
      return res;
    });
  };

  // Lock the page again (no reload, so the message shows).
  function endSession(message, why) {
    // Another tab already recorded why (keep its reason).
    if (token && why !== 'other_tab') noteEnd(why || 'other', token);
    lsDel(KEY_SESSION);
    token = null;
    window.FB_USER = null;
    gateMessage = message;
    lock();
    if (document.body) renderGate();
  }

  // Lock as soon as the session expires, even if the rep is idle.
  var expiryTimer = null;
  function scheduleExpiry() {
    window.clearTimeout(expiryTimer);
    var left = Number(claims.exp) * 1000 - Date.now() - 30000;
    expiryTimer = window.setTimeout(function () { endSession('Your session ended. Sign in again.', 'timer'); },
      Math.min(Math.max(left, 0), 2147483647));
  }

  // Take a newer session (from a refresh here or in another tab).
  function adopt(next) {
    var c = claimsOf(next);
    if (!c || String(c.sub) !== String(claims.sub)) return false;
    token = next;
    claims = c;
    lsSet(KEY_SESSION, next);
    // Same object, so pages that kept a reference see the new values.
    Object.assign(window.FB_USER, pageUser(c));
    scheduleExpiry();
    return true;
  }

  // Sliding session: a fresh 48-hour token each time a page opens.
  // A token with no roles claim (a fresh HubSpot sign-in: auth-hubspot does
  // not add roles) is refreshed at once, so admins and execs get their roles
  // without waiting REFRESH_AFTER_S (2026-12-09).
  function refreshSession() {
    // Returns a promise that settles when the refresh is done (or skipped).
    var noRoles = !Array.isArray(claims.roles);
    if (!noRoles && Date.now() / 1000 - Number(claims.iat || 0) < REFRESH_AFTER_S) return Promise.resolve();
    var lastEnd = lsGet(KEY_LAST_END) || '';
    var url = REFRESH_URL + '?ctx=' + appContext() + '&dev=' + encodeURIComponent(deviceId()) +
      (lastEnd ? '&end=' + encodeURIComponent(lastEnd) : '');
    return nativeFetch(url, { headers: { Authorization: 'Bearer ' + token } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.ok && data.token) {
            if (lastEnd && lsGet(KEY_LAST_END) === lastEnd) lsDel(KEY_LAST_END);
            adopt(data.token);
            return;
          }
          // 401 / 403: the session or the HubSpot user is no longer valid.
          // Anything else (n8n or HubSpot down) keeps the current session.
          if (res.status === 401 || res.status === 403) {
            endSession(data.error || 'Your session ended. Sign in again.', 'refresh_' + res.status);
          }
        });
      })
      .catch(function () { /* offline: keep the current session */ });
  }

  // Acting as a rep: read their HubSpot user (name, email, branch,
  // territories, branch_region, maximum_price_decrease) before the page boots. A failed lookup
  // keeps their id only.
  function loadActAs() {
    var url = USER_LOOKUP_URL + '?e_user_id=' + encodeURIComponent(actAs.e_user_id);
    return nativeFetch(url, { headers: { Authorization: 'Bearer ' + token } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (d) {
          if (!res.ok || !d || d.error) return;
          actAs = {
            e_user_id: String(d.e_user_id || actAs.e_user_id).toUpperCase(),
            name: d.name || actAs.e_user_id,
            email: d.email || '',
            default_branch: d.default_branch || '',
            territories: Array.isArray(d.territories) ? d.territories.map(String) : [],
            default_territory: d.default_territory || '',
            branch_region: d.branch_region || '',
            maximum_price_decrease: d.maximum_price_decrease || '',
            hs_user_id: String(d.hs_user_id || ''),
            hs_owner_id: String(d.hs_owner_id || ''),
          };
          if (Array.isArray(d.roles)) actAs.roles = d.roles.map(String);
          Object.assign(window.FB_USER, pageUser(claims));
          if (!Array.isArray(actAs.roles)) delete window.FB_USER.roles;
        });
      })
      .catch(function () { /* keep the id only */ });
  }

  if (user) {
    if (actAs) window.FB_USER_READY = loadActAs();
    scheduleExpiry();
    var waitForRoles = WAIT_ROLES && !Array.isArray(claims.roles);
    var refreshed = refreshSession();
    if (waitForRoles) {
      // The roles land on FB_USER through adopt(); the page then boots
      // with them. Slower than WAIT_ROLES_MS: boot as a plain rep, as before.
      var rolesOrTimeout = Promise.race([
        refreshed,
        new Promise(function (resolve) { window.setTimeout(resolve, WAIT_ROLES_MS); }),
      ]);
      window.FB_USER_READY = Promise.all([window.FB_USER_READY, rolesOrTimeout]).then(function () {});
    }
    window.addEventListener('storage', function (e) {
      if (e.key !== KEY_SESSION || !token) return;
      if (e.newValue) adopt(e.newValue);
      else endSession('You signed out in another tab.', 'other_tab');
    });
    document.addEventListener('DOMContentLoaded', addUserChip);
    return;
  }

  // ── Locked: hide everything but the gate ─────────────────────
  lock();
  document.addEventListener('DOMContentLoaded', renderGate);

  function lock() {
    document.documentElement.classList.add('fb-locked');
    if (document.getElementById('fb-gate-style')) return;
    var style = document.createElement('style');
    style.id = 'fb-gate-style';
    style.textContent = [
      'html.fb-locked body > *:not(#fb-gate) { display: none !important; }',
      '#fb-gate { position: fixed; inset: 0; z-index: 9999; display: flex; align-items: center; justify-content: center;',
      '  padding: 16px; background: linear-gradient(to bottom right, #091529, #003057); font-family: "Barlow", sans-serif; }',
      '#fb-gate .fb-gate-box { width: 100%; max-width: 360px; background: #0e2245; border: 1px solid rgba(200,150,42,.25);',
      '  border-radius: 10px; padding: 28px 24px; box-shadow: 0 20px 60px rgba(0,0,0,.45); color: #fff; box-sizing: border-box; }',
      '#fb-gate h1 { margin: 0 0 4px; font-family: "Barlow Condensed", sans-serif; font-weight: 700; font-size: 28px;',
      '  letter-spacing: .04em; text-transform: uppercase; color: #c8962a; }',
      '#fb-gate p { margin: 0 0 20px; color: #8fa4c2; font-size: 14px; }',
      '#fb-gate button { width: 100%; padding: 12px; font-family: "Barlow Condensed", sans-serif; font-weight: 700; font-size: 18px;',
      '  letter-spacing: .06em; text-transform: uppercase; color: #091529; background: #c8962a; border: 0; border-radius: 6px; cursor: pointer; }',
      '#fb-gate button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }',
      '#fb-gate button[disabled] { opacity: .6; cursor: wait; }',
      '#fb-gate .fb-gate-error { min-height: 20px; margin: 12px 0 0; color: #ff8a80; font-size: 14px; }',
    ].join('\n');
    document.head.appendChild(style);
  }

  function renderGate() {
    if (document.getElementById('fb-gate')) {
      document.querySelector('#fb-gate .fb-gate-error').textContent = gateMessage;
      return;
    }
    var chip = document.getElementById('fb-user-chip');
    if (chip) chip.remove();
    var wrap = document.createElement('div');
    wrap.id = 'fb-gate';
    wrap.innerHTML =
      '<div class="fb-gate-box">' +
      '<h1>Fairbank Sales</h1>' +
      '<p>Sign in with your Fairbank HubSpot account.</p>' +
      '<button type="button">Sign in with HubSpot</button>' +
      '<div class="fb-gate-error" role="alert"></div>' +
      '</div>';
    document.body.appendChild(wrap);

    var btn = wrap.querySelector('button');
    var errEl = wrap.querySelector('.fb-gate-error');
    errEl.textContent = gateMessage;
    btn.focus();

    btn.addEventListener('click', function () {
      if (CLIENT_ID.indexOf('REPLACE_') === 0) {
        errEl.textContent = 'HubSpot sign-in is not set up yet (no client id in auth.js).';
        return;
      }
      var nonce = Array.prototype.map.call(window.crypto.getRandomValues(new Uint8Array(16)), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
      ssSet(KEY_NONCE, nonce);
      var back = window.location.href.split('#')[0];
      var url = 'https://app.hubspot.com/oauth/' + HUB_ID + '/authorize' +
        '?client_id=' + encodeURIComponent(CLIENT_ID) +
        '&redirect_uri=' + encodeURIComponent(REDIRECT_URI) +
        '&scope=' + encodeURIComponent(SCOPES) +
        '&state=' + encodeURIComponent(b64urlEncode(JSON.stringify({ r: back, n: nonce })));
      btn.disabled = true;
      btn.textContent = 'Opening HubSpot…';
      window.location.assign(url);
    });
  }

  // Small "signed in as" chip with a sign-out link, top-right. It scrolls
  // with the page so it never covers the order page's sticky phone bar.
  function addUserChip() {
    var u = window.FB_USER;
    if (!u || document.getElementById('fb-user-chip')) return;
    var chip = document.createElement('div');
    chip.id = 'fb-user-chip';
    chip.style.cssText =
      'position:absolute;right:12px;top:12px;z-index:9000;display:flex;gap:10px;align-items:center;' +
      'padding:6px 12px;font:500 12px "Barlow",sans-serif;color:#8fa4c2;background:rgba(8,21,41,.9);' +
      'border:1px solid #2a4466;border-radius:999px;';
    var name = document.createElement('span');
    // Name only; the Eclipse user id is shown only when there is no name.
    name.textContent = u.name || u.e_user_id;
    var out = document.createElement('button');
    out.type = 'button';
    out.textContent = 'Sign out';
    out.style.cssText = 'font:600 12px "Barlow",sans-serif;color:#c8962a;background:none;border:0;padding:0;cursor:pointer;';
    out.addEventListener('click', window.fbSignOut);
    chip.appendChild(name);
    chip.appendChild(out);
    document.body.appendChild(chip);
  }
})();

/* ============================================================
   No autofill suggestions (same approach as the ProfitPad CRM's
   web/src/lib/no-autofill.ts)
   ------------------------------------------------------------
   Every box on these pages holds a customer's or a rep's data, never
   the signed-in rep's own, so suggestions from the browser or a
   password manager (1Password, LastPass, Bitwarden, Dashlane) are
   never wanted. Instead of tagging inputs by hand, this watches each
   page and tags every text box and textarea as it appears. A box that
   already sets its own autocomplete value keeps it.

   Email boxes: browsers turn off macOS Text Replacement (typing "pma"
   to get an address) and autocorrect inside type=email, so any
   type=email box becomes type=text with inputmode=email (the email
   keyboard on phones) and autocapitalize=off. Pages do their own
   email format checks, so nothing relied on the browser's check.
   ============================================================ */
(function () {
  'use strict';
  if (window.__fbNoAutofill) return;
  window.__fbNoAutofill = true;

  var SKIP_TYPES = { hidden: 1, checkbox: 1, radio: 1, button: 1, submit: 1, reset: 1, file: 1, range: 1, color: 1, image: 1 };
  var IGNORE_ATTRS = [
    ['data-1p-ignore', ''],       // 1Password
    ['data-lpignore', 'true'],    // LastPass
    ['data-bwignore', ''],        // Bitwarden
    ['data-form-type', 'other'],  // Dashlane
  ];

  function tag(el) {
    if (el instanceof HTMLInputElement) {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (SKIP_TYPES[type]) return;
      if (type === 'email') {
        el.setAttribute('type', 'text');
        if (!el.hasAttribute('inputmode')) el.setAttribute('inputmode', 'email');
        if (!el.hasAttribute('autocapitalize')) el.setAttribute('autocapitalize', 'off');
      }
    } else if (!(el instanceof HTMLTextAreaElement)) {
      return;
    }
    if (el.hasAttribute('data-1p-ignore')) return;
    for (var i = 0; i < IGNORE_ATTRS.length; i++) {
      if (!el.hasAttribute(IGNORE_ATTRS[i][0])) el.setAttribute(IGNORE_ATTRS[i][0], IGNORE_ATTRS[i][1]);
    }
    if (!el.hasAttribute('autocomplete')) el.setAttribute('autocomplete', 'off');
  }

  function tagTree(root) {
    tag(root);
    if (root.querySelectorAll) Array.prototype.forEach.call(root.querySelectorAll('input, textarea'), tag);
  }

  // The observer runs a beat after a box is inserted, but password managers
  // decide what to offer on the first focus, and pages focus boxes right
  // after rendering. So also tag a box just before it can take focus.
  [HTMLInputElement.prototype, HTMLTextAreaElement.prototype].forEach(function (proto) {
    var focus = proto.focus;
    proto.focus = function (options) {
      tag(this);
      return focus.call(this, options);
    };
  });
  window.addEventListener('focusin', function (e) {
    if (e.target instanceof Element) tag(e.target);
  }, true);

  function start() {
    tagTree(document.body);
    new MutationObserver(function (records) {
      records.forEach(function (r) {
        if (r.type === 'attributes') { tag(r.target); return; } // a box whose type changed
        r.addedNodes.forEach(function (n) { if (n instanceof Element) tagTree(n); });
      });
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] });
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
