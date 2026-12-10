/* ============================================================
   Fairbank: Outlook Sync
   All IDs match the fom-* prefixes used in index.html.
   Wrapped in an IIFE so nothing leaks onto window.
   ============================================================ */

(function () {

  // ── Config ──────────────────────────────────────────────────
  // Signed-in, admins-only webhook (2026-12-07; was the public outlook-dash).
  // auth.js adds the session token (e-order-placement/ is PROTECTED); the
  // flow answers 403 unless the token's e_user_id is an admin.
  var WEBHOOK_URL = 'https://n8n.fairbankequipment.com/webhook/e-order-placement/outlook';

  // Order here is the order settings are sent back in the POST body.
  var SETTING_KEYS = {
    users_to_sync:      'users',
    emails_to_exclude:  'emails',
    domains_to_exclude: 'domains',
    domains_to_include: 'domains',
  };

  var EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var DOMAIN_RE = /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

  // Users to sync must belong to one of these mailbox domains. Since
  // 2026-12-07 the list comes from the internal_domains row of
  // fairbank_sales_settings (sent with the settings GET, applied by
  // setUserDomains() in parseSettings()); these are the defaults until then.
  var USER_DOMAINS  = ['@fairbankequipment.com', '@bigwsales.com'];
  var USER_EMAIL_RE = /^[^\s@]+@(fairbankequipment\.com|bigwsales\.com)$/;
  function setUserDomains(list) {
    var doms = (Array.isArray(list) ? list : []).map(function (d) {
      return String(d || '').trim().toLowerCase().replace(/^@/, '');
    }).filter(function (d) { return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d); });
    if (!doms.length) return;
    USER_DOMAINS = doms.map(function (d) { return '@' + d; });
    USER_EMAIL_RE = new RegExp('^[^\\s@]+@(' + doms.map(function (d) { return d.replace(/[.-]/g, '\\$&'); }).join('|') + ')$');
  }
  var USER_ID_RE    = /^[A-Z]{6}$/;

  var ICON_X =
    '<svg viewBox="0 0 14 14" fill="none" aria-hidden="true">' +
      '<path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
    '</svg>';


  // ── Shared utility ───────────────────────────────────────────
  function $(id) { return document.getElementById(id); }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function fetchRequest(name) {
    var url = new URL(WEBHOOK_URL);
    url.searchParams.set('request', name);
    return fetch(url.toString()).then(function (res) {
      if (!res.ok) throw new Error('Server returned ' + res.status);
      return res.json();
    });
  }

  function showStateError(boxId, msg) {
    var box = $(boxId);
    box.querySelector('.state-msg').textContent = msg;
    box.classList.toggle('show', !!msg);
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('fom-toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }


  // ── Left rail (shared with order placement) ──────────────────
  // The same sidebar as order placement (2026-11-26, on request: "make the
  // outlook integration page and the main share the same sidebar"): built
  // by ../order-placement/rail.js (FbRail.build(), loaded before this
  // script in index.html), with Outlook Sync marked current. Rail on
  // desktop, bottom bar on phones; styles in ../order-placement/styles.css.
  function initHeader(user) {
    window.FbRail.build({
      user: user,
      current: 'outlook',
      base: '../order-placement/',
    });
  }


  // ── Tabs ─────────────────────────────────────────────────────
  var navBtns = document.querySelectorAll('.fairbank-outlook-module .fom-nav-btn');

  function setTab(name) {
    navBtns.forEach(function (btn) {
      var on = btn.dataset.tab === name;
      btn.classList.toggle('active', on);
      btn.classList.toggle('fop-tab--active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    // Shows the open tab's Refresh / Reload button (styles.css).
    document.querySelector('.fairbank-outlook-module .fom-main').setAttribute('data-tab', name);
    document.querySelectorAll('.fairbank-outlook-module .fom-panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'fom-panel-' + name);
    });
    $('fom-savebar').classList.toggle('show', name === 'settings' && isDirty());
    if (name === 'settings') updateChipCards();
    if (name === 'dashboard' && infoAll.length) renderTime();
    if (name !== 'dashboard') closeRange();
    if (name === 'emails' && !emailsLoaded) loadEmails(false);
    if (name !== 'emails' && emailPicked >= 0) closeEmailPanel();
    if (name !== 'emails' && contactKit) { contactKit.closeContact(); if (contactKit.selected) contactKit.closePanel(); }
    // The tab is ?tab= in the URL (2026-12-07, on request: query params
    // instead of #). Settings is the default, so it removes the param.
    setUrlParam('tab', name === 'settings' ? null : name);
  }

  navBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      setTab(btn.dataset.tab);
      window.scrollTo(0, 0);
    });
  });


  // ── Dashboard: raw JSON highlighting ──────────────────────────
  function highlightJson(json) {
    return escHtml(json).replace(
      /(&quot;(?:\\.|[^\\&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
      function (match, str, colon, bool) {
        if (str)  return colon ? '<span class="tok-key">' + str + '</span>' + colon : '<span class="tok-str">' + str + '</span>';
        if (bool) return '<span class="tok-bool">' + match + '</span>';
        if (match === 'null') return '<span class="tok-null">null</span>';
        return '<span class="tok-num">' + match + '</span>';
      }
    );
  }

  // ── Dashboard chart (emails sent / received per user) ────────
  var infoUsers = [];       // normalised rows from users_json
  var chartSort = 'sent';   // sent desc, then received desc, then e_user_id asc
  var chartView = 'chart';

  var CHART_SORTS = {
    total:    function (a, b) { return (b.sent + b.received) - (a.sent + a.received) || a.id.localeCompare(b.id); },
    sent:     function (a, b) { return b.sent - a.sent || b.received - a.received || a.id.localeCompare(b.id); },
    received: function (a, b) { return b.received - a.received || b.sent - a.sent || a.id.localeCompare(b.id); },
    id:       function (a, b) { return a.id.localeCompare(b.id); },
  };

  function parseInfoUsers(data) {
    var rows = data && Array.isArray(data.users_json) ? data.users_json : null;
    if (!rows) throw new Error('Response did not include users_json.');
    return rows.map(function (u) {
      return {
        id:       String(u.e_user_id || '?'),
        email:    String(u.email_address || ''),
        owner:    u.hs_owner_id ? String(u.hs_owner_id) : '',
        sent:     Number(u.emails_sent) || 0,
        received: Number(u.emails_received) || 0,
        // Hover card only, not charted. null until n8n sends the field.
        contacts: u.unique_contacts == null ? null : Number(u.unique_contacts) || 0,
      };
    });
  }

  // Integer tick step of 1, 2 or 5 x 10^n giving about four intervals
  function niceTicks(max) {
    if (max <= 0) return [0, 1, 2, 3, 4, 5];
    var raw  = max / 4;
    var mag  = Math.pow(10, Math.floor(Math.log10(raw)));
    var step = [1, 2, 5, 10].map(function (m) { return m * mag; })
      .filter(function (v) { return v >= raw && v >= 1; })[0] || 1;
    var top = Math.ceil(max / step) * step;
    var ticks = [];
    for (var t = 0; t <= top; t += step) ticks.push(t);
    return ticks;
  }

  function fmtNum(n) { return Number(n).toLocaleString(); }

  // One owner picked: the third tile is that owner's unique contacts
  // instead of active users.
  function renderTiles() {
    var sent = 0, received = 0, active = 0, contacts = 0, hasContacts = false;
    infoUsers.forEach(function (u) {
      sent += u.sent;
      received += u.received;
      if (u.sent + u.received > 0) active++;
      if (u.contacts != null) { contacts += u.contacts; hasContacts = true; }
    });
    var set = whoSet();
    var third = set && Object.keys(set).length === 1
      ? '<div class="fom-tile"><div class="fom-tile-label">Unique Contacts</div>' +
          '<div class="fom-tile-value">' + (hasContacts ? fmtNum(contacts) : '--') + '</div></div>'
      : '<div class="fom-tile"><div class="fom-tile-label">Active Users</div>' +
          '<div class="fom-tile-value">' + active + '<span class="fom-tile-of"> of ' + infoUsers.length + '</span></div></div>';
    $('fom-info-tiles').innerHTML =
      '<div class="fom-tile"><div class="fom-tile-label"><span class="fom-swatch fom-swatch-sent"></span>Emails Sent</div>' +
        '<div class="fom-tile-value">' + fmtNum(sent) + '</div></div>' +
      '<div class="fom-tile"><div class="fom-tile-label"><span class="fom-swatch fom-swatch-recv"></span>Emails Received</div>' +
        '<div class="fom-tile-value">' + fmtNum(received) + '</div></div>' +
      third;
  }

  // Left out of Emails by User (chart and table) only; tiles and Emails
  // over Time still count them. Matched on mailbox or HubSpot name
  // (2026-12-09, on request: hide Lirjon).
  var HIDE_FROM_BY_USER = ['lirjon'];

  function hiddenFromByUser(u) {
    var hay = (u.email + ' ' + ownerLabel(u.email)).toLowerCase();
    return HIDE_FROM_BY_USER.some(function (s) { return hay.indexOf(s) !== -1; });
  }

  function sortedUsers() {
    return infoUsers.filter(function (u) { return !hiddenFromByUser(u); })
      .sort(CHART_SORTS[chartSort] || CHART_SORTS.sent);
  }

  function renderChart() {
    var chart = $('fom-chart');
    var users = sortedUsers();
    if (!users.length) {
      chart.innerHTML = '<div class="fom-empty">' + (mineMissing()
        ? 'You have no synced mailbox. Add yourself under Settings, Users to Sync.'
        : 'No user activity to show.') + '</div>';
      return;
    }

    var max   = users.reduce(function (m, u) { return Math.max(m, u.sent, u.received); }, 0);
    var ticks = niceTicks(max);
    var top   = ticks[ticks.length - 1];
    var pct   = function (v) { return (v / top * 100).toFixed(3) + '%'; };

    var grid = ticks.map(function (t) {
      return '<span class="fom-gridline' + (t === 0 ? ' is-zero' : '') + '" style="left:' + pct(t) + '"></span>';
    }).join('');
    var axis = ticks.map(function (t) {
      return '<span class="fom-tick" style="left:' + pct(t) + '">' + fmtNum(t) + '</span>';
    }).join('');

    var rows = users.map(function (u) {
      var idle = u.sent + u.received === 0;
      return '<div class="fom-bar-row' + (idle ? ' is-idle' : '') + '" tabindex="0" data-id="' + escHtml(u.id) + '"' +
          ' aria-label="' + escHtml(u.id + ': ' + u.sent + ' sent, ' + u.received + ' received') + '">' +
        '<span class="fom-bar-label">' + escHtml(u.id) + '</span>' +
        '<span class="fom-bar-plot">' +
          '<span class="fom-bar fom-bar-sent" style="width:' + pct(u.sent) + '"></span>' +
          '<span class="fom-bar fom-bar-recv" style="width:' + pct(u.received) + '"></span>' +
        '</span>' +
      '</div>';
    }).join('');

    chart.innerHTML =
      '<div class="fom-chart-body">' +
        '<div class="fom-chart-grid" aria-hidden="true">' + grid + '</div>' +
        '<div class="fom-bar-rows">' + rows + '</div>' +
      '</div>' +
      '<div class="fom-chart-axis" aria-hidden="true"><span></span><span class="fom-axis-ticks">' + axis + '</span></div>' +
      '<div class="fom-axis-title">Emails</div>';
  }

  function renderChartTable() {
    var body = sortedUsers().map(function (u) {
      return '<tr>' +
        '<td><span class="fom-user-id">' + escHtml(u.id) + '</span></td>' +
        '<td>' + (u.email ? escHtml(u.email) : '<span class="fom-muted">No email</span>') + '</td>' +
        '<td class="num">' + fmtNum(u.sent) + '</td>' +
        '<td class="num">' + fmtNum(u.received) + '</td>' +
        '<td class="num">' + fmtNum(u.sent + u.received) + '</td>' +
        '<td>' + (u.owner ? escHtml(u.owner) : '<span class="fom-muted">Not set</span>') + '</td>' +
      '</tr>';
    }).join('');
    $('fom-chart-table').innerHTML =
      '<table><thead><tr>' +
        '<th>Eclipse User ID</th><th>Email</th><th class="num">Sent</th><th class="num">Received</th><th class="num">Total</th><th>HubSpot Owner</th>' +
      '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function renderDashboard() {
    renderTiles();
    renderChart();
    renderChartTable();
    renderTime();
    if (infoAll.length) $('fom-info-meta').textContent = whoText() + ' · Updated ' + new Date().toLocaleTimeString();
  }

  // The dashboard's Sort and Chart / Table picks live in the URL (?sort=,
  // ?view=; 2026-11-26, on request: a refresh keeps them). null or the
  // default removes the param. The tab is ?tab= too (setTab); an old
  // #dashboard / #emails / #settings hash is dropped from the URL.
  function setUrlParam(key, value) {
    try {
      var p = new URLSearchParams(location.search);
      if (value == null) p.delete(key); else p.set(key, value);
      var q = p.toString();
      var h = /^#(dashboard|emails|settings)$/.test(location.hash) ? '' : location.hash;
      history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + h);
    } catch (_) {}
  }

  function setChartView(view) {
    chartView = view;
    setUrlParam('view', view === 'table' ? 'table' : null);
    $('fom-chart-card').classList.toggle('show-table', view === 'table');
    document.querySelectorAll('#fom-chart-card .fom-segmented button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === view);
    });
    hideTip();
  }

  // ── Chart tooltip ──
  var tipEl = $('fom-chart-tip');

  function tipHtml(u) {
    return '<div class="fom-tip-head">' +
        '<span class="fom-user-id">' + escHtml(u.id) + '</span>' +
        '<span class="fom-tip-email">' + escHtml(u.email || 'No email') + '</span>' +
      '</div>' +
      '<div class="fom-tip-rows">' +
        '<div class="fom-tip-row"><span><span class="fom-swatch fom-swatch-sent"></span>Sent</span><strong>' + fmtNum(u.sent) + '</strong></div>' +
        '<div class="fom-tip-row"><span><span class="fom-swatch fom-swatch-recv"></span>Received</span><strong>' + fmtNum(u.received) + '</strong></div>' +
        '<div class="fom-tip-row fom-tip-total"><span>Total</span><strong>' + fmtNum(u.sent + u.received) + '</strong></div>' +
        (u.contacts == null ? '' :
          '<div class="fom-tip-row fom-tip-total"><span>Unique contacts</span><strong>' + fmtNum(u.contacts) + '</strong></div>') +
      '</div>' +
      '<div class="fom-tip-foot"><span>HubSpot Owner ID</span>' +
        (u.owner ? '<span class="fom-tip-owner">' + escHtml(u.owner) + '</span>' : '<span class="fom-muted">Not set</span>') +
      '</div>';
  }

  // x / y are relative to the chart wrap; flips to stay inside it
  function showTip(u, x, y) {
    var wrap = $('fom-chart-wrap');
    tipEl.innerHTML = tipHtml(u);
    tipEl.classList.add('show');
    var w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    var left = x + 16, topPos = y + 16;
    if (left + w > wrap.clientWidth - 8) left = Math.max(8, x - w - 16);
    if (topPos + h > wrap.clientHeight - 8) topPos = Math.max(8, y - h - 16);
    tipEl.style.left = left + 'px';
    tipEl.style.top  = topPos + 'px';
  }

  function hideTip() {
    tipEl.classList.remove('show');
    document.querySelectorAll('#fom-chart .fom-bar-row.hover').forEach(function (r) { r.classList.remove('hover'); });
  }

  function userById(id) {
    for (var i = 0; i < infoUsers.length; i++) if (infoUsers[i].id === id) return infoUsers[i];
    return null;
  }

  function highlightRow(row) {
    document.querySelectorAll('#fom-chart .fom-bar-row.hover').forEach(function (r) {
      if (r !== row) r.classList.remove('hover');
    });
    row.classList.add('hover');
  }

  $('fom-chart').addEventListener('mousemove', function (e) {
    var row = e.target.closest('.fom-bar-row');
    var u   = row && userById(row.dataset.id);
    if (!u) { hideTip(); return; }
    var r = $('fom-chart-wrap').getBoundingClientRect();
    highlightRow(row);
    showTip(u, e.clientX - r.left, e.clientY - r.top);
  });

  $('fom-chart').addEventListener('mouseleave', hideTip);

  // Keyboard: focusing a row shows its card beside the label
  $('fom-chart').addEventListener('focusin', function (e) {
    var row = e.target.closest('.fom-bar-row');
    var u   = row && userById(row.dataset.id);
    if (!u) return;
    var wr = $('fom-chart-wrap').getBoundingClientRect();
    var rr = row.getBoundingClientRect();
    highlightRow(row);
    showTip(u, rr.left - wr.left + 80, rr.top - wr.top);
  });

  $('fom-chart').addEventListener('focusout', hideTip);

  $('fom-chart-sort').addEventListener('change', function () {
    chartSort = this.value;
    setUrlParam('sort', chartSort === 'sent' ? null : chartSort);
    hideTip();
    if (infoUsers.length) { renderChart(); renderChartTable(); }
  });

  document.querySelectorAll('#fom-chart-card .fom-segmented button').forEach(function (b) {
    b.addEventListener('click', function () { setChartView(b.dataset.view); });
  });

  $('fom-raw-toggle').addEventListener('click', function () {
    var open = !$('fom-raw-card').classList.contains('expanded');
    $('fom-raw-card').classList.toggle('expanded', open);
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // ── Dashboard filters (2026-12-07, on request: "at the top, need a global
  // owner filter" and "a global time frame filter (from/to dates)" with
  // presets in a side panel). Owner: 'all', 'mine' or a synced mailbox
  // email, filtered here in the page (users_json lists every synced user).
  // Range: a preset key, or 'custom' with from / to (YYYY-MM-DD, local days,
  // both inclusive), sent to outlook-dash?request=info with the browser's
  // time zone. In the URL: ?who=, ?range=, ?from=, ?to=.
  var dash = { who: [], preset: 'last30', from: '', to: '' };
  var infoAll = [];         // every synced user, before the owner filter
  var infoDaily = null;     // [[day, mailbox, sent, received]] in the range; null if the flow sent none
  var infoSeq = 0;          // drops answers to superseded requests

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function parseYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getMonth() === +m[2] - 1 ? d : null;
  }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function today() { var n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }

  var PRESETS = [
    { key: 'last7',     label: 'Last 7 days',  range: function (t) { return [addDays(t, -6), t]; } },
    { key: 'last30',    label: 'Last 30 days', range: function (t) { return [addDays(t, -29), t]; } },
    { key: 'month',     label: 'This month',   range: function (t) { return [new Date(t.getFullYear(), t.getMonth(), 1), t]; } },
    { key: 'lastmonth', label: 'Last month',   range: function (t) { return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)]; } },
    { key: 'year',      label: 'This year',    range: function (t) { return [new Date(t.getFullYear(), 0, 1), t]; } },
    { key: 'lastyear',  label: 'Last year',    range: function (t) { return [new Date(t.getFullYear() - 1, 0, 1), new Date(t.getFullYear() - 1, 11, 31)]; } },
    { key: 'all',       label: 'All time',     range: function () { return [null, null]; } },
  ];
  function presetBy(key) { return PRESETS.filter(function (p) { return p.key === key; })[0] || null; }

  // The range in force: { from, to }, Dates or null for an open end
  function curRange() {
    var p = presetBy(dash.preset);
    if (p) { var r = p.range(today()); return { from: r[0], to: r[1] }; }
    return { from: parseYmd(dash.from), to: parseYmd(dash.to) };
  }

  function fmtDay(d, withYear) {
    return d.toLocaleDateString(undefined, withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
  }
  function rangeText(r) {
    if (!r.from && !r.to) return 'All time';
    if (!r.from) return 'Up to ' + fmtDay(r.to, true);
    if (!r.to) return 'From ' + fmtDay(r.from, true);
    if (+r.from === +r.to) return fmtDay(r.from, true);
    return fmtDay(r.from, r.from.getFullYear() !== r.to.getFullYear()) + ' to ' + fmtDay(r.to, true);
  }

  // The signed-in rep's synced mailbox (auth.js puts the rep acted as in
  // FB_USER), matched on Eclipse user ID, then email; '' when not synced.
  function mineEmail() {
    var u = window.FB_USER || {};
    var id = String(u.e_user_id || '').toUpperCase();
    var email = String(u.email || '').toLowerCase();
    var hit = infoAll.filter(function (x) { return id && x.id === id; })[0] ||
      infoAll.filter(function (x) { return email && x.email.toLowerCase() === email; })[0];
    return hit ? hit.email.toLowerCase() : '';
  }

  // dash.who: the owners picked, [] for All owners; each 'mine' or a
  // mailbox email. whoSet(): null for everyone, else { email: true } (Mine
  // adds nothing when the rep has no synced mailbox).
  function whoSet() {
    if (!dash.who.length) return null;
    var set = {};
    dash.who.forEach(function (w) {
      var e = w === 'mine' ? mineEmail() : w;
      if (e) set[e] = true;
    });
    return set;
  }
  function whoName(w) { return w === 'mine' ? 'My emails' : ownerLabel(w); }
  function whoText() {
    if (!dash.who.length) return 'All owners';
    if (dash.who.length === 1) return dash.who[0] === 'mine' && !mineEmail() ? 'My emails (no synced mailbox)' : whoName(dash.who[0]);
    return whoName(dash.who[0]) + ' +' + (dash.who.length - 1);
  }
  // Only My emails picked, and the rep has no synced mailbox
  function mineMissing() { return dash.who.length === 1 && dash.who[0] === 'mine' && !mineEmail(); }

  function applyOwner() {
    var set = whoSet();
    infoUsers = set === null ? infoAll.slice() : infoAll.filter(function (u) { return set[u.email.toLowerCase()]; });
  }

  // One owner dropdown like Sales Blitz's (2026-12-07, on request: "the
  // owners picker should be like the one in sales blitz"): All owners (the
  // default), then every synced user A to Z (HubSpot names; no My emails
  // entry, 2026-12-07, on request: "this specifically does not need a 'my
  // emails' box"),
  // ticked ones first. Several can be ticked: the list stays open while
  // ticking (select[data-multi] in dropdown.js) and the Dashboard redraws
  // once it closes. Redrawn only while closed, so nothing jumps mid-tick.
  function paintWhos() {
    var sel = $('fom-who');
    if (window.FbDropdown && FbDropdown.isOpen(sel)) return;
    var on = function (v) { return dash.who.indexOf(v) !== -1 ? '1' : '0'; };
    var list = infoAll.map(function (u) { var v = u.email.toLowerCase(); return { v: v, l: ownerLabel(v) }; });
    dash.who.forEach(function (w) {
      if (w !== 'mine' && !list.some(function (o) { return o.v === w; })) list.push({ v: w, l: w });
    });
    list.sort(function (a, b) { return a.l.localeCompare(b.l, 'en', { sensitivity: 'base' }); });
    list = list.filter(function (o) { return on(o.v) === '1'; }).concat(list.filter(function (o) { return on(o.v) !== '1'; }));
    var html = '<option value="" data-face hidden selected>' + escHtml(whoText()) + '</option>' +
      '<option value="all" data-multi-all data-on="' + (dash.who.length ? '0' : '1') + '">All owners</option>' +
      list.map(function (o) { return '<option value="' + escHtml(o.v) + '" data-on="' + on(o.v) + '">' + escHtml(o.l) + '</option>'; }).join('');
    if (sel.getAttribute('data-html') !== html) { sel.innerHTML = html; sel.setAttribute('data-html', html); }
    sel.value = '';
    sel.title = dash.who.length > 1 ? dash.who.map(whoName).join(', ') : 'Whose emails to count';
    sel.classList.toggle('fcu-owner--on', dash.who.length > 0);
  }

  // dropdown.js fires one change when the list closes after any tick.
  $('fom-who').addEventListener('change', function () {
    dash.who = Array.prototype.filter.call(this.options, function (o) {
      return !o.hasAttribute('data-face') && !o.hasAttribute('data-multi-all') && o.getAttribute('data-on') === '1';
    }).map(function (o) { return o.value; });
    setUrlParam('who', dash.who.length ? dash.who.join(',') : null);
    applyOwner();
    paintWhos();
    hideTip();
    if (infoDaily || infoAll.length) renderDashboard();
  });

  // ── Date range picker: presets on the left, two months on the right
  // (one on phones). First click picks the start, the second the end (in
  // either order); the range applies as soon as the end is picked. ──
  var rangePop = $('fom-range-pop');
  var rangeBtn = $('fom-range-btn');
  var cal = { view: null, a: null, b: null, picking: false, hover: null };
  var DOW = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  var CHEV_L = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
  var CHEV_R = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

  function paintRangeBtn() {
    var p = presetBy(dash.preset);
    var r = curRange();
    $('fom-range-label').textContent = p ? p.label : rangeText(r);
    $('fom-range-meta').textContent = p && p.key !== 'all' ? rangeText(r) : '';
  }

  function paintPresets() {
    $('fom-range-presets').innerHTML = PRESETS.map(function (p) {
      return '<button type="button" data-preset="' + p.key + '"' + (p.key === dash.preset ? ' class="active" aria-pressed="true"' : ' aria-pressed="false"') + '>' + escHtml(p.label) + '</button>';
    }).join('');
  }

  function monthHtml(first, prev, next) {
    var t = today();
    var lo = cal.a, hi = cal.picking ? cal.hover : cal.b;
    if (lo && hi && hi < lo) { var s = lo; lo = hi; hi = s; }
    var days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    var cells = '';
    for (var i = 0; i < first.getDay(); i++) cells += '<span class="fom-cal-blank"></span>';
    for (var n = 1; n <= days; n++) {
      var d = new Date(first.getFullYear(), first.getMonth(), n);
      var cls = ['fom-cal-day'];
      var isA = lo && +d === +lo, isB = hi && +d === +hi;
      if (isA) cls.push('is-start');
      if (isB) cls.push('is-end');
      if (lo && hi && d > lo && d < hi) cls.push('in-range');
      if (lo && hi && +lo !== +hi && (isA || isB)) cls.push('is-edge');
      if (+d === +t) cls.push('is-today');
      var future = d > t;
      cells += '<button type="button" class="' + cls.join(' ') + '" data-d="' + ymd(d) + '"' + (future ? ' disabled' : '') +
        ' aria-label="' + escHtml(d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })) + '"' +
        ((isA || isB) ? ' aria-pressed="true"' : '') + '>' + n + '</button>';
    }
    var atEnd = first.getFullYear() === t.getFullYear() && first.getMonth() === t.getMonth();
    return '<div class="fom-cal-month">' +
      '<div class="fom-cal-head">' +
        (prev ? '<button type="button" class="fom-cal-nav" data-nav="-1" aria-label="Earlier month">' + CHEV_L + '</button>' : '<span class="fom-cal-nav-gap"></span>') +
        '<span class="fom-cal-title">' + escHtml(first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })) + '</span>' +
        (next ? '<button type="button" class="fom-cal-nav" data-nav="1" aria-label="Later month"' + (atEnd ? ' disabled' : '') + '>' + CHEV_R + '</button>' : '<span class="fom-cal-nav-gap"></span>') +
      '</div>' +
      '<div class="fom-cal-grid">' + DOW.map(function (w) { return '<span class="fom-cal-dow">' + w + '</span>'; }).join('') + cells + '</div>' +
    '</div>';
  }

  // Two months, the later one cal.view; on phones (CSS) only the later one
  // shows, so it carries both arrows there (.fom-cal-month--solo).
  function paintCal() {
    var left = new Date(cal.view.getFullYear(), cal.view.getMonth() - 1, 1);
    $('fom-cal-months').innerHTML =
      '<div class="fom-cal-pair">' + monthHtml(left, true, false) + monthHtml(cal.view, false, true) + '</div>' +
      '<div class="fom-cal-solo">' + monthHtml(cal.view, true, true) + '</div>';
    var foot = $('fom-range-foot');
    if (cal.picking) foot.textContent = 'Start ' + fmtDay(cal.a, true) + '. Now pick the end date.';
    else if (cal.a && cal.b) foot.textContent = rangeText({ from: cal.a, to: cal.b });
    else foot.textContent = 'All time. Pick a start date to narrow it.';
  }

  function openRange() {
    var r = curRange();
    cal.a = r.from; cal.b = r.to; cal.picking = false; cal.hover = null;
    var end = r.to || today();
    cal.view = new Date(end.getFullYear(), end.getMonth(), 1);
    paintPresets();
    paintCal();
    rangePop.hidden = false;
    rangeBtn.setAttribute('aria-expanded', 'true');
  }
  function closeRange() {
    rangePop.hidden = true;
    rangeBtn.setAttribute('aria-expanded', 'false');
  }

  function setRange(preset, from, to) {
    dash.preset = preset;
    dash.from = preset === 'custom' ? from : '';
    dash.to = preset === 'custom' ? to : '';
    setUrlParam('range', preset === 'last30' ? null : preset);
    setUrlParam('from', dash.from || null);
    setUrlParam('to', dash.to || null);
    paintRangeBtn();
    closeRange();
    loadInfo();
  }

  rangeBtn.addEventListener('click', function () {
    if (rangePop.hidden) openRange(); else closeRange();
  });
  $('fom-range-presets').addEventListener('click', function (e) {
    var b = e.target.closest('[data-preset]');
    if (b) setRange(b.dataset.preset);
  });
  $('fom-cal-months').addEventListener('click', function (e) {
    var nav = e.target.closest('[data-nav]');
    if (nav && !nav.disabled) {
      cal.view = new Date(cal.view.getFullYear(), cal.view.getMonth() + Number(nav.dataset.nav), 1);
      paintCal();
      return;
    }
    var day = e.target.closest('[data-d]');
    if (!day || day.disabled) return;
    var d = parseYmd(day.dataset.d);
    if (!cal.picking) {
      cal.a = d; cal.b = null; cal.hover = d; cal.picking = true;
      paintCal();
      return;
    }
    var a = cal.a, b = d;
    if (b < a) { var s = a; a = b; b = s; }
    setRange('custom', ymd(a), ymd(b));
  });
  $('fom-cal-months').addEventListener('mouseover', function (e) {
    if (!cal.picking) return;
    var day = e.target.closest('[data-d]');
    if (!day || day.disabled || day.dataset.d === (cal.hover && ymd(cal.hover))) return;
    cal.hover = parseYmd(day.dataset.d);
    paintCal();
  });
  document.addEventListener('mousedown', function (e) {
    if (!rangePop.hidden && !$('fom-range').contains(e.target)) closeRange();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !rangePop.hidden) { closeRange(); rangeBtn.focus(); }
  });


  // ── Emails over Time (2026-12-07, on request: "# number emails
  // sent/received by day/week/month (a toggle for timeframe), this should be
  // a vertical bar chart, and this also needs an owner toggle (same as sales
  // blitz)"). Its own owner toggle was taken out the same day, on request
  // ("in emails over time, don't need an owner picker"): it follows the
  // page's owner filter (dash.who). A sent and a received column side by side
  // per period (not stacked, on request), from info's daily rows, grouped here: weeks start on
  // Sunday (like the date picker), months on the 1st; a week or month cut by
  // the range counts only the days inside it. ?grain=, ?tview=.
  var timeGrain = 'day';
  var timeRows = [];

  function bucketStart(d, grain) {
    if (grain === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
    if (grain === 'week') return addDays(d, -d.getDay());
    return d;
  }
  function nextBucket(d, grain) {
    if (grain === 'month') return new Date(d.getFullYear(), d.getMonth() + 1, 1);
    return addDays(d, grain === 'week' ? 7 : 1);
  }

  function timeBuckets() {
    var set = whoSet();
    var r = curRange();
    var daily = infoDaily || [];
    // An open start (All time) begins at the first day with an email for the
    // owners in the filter, not at the first day of any mailbox's data.
    var keep = daily.filter(function (row) {
      if (set !== null && !set[String(row[1]).toLowerCase()]) return false;
      return (Number(row[2]) || 0) + (Number(row[3]) || 0) > 0;
    });
    var firstDay = keep.reduce(function (m, row) { return !m || row[0] < m ? row[0] : m; }, null);
    var first = r.from || (firstDay ? parseYmd(firstDay) : null);
    var last = r.to || today();
    if (!first || first > last) return [];
    var sums = {};
    keep.forEach(function (row) {
      var k = ymd(bucketStart(parseYmd(row[0]), timeGrain));
      var s = sums[k] || (sums[k] = [0, 0]);
      s[0] += Number(row[2]) || 0;
      s[1] += Number(row[3]) || 0;
    });
    var out = [];
    for (var d = bucketStart(first, timeGrain); d <= last; d = nextBucket(d, timeGrain)) {
      var k = ymd(d);
      var s = sums[k] || [0, 0];
      var end = addDays(nextBucket(d, timeGrain), -1);
      out.push({ start: d < first ? first : d, end: end > last ? last : end, sent: s[0], received: s[1], whole: d >= first && end <= last });
    }
    return out;
  }

  function bucketTitle(b) {
    if (timeGrain === 'day') return b.start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    if (timeGrain === 'month' && b.whole) return b.start.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    return rangeText({ from: b.start, to: b.end });
  }
  function bucketTick(b, i) {
    if (timeGrain === 'month') {
      return b.start.getMonth() === 0 || i === 0
        ? b.start.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
        : b.start.toLocaleDateString(undefined, { month: 'short' });
    }
    return fmtDay(b.start, false);
  }

  var GRAIN_WORD = { day: 'day', week: 'week', month: 'month' };

  function renderTime() {
    var chart = $('fom-time-chart');
    var tableBox = $('fom-time-table');
    hideTimeTip();
    $('fom-time-meta').textContent = whoText();
    if (!infoDaily) {
      chart.innerHTML = '<div class="fom-empty">This chart needs the updated outlook db flow (request=info with daily=1), which is not live yet.</div>';
      tableBox.innerHTML = '';
      return;
    }
    if (mineMissing()) {
      chart.innerHTML = '<div class="fom-empty">You have no synced mailbox. Add yourself under Settings, Users to Sync.</div>';
      tableBox.innerHTML = '';
      return;
    }
    timeRows = timeBuckets();
    if (!timeRows.length) {
      chart.innerHTML = '<div class="fom-empty">No emails in this range.</div>';
      tableBox.innerHTML = '';
      return;
    }

    var max = timeRows.reduce(function (m, b) { return Math.max(m, b.sent, b.received); }, 0);
    var ticks = niceTicks(max);
    var top = ticks[ticks.length - 1];
    var pct = function (v) { return (v / top * 100).toFixed(3) + '%'; };
    var n = timeRows.length;

    var grid = ticks.map(function (t) {
      return '<span class="fom-vgrid' + (t === 0 ? ' is-zero' : '') + '" style="bottom:' + pct(t) + '"></span>';
    }).join('');
    var yAxis = ticks.map(function (t) {
      return '<span class="fom-vtick" style="bottom:' + pct(t) + '">' + fmtNum(t) + '</span>';
    }).join('');
    var cols = timeRows.map(function (b, i) {
      // Sent and received side by side from the baseline, not stacked
      // (2026-12-07, on request: "don't stack sent vs received emails").
      return '<div class="fom-vcol" data-i="' + i + '"><span class="fom-vpair">' +
        '<span class="fom-vbar fom-bar-sent' + (b.sent ? '' : ' is-zero') + '" style="height:' + pct(b.sent) + '"></span>' +
        '<span class="fom-vbar fom-bar-recv' + (b.received ? '' : ' is-zero') + '" style="height:' + pct(b.received) + '"></span>' +
        '</span></div>';
    }).join('');

    // About one x label per 80px of plot
    var plotW = Math.max(200, (chart.clientWidth || 900) - 56);
    var step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 80))));
    var xAxis = timeRows.map(function (b, i) {
      if (i % step) return '';
      return '<span class="fom-xtick" style="left:' + ((i + 0.5) / n * 100).toFixed(3) + '%">' + escHtml(bucketTick(b, i)) + '</span>';
    }).join('');

    chart.innerHTML =
      '<div class="fom-vchart-body">' +
        '<div class="fom-vchart-y" aria-hidden="true">' + yAxis + '</div>' +
        '<div class="fom-vchart-plot' + (n > 120 ? ' is-dense' : '') + '">' +
          '<div class="fom-vchart-grid" aria-hidden="true">' + grid + '</div>' +
          '<div class="fom-vchart-cols" role="img" aria-label="' + escHtml('Emails sent and received per ' + GRAIN_WORD[timeGrain] + ', ' + rangeText(curRange()) + '. The table view lists every value.') + '">' + cols + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="fom-vchart-x" aria-hidden="true"><span></span><span class="fom-xticks">' + xAxis + '</span></div>' +
      '<div class="fom-axis-title fom-vaxis-title">Emails per ' + GRAIN_WORD[timeGrain] + '</div>';

    var sumS = 0, sumR = 0;
    var body = timeRows.map(function (b) {
      sumS += b.sent; sumR += b.received;
      return '<tr><td>' + escHtml(bucketTitle(b)) + '</td><td class="num">' + fmtNum(b.sent) + '</td><td class="num">' + fmtNum(b.received) + '</td><td class="num">' + fmtNum(b.sent + b.received) + '</td></tr>';
    }).join('');
    tableBox.innerHTML = '<table><thead><tr><th>' + (timeGrain === 'day' ? 'Day' : timeGrain === 'week' ? 'Week' : 'Month') +
      '</th><th class="num">Sent</th><th class="num">Received</th><th class="num">Total</th></tr></thead><tbody>' + body +
      '<tr class="fom-total-row"><td>Total</td><td class="num">' + fmtNum(sumS) + '</td><td class="num">' + fmtNum(sumR) + '</td><td class="num">' + fmtNum(sumS + sumR) + '</td></tr></tbody></table>';
  }

  // ── Over-time hover card: the column under the pointer (the whole column
  // height is the target, so thin columns are easy to hit).
  var timeTip = $('fom-time-tip');

  function placeTip(tip, wrap, x, y) {
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = x + 16, topPos = y + 16;
    if (left + w > wrap.clientWidth - 8) left = Math.max(8, x - w - 16);
    if (topPos + h > wrap.clientHeight - 8) topPos = Math.max(8, y - h - 16);
    tip.style.left = left + 'px';
    tip.style.top = topPos + 'px';
  }

  function hideTimeTip() {
    timeTip.classList.remove('show');
    document.querySelectorAll('#fom-time-chart .fom-vcol.hover').forEach(function (c) { c.classList.remove('hover'); });
  }

  $('fom-time-chart').addEventListener('mousemove', function (e) {
    var colsEl = e.target.closest('.fom-vchart-cols');
    if (!colsEl || !timeRows.length) { hideTimeTip(); return; }
    var cr = colsEl.getBoundingClientRect();
    var i = Math.min(timeRows.length - 1, Math.max(0, Math.floor((e.clientX - cr.left) / cr.width * timeRows.length)));
    var b = timeRows[i];
    var col = colsEl.children[i];
    document.querySelectorAll('#fom-time-chart .fom-vcol.hover').forEach(function (c) { if (c !== col) c.classList.remove('hover'); });
    if (col) col.classList.add('hover');
    timeTip.innerHTML =
      '<div class="fom-tip-head"><span class="fom-tip-email">' + escHtml(bucketTitle(b)) + '</span></div>' +
      '<div class="fom-tip-rows">' +
        '<div class="fom-tip-row"><span><span class="fom-swatch fom-swatch-sent"></span>Sent</span><strong>' + fmtNum(b.sent) + '</strong></div>' +
        '<div class="fom-tip-row"><span><span class="fom-swatch fom-swatch-recv"></span>Received</span><strong>' + fmtNum(b.received) + '</strong></div>' +
        '<div class="fom-tip-row fom-tip-total"><span>Total</span><strong>' + fmtNum(b.sent + b.received) + '</strong></div>' +
      '</div>';
    timeTip.classList.add('show');
    var wr = $('fom-time-wrap').getBoundingClientRect();
    placeTip(timeTip, $('fom-time-wrap'), e.clientX - wr.left, e.clientY - wr.top);
  });
  $('fom-time-chart').addEventListener('mouseleave', hideTimeTip);

  function setTimeGrain(grain) {
    timeGrain = grain;
    setUrlParam('grain', grain === 'day' ? null : grain);
    document.querySelectorAll('#fom-time-grain button').forEach(function (b) { b.classList.toggle('active', b.dataset.grain === grain); });
    if (infoAll.length) renderTime();
  }
  function setTimeView(view) {
    setUrlParam('tview', view === 'table' ? 'table' : null);
    $('fom-time-card').classList.toggle('show-table', view === 'table');
    document.querySelectorAll('#fom-time-view button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === view); });
    hideTimeTip();
  }
  document.querySelectorAll('#fom-time-grain button').forEach(function (b) {
    b.addEventListener('click', function () { setTimeGrain(b.dataset.grain); });
  });
  document.querySelectorAll('#fom-time-view button').forEach(function (b) {
    b.addEventListener('click', function () { setTimeView(b.dataset.view); });
  });

  // The x labels depend on the chart's width
  var timeResize = null;
  window.addEventListener('resize', function () {
    clearTimeout(timeResize);
    timeResize = setTimeout(function () {
      if (infoDaily && $('fom-panel-dashboard').classList.contains('active')) renderTime();
    }, 150);
  });

  function loadInfo() {
    var seq  = ++infoSeq;
    var btn  = $('fom-info-refresh');
    var code = $('fom-info-code');
    btn.disabled = true;
    btn.classList.add('spinning');
    showStateError('fom-info-error', '');
    hideTip();
    hideTimeTip();
    $('fom-panel-dashboard').classList.add('is-busy');

    var r = curRange();
    var url = new URL(WEBHOOK_URL);
    url.searchParams.set('request', 'info');
    if (r.from) url.searchParams.set('from', ymd(r.from));
    if (r.to) url.searchParams.set('to', ymd(r.to));
    try { url.searchParams.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone || ''); } catch (_) {}
    url.searchParams.set('daily', '1');

    fetch(url.toString())
      .then(function (res) {
        if (!res.ok) throw new Error('Server returned ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (seq !== infoSeq) return;
        code.innerHTML = highlightJson(JSON.stringify(data, null, 2));
        infoAll = parseInfoUsers(data);
        infoDaily = Array.isArray(data.daily) ? data.daily : null;
        applyOwner();
        paintWhos();
        renderDashboard();
        $('fom-info-meta').textContent = whoText() + ' · Updated ' + new Date().toLocaleTimeString();
      })
      .catch(function (err) {
        if (seq !== infoSeq) return;
        $('fom-chart').innerHTML = '';
        $('fom-time-chart').innerHTML = '';
        showStateError('fom-info-error', 'Could not load dashboard data: ' + err.message);
      })
      .finally(function () {
        if (seq !== infoSeq) return;
        btn.disabled = false;
        btn.classList.remove('spinning');
        $('fom-panel-dashboard').classList.remove('is-busy');
      });
  }

  $('fom-info-refresh').addEventListener('click', loadInfo);


  // ── Emails tab (2026-12-07, on request: "another tab for just the list of
  // all emails logged. should be able to search by keyword or email address,
  // filter by owner, filter by customer") ─────────────────────────
  // Every ms_emails row, newest first, 100 at a time. Search, owner and
  // customer run on the server (outlook-dash?request=emails): q, owner (the
  // mailbox's email), customer (a domain from the response's customers list),
  // limit, offset. Customers are matched by email domain (hs_customers.domain),
  // so only companies with a domain in HubSpot can be picked. The three
  // filters live in the URL (?q=, ?owner=, ?customer=) like the dashboard's.
  var EMAILS_PAGE = 100;
  var emailsState = { q: '', owner: '', customer: '' };
  var emailsRows = [];
  var emailsTotal = 0;
  var emailsCustomers = null;   // [{ domain, name, hs_id, e_customer_id, records }]
  var emailsSeq = 0;            // drops answers to requests that were superseded
  var emailsLoaded = false;
  var emailsSearchTimer = null;

  function fmtEmailDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function splitAddrs(s) {
    return String(s || '').split(',').map(function (a) { return a.trim(); }).filter(Boolean);
  }

  // The synced user behind a mailbox: name from HubSpot users, else the
  // Eclipse user ID from Users to Sync, else the mailbox itself.
  function ownerLabel(mailbox) {
    var email = String(mailbox || '').toLowerCase();
    var synced = saved ? saved.users_to_sync.users.filter(function (u) {
      return String(u.email || '').toLowerCase() === email;
    })[0] : null;
    var h = hsUserFor(synced || { email: email });
    if (h && h.name) return h.name;
    if (synced && synced.e_user_id) return synced.e_user_id;
    return email;
  }

  function renderOwnerOptions() {
    var sel = $('fom-emails-owner');
    var emails = saved ? saved.users_to_sync.users.map(function (u) { return String(u.email || '').toLowerCase(); }) : [];
    if (emailsState.owner && emails.indexOf(emailsState.owner) === -1) emails.push(emailsState.owner);
    var opts = emails.filter(Boolean).map(function (e) { return { value: e, label: ownerLabel(e) }; });
    opts.sort(function (a, b) { return a.label.localeCompare(b.label); });
    sel.innerHTML = '<option value="">All owners</option>' + opts.map(function (o) {
      return '<option value="' + escHtml(o.value) + '">' + escHtml(o.label === o.value ? o.label : o.label + ' (' + o.value + ')') + '</option>';
    }).join('');
    sel.value = emailsState.owner;
  }

  function renderCustomerOptions() {
    var sel = $('fom-emails-customer');
    var list = (emailsCustomers || []).slice();
    if (emailsState.customer && emailsState.customer !== 'none' && !list.some(function (c) { return c.domain === emailsState.customer; })) {
      list.push({ domain: emailsState.customer, name: emailsState.customer });
    }
    // "Unmatched" (customer=none): emails with no address on a customer's
    // domain. Domains always have a dot, so 'none' can't be one.
    sel.innerHTML = '<option value="">All customers</option><option value="none">Unmatched</option>' + list.map(function (c) {
      return '<option value="' + escHtml(c.domain) + '">' + escHtml(c.name + ' · ' + c.domain) + '</option>';
    }).join('');
    sel.value = emailsState.customer;
  }

  // ── HubSpot contact per email (2026-12-07, on request: "make the emails tab
  // in the outlook sync also get the customer matching logic and the emails
  // threading view ... the right sidebar should show exactly the same thing
  // as the contact sidebar, and the customers column in the table should have
  // the same as well") ──
  // Each row's contact (the other party's HubSpot contact, from the emails
  // query) is shared by id, so a link or unlink in the sidebar shows on every
  // row with that contact. The sidebar and the customer panel it opens are
  // order placement's own (FbContactSidebar in app.js), mounted on first use.
  var emailContacts = {};   // contact id → the one contact object rows share
  var contactKit = null;

  function shareContacts(rows) {
    rows.forEach(function (e) {
      var c = e.contact;
      if (!c || !c.id) { e.contact = null; return; }
      c.customers = c.customers || [];
      c.suggest = c.suggest || [];
      var id = String(c.id);
      if (emailContacts[id]) e.contact = emailContacts[id];
      else emailContacts[id] = c;
    });
  }

  function kit() {
    if (contactKit) return contactKit;
    if (!window.FbContactSidebar) return null;
    contactKit = window.FbContactSidebar.mount($('fom-contact-kit'), {
      contactChanged: function () { renderEmailList(); },
      // The sidebar's tab in the URL (?etab=customers; Emails, the default,
      // is not written); closing it drops ?email= too.
      contactState: function (s) {
        setUrlParam('etab', s && s.tab === 'customers' ? 'customers' : null);
        if (!s && emailPicked < 0) setUrlParam('email', null);
      },
    });
    return contactKit;
  }

  // The picked email in the URL (2026-12-07, on request: "the selected email
  // and tab should be in the url bar"): ?email=<ms_email_id> and the
  // sidebar's ?etab=. A refresh opens it again once the list is in, if that
  // email is on the first page (the list can't be asked for one email).
  var pendingEmail = null;   // { id, tab } from the URL at startup

  // Row i: with a HubSpot contact, the contact sidebar (tab: emails, on
  // this email's thread when HubSpot has it, or customers); without, the
  // email panel.
  function openRow(i, tab) {
    var e = emailsRows[i];
    var k = kit();
    if (!e) return;
    if (e.contact && k) {
      closeEmailPanel();
      k.openContact(e.contact, tab === 'customers' ? { tab: 'customers' } : { tab: 'emails', subject: e.subject || '' });
      setUrlParam('email', e.ms_email_id);
      return;
    }
    if (k) k.closeContact();
    openEmailPanel(i);
  }

  // Customers cell, as on the Contacts page: the contact's customers (one
  // shows its name, more "N customers" with a hover list; a name opens the
  // customer panel); with none, "N suggested matches", which opens the
  // sidebar on Customers. An email with no HubSpot contact (from before the
  // integration created them) shows the old domain match, greyed.
  function custCellHtml(e, i) {
    var c = e.contact;
    if (!c) {
      if (!(e.customers || []).length) return '<span class="fom-muted">--</span>';
      return '<span class="fom-muted" title="Matched by email domain. No HubSpot contact for ' + escHtml(e.party || 'this address') + '.">' +
        escHtml(e.customers[0].name) + (e.customers.length > 1 ? ' +' + (e.customers.length - 1) : '') + '</span>';
    }
    var list = c.customers;
    function link(x) {
      return '<button type="button" class="fcu-link fom-cust-link" data-cust="' + escHtml(x.hs_id) + '" data-i="' + i + '" title="' + escHtml(x.name || '') + '">' +
        escHtml(x.name || '(no name)') + '</button>';
    }
    if (list.length === 1) return link(list[0]);
    if (list.length > 1) {
      return '<span class="fcu-pc fct-multi" tabindex="0"><span class="fct-multi__lbl">' + list.length + ' customers</span>' +
        '<span class="fcu-pc__pop fct-multi__pop" role="tooltip">' + list.map(function (x) { return '<span>' + link(x) + '</span>'; }).join('') + '</span></span>';
    }
    var n = c.suggest.length;
    if (!n) return '<span class="fom-muted">--</span>';
    return '<button type="button" class="fcu-link fct-suggested" data-suggested="' + i + '">' +
      n + (n === 1 ? ' suggested match' : ' suggested matches') + '</button>';
  }

  function addrListHtml(s) {
    var list = splitAddrs(s);
    return list.length ? escHtml(list.join(', ')) : '<span class="fom-muted">--</span>';
  }

  var X_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  var emailsBusy = false;
  var emailPicked = -1;

  function dirPill(e) {
    var out = e.direction === 'outgoing';
    return '<span class="fom-email-dir ' + (out ? 'out' : 'in') + '">' + (out ? 'Sent' : 'Received') + '</span>';
  }

  function emailRowHtml(e, i) {
    var to = splitAddrs(e.to_emails).concat(splitAddrs(e.cc_emails));
    var toText = to.length ? to[0] + (to.length > 1 ? ' +' + (to.length - 1) : '') : '';
    return '<tr data-i="' + i + '"' + (i === emailPicked ? ' class="fcu-picked"' : '') + '>' +
        '<td class="fcu-lead">' + escHtml(fmtEmailDate(e.at)) + '</td>' +
        '<td>' + escHtml(ownerLabel(e.mailbox_email)) + '</td>' +
        '<td>' + dirPill(e) + '</td>' +
        '<td class="fom-email-subject" title="' + escHtml(e.subject || '') + '">' + (e.subject ? escHtml(e.subject) : '<span class="fom-muted">(no subject)</span>') + '</td>' +
        '<td class="fom-email-addr" title="' + escHtml(e.from_email || '') + '">' + escHtml(e.from_email || '') + '</td>' +
        '<td class="fom-email-addr" title="' + escHtml(to.join(', ')) + '">' + escHtml(toText) + '</td>' +
        '<td class="fom-email-cust">' + custCellHtml(e, i) + '</td>' +
      '</tr>';
  }

  // Phones (under 768px; 2026-12-09, on request: "on mobile, it should use
  // the same email format as used in the email tab on customers"): the
  // customer panel's mail rows (order-placement's .fcu-mail__*): a received
  // or sent arrow, subject and date, then "sender → owner" or "owner →
  // recipient (+N)". The table is hidden there and this list shown (CSS).
  var ARROW_IN  = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 7 7 17"/><path d="M17 17H7V7"/></svg>';
  var ARROW_OUT = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 7h10v10"/><path d="M7 17 17 7"/></svg>';

  function fmtMailDate(iso, withTime) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '';
    var o = { month: 'short', day: 'numeric', year: 'numeric' };
    if (withTime) { o.hour = 'numeric'; o.minute = '2-digit'; }
    return d.toLocaleString('en-US', o);
  }

  function emailCardHtml(e, i) {
    var inc = e.direction !== 'outgoing';
    var rep = ownerLabel(e.mailbox_email);
    var to = splitAddrs(e.to_emails).concat(splitAddrs(e.cc_emails));
    var who = inc
      ? [e.from_email, rep].filter(Boolean).join(' \u2192 ')
      : [rep, to.length ? to[0] + (to.length > 1 ? ' +' + (to.length - 1) : '') : ''].filter(Boolean).join(' \u2192 ');
    return '<li data-i="' + i + '"' + (i === emailPicked ? ' class="fcu-picked"' : '') + '>' +
      '<button type="button" class="fcu-mail__row">' +
        '<span class="fcu-mail__dir fcu-mail__dir--' + (inc ? 'in' : 'out') + '" title="' + (inc ? 'Received' : 'Sent') + '">' +
          (inc ? ARROW_IN : ARROW_OUT) + '</span>' +
        '<span class="fcu-mail__main">' +
          '<span class="fcu-mail__top"><span class="fcu-mail__subj">' + escHtml(e.subject || '(no subject)') + '</span>' +
            '<span class="fcu-mail__date" title="' + escHtml(fmtMailDate(e.at, true)) + '">' + escHtml(fmtMailDate(e.at)) + '</span></span>' +
          '<span class="fcu-mail__who">' + escHtml(who) + '</span>' +
        '</span>' +
      '</button></li>';
  }

  function renderEmailList() {
    var box = $('fom-emails-table');
    box.classList.remove('busy');
    if (!emailsRows.length) {
      box.innerHTML = '<div class="fcu-empty-state">No emails match.</div>';
    } else {
      var shown = emailsRows.length < emailsTotal
        ? '<span>' + fmtNum(emailsRows.length) + ' of ' + fmtNum(emailsTotal) + ' shown</span>' +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="more"' + (emailsBusy ? ' disabled' : '') + '>Load more</button>'
        : '<span>All ' + fmtNum(emailsTotal) + ' shown</span>';
      // fcu-lead on the Date header too, so it stays put with the sticky
      // Date cells when the table scrolls sideways (2026-12-07).
      box.innerHTML = '<table class="fcu-grid"><thead><tr>' +
          '<th class="fcu-lead">Date</th><th>Owner</th><th></th><th>Subject</th><th>From</th><th>To / Cc</th><th>Customer</th>' +
        '</tr></thead><tbody>' + emailsRows.map(emailRowHtml).join('') + '</tbody></table>' +
        '<ul class="fcu-mail__list fom-email-cards">' + emailsRows.map(emailCardHtml).join('') + '</ul>' +
        '<div class="fcu-foot">' + shown + '</div>';
    }
    $('fom-emails-meta').textContent = fmtNum(emailsTotal) + (emailsTotal === 1 ? ' email' : ' emails');
    $('fom-emails-clear').hidden = !(emailsState.q || emailsState.owner || emailsState.customer);
    $('fom-emails-owner').classList.toggle('fcu-owner--on', !!emailsState.owner);
    $('fom-emails-customer').classList.toggle('fcu-owner--on', !!emailsState.customer);
  }

  // ── The picked email's content (2026-12-07, on request: "i want the email
  // side pannel to actually show the email content"). ms_emails keeps no
  // bodies, so the body comes from the email's HubSpot record, found by its
  // Outlook id: e-order-placement/customer-emails?ms_email_id= (JWT; auth.js
  // adds the session token; that branch answers admins only). Emails the sync
  // has not pushed to HubSpot answer 404 and show a note instead.
  var EMAIL_BODY_URL = 'https://n8n.fairbankequipment.com/webhook/e-order-placement/customer-emails';
  var emailBodies = {};   // ms_email_id → { email, at } or { error, at }
  var emailBodySeq = 0;
  var FILE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>';
  var CLIP_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';

  function metaRow(label, valHtml) {
    return '<dt>' + label + '</dt><dd>' + valHtml + '</dd>';
  }

  function openEmailPanel(i) {
    var e = emailsRows[i];
    if (!e) return;
    emailPicked = i;
    var panel = $('fom-email-panel');
    var cust = (e.customers || []).length
      ? e.customers.map(function (c) { return escHtml(c.name) + ' <span class="fom-muted">(' + escHtml(c.domain) + ')</span>'; }).join('<br>')
      : '<span class="fom-muted">No customer matched by domain</span>';
    var bcc = splitAddrs(e.bcc_emails).length ? metaRow('Bcc', addrListHtml(e.bcc_emails)) : '';
    panel.innerHTML =
      '<div class="fcu-panel__head"><div class="fcu-panel__titlewrap">' +
        '<div class="fom-email-panel-sub">' + dirPill(e) + '<span>' + escHtml(fmtEmailDate(e.at)) + '</span></div>' +
        '<h2 class="fcu-panel__title">' + (e.subject ? escHtml(e.subject) : '(no subject)') + '</h2></div>' +
        '<button type="button" class="fcu-panel__x" data-action="close" aria-label="Close">' + X_ICON + '</button></div>' +
      '<div class="fcu-panel__body fom-email-read">' +
        '<dl class="fcu-mail__meta">' +
          metaRow('Mailbox', escHtml(ownerLabel(e.mailbox_email)) + ' <span class="fom-muted">(' + escHtml(e.mailbox_email || '') + ')</span>') +
          metaRow('From', addrListHtml(e.from_email)) +
          metaRow('To', addrListHtml(e.to_emails)) +
          metaRow('Cc', addrListHtml(e.cc_emails)) +
          bcc +
          metaRow('Customers', cust) +
        '</dl>' +
        '<div id="fom-email-content"></div>' +
      '</div>';
    panel.hidden = false;
    document.body.classList.add('fcu-panel-open');
    setUrlParam('email', e.ms_email_id);
    $('fom-emails-table').querySelectorAll('tbody tr, .fom-email-cards li').forEach(function (tr) {
      tr.classList.toggle('fcu-picked', Number(tr.dataset.i) === i);
    });
    loadEmailBody(e.ms_email_id, i);
  }

  // Kept for the page's life, except that attachment links from HubSpot
  // Files last an hour: after 45 minutes the email is asked for again.
  function loadEmailBody(msId, i) {
    var box = $('fom-email-content');
    if (!box || !msId) return;
    var seq = ++emailBodySeq;
    var kept = emailBodies[msId];
    var fresh = kept && !(kept.email && (kept.email.attachments || []).length && Date.now() - kept.at > 45 * 60 * 1000);
    if (fresh) { paintEmailBody(kept); return; }
    box.innerHTML = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading email…</div></div>';
    var url = new URL(EMAIL_BODY_URL);
    url.searchParams.set('ms_email_id', msId);
    fetch(url.toString())
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (d) {
          if (res.ok) return { email: (d && d.email) || {}, at: Date.now() };
          if (res.status === 404) return { missing: true, at: Date.now() };
          throw new Error((d && d.error) || ('server returned ' + res.status));
        });
      })
      .then(function (r) {
        emailBodies[msId] = r;
        if (seq === emailBodySeq && emailPicked === i) paintEmailBody(r);
      })
      .catch(function (err) {
        if (seq !== emailBodySeq || emailPicked !== i) return;
        var b = $('fom-email-content');
        if (b) b.innerHTML = '<div class="fop-alert fop-alert--error">Could not load this email: ' + escHtml(err.message) + '</div>';
      });
  }

  function fileSize(n) {
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }

  function filesHtml(e) {
    var list = e.attachments || [];
    if (!list.length) return '';
    var items = list.map(function (f) {
      if (f.error || !f.url) {
        return '<li><span class="fcu-mail__file fcu-mail__file--off" title="' + escHtml(f.error || '') + '">' + FILE_ICON +
          '<span class="fcu-mail__fname">' + escHtml(f.name || 'Attachment') + '</span><span class="fcu-mail__fsize">no link</span></span></li>';
      }
      return '<li><a class="fcu-mail__file" href="' + escHtml(f.url) + '" target="_blank" rel="noopener noreferrer" title="' + escHtml(f.name) + '">' +
        FILE_ICON + '<span class="fcu-mail__fname">' + escHtml(f.name) + '</span>' +
        (f.size ? '<span class="fcu-mail__fsize">' + escHtml(fileSize(f.size)) + '</span>' : '') + '</a></li>';
    }).join('');
    var n = list.length + (e.attachments_more || 0);
    return '<div class="fcu-mail__files"><div class="fcu-mail__files-h">' + CLIP_ICON +
      n + (n === 1 ? ' attachment' : ' attachments') + '</div><ul>' + items + '</ul>' +
      (e.attachments_more ? '<div class="fcu-mail__note">' + e.attachments_more + ' more in HubSpot.</div>' : '') + '</div>';
  }

  // The email's HTML, parsed inert (DOMParser runs no scripts and loads
  // nothing): its <style> blocks and body, with pictures that cannot load
  // (no src, or Outlook's cid: references) taken out and counted. Same as the
  // Customers panel's reader (order-placement/app.js mailBodyParts).
  function bodyParts(html) {
    var doc = new DOMParser().parseFromString(String(html), 'text/html');
    var missing = 0;
    Array.prototype.slice.call(doc.querySelectorAll('img')).forEach(function (img) {
      var src = String(img.getAttribute('src') || '').trim();
      if (!src || /^cid:/i.test(src)) { missing++; img.parentNode.removeChild(img); }
    });
    var styles = Array.prototype.map.call(doc.querySelectorAll('head style'), function (s) { return s.outerHTML; }).join('');
    return { styles: styles, body: doc.body ? doc.body.innerHTML : '', missing: missing };
  }

  function paintEmailBody(r) {
    var box = $('fom-email-content');
    if (!box) return;
    if (r.missing) {
      box.innerHTML = '<div class="fcu-mail__text fom-muted">This email isn\'t in HubSpot, so its content can\'t be shown. ' +
        'Only emails the sync has pushed to HubSpot have their body saved.</div>';
      return;
    }
    var e = r.email || {};
    var body = e.html ? bodyParts(e.html) : null;
    box.innerHTML = filesHtml(e) +
      (body && body.missing
        ? '<div class="fcu-mail__note">' + body.missing + (body.missing === 1 ? ' picture' : ' pictures') +
          ' in this email (like a signature logo) ' + (body.missing === 1 ? 'isn\'t' : 'aren\'t') + ' synced from Outlook, so ' +
          (body.missing === 1 ? 'it\'s' : 'they\'re') + ' left out.</div>'
        : '') +
      (body
        ? '<iframe class="fcu-mail__frame" title="Email body" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>'
        : '<div class="fcu-mail__text">' + escHtml(e.text || 'This email has no body.') + '</div>');
    var fr = box.querySelector('.fcu-mail__frame');
    if (!fr) return;
    // No scripts (sandbox without allow-scripts, and a CSP that allows none);
    // allow-same-origin only so the panel can read the height. Links open in
    // a new tab; remote images load (https only). Sized to the content.
    var fit = function () {
      try { fr.style.height = Math.max(60, Math.ceil(fr.contentDocument.documentElement.getBoundingClientRect().height) + 2) + 'px'; } catch (err) { /* keeps the CSS height */ }
    };
    fr.addEventListener('load', function () {
      fit();
      try { Array.prototype.forEach.call(fr.contentDocument.images, function (im) { im.addEventListener('load', fit); }); } catch (err) { /* sized once */ }
      setTimeout(fit, 500);
    });
    fr.srcdoc = '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https: data:; style-src \'unsafe-inline\'; font-src https: data:">' +
      '<base target="_blank"><style>html,body{margin:0;background:#fff;color:#1f2a37}' +
      'body{padding:12px 14px;font:14px/1.5 -apple-system,BlinkMacSystemFont,\'Segoe UI\',Arial,sans-serif;overflow-wrap:anywhere}' +
      'img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}</style>' + body.styles + '</head><body>' + body.body + '</body></html>';
  }

  function closeEmailPanel() {
    if (emailPicked >= 0) setUrlParam('email', null);
    emailPicked = -1;
    $('fom-email-panel').hidden = true;
    document.body.classList.remove('fcu-panel-open');
    $('fom-emails-table').querySelectorAll('tr.fcu-picked, .fom-email-cards li.fcu-picked').forEach(function (tr) { tr.classList.remove('fcu-picked'); });
  }

  // append: the next page (Load more); otherwise a fresh first page.
  function loadEmails(append) {
    var seq = ++emailsSeq;
    var btn = $('fom-emails-refresh');
    var box = $('fom-emails-table');
    var more = box.querySelector('[data-action="more"]');
    emailsBusy = true;
    btn.disabled = true;
    btn.classList.add('spinning');
    if (more) { more.disabled = true; more.textContent = 'Loading…'; }
    showStateError('fom-emails-error', '');
    if (!append) {
      closeEmailPanel();
      if (contactKit) contactKit.closeContact();
      if (emailsRows.length) box.classList.add('busy');
      else box.innerHTML = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading emails…</div></div>';
    }

    var url = new URL(WEBHOOK_URL);
    url.searchParams.set('request', 'emails');
    url.searchParams.set('q', emailsState.q);
    url.searchParams.set('owner', emailsState.owner);
    url.searchParams.set('customer', emailsState.customer);
    url.searchParams.set('limit', String(EMAILS_PAGE));
    url.searchParams.set('offset', String(append ? emailsRows.length : 0));

    fetch(url.toString())
      .then(function (res) {
        if (!res.ok) throw new Error('server returned ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (seq !== emailsSeq) return;
        var r = (data && data.result) || data || {};
        var rows = Array.isArray(r.emails) ? r.emails : [];
        if (!append) emailContacts = {};
        shareContacts(rows);
        emailsRows = append ? emailsRows.concat(rows) : rows;
        emailsTotal = Number(r.total) || 0;
        if (Array.isArray(r.customers)) {
          emailsCustomers = r.customers;
          renderCustomerOptions();
        }
        emailsLoaded = true;
        emailsBusy = false;
        renderEmailList();
        if (!append && pendingEmail) {
          var pe = pendingEmail;
          pendingEmail = null;
          var at = -1;
          emailsRows.some(function (x, j) { if (String(x.ms_email_id) === pe.id) { at = j; return true; } return false; });
          if (at >= 0) openRow(at, pe.tab);
          else { setUrlParam('email', null); setUrlParam('etab', null); }
        }
      })
      .catch(function (err) {
        if (seq !== emailsSeq) return;
        emailsBusy = false;
        box.classList.remove('busy');
        if (emailsRows.length) renderEmailList();
        else box.innerHTML = '';
        showStateError('fom-emails-error', 'Could not load emails: ' + err.message);
      })
      .finally(function () {
        if (seq !== emailsSeq) return;
        btn.disabled = false;
        btn.classList.remove('spinning');
      });
  }

  function setEmailsFilter(key, value) {
    emailsState[key] = value;
    setUrlParam(key, value || null);
    loadEmails(false);
  }

  $('fom-emails-search').addEventListener('input', function () {
    var v = this.value.trim();
    clearTimeout(emailsSearchTimer);
    emailsSearchTimer = setTimeout(function () {
      if (v !== emailsState.q) setEmailsFilter('q', v);
    }, 350);
  });
  $('fom-emails-owner').addEventListener('change', function () { setEmailsFilter('owner', this.value); });
  $('fom-emails-customer').addEventListener('change', function () { setEmailsFilter('customer', this.value); });
  $('fom-emails-clear').addEventListener('click', function () {
    clearTimeout(emailsSearchTimer);
    emailsState = { q: '', owner: '', customer: '' };
    ['q', 'owner', 'customer'].forEach(function (k) { setUrlParam(k, null); });
    $('fom-emails-search').value = '';
    $('fom-emails-owner').value = '';
    $('fom-emails-customer').value = '';
    loadEmails(false);
  });
  $('fom-emails-refresh').addEventListener('click', function () { loadEmails(false); });
  $('fom-emails-table').addEventListener('click', function (ev) {
    if (ev.target.closest('[data-action="more"]')) { loadEmails(true); return; }
    var k = kit();
    var b = ev.target.closest('[data-cust]');
    if (b) {
      var er = emailsRows[Number(b.dataset.i)];
      var x = er && er.contact && er.contact.customers.filter(function (y) { return String(y.hs_id) === b.dataset.cust; })[0];
      if (x && k) { closeEmailPanel(); k.closeContact(); k.openByHsId(x); }
      return;
    }
    if (ev.target.closest('.fct-multi')) return;
    b = ev.target.closest('[data-suggested]');
    if (b) { openRow(Number(b.dataset.suggested), 'customers'); return; }
    var row = ev.target.closest('tbody tr[data-i], .fom-email-cards [data-i]');
    if (!row) return;
    var i = Number(row.dataset.i);
    var e = emailsRows[i];
    if (e && !e.contact && i === emailPicked) closeEmailPanel();
    else openRow(i, 'emails');
  });
  $('fom-email-panel').addEventListener('click', function (ev) {
    if (ev.target.closest('[data-action="close"]')) closeEmailPanel();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && emailPicked >= 0) closeEmailPanel();
  });


  // ── Settings state ───────────────────────────────────────────
  var saved = null;   // last state confirmed by the server
  var draft = null;   // working copy the user is editing

  function emptySettings() {
    var s = {};
    Object.keys(SETTING_KEYS).forEach(function (id) {
      s[id] = {};
      s[id][SETTING_KEYS[id]] = [];
    });
    return s;
  }

  // GET returns { results: [{ setting_id, data }] }; normalise to the POST shape.
  function parseSettings(resp) {
    var s = emptySettings();
    var rows = resp && Array.isArray(resp.results) ? resp.results : [];
    rows.forEach(function (row) {
      if (row.setting_id === 'internal_domains') { setUserDomains(row.data && row.data.domains); return; }
      var listKey = SETTING_KEYS[row.setting_id];
      if (!listKey) return;
      var list = row.data && Array.isArray(row.data[listKey]) ? row.data[listKey] : [];
      s[row.setting_id][listKey] = list;
    });
    return s;
  }

  function isDirty() {
    return !!saved && JSON.stringify(saved) !== JSON.stringify(draft);
  }

  function syncDirtyUi() {
    var dirty = isDirty();
    $('fom-dirty-dot').classList.toggle('show', dirty);
    $('fom-savebar').classList.toggle('show', dirty && $('fom-panel-settings').classList.contains('active'));
    if (dirty) setSaveMsg('You have unsaved changes', false);
  }

  function setSaveMsg(msg, isError) {
    var el = $('fom-savebar-msg');
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
  }

  function savedHas(settingId, matchFn) {
    var list = saved[settingId][SETTING_KEYS[settingId]];
    return list.some(matchFn);
  }


  // ── Settings rendering ───────────────────────────────────────
  var usersExpanded = false;   // always starts collapsed

  function setUsersExpanded(on) {
    usersExpanded = on;
    $('fom-users-card').classList.toggle('expanded', on);
    $('fom-users-toggle').setAttribute('aria-expanded', on ? 'true' : 'false');
    $('fom-users-expand').textContent = on ? 'Hide users' : 'Show users';
  }

  function userMatches(u, q) {
    if (!q) return true;
    return [u.email, u.e_user_id, u.hs_owner_id].some(function (v) {
      return String(v || '').toLowerCase().indexOf(q) !== -1;
    });
  }

  // Summary pills: total, per-domain counts, and unsaved adds / removals
  function renderUsersRollup(users) {
    var byDomain = {};
    users.forEach(function (u) {
      var d = u.email.slice(u.email.indexOf('@'));
      byDomain[d] = (byDomain[d] || 0) + 1;
    });

    var draftEmails = users.map(function (u) { return u.email; });
    var savedEmails = saved.users_to_sync.users.map(function (u) { return u.email; });
    var added   = draftEmails.filter(function (e) { return savedEmails.indexOf(e) === -1; }).length;
    var removed = savedEmails.filter(function (e) { return draftEmails.indexOf(e) === -1; }).length;

    var html = '<span class="fom-stat"><strong>' + users.length + '</strong> ' + (users.length === 1 ? 'user' : 'users') + '</span>';
    Object.keys(byDomain)
      .sort(function (a, b) { return byDomain[b] - byDomain[a]; })
      .forEach(function (d) {
        html += '<span class="fom-stat"><strong>' + byDomain[d] + '</strong> ' + escHtml(d) + '</span>';
      });
    if (added)   html += '<span class="fom-stat fom-stat-add"><strong>+' + added + '</strong> unsaved</span>';
    if (removed) html += '<span class="fom-stat fom-stat-remove"><strong>&minus;' + removed + '</strong> unsaved</span>';
    $('fom-users-rollup').innerHTML = html;
  }

  function renderUsers() {
    var users = draft.users_to_sync.users;
    var rows  = $('fom-users-rows');
    var q     = $('fom-users-search').value.trim().toLowerCase();
    $('fom-users-count').textContent = users.length;
    renderUsersRollup(users);
    rows.innerHTML = '';

    var shown = 0;
    users.forEach(function (u, i) {
      if (!userMatches(u, q)) return;
      shown++;
      var isNew = !savedHas('users_to_sync', function (s) { return s.email === u.email; });
      var row = document.createElement('div');
      row.className = 'fom-user-row fom-users-grid' + (isNew ? ' is-new' : '');
      row.innerHTML =
        '<span class="fom-user-email" title="' + escHtml(u.email) + '">' + escHtml(u.email) + '</span>' +
        '<span class="fom-user-id">' + escHtml(u.e_user_id || '—') + '</span>' +
        '<span class="fom-owner-id">' + escHtml(u.hs_owner_id || '—') + '</span>' +
        '<button class="fom-remove-btn" title="Remove user" aria-label="Remove ' + escHtml(u.email) + '">' + ICON_X + '</button>';
      row.querySelector('.fom-remove-btn').addEventListener('click', function () {
        draft.users_to_sync.users.splice(i, 1);
        renderUsers();
        syncDirtyUi();
      });
      rows.appendChild(row);
    });

    $('fom-users-filter-count').textContent = q ? 'Showing ' + shown + ' of ' + users.length : '';
    if (!users.length) {
      rows.innerHTML = '<div class="fom-empty">No users are being synced.</div>';
    } else if (!shown) {
      rows.innerHTML = '<div class="fom-empty">No users match &quot;' + escHtml(q) + '&quot;.</div>';
    }
    refreshPicker();
    renderOwnerFix();
  }


  // ── HubSpot users (2026-11-30) ───────────────────────────────
  // Users are picked from the same list the Users page shows
  // (e-order-placement/admin/users, admins only like this page; auth.js
  // adds the session token). The pick fills email, Eclipse user ID and
  // HubSpot owner ID, so the owner ID is never typed by hand. If the list
  // cannot be read, the form falls back to typing all three.
  var ADMIN_USERS_API = 'https://n8n.fairbankequipment.com/webhook/e-order-placement/admin/users';
  var hsUsers = null;         // [{ hs_user_id, name, email, e_user_id, hs_owner_id }] once loaded
  var hsUsersFailed = false;

  function loadHsUsers() {
    fetch(ADMIN_USERS_API)
      .then(function (res) {
        if (!res.ok) throw new Error('server returned ' + res.status);
        return res.json();
      })
      .then(function (resp) {
        hsUsers = (resp.users || []).map(function (h) {
          return {
            hs_user_id:  String(h.hs_user_id || ''),
            name:        String(h.name || '').trim(),
            email:       String(h.email || '').trim().toLowerCase(),
            e_user_id:   String(h.e_user_id || '').trim().toUpperCase(),
            hs_owner_id: h.hs_owner_id ? String(h.hs_owner_id) : '',
          };
        }).filter(function (h) { return h.hs_user_id; });
        if (draft) renderUsers(); else refreshPicker();
        // Owner names on the Emails tab and the Dashboard owner pickers come from HubSpot users
        renderOwnerOptions();
        if (infoAll.length) { paintWhos(); renderTime(); }
        if (emailsRows.length) renderEmailList();
      })
      .catch(function (err) {
        hsUsersFailed = true;
        usePickerFallback(err.message);
      });
  }

  // A synced user's HubSpot user: same email, else same Eclipse user ID
  function hsUserFor(u) {
    if (!hsUsers) return null;
    var email = String(u.email || '').toLowerCase();
    var id = String(u.e_user_id || '').toUpperCase();
    var byEmail = hsUsers.filter(function (h) { return h.email === email; })[0];
    if (byEmail) return byEmail;
    return id ? (hsUsers.filter(function (h) { return h.e_user_id === id; })[0] || null) : null;
  }

  function isSyncing(h) {
    if (!draft) return false;
    return draft.users_to_sync.users.some(function (u) {
      return u.email.toLowerCase() === h.email || (h.e_user_id && u.e_user_id === h.e_user_id);
    });
  }

  function fillPicked() {
    var f = usersForm.elements;
    var h = pickedHsUser();
    f.e_user_id.value   = h ? h.e_user_id : '';
    f.hs_owner_id.value = h ? h.hs_owner_id : '';
  }

  function pickedHsUser() {
    var v = $('fom-users-pick').value;
    if (!hsUsers || !v) return null;
    return hsUsers.filter(function (h) { return h.hs_user_id === v; })[0] || null;
  }

  // Only users with a mailbox on USER_DOMAINS can be synced; the rest of
  // HubSpot's users are left out. Already-synced users and users with no
  // Eclipse user ID are listed but cannot be picked.
  function refreshPicker() {
    if (!hsUsers || hsUsersFailed) return;
    var sel = $('fom-users-pick');
    var current = sel.value;
    var list = hsUsers
      .filter(function (h) { return USER_EMAIL_RE.test(h.email); })
      .sort(function (a, b) {
        var x = (a.name || a.email).toLowerCase(), y = (b.name || b.email).toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
      });
    var keep = current === NOT_IN_HUBSPOT;
    var html = '<option value="">' + (list.length ? 'Pick a HubSpot user' : 'No HubSpot users on ' + USER_DOMAINS.join(' or ')) + '</option>' +
      '<option value="' + NOT_IN_HUBSPOT + '">Someone not in HubSpot…</option>';
    list.forEach(function (h) {
      var why = isSyncing(h) ? 'already syncing' : !USER_ID_RE.test(h.e_user_id) ? 'no Eclipse user ID' : '';
      if (!why && h.hs_user_id === current) keep = true;
      html += '<option value="' + escHtml(h.hs_user_id) + '"' + (why ? ' disabled' : '') + '>' +
        escHtml((h.name || h.email) + ' · ' + h.email + (why ? ' (' + why + ')' : '')) + '</option>';
    });
    sel.innerHTML = html;
    sel.disabled = false;
    sel.value = keep ? current : '';
    fillPicked();
  }

  // Typed mode (2026-11-30, on request: "we also want to be able to sync
  // someone who isn't in HubSpot"): the picker's "Someone not in HubSpot…"
  // swaps it for a typed Email and makes Eclipse User ID editable. The owner
  // ID stays empty (no HubSpot user, no owner). "Pick from HubSpot" goes
  // back. When the HubSpot list cannot be read, typed mode is the only mode
  // and the owner ID can be typed too, as before.
  var NOT_IN_HUBSPOT = '__not_in_hubspot__';
  var typedMode = false;

  function setTypedMode(on) {
    var f = usersForm.elements;
    typedMode = on;
    $('fom-users-pick-field').hidden = on;
    $('fom-users-email-field').hidden = !on;
    $('fom-users-back').hidden = hsUsersFailed;
    f.e_user_id.readOnly = !on;
    f.hs_owner_id.readOnly = !hsUsersFailed;
    [f.e_user_id, f.hs_owner_id].forEach(function (el) {
      if (el.readOnly) el.setAttribute('tabindex', '-1'); else el.removeAttribute('tabindex');
    });
    f.email.value = '';
    f.e_user_id.value = '';
    f.hs_owner_id.value = '';
    f.e_user_id.placeholder = on ? 'e.g. ALTCAS' : 'From HubSpot';
    f.hs_owner_id.placeholder = hsUsersFailed ? 'Optional, e.g. 91217120' : on ? 'None (not in HubSpot)' : 'From HubSpot';
    if (!on) $('fom-users-pick').value = '';
  }

  function usePickerFallback(reason) {
    setTypedMode(true);
    formNote('fom-users-form-error', 'HubSpot users could not be read (' + reason + '), so enter the user by hand.');
  }

  $('fom-users-back').addEventListener('click', function () {
    clearFormError(usersForm, 'fom-users-form-error');
    setTypedMode(false);
    $('fom-users-pick').focus();
  });

  // Synced users whose owner ID is missing or differs from HubSpot's
  function ownerFixes() {
    if (!hsUsers || !draft) return [];
    var fixes = [];
    draft.users_to_sync.users.forEach(function (u, i) {
      var h = hsUserFor(u);
      if (h && h.hs_owner_id && h.hs_owner_id !== String(u.hs_owner_id || '')) {
        fixes.push({ i: i, u: u, owner: h.hs_owner_id });
      }
    });
    return fixes;
  }

  function renderOwnerFix() {
    var fixes = ownerFixes();
    $('fom-owner-fix').hidden = !fixes.length;
    if (!fixes.length) return;
    var msg;
    if (fixes.length === 1) {
      var x = fixes[0];
      msg = x.u.hs_owner_id
        ? x.u.email + ' has owner ID ' + x.u.hs_owner_id + ', but HubSpot has ' + x.owner + '.'
        : x.u.email + ' has no owner ID here, but HubSpot has ' + x.owner + '.';
    } else {
      msg = fixes.length + ' users have a missing or different owner ID than HubSpot: ' +
        fixes.map(function (x) { return x.u.email; }).join(', ') + '.';
    }
    $('fom-owner-fix-msg').textContent = msg;
  }

  $('fom-owner-fix-btn').addEventListener('click', function () {
    var fixes = ownerFixes();
    fixes.forEach(function (x) { draft.users_to_sync.users[x.i].hs_owner_id = x.owner; });
    renderUsers();
    syncDirtyUi();
    toast(fixes.length === 1 ? 'Owner ID filled in. Save to apply.' : fixes.length + ' owner IDs filled in. Save to apply.');
  });

  $('fom-users-toggle').addEventListener('click', function () { setUsersExpanded(!usersExpanded); });
  $('fom-users-expand').addEventListener('click', function () { setUsersExpanded(!usersExpanded); });
  $('fom-users-search').addEventListener('input', renderUsers);
  setUsersExpanded(false);

  // Domain chips show in this order, then every other domain A to Z.
  // Display only: the saved list keeps its own order.
  var DOMAIN_ORDER = [
    '@fairbankequipment.com',
    '@fairbankequipment.onmicrosoft.com',
    '@bigwsales.com',
    '@bigwsales.onmicrosoft.com',
    '@pfingsten.com',
    '@profitpad.com',
  ];

  function compareDomains(a, b) {
    var ia = DOMAIN_ORDER.indexOf(a), ib = DOMAIN_ORDER.indexOf(b);
    if (ia === -1) ia = DOMAIN_ORDER.length;
    if (ib === -1) ib = DOMAIN_ORDER.length;
    if (ia !== ib) return ia - ib;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function renderChips(settingId, chipsId, countId, emptyMsg, compare) {
    var listKey = SETTING_KEYS[settingId];
    var list    = draft[settingId][listKey];
    var wrap    = $(chipsId);
    $(countId).textContent = list.length;
    wrap.innerHTML = '';

    if (!list.length) {
      wrap.innerHTML = '<div class="fom-empty">' + escHtml(emptyMsg) + '</div>';
      syncChipCard(wrap);
      return;
    }

    // Sort a copy of the indexes so Remove still splices the right entry
    var order = list.map(function (val, i) { return i; });
    if (compare) order.sort(function (a, b) { return compare(list[a], list[b]); });

    order.forEach(function (i) {
      var val = list[i];
      var isNew = !savedHas(settingId, function (s) { return s === val; });
      var chip = document.createElement('span');
      chip.className = 'fom-chip' + (isNew ? ' is-new' : '');
      chip.innerHTML =
        '<span>' + escHtml(val) + '</span>' +
        '<button class="fom-remove-btn" title="Remove" aria-label="Remove ' + escHtml(val) + '">' + ICON_X + '</button>';
      chip.querySelector('.fom-remove-btn').addEventListener('click', function () {
        draft[settingId][listKey].splice(i, 1);
        renderChips(settingId, chipsId, countId, emptyMsg, compare);
        syncDirtyUi();
      });
      wrap.appendChild(chip);
    });
    syncChipCard(wrap);
  }

  function syncChipCard(wrap) {
    var card = wrap.closest('.fom-chip-card');
    if (card) updateChipCard(card.id);
  }

  // Domain chip cards show one row of chips until expanded. The caret in
  // the header and the Show more link both toggle it. Measured from the
  // laid-out chips, so it reruns on tab switch and window resize.
  var CHIP_CARDS = ['fom-include-domains-card', 'fom-domains-card'];

  function updateChipCard(cardId) {
    var card     = $(cardId);
    var wrap     = card.querySelector('.fom-chips');
    var more     = card.querySelector('.fom-chips-more');
    var chips    = wrap.querySelectorAll('.fom-chip');
    var expanded = card.classList.contains('expanded');
    var hidden   = 0;

    if (chips.length && chips[0].offsetHeight) {
      var top = chips[0].offsetTop;
      chips.forEach(function (c) { if (c.offsetTop > top + 2) hidden++; });
    }

    wrap.style.maxHeight = (!expanded && hidden)
      ? Math.ceil(chips[0].offsetTop + chips[0].offsetHeight + 1) + 'px'
      : '';
    card.classList.toggle('all-fit', !hidden);
    more.hidden = !hidden;
    more.querySelector('button').textContent = expanded ? 'Show less' : 'Show ' + hidden + ' more';
    card.querySelector('.fom-card-toggle').setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }

  function updateChipCards() { CHIP_CARDS.forEach(updateChipCard); }

  CHIP_CARDS.forEach(function (cardId) {
    var card = $(cardId);
    function toggle() {
      if (card.classList.contains('all-fit')) return;
      card.classList.toggle('expanded');
      updateChipCard(cardId);
    }
    card.querySelector('.fom-card-toggle').addEventListener('click', toggle);
    card.querySelector('.fom-chips-more button').addEventListener('click', toggle);
  });

  window.addEventListener('resize', updateChipCards);

  function renderEmails()  { renderChips('emails_to_exclude',  'fom-emails-chips',  'fom-emails-count',  'No emails are excluded.'); }
  function renderDomains() { renderChips('domains_to_exclude', 'fom-domains-chips', 'fom-domains-count', 'No domains are excluded.', compareDomains); }
  function renderIncludeDomains() { renderChips('domains_to_include', 'fom-include-domains-chips', 'fom-include-domains-count', 'No domains are included.', compareDomains); }

  function renderSettings() {
    renderUsers();
    renderEmails();
    renderDomains();
    renderIncludeDomains();
    syncDirtyUi();
  }


  // ── Add forms ────────────────────────────────────────────────
  function formError(id, msg, inputEl) {
    var el = $(id);
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
    el.classList.remove('note');
    if (inputEl) {
      inputEl.classList.add('invalid');
      inputEl.focus();
    }
  }

  function formNote(id, msg) {
    var el = $(id);
    el.textContent = msg;
    el.classList.add('show', 'note');
  }

  function clearFormError(form, errId) {
    form.querySelectorAll('input, select').forEach(function (i) { i.classList.remove('invalid'); });
    formError(errId, '');
  }

  // Users
  var usersForm = $('fom-users-form');
  usersForm.addEventListener('input', function () { clearFormError(usersForm, 'fom-users-form-error'); });

  // Force Eclipse user ID to capital letters as the user types
  usersForm.elements.e_user_id.addEventListener('input', function () {
    var pos = this.selectionStart;
    var cleaned = this.value.toUpperCase().replace(/[^A-Z]/g, '');
    if (cleaned !== this.value) {
      var removed = this.value.length - cleaned.length;
      this.value = cleaned;
      this.setSelectionRange(Math.max(0, pos - removed), Math.max(0, pos - removed));
    }
  });
  $('fom-users-pick').addEventListener('change', function () {
    if (this.value === NOT_IN_HUBSPOT) {
      setTypedMode(true);
      usersForm.elements.email.focus();
      return;
    }
    fillPicked();
  });
  usersForm.addEventListener('submit', function (e) {
    e.preventDefault();
    clearFormError(usersForm, 'fom-users-form-error');
    var f = usersForm.elements;
    var user;
    if (typedMode) {
      user = {
        email:       f.email.value.trim().toLowerCase(),
        e_user_id:   f.e_user_id.value.trim().toUpperCase(),
        hs_owner_id: hsUsersFailed ? f.hs_owner_id.value.trim() : '',
      };
      // In HubSpot after all: pick them instead, so the owner ID comes along
      var inHs = hsUsers && hsUsers.filter(function (h) { return h.email === user.email; })[0];
      if (inHs) return formError('fom-users-form-error', user.email + ' is in HubSpot (' + (inHs.name || inHs.email) + '). Pick them from the HubSpot list instead.', f.email);
    } else {
      if (!hsUsers) return formError('fom-users-form-error', 'HubSpot users are still loading.');
      var h = pickedHsUser();
      if (!h) return formError('fom-users-form-error', 'Pick a HubSpot user.', f.hs_user);
      user = { email: h.email, e_user_id: h.e_user_id, hs_owner_id: h.hs_owner_id };
    }

    if (!USER_EMAIL_RE.test(user.email)) return formError('fom-users-form-error', 'Email must end with ' + USER_DOMAINS.join(' or ') + '.', f.email);
    if (!USER_ID_RE.test(user.e_user_id)) return formError('fom-users-form-error', 'Eclipse user ID must be exactly 6 capital letters.', f.e_user_id);
    if (user.hs_owner_id && !/^\d+$/.test(user.hs_owner_id)) return formError('fom-users-form-error', 'HubSpot owner ID should be numeric.', f.hs_owner_id);

    var exists = draft.users_to_sync.users.some(function (u) { return u.email.toLowerCase() === user.email; });
    if (exists) return formError('fom-users-form-error', user.email + ' is already in the list.', f.email);

    draft.users_to_sync.users.push(user);
    usersForm.reset();
    if (typedMode && !hsUsersFailed) setTypedMode(false);
    (typedMode ? f.email : f.hs_user).focus();
    $('fom-users-search').value = '';
    setUsersExpanded(true);
    renderUsers();
    syncDirtyUi();
    var rowsEl = $('fom-users-rows');
    rowsEl.scrollTop = rowsEl.scrollHeight;   // new user is appended last
    if (!user.hs_owner_id) formNote('fom-users-form-error', user.email + ' has no HubSpot owner ID, so their emails will sync without an owner.');
  });

  // Emails / domains share one handler. Accepts a comma-separated list,
  // ignores all whitespace, and rejects semicolons outright.
  var SEMICOLON_MSG = 'Semicolons are not allowed. Separate entries with commas.';

  function bindListForm(formId, errId, settingId, normalise, validate, render) {
    var form = $(formId);
    var input = form.elements.value;

    form.addEventListener('input', function () {
      clearFormError(form, errId);
      if (input.value.indexOf(';') !== -1) formError(errId, SEMICOLON_MSG, input);
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      clearFormError(form, errId);

      var raw = input.value.replace(/\s+/g, '');
      if (raw.indexOf(';') !== -1) return formError(errId, SEMICOLON_MSG, input);

      var values = raw.split(',').filter(Boolean).map(normalise);
      if (!values.length) return formError(errId, validate(''), input);

      var invalid = values.filter(function (v) { return validate(v); });
      if (invalid.length) {
        var msg = invalid.length === 1 && values.length === 1
          ? validate(invalid[0])
          : 'Not valid: ' + invalid.join(', ') + '. Nothing was added.';
        return formError(errId, msg, input);
      }

      var list    = draft[settingId][SETTING_KEYS[settingId]];
      var skipped = [];
      values.forEach(function (v) {
        if (list.indexOf(v) === -1) list.push(v);
        else if (skipped.indexOf(v) === -1) skipped.push(v);
      });

      if (skipped.length === values.length) {
        return formError(errId, skipped.join(', ') + (skipped.length === 1 ? ' is' : ' are') + ' already in the list.', input);
      }

      form.reset();
      input.focus();
      render();
      syncDirtyUi();
      if (skipped.length) formNote(errId, 'Skipped (already in the list): ' + skipped.join(', '));
    });
  }

  bindListForm('fom-emails-form', 'fom-emails-form-error', 'emails_to_exclude',
    function (v) { return v.toLowerCase(); },
    function (v) { return EMAIL_RE.test(v) ? '' : 'Enter a valid email address.'; },
    renderEmails
  );

  function normaliseDomain(v) {
    v = v.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (v.indexOf('@') > 0) v = v.slice(v.indexOf('@'));   // pasted a full address
    return v && v.charAt(0) !== '@' ? '@' + v : v;
  }

  // A domain can't be both included and excluded
  function validateDomain(otherId, otherLabel) {
    return function (v) {
      if (!DOMAIN_RE.test(v)) return 'Enter a valid domain, e.g. example.com';
      if (draft[otherId].domains.indexOf(v) !== -1) return v + ' is already in ' + otherLabel + '.';
      return '';
    };
  }

  bindListForm('fom-domains-form', 'fom-domains-form-error', 'domains_to_exclude',
    normaliseDomain, validateDomain('domains_to_include', 'Domains to Include'), renderDomains
  );

  bindListForm('fom-include-domains-form', 'fom-include-domains-form-error', 'domains_to_include',
    normaliseDomain, validateDomain('domains_to_exclude', 'Domains to Exclude'), renderIncludeDomains
  );


  // ── Load / save / cancel ─────────────────────────────────────
  function loadSettings() {
    var btn = $('fom-settings-refresh');
    if (isDirty() && !window.confirm('Discard unsaved changes and reload settings?')) return;

    btn.disabled = true;
    btn.classList.add('spinning');
    showStateError('fom-settings-error', '');
    if (!saved) $('fom-settings-loading').classList.add('show');

    fetchRequest('settings')
      .then(function (resp) {
        saved = parseSettings(resp);
        draft = clone(saved);
        $('fom-settings-body').classList.add('show');
        renderSettings();
        // The Emails tab's owner list is Users to Sync
        renderOwnerOptions();
        if (infoAll.length) paintWhos();
        if (emailsRows.length) renderEmailList();
      })
      .catch(function (err) {
        showStateError('fom-settings-error', 'Could not load settings: ' + err.message);
      })
      .finally(function () {
        btn.disabled = false;
        btn.classList.remove('spinning');
        $('fom-settings-loading').classList.remove('show');
      });
  }

  function setSaving(on) {
    $('fom-save-btn').disabled          = on;
    $('fom-cancel-btn').disabled        = on;
    $('fom-save-spinner').style.display = on ? 'block' : 'none';
    $('fom-save-label').textContent     = on ? 'Saving…' : 'Save';
  }

  $('fom-save-btn').addEventListener('click', function () {
    var body = { settings: clone(draft) };
    setSaving(true);

    fetch(WEBHOOK_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    })
      .then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            throw new Error('Server returned ' + res.status + (t ? ': ' + t : ''));
          });
        }
        saved = clone(draft);
        renderSettings();
        toast('Settings saved');
      })
      .catch(function (err) {
        setSaveMsg('Save failed. ' + err.message, true);
      })
      .finally(function () { setSaving(false); });
  });

  $('fom-cancel-btn').addEventListener('click', function () {
    draft = clone(saved);
    ['fom-users-form', 'fom-emails-form', 'fom-domains-form', 'fom-include-domains-form'].forEach(function (id) {
      $(id).reset();
      clearFormError($(id), id + '-error');
    });
    renderSettings();
  });

  $('fom-settings-refresh').addEventListener('click', loadSettings);

  window.addEventListener('beforeunload', function (e) {
    if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
  });


  // ── Boot ─────────────────────────────────────────────────────
  // auth.js sets FB_USER once the rep is signed in (the page stays
  // hidden behind its sign-in gate until then).
  if (window.FB_USER) initHeader(window.FB_USER);
  // Admins only (2026-11-26, on request: "only becchr should be able to
  // see ... the outlook integration"), the same list and check as the
  // Users page (FbRail.isAdmin(), rail.js). Signed out, auth.js's gate
  // hides the page and sign-in reloads it, so nothing loads until then.
  // The webhook (e-order-placement/outlook) checks the same admin list on
  // the session token, so the data is protected too, not only the page.
  if (!window.FB_USER || !window.FbRail.isAdmin(window.FB_USER)) {
    if (window.FB_USER) {
      document.querySelector('.fairbank-outlook-module').innerHTML =
        '<div class="fcu"><div class="fcu-empty-state"><strong>Only admins can open this page.</strong>' +
        '<a class="fop-btn fop-btn--ghost fop-btn--sm" href="../order-placement/">Back to order placement</a></div></div>';
    }
    return;
  }
  // ?sort= / ?view= / ?q= / ?owner= / ?customer= from a refresh (setUrlParam)
  var startParams = new URLSearchParams(location.search);
  emailsState.q = (startParams.get('q') || '').trim();
  emailsState.owner = (startParams.get('owner') || '').trim().toLowerCase();
  emailsState.customer = (startParams.get('customer') || '').trim().toLowerCase();
  if (startParams.get('email')) pendingEmail = { id: startParams.get('email'), tab: startParams.get('etab') === 'customers' ? 'customers' : 'emails' };
  $('fom-emails-search').value = emailsState.q;
  renderOwnerOptions();
  renderCustomerOptions();
  // ?tab= picks the tab; an old #dashboard / #emails link still works.
  var startTab = startParams.get('tab') || location.hash.slice(1);
  setTab(startTab === 'dashboard' || startTab === 'emails' ? startTab : 'settings');
  var startSort = startParams.get('sort');
  if (startSort && CHART_SORTS[startSort] && $('fom-chart-sort').querySelector('option[value="' + startSort + '"]')) {
    chartSort = startSort;
    $('fom-chart-sort').value = startSort;
  }
  if (startParams.get('view') === 'table') setChartView('table');
  // Dashboard filters: ?who=, ?range= (or custom ?from= / ?to=), ?grain=, ?tview=
  // ?who= is a comma list of mailbox emails (one value still works); an old
  // 'mine' is dropped, since the list has no My emails entry any more
  dash.who = (startParams.get('who') || '').toLowerCase().split(',').map(function (w) { return w.trim(); })
    .filter(function (w, i, a) { return w && w !== 'all' && w !== 'mine' && a.indexOf(w) === i; });
  var startRange = startParams.get('range');
  if (startRange === 'custom') {
    var sf = parseYmd(startParams.get('from')), st = parseYmd(startParams.get('to'));
    if (sf || st) {
      if (sf && st && st < sf) { var sw = sf; sf = st; st = sw; }
      dash.preset = 'custom';
      dash.from = sf ? ymd(sf) : '';
      dash.to = st ? ymd(st) : '';
    }
  } else if (startRange && presetBy(startRange)) {
    dash.preset = startRange;
  }
  var startGrain = startParams.get('grain');
  if (startGrain === 'week' || startGrain === 'month') setTimeGrain(startGrain);
  if (startParams.get('tview') === 'table') setTimeView('table');
  paintRangeBtn();
  paintWhos();
  loadInfo();
  loadSettings();
  loadHsUsers();

})();
