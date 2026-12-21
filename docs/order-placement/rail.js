/* ============================================================
   Fairbank: shared sidebar (2026-11-26, on request: "make the outlook
   integration page and the main share the same sidebar")

   One builder for the left rail, its Settings panel and the phone bottom
   bar, loaded before the page script on every page that has the rail:
   order placement (index, side, details), new-customer/, customers/,
   users/ (all through app.js's initHeader()), ../outlook-sync/
   (index.js) and ../product-lookup/ (app.js). Styles are in order-placement/styles.css (.fop-rail*,
   .fop-tabbar*, .fop-sheet-backdrop), which all of those pages load.

   FbRail.build({ user, current, base }):
     user         window.FB_USER (auth.js)
     current      the page: "order-placement", "new-customer", "customers",
                  "users", "outlook", "product-lookup" or "nps"; marks its item
                  (aria-current)
     base         the path from this page to order-placement/ ("" there,
                  "../" one folder down, "../order-placement/" from
                  outlook-sync/)
   Returns { rail, tabbar, panel }. Built once per page: FbRail.mount()
   builds it right after <body> (an inline script on each page, so it is
   there from the first paint), and the page script's build() call then
   gets the same elements back with the user rows redrawn. So rail.js loads without defer. The rail's mark and Search carry
   data-side="home" / "search" so order placement can open
   its customer search in place (initApp()); elsewhere they are plain links.
   The rail's [data-cell="hdr-links"] stays empty: HS Deal / HS Customer /
   Raw JSON no longer show in the sidebar (2026-12-07, on request).

   Layout (in the format of the ProfitPad CRM's Sidebar.tsx and, on phones,
   its BottomBar in MobileNav.tsx):
   - Desktop: the Fairbank mark and Search (current on order placement);
     a divider; Customers and the other pages, then More (Contacts, Users,
     NPS Surveys as roles allow, a flyout on hover or click, 2026-12-18)
     and Outlook Sync (only on its own page, admins; the Settings panel
     links to Users and Outlook Sync for admins); at the bottom
     Expand / Collapse (saved per browser, SIDE_KEY) and Settings, whose
     panel opens beside the rail.
   - Phones (<768px, CSS): the rail is hidden and the bottom bar shows
     Prospecting, Harvest, Search and Settings for reps; Executive,
     Customers (a menu: All customers, Prospecting, Project Harvest), Search and
     Settings for execs; Executive, Harvest, Search and Settings for admins
     who are not execs; More goes before Settings for anyone with a More
     link; Settings, More and the Customers menu open as a sheet over a
     dimmed page.
   ============================================================ */
(function () {
  "use strict";

  var SIDE_KEY = "fop-rail-expanded";
  var THEME_KEY = "fop-theme";

  // Roles (2026-12-07; the only source since 2026-12-09): the page's user
  // carries roles from auth.js (the session token or, while acting as a
  // rep, user-lookup; both read the 'roles' row of fairbank_sales_settings:
  // admin = Eclipse ids, exec and act_as = login emails). Add or remove an
  // admin or exec there; it reaches the rep at their next token refresh.
  // The lists that were here (ADMIN_USERS, EXEC_EMAILS) moved there, so no
  // login email sits in the page code. A user without roles (a fresh
  // sign-in before its first refresh, or the row could not be read) is a
  // plain rep. Matched against the page's user, so an admin or exec acting
  // as another rep (?e_user_id=) sees the pages as that rep does.
  function hasRole(user, role) {
    return Array.isArray(user && user.roles) && user.roles.indexOf(role) !== -1;
  }

  // Admins see Users, Outlook Sync and Sales Blitz. app.js uses this check
  // too (FbRail.isAdmin).
  function isAdmin(user) { return hasRole(user, "admin"); }

  // Who sees the Contacts page for now (2026-12-07, on request: "for now i
  // only want it showing for me, and if i sign in as dave it should show as
  // he would see it"): admins by the real login, so acting as a rep keeps
  // the link and the page shows that rep's view.
  function contactsOn(user) {
    return hasRole((user && user.acting_for) || user || {}, "admin");
  }

  // Who sees the Executive Dash (2026-11-27, on request).
  function isExec(user) { return hasRole(user, "exec"); }

  // Lucide icons (lucide.dev, ISC licence), the paths of lucide-react 1.74
  // as the CRM uses them, drawn at 20px with a 1.75 stroke like its sidebar.
  var LUCIDE = {
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>',
    panelLeftOpen: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
    panelLeftClose: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
    handshake: '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>',
    building2: '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
    userCog: '<path d="M10 15H6a4 4 0 0 0-4 4v2"/><path d="m14.305 16.53.923-.382"/><path d="m15.228 13.852-.923-.383"/><path d="m16.852 12.228-.383-.923"/><path d="m16.852 17.772-.383.924"/><path d="m19.148 12.228.383-.923"/><path d="m19.53 18.696-.382-.924"/><path d="m20.772 13.852.924-.383"/><path d="m20.772 16.148.924.383"/><circle cx="18" cy="15" r="3"/><circle cx="9" cy="7" r="4"/>',
    packageSearch: '<path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14"/><path d="m7.5 4.27 9 5.15"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" x2="12" y1="22" y2="12"/><circle cx="18.5" cy="15.5" r="2.5"/><path d="M20.27 17.27 22 19"/>',
    mail: '<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>',
    // Cowboy hat (2026-12-09, Prospecting): not in Lucide, drawn in its style
    // (24 grid, strokes only). Same path as cowboyHat in app.js.
    cowboyHat: '<path d="M2 14.8c1.6 2.6 5.2 4 10 4s8.4-1.4 10-4"/><path d="M6.4 16.1 7.5 7.3c.3-2.2 1.9-3.4 3.5-2.7l1 .5 1-.5c1.6-.7 3.2.5 3.5 2.7l1.1 8.8"/><path d="M6.8 13.1c3.3 1 7.1 1 10.4 0"/>',
    wheat: '<path d="M2 22 16 8"/><path d="M3.47 12.53 5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M7.47 8.53 9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M11.47 4.53 13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z"/><path d="M20 2h2v2a4 4 0 0 1-4 4h-2V6a4 4 0 0 1 4-4Z"/><path d="M11.47 17.47 13 19l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L5 19l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/><path d="M15.47 13.47 17 15l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L9 15l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/><path d="M19.47 9.47 21 11l-1.53 1.53a3.5 3.5 0 0 1-4.94 0L13 11l1.53-1.53a3.5 3.5 0 0 1 4.94 0Z"/>',
    chartColumn: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    trendingUp: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
    route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    // More (2026-12-18), Lucide "ellipsis".
    ellipsis: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    // NPS Surveys (2026-12-18), Lucide "smile".
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
    circlePlay: '<circle cx="12" cy="12" r="10"/><path d="M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z"/>',
  };

  // The tutorial video (Loom), linked from the rail's bottom group.
  var TUTORIAL_URL = "https://www.loom.com/share/ca0ee66a4e2c436696a2a30e279e2620";

  // The theme row's icons (shows the theme a click switches to).
  var SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  var MOON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function icon(name) {
    return '<svg class="fop-rail__icon" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + LUCIDE[name] + "</svg>";
  }

  // One rail entry: an icon and its label (the label shows only expanded;
  // collapsed, the title is the tooltip). attrs: extra attributes as text.
  function item(tag, iconName, label, attrs) {
    return "<" + tag + ' class="fop-rail__item" ' + (attrs || "") + ' title="' + esc(label) + '">' +
      icon(iconName) + '<span class="fop-rail__label">' + esc(label) + "</span></" + tag + ">";
  }

  function currentAttr(on) { return on ? ' aria-current="page"' : ""; }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function bindThemeBtn(btn) {
    function paint() {
      var light = currentTheme() === "light";
      btn.innerHTML = (light ? MOON_ICON : SUN_ICON) + "<span>" + (light ? "Dark mode" : "Light mode") + "</span>";
    }
    paint();
    btn.addEventListener("click", function () {
      var next = currentTheme() === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* private mode: not saved */ }
      paint();
    });
  }

  // Install app row (2026-12-21, Chris: "in settings, can we have a button
  // to prompt them to install it to the homescreen (if they're not in the
  // webapp already)? ... on ios you need to just show them how. desktop as
  // well"). Hidden inside the installed app. Where the browser offers its
  // own install prompt (auth.js keeps it on window.fbInstallPrompt), a
  // click opens that prompt; everywhere else it opens short steps for this
  // device and browser under the row.
  var INSTALL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg>';
  // iOS's Share symbol (Lucide "share"), shown inline in the iPhone steps.
  var SHARE_ICON = '<svg class="fop-umenu__inl" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v13"/><path d="m16 6-4-4-4 4"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/></svg>';

  function runningInstalled() {
    if (window.navigator.standalone === true || window.fbInstalled) return true;
    try {
      return ["standalone", "fullscreen", "minimal-ui", "window-controls-overlay"].some(function (m) {
        return window.matchMedia("(display-mode: " + m + ")").matches;
      });
    } catch (e) { return false; }
  }

  // Steps for installing by hand, by device and browser (HTML).
  function installSteps() {
    var ua = window.navigator.userAgent || "";
    // iPadOS reports itself as a Mac; touch points tell them apart.
    var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && window.navigator.maxTouchPoints > 1);
    var android = /Android/.test(ua);
    var firefox = /Firefox|FxiOS/.test(ua);
    var edge = /Edg(e|A|iOS)?\//.test(ua);
    var chromium = /Chrome|CriOS|Chromium/.test(ua);
    var safari = /Safari/.test(ua) && !chromium && !firefox && !edge && !/OPR|SamsungBrowser/.test(ua);
    var steps;
    if (ios) {
      steps = safari ?
        ["Tap the Share button " + SHARE_ICON + " in the toolbar.",
          "Scroll down and tap <b>Add to Home Screen</b>.",
          "Tap <b>Add</b>."] :
        ["Tap the Share button " + SHARE_ICON + " (in the address bar or the menu).",
          "Tap <b>Add to Home Screen</b>, then <b>Add</b>.",
          "Don't see it? Open this page in <b>Safari</b> and try there."];
    } else if (android) {
      steps = ["Open the browser menu (<b>&#8942;</b>, top right).",
        "Tap <b>Install app</b> or <b>Add to Home screen</b>.",
        "Tap <b>Install</b> or <b>Add</b>."];
    } else if (safari) {
      steps = ["In the menu bar, choose <b>File</b> &gt; <b>Add to Dock</b>.",
        "Click <b>Add</b>."];
    } else if (firefox) {
      steps = ["Firefox on a computer can't install web apps.",
        "Open this page in <b>Chrome</b>, <b>Edge</b> or <b>Safari</b> and use Install app there."];
    } else {
      steps = ["Click the install icon at the right end of the address bar,",
        "or open the browser menu (<b>&#8942;</b> or <b>&#8943;</b>) and choose the <b>Install</b> option."];
    }
    return '<div class="fop-umenu__lbl">Install Fairbank Sales</div><ol>' +
      steps.map(function (s) { return "<li>" + s + "</li>"; }).join("") + "</ol>";
  }

  function bindInstall(box) {
    if (!box) return;
    var btn = box.querySelector(".fop-umenu__install");
    var howto = box.querySelector(".fop-umenu__howto");
    function paint() {
      box.hidden = runningInstalled();
      if (box.hidden) { howto.hidden = true; btn.setAttribute("aria-expanded", "false"); }
    }
    paint();
    window.addEventListener("fb-install-change", paint);
    btn.addEventListener("click", function () {
      var prompt = window.fbInstallPrompt;
      if (prompt) {
        // A prompt can be used once; the browser fires a new one later if
        // the rep says no.
        window.fbInstallPrompt = null;
        prompt.prompt();
        if (prompt.userChoice) prompt.userChoice.then(paint, paint);
        return;
      }
      var open = howto.hidden;
      if (open) howto.innerHTML = installSteps();
      howto.hidden = !open;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  // The Settings menu: either button (rail or phone bar) toggles the panel;
  // a click outside it (the phone backdrop included) or Escape closes it
  // (Escape puts focus back on the button that opened it).
  function bindMenu(btns, panel, backdrop) {
    var opener = btns[0];
    function setOpen(open) {
      panel.hidden = !open;
      backdrop.hidden = !open;
      btns.forEach(function (b) { b.setAttribute("aria-expanded", open && b === opener ? "true" : "false"); });
    }
    btns.forEach(function (b) {
      b.addEventListener("click", function () { opener = b; setOpen(panel.hidden); });
    });
    document.addEventListener("click", function (e) {
      if (panel.hidden || panel.contains(e.target)) return;
      if (btns.some(function (b) { return b.contains(e.target); })) return;
      setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden) { setOpen(false); opener.focus(); }
    });
  }

  // The Eclipse id of who is really signed in (upper case), even while
  // acting as another rep (auth.js keeps the login in acting_for).
  function realUserId(user) {
    return String((user.acting_for || user).e_user_id || "").toUpperCase();
  }

  // This page's URL acting as rep id: ?e_user_id=<id>, other params and
  // the hash kept.
  function actAsUrl(id) {
    var q = new URLSearchParams(window.location.search);
    q.set("e_user_id", id);
    return window.location.pathname + "?" + q.toString() + window.location.hash;
  }

  // The Settings panel's user rows. Redrawn when build() runs again (the
  // rep acted as is looked up after the early mount(), auth.js).
  function userRowsHtml(user) {
    var name = user.name || user.e_user_id || "";
    return '<div class="fop-umenu__row">' +
      '<span class="fop-umenu__lbl">' + (user.acting_for ? "Acting as" : "Signed in") + "</span>" + esc(name) + "</div>" +
      // Acting as another rep (?e_user_id=): who is really signed in.
      (user.acting_for ? '<div class="fop-umenu__row"><span class="fop-umenu__lbl">Signed in as</span>' +
        esc(user.acting_for.name || user.acting_for.e_user_id) + "</div>" : "") +
      (user.email ? '<div class="fop-umenu__row"><span class="fop-umenu__lbl">Email</span>' + esc(user.email) + "</div>" : "") +
      '<div class="fop-umenu__row"><span class="fop-umenu__lbl">Eclipse ID</span>' + esc(user.e_user_id || "") + "</div>";
  }

  // True when this page is framed inside an orders panel: Customers, Orders,
  // or Project Harvest (reports, added 2026-11-26: it reuses the Customers
  // panel, so order placement there drew a second rail)
  // (the same check as fopEmbedded() in app.js).
  function embedded() {
    try {
      return window.parent !== window && !!window.parent.document.querySelector('main[data-page="customers"], main[data-page="deals"], main[data-page="reports"], main[data-page="prospecting"], main[data-page="blitz"]');
    } catch (e) { return false; }
  }

  // Early mount (2026-11-26, on request: "the sidebar shouldn't disappear
  // when i switch between users and companies"). Called by an inline
  // script right after <body> on every page with the rail, so the rail is
  // there from the first paint instead of only once the page script has
  // loaded (and, acting as a rep, their lookup has answered). The page
  // script's own build() call then reuses it.
  // Signed out (auth.js's gate) it does nothing, and the page builds the
  // rail after sign-in as before. opts: { current, base } as for build().
  function mount(opts) {
    if (!window.FB_USER || !document.body) return;
    if (opts.current !== "customers" && opts.current !== "deals" && opts.current !== "reports" && opts.current !== "prospecting" && embedded()) document.documentElement.classList.add("fop-embed");
    build({ user: window.FB_USER, current: opts.current, base: opts.base });
  }

  // ── More (2026-12-18, Chris: "a dot dot dot symbol from Lucide ... the
  // same way as it's in ProfitPad CRM. When you hover over it, it'll show a
  // menu ... contacts, users, and NPS surveys") ──
  // Each link keeps who could see it before: Contacts for contactsOn(),
  // Users for admins, NPS Surveys for execs and admins. Someone with none
  // (a plain rep) gets no More at all. As in the CRM's Sidebar.tsx: on the
  // rail, hovering More opens its flyout beside the rail, top aligned with
  // the button; a click opens it too (touch, keyboard) and never closes it;
  // a click outside it or Escape closes it. On phones it is a tab on the
  // bottom bar that opens the same links as a sheet (the CRM lists them in
  // its phone drawer; this app has the bottom bar instead). On a page in
  // it, More shows as the place you are.
  var MORE_PAGES = ["contacts", "users", "nps"];
  function moreLinks(user, urls) {
    var out = [];
    if (contactsOn(user)) out.push({ page: "contacts", href: urls.contacts, icon: "users", label: "Contacts" });
    if (isAdmin(user)) out.push({ page: "users", href: urls.users, icon: "userCog", label: "Users" });
    if (isExec(user) || isAdmin(user)) out.push({ page: "nps", href: urls.nps, icon: "smile", label: "NPS Surveys" });
    return out;
  }

  var built = null;

  function build(opts) {
    var user = opts.user || {};
    // Already built (mount()): redraw what may have changed since, the
    // user rows, and hand back the same elements.
    if (built) {
      built.panel.querySelector('[data-cell="user-rows"]').innerHTML = userRowsHtml(user);
      var execItem = built.rail.querySelector('[data-cell="exec-item"]');
      if (execItem) execItem.hidden = !isExec(user);
      var blitzItem = built.rail.querySelector('[data-cell="blitz-item"]');
      if (blitzItem) blitzItem.hidden = !isAdmin(user);
      built.redrawMore(user);
      Array.prototype.forEach.call(built.tabbar.querySelectorAll('[data-cell="tab"]'), function (a) { a.remove(); });
      built.closeCustMenu();
      built.closeMore();
      built.tabbar.insertAdjacentHTML("afterbegin", built.tabLinksHtml(user));
      return built;
    }
    var current = opts.current || "order-placement";
    var base = opts.base || "";
    // Keep ?e_user_id= (acting as another rep, auth.js) on every link.
    var actAs = new URLSearchParams(window.location.search).get("e_user_id");
    function link(path) { return (path || "./") + (actAs ? "?e_user_id=" + encodeURIComponent(actAs) : ""); }
    var home = link(base);                                       // order placement's customer search
    var customers = link(base + "customers/");
    var deals = link(base + "orders/");
    var users = link(base + "users/");
    var contacts = link(base + "contacts/");
    // Project Harvest and Executive Dash live at the site root (/harvest/,
    // /executive/; moved 2026-12-02, the old order-placement/ URLs redirect).
    var reports = link(base + "../harvest/");
    var prospecting = link(base + "../prospecting/");
    var executive = link(base + "../executive/");
    var blitz = link(base + "../sales-blitz/");
    var outlook = link(base + "../outlook-sync/");
    var productLookup = link(base + "../product-lookup/");
    var nps = link(base + "../nps/");
    var moreUrls = { contacts: contacts, users: users, nps: nps };
    var opPage = current === "order-placement" || current === "new-customer";
    var admin = isAdmin(user);

    var rail = document.createElement("nav");
    rail.className = "fop-rail";
    rail.setAttribute("aria-label", "Main");
    rail.innerHTML =
      '<div class="fop-rail__top">' +
      '<a class="fop-rail__logo" href="' + esc(home) + '" data-side="home" title="Order placement" aria-label="Fairbank order placement">' +
      '<img src="' + esc(base) + 'fairbank-mark.png" alt="" width="32" height="24"></a>' +
      // Search is order placement's customer search, so it is the current
      // item there (and on New customer, part of order placement). There is
      // no separate Order placement item (removed 2026-11-26, on request: it
      // went to the same place).
      item("a", "search", "Search", 'href="' + esc(home) + '" data-side="search"' + currentAttr(opPage)) +
      // Product Lookup, right under Search on every page, for everyone
      // (2026-11-26, on request: "show this icon permanently, just below
      // the search icon. don't show it on mobile"). Not on the phone
      // bottom bar (the rail itself is hidden under 768px).
      item("a", "packageSearch", "Product Lookup", 'href="' + esc(productLookup) + '"' + currentAttr(current === "product-lookup")) +
      "</div>" +
      '<div class="fop-rail__items">' +
      '<div class="fop-rail__divider"></div>' +
      item("a", "building2", "Customers", 'href="' + esc(customers) + '"' + currentAttr(current === "customers")) +
      // Orders table (HubSpot deals; 2026-11-26, on request, renamed from
      // "Deals" the same day), under Customers.
      item("a", "handshake", "Orders", 'href="' + esc(deals) + '"' + currentAttr(current === "deals")) +
      // Reports (Project Harvest, 2026-11-26), under Orders, for everyone.
      // Labelled "Project Harvest" since 2026-11-30 (on request).
      // Prospecting (2026-12-09, on request: "in the sidebar, this should go
      // right above ph"), for everyone.
      item("a", "cowboyHat", "Prospecting", 'href="' + esc(prospecting) + '"' + currentAttr(current === "prospecting")) +
      item("a", "wheat", "Project Harvest",'href="' + esc(reports) + '"' + currentAttr(current === "reports")) +
      // Executive Dash (HubSpot dashboard 21234379 in SQL, 2026-11-26), under
      // Reports, for execs only (hidden otherwise; build() re-checks it
      // once the rep acted as is looked up).
      // Labelled "Executive Dash" since 2026-11-30 (on request).
      item("a", "trendingUp", "Executive Dash", 'href="' + esc(executive) + '" data-cell="exec-item"' +
        (isExec(user) ? "" : " hidden") + currentAttr(current === "executive")) +
      // Sales Blitz (route planner, 2026-12-03), under Executive Dash and for
      // admins only since later that day (on request: "put
      // sales blitz below the exec dash, and have it only be visible to
      // me"); hidden otherwise, build() re-checks it like the exec item. Only
      // the menu item is hidden: the page still opens from its URL. Desktop
      // only, so it is not on the phone bottom bar.
      item("a", "route", "Sales Blitz", 'href="' + esc(blitz) + '" data-cell="blitz-item"' +
        (admin ? "" : " hidden") + currentAttr(current === "blitz")) +
      // More (2026-12-18, see MORE_PAGES): Contacts, Users and NPS Surveys,
      // each as its role allows; hidden when there are none. It replaced the
      // Users, Contacts and NPS Surveys items that showed only on their own
      // page; on those pages More is the current item instead.
      item("button", "ellipsis", "More", 'type="button" data-side="more" aria-haspopup="true" aria-expanded="false"' +
        (MORE_PAGES.indexOf(current) !== -1 ? ' data-current="true"' : "")) +
      // Outlook Sync: admins only (2026-11-26, on request: "only becchr
      // should be able to see the users menu and the outlook integration"),
      // in the rail only on its own page; elsewhere the Settings panel's
      // link is the way there. "Outlook Sync" (the page's title): "Outlook
      // integration" is cut off in the 200px expanded rail.
      (admin && current === "outlook" ? item("a", "mail", "Outlook Sync", 'href="' + esc(outlook) + '"' + currentAttr(true)) : "") +
      '<div class="fop-rail__links" data-cell="hdr-links"></div>' +
      "</div>" +
      '<div class="fop-rail__bottom">' +
      item("button", "panelLeftOpen", "Expand", 'type="button" data-side="toggle"') +
      // Tutorial video (2026-12-02, on request): between Collapse and
      // Settings, opens the Loom video in a new tab.
      item("a", "circlePlay", "Tutorial Video", 'href="' + esc(TUTORIAL_URL) + '" target="_blank" rel="noopener"') +
      item("button", "settings", "Settings", 'type="button" data-side="settings" aria-haspopup="true" aria-expanded="false"') +
      "</div>";

    var panel = document.createElement("div");
    panel.className = "fop-rail__panel";
    panel.hidden = true;
    panel.innerHTML =
      '<div data-cell="user-rows">' + userRowsHtml(user) + "</div>" +
      '<button type="button" class="fop-umenu__theme"></button>' +
      // Install app (2026-12-21): hidden when already running as the
      // installed app; see bindInstall().
      '<div data-cell="install" hidden>' +
        '<button type="button" class="fop-umenu__theme fop-umenu__install" aria-expanded="false">' +
          INSTALL_ICON + "<span>Install app</span></button>" +
        '<div class="fop-umenu__howto" hidden></div>' +
      "</div>" +
      // Admin pages, above Sign out: Users and the Outlook Sync settings
      // page (2026-11-26, on request), for admins only. Users is in More as
      // well (2026-12-18, Chris: "keep users in the settings. So users will
      // be in both places"); Contacts moved to More the same day ("Remove
      // contacts from the settings thing").
      (admin ? '<a class="fop-umenu__link" href="' + esc(users) + '">Users</a>' +
        '<a class="fop-umenu__link" href="' + esc(outlook) + '">Outlook Sync</a>' : "") +
      // "Sign in as coxdav" (2026-11-30, on request: "to my user
      // specifically, add a button in the settings menu"): only when the
      // real login is BECCHR (acting_for holds it while acting as a rep),
      // and not while already acting as COXDAV. Reloads this page with
      // ?e_user_id=COXDAV (auth.js's act-as), keeping its other params.
      // Labelled "Sign in as Dave Cox" since 2026-11-30 (on request).
      (realUserId(user) === "BECCHR" && String(user.e_user_id || "").toUpperCase() !== "COXDAV" ?
        '<a class="fop-umenu__link" href="' + esc(actAsUrl("COXDAV")) + '">Sign in as Dave Cox</a>' : "") +
      // No Feedback row (2026-12-09, on request: "no one uses it").
      '<button type="button" class="fop-umenu__out">Sign out</button>';

    var tabbar = document.createElement("nav");
    tabbar.className = "fop-tabbar";
    tabbar.setAttribute("aria-label", "Main");
    // Phone bottom bar (2026-11-27, on request): Executive, Customers (a
    // menu), Search, Settings for execs (2026-12-09); Prospecting, Harvest, Search, Settings for other
    // reps (2026-12-09); for admins: Executive, Harvest, Search, Settings
    // (Search replaced Orders on 2026-12-01, on request). Harvest
    // is the Project Harvest reports page. The links are redrawn by build()
    // when the rep acted as is known; Settings stays put (bindMenu()).
    // Every tab but Settings carries data-cell="tab", so build() can redraw them.
    function tab(href, iconName, label, on, extra) {
      return '<a class="fop-tabbar__item" data-cell="tab" href="' + esc(href) + '"' + (extra || "") + currentAttr(on) + ">" +
        icon(iconName) + "<span>" + esc(label) + "</span></a>";
    }
    // The pages under the execs' Customers tab (its menu, custMenu below).
    var CUST_PAGES = ["customers", "prospecting", "reports"];
    // More is not on the phone bottom bar (2026-12-20, on request: "the more
    // menu shouldn't show in the hotbar on mobile"); it stays on the desktop
    // rail only. It was added after Search on 2026-12-18.
    function tabLinksHtml(u) {
      return tabLinksBase(u);
    }
    function tabLinksBase(u) {
      var harvest = tab(reports, "wheat", "Harvest", current === "reports");
      var search = tab(home, "search", "Search", opPage, ' data-side="search"');
      // Execs, who see the Executive Dash (2026-12-09, on request: "for execs
      // who can see the exec dashboard, have the bottom bar be: Executive,
      // Customers - opens a menu with [All customers, Prospecting, Harvest],
      // Search, Settings"). Checked before admin, so an admin who is also an
      // exec gets this bar. Customers is a button that opens custMenu; it
      // shows as current on any of the three pages in it.
      if (isExec(u)) {
        return tab(executive, "trendingUp", "Executive", current === "executive") +
          '<button type="button" class="fop-tabbar__item" data-cell="tab" data-side="customers" aria-haspopup="true" aria-expanded="false"' +
          (CUST_PAGES.indexOf(current) !== -1 ? ' data-current="true"' : "") + ">" +
          icon("building2") + "<span>Customers</span></button>" + search;
      }
      if (isAdmin(u)) {
        return tab(executive, "trendingUp", "Executive", current === "executive") + harvest + search;
      }
      // Every other rep gets Prospecting, Harvest, Search (2026-12-09, on
      // request: "for non-admins/managers on mobile, have the hotbar be
      // prospecting, harvest, search, settings").
      return tab(prospecting, "cowboyHat", "Prospecting", current === "prospecting") + harvest + search;
    }
    tabbar.innerHTML = tabLinksHtml(user) +
      '<button type="button" class="fop-tabbar__item" data-side="settings" aria-haspopup="true" aria-expanded="false">' +
        icon("settings") + "<span>Settings</span></button>";

    var backdrop = document.createElement("div");
    backdrop.className = "fop-sheet-backdrop";
    backdrop.hidden = true;

    // The execs' Customers menu (2026-12-09): a sheet like Settings, rising
    // from behind the bar, with All customers, Prospecting and Harvest. It
    // has its own backdrop so the Settings sheet's handlers never close it.
    function custLink(href, iconName, label, page) {
      return '<a class="fop-umenu__link fop-tabmenu__link" href="' + esc(href) + '"' + currentAttr(current === page) + ">" +
        icon(iconName) + "<span>" + esc(label) + "</span></a>";
    }
    var custMenu = document.createElement("div");
    custMenu.className = "fop-rail__panel fop-tabmenu";
    custMenu.setAttribute("aria-label", "Customers");
    custMenu.hidden = true;
    custMenu.innerHTML =
      custLink(customers, "building2", "All customers", "customers") +
      custLink(prospecting, "cowboyHat", "Prospecting", "prospecting") +
      custLink(reports, "wheat", "Project Harvest", "reports");
    var custBackdrop = document.createElement("div");
    custBackdrop.className = "fop-sheet-backdrop";
    custBackdrop.hidden = true;

    // The More menu (2026-12-18): a flyout beside the rail on desktop, a
    // sheet over a dimmed page on phones (the Settings sheet's styles).
    var moreMenu = document.createElement("div");
    moreMenu.className = "fop-rail__panel fop-moremenu";
    moreMenu.setAttribute("role", "menu");
    moreMenu.setAttribute("aria-label", "More");
    moreMenu.hidden = true;
    var moreBackdrop = document.createElement("div");
    moreBackdrop.className = "fop-sheet-backdrop";
    moreBackdrop.hidden = true;

    document.body.insertBefore(rail, document.body.firstChild);
    document.body.appendChild(tabbar);
    document.body.appendChild(backdrop);
    document.body.appendChild(panel);
    document.body.appendChild(custBackdrop);
    document.body.appendChild(custMenu);
    document.body.appendChild(moreBackdrop);
    document.body.appendChild(moreMenu);
    document.body.classList.add("fop-has-rail");

    // Open / close it. The Customers button is redrawn with the tabs
    // (build() again), so it is found by delegation on the bar.
    function custBtn() { return tabbar.querySelector('[data-side="customers"]'); }
    function setCustOpen(open) {
      custMenu.hidden = !open;
      custBackdrop.hidden = !open;
      var b = custBtn();
      if (b) b.setAttribute("aria-expanded", open ? "true" : "false");
    }
    tabbar.addEventListener("click", function (e) {
      if (e.target.closest('[data-side="customers"]')) setCustOpen(custMenu.hidden);
    });
    document.addEventListener("click", function (e) {
      if (custMenu.hidden || custMenu.contains(e.target)) return;
      var b = custBtn();
      if (b && b.contains(e.target)) return;
      setCustOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !custMenu.hidden) {
        setCustOpen(false);
        var b = custBtn();
        if (b) b.focus();
      }
    });

    // More: the links for this user, the rail item hidden when there are none.
    var moreRailBtn = rail.querySelector('[data-side="more"]');
    var moreOpener = null;
    function redrawMore(u) {
      var links = moreLinks(u, moreUrls);
      moreRailBtn.hidden = !links.length;
      moreMenu.innerHTML = '<h3 class="fop-moremenu__title">More</h3>' + links.map(function (l) {
        return '<a class="fop-umenu__link fop-tabmenu__link fop-moremenu__link" role="menuitem" href="' + esc(l.href) + '"' + currentAttr(current === l.page) + ">" +
          icon(l.icon) + "<span>" + esc(l.label) + "</span></a>";
      }).join("");
      if (!links.length) setMoreOpen(false);
    }
    function setMoreOpen(open, btn) {
      if (open && btn) {
        moreOpener = btn;
        // One menu at a time: hovering More closes Settings (a click already
        // does, through bindMenu's outside click).
        if (!panel.hidden) {
          panel.hidden = true;
          backdrop.hidden = true;
          Array.prototype.forEach.call(document.querySelectorAll('[data-side="settings"]'), function (b) { b.setAttribute("aria-expanded", "false"); });
        }
        // Desktop: top aligned with the rail button (16px above, like the
        // CRM), kept on screen. The phone sheet's CSS ignores top.
        if (btn === moreRailBtn) {
          moreMenu.hidden = false;
          var h = moreMenu.offsetHeight;
          var top = btn.getBoundingClientRect().top - 16;
          moreMenu.style.top = Math.max(8, Math.min(top, window.innerHeight - h - 8)) + "px";
        } else {
          moreMenu.style.top = "";
        }
      }
      moreMenu.hidden = !open;
      moreBackdrop.hidden = !open;
      [moreRailBtn, tabbar.querySelector('[data-side="more"]')].forEach(function (b) {
        if (b) b.setAttribute("aria-expanded", open && b === moreOpener ? "true" : "false");
      });
    }
    redrawMore(user);
    // Rail: hover opens (pointer devices only, so a tap is just a click);
    // a click opens and never closes, since hover already opened it.
    moreRailBtn.addEventListener("mouseenter", function (e) {
      if (window.matchMedia && !window.matchMedia("(hover: hover)").matches) return;
      setMoreOpen(true, moreRailBtn);
    });
    moreRailBtn.addEventListener("click", function () { setMoreOpen(true, moreRailBtn); });
    // Bottom bar: the tab toggles the sheet (redrawn with the tabs, so found
    // by delegation).
    tabbar.addEventListener("click", function (e) {
      var b = e.target.closest('[data-side="more"]');
      if (b) setMoreOpen(moreMenu.hidden || moreOpener !== b, b);
    });
    document.addEventListener("mousedown", function (e) {
      if (moreMenu.hidden || moreMenu.contains(e.target)) return;
      if (e.target.closest && e.target.closest('[data-side="more"]')) return;
      setMoreOpen(false);
    });
    document.addEventListener("click", function (e) {
      if (moreMenu.hidden || moreMenu.contains(e.target)) return;
      if (e.target.closest && e.target.closest('[data-side="more"]')) return;
      setMoreOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !moreMenu.hidden) {
        setMoreOpen(false);
        if (moreOpener && document.body.contains(moreOpener)) moreOpener.focus();
      }
    });
    // Opening Settings or the Customers sheet closes More, as in the CRM
    // (one flyout at a time).
    [rail.querySelector('[data-side="settings"]'), tabbar.querySelector('[data-side="settings"]')].forEach(function (b) {
      b.addEventListener("click", function () { setMoreOpen(false); });
    });
    tabbar.addEventListener("click", function (e) {
      if (e.target.closest('[data-side="customers"]')) setMoreOpen(false);
    });

    bindThemeBtn(panel.querySelector(".fop-umenu__theme"));
    bindInstall(panel.querySelector('[data-cell="install"]'));
    panel.querySelector(".fop-umenu__out").addEventListener("click", function () {
      if (window.fbSignOut) window.fbSignOut();
    });
    bindMenu([rail.querySelector('[data-side="settings"]'), tabbar.querySelector('[data-side="settings"]')], panel, backdrop);

    // Expand / Collapse: the label says what a click does; the icon is the
    // CRM's (PanelLeftOpen collapsed, PanelLeftClose expanded).
    var toggle = rail.querySelector('[data-side="toggle"]');
    function setExpanded(on, keep) {
      document.documentElement.classList.toggle("fop-rail-x", on);
      var label = on ? "Collapse" : "Expand";
      toggle.title = label;
      toggle.innerHTML = icon(on ? "panelLeftClose" : "panelLeftOpen") + '<span class="fop-rail__label">' + label + "</span>";
      if (keep) return;   // a peek (below): the saved choice stays as it is
      try { localStorage.setItem(SIDE_KEY, on ? "1" : "0"); } catch (e) { /* private mode: not saved */ }
    }
    // Expanded by default (2026-11-30, on request); a saved "0" keeps it collapsed.
    var saved = true;
    try { saved = localStorage.getItem(SIDE_KEY) !== "0"; } catch (e) { /* private mode */ }
    // Sales Blitz needs the width for its map and list (2026-12-03, on
    // request): someone who keeps the rail expanded gets it collapsed on
    // that page, and it opens over the page (html.fop-rail-peek: the page
    // does not move) while the pointer or the keyboard focus is in it.
    // Nothing is saved, so other pages stay expanded. A click on Expand /
    // Collapse ends the peek and works as on any page (and is saved).
    var peek = current === "blitz" && saved;
    setExpanded(peek ? false : saved, peek);
    // No Expand / Collapse button on Sales Blitz at all (2026-12-03, on
    // request). The rail stays collapsed there; with the rail saved as
    // expanded it still opens over the page on hover (the peek below).
    if (current === "blitz") toggle.style.display = "none";
    if (peek) {
      document.documentElement.classList.add("fop-rail-peek");
      var peekOpen = function (on) { if (peek) setExpanded(on, true); };
      rail.addEventListener("mouseenter", function () { peekOpen(true); });
      rail.addEventListener("mouseleave", function () { if (!rail.contains(document.activeElement)) peekOpen(false); });
      rail.addEventListener("focusin", function () { peekOpen(true); });
      rail.addEventListener("focusout", function (e) { if (!rail.contains(e.relatedTarget) && !rail.matches(":hover")) peekOpen(false); });
    }
    toggle.addEventListener("click", function () {
      if (peek) { peek = false; document.documentElement.classList.remove("fop-rail-peek"); }
      setExpanded(!document.documentElement.classList.contains("fop-rail-x"));
    });

    built = { rail: rail, tabbar: tabbar, panel: panel, current: current, tabLinksHtml: tabLinksHtml,
      closeCustMenu: function () { setCustOpen(false); },
      closeMore: function () { setMoreOpen(false); },
      redrawMore: redrawMore,
      links: { customers: customers, deals: deals, "order-placement": home } };
    focusOnArrival(current);
    return built;
  }

  // ── Page shortcuts (2026-11-26, on request: "ctrl/alt c for customers,
  // ctrl/alt o for orders, ctrl/alt s for search") ──
  // Control on a Mac, Alt elsewhere (app.js's isShortcutMod(); Control+C /
  // Control+O / Control+N are the browser's own on Windows):
  //   C  Customers, its search box focused
  //   O  Orders, its search box focused
  //   S  Search (order placement's customer search, box focused)
  // On the page already, only the box is focused (Search on order placement
  // goes through the rail's Search link, so leaving an unsaved order asks
  // first). Elsewhere the page opens and the box is focused once it is drawn
  // (FOCUS_KEY in sessionStorage, read by focusOnArrival()).
  // Page shortcuts win: the listener is on window, so it runs after the
  // page's own (on #app and document) and skips a key they took
  // (defaultPrevented). That keeps order placement's Alt+O / Alt+S (new
  // order, new ship-to, place order, stock), and the Customers panel's
  // Alt+O / Alt+N (initCustomers()).
  // In a page framed in a Customers or Orders panel, a key the frame did not
  // take goes up to the parent page, as if pressed there.
  var isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  function isShortcutMod(e) { return isMac ? e.ctrlKey && !e.altKey && !e.metaKey : e.altKey && !e.ctrlKey && !e.metaKey; }
  var FOCUS_KEY = "fop-focus-search";
  var SHORTCUT_PAGE = { KeyC: "customers", KeyO: "deals", KeyS: "order-placement" };
  var SEARCH_BOX = { customers: "#fcu-q", deals: "#fdl-q", "order-placement": "#fop-customer-search" };

  // Focus the box once it is there (app.js draws the page after load).
  function focusBox(sel) {
    var tries = 0;
    (function look() {
      var el = document.querySelector(sel);
      if (el && !el.disabled && !el.closest("[hidden]")) { el.focus(); if (el.select) el.select(); return; }
      if (++tries < 100) setTimeout(look, 50);
    })();
  }

  function focusOnArrival(current) {
    var want = null;
    try { want = sessionStorage.getItem(FOCUS_KEY); sessionStorage.removeItem(FOCUS_KEY); } catch (e) { /* private mode */ }
    if (want && want === current && SEARCH_BOX[want] && !embedded()) focusBox(SEARCH_BOX[want]);
  }

  function runShortcut(page) {
    if (!built) return;
    if (page === "order-placement" && built.current === "order-placement") {
      built.rail.querySelector('[data-side="search"]').click();
      return;
    }
    if (page === built.current) { focusBox(SEARCH_BOX[page]); return; }
    try { sessionStorage.setItem(FOCUS_KEY, page); } catch (e) { /* private mode: page opens, box not focused */ }
    window.location.href = built.links[page];
  }

  window.addEventListener("keydown", function (e) {
    if (e.defaultPrevented || !isShortcutMod(e) || e.shiftKey) return;
    var page = SHORTCUT_PAGE[e.code];
    if (!page) return;
    e.preventDefault();
    if (embedded()) {
      try {
        var P = window.parent;
        P.document.dispatchEvent(new P.KeyboardEvent("keydown", {
          key: e.key, code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, bubbles: true, cancelable: true,
        }));
      } catch (err) { /* parent gone */ }
      return;
    }
    runShortcut(page);
  });

  window.FbRail = { build: build, mount: mount, item: item, icon: icon, isAdmin: isAdmin, isExec: isExec, contactsOn: contactsOn };
})();
