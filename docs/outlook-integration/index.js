/* ============================================================
   Fairbank: Outlook Sync
   All IDs match the fom-* prefixes used in index.html.
   Wrapped in an IIFE so nothing leaks onto window.
   ============================================================ */

(function () {

  // ── Config ──────────────────────────────────────────────────
  var WEBHOOK_URL = 'https://n8n.fairbankequipment.com/webhook/outlook-dash';

  // Order here is the order settings are sent back in the POST body.
  var SETTING_KEYS = {
    users_to_sync:      'users',
    emails_to_exclude:  'emails',
    domains_to_exclude: 'domains',
    domains_to_include: 'domains',
  };

  var EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var DOMAIN_RE = /^@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

  // Users to sync must belong to one of these mailbox domains
  var USER_DOMAINS  = ['@fairbankequipment.com', '@bigwsales.com'];
  var USER_EMAIL_RE = /^[^\s@]+@(fairbankequipment\.com|bigwsales\.com)$/;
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


  // Feedback form, the Settings panel row above Sign out: like order
  // placement's feedbackUrl(), with the rep's Eclipse id only.
  var FEEDBACK_URL = 'https://n8n.profitpad.com/form/fairbank-feedback';

  function feedbackUrl(user) {
    var userId = (user.acting_for && user.acting_for.e_user_id) || user.e_user_id;
    return FEEDBACK_URL + (userId ? '?e_user_id=' + encodeURIComponent(userId) : '');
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
      feedbackUrl: feedbackUrl(user),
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
    if (name === 'emails' && !emailsLoaded) loadEmails(false);
    try { history.replaceState(null, '', '#' + name); } catch (_) {}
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

  function renderTiles() {
    var sent = 0, received = 0, active = 0;
    infoUsers.forEach(function (u) {
      sent += u.sent;
      received += u.received;
      if (u.sent + u.received > 0) active++;
    });
    $('fom-info-tiles').innerHTML =
      '<div class="fom-tile"><div class="fom-tile-label"><span class="fom-swatch fom-swatch-sent"></span>Emails Sent</div>' +
        '<div class="fom-tile-value">' + fmtNum(sent) + '</div></div>' +
      '<div class="fom-tile"><div class="fom-tile-label"><span class="fom-swatch fom-swatch-recv"></span>Emails Received</div>' +
        '<div class="fom-tile-value">' + fmtNum(received) + '</div></div>' +
      '<div class="fom-tile"><div class="fom-tile-label">Active Users</div>' +
        '<div class="fom-tile-value">' + active + '<span class="fom-tile-of"> of ' + infoUsers.length + '</span></div></div>';
  }

  function sortedUsers() {
    return infoUsers.slice().sort(CHART_SORTS[chartSort] || CHART_SORTS.sent);
  }

  function renderChart() {
    var chart = $('fom-chart');
    var users = sortedUsers();
    if (!users.length) {
      chart.innerHTML = '<div class="fom-empty">No user activity to show.</div>';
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
  }

  // The dashboard's Sort and Chart / Table picks live in the URL (?sort=,
  // ?view=; 2026-11-26, on request: a refresh keeps them). null or the
  // default removes the param. The tab stays in the hash (setTab).
  function setUrlParam(key, value) {
    try {
      var p = new URLSearchParams(location.search);
      if (value == null) p.delete(key); else p.set(key, value);
      var q = p.toString();
      history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + location.hash);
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

  function loadInfo() {
    var btn  = $('fom-info-refresh');
    var code = $('fom-info-code');
    btn.disabled = true;
    btn.classList.add('spinning');
    showStateError('fom-info-error', '');
    hideTip();

    fetchRequest('info')
      .then(function (data) {
        code.innerHTML = highlightJson(JSON.stringify(data, null, 2));
        infoUsers = parseInfoUsers(data);
        renderDashboard();
        $('fom-info-meta').textContent = infoUsers.length + ' users · Updated ' + new Date().toLocaleTimeString();
      })
      .catch(function (err) {
        $('fom-chart').innerHTML = '';
        showStateError('fom-info-error', 'Could not load dashboard data: ' + err.message);
      })
      .finally(function () {
        btn.disabled = false;
        btn.classList.remove('spinning');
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
    if (emailsState.customer && !list.some(function (c) { return c.domain === emailsState.customer; })) {
      list.push({ domain: emailsState.customer, name: emailsState.customer });
    }
    sel.innerHTML = '<option value="">All customers</option>' + list.map(function (c) {
      return '<option value="' + escHtml(c.domain) + '">' + escHtml(c.name + ' · ' + c.domain) + '</option>';
    }).join('');
    sel.value = emailsState.customer;
  }

  function customersHtml(list) {
    if (!list || !list.length) return '<span class="fom-muted">--</span>';
    var first = escHtml(list[0].name);
    var more = list.length > 1 ? ' <span class="fom-email-more">+' + (list.length - 1) + '</span>' : '';
    var title = escHtml(list.map(function (c) { return c.name + ' (' + c.domain + ')'; }).join('\n'));
    return '<span title="' + title + '">' + first + '</span>' + more;
  }

  function addrListHtml(s) {
    var list = splitAddrs(s);
    return list.length ? escHtml(list.join(', ')) : '<span class="fom-muted">--</span>';
  }

  function emailRowHtml(e, i) {
    var out = e.direction === 'outgoing';
    var to = splitAddrs(e.to_emails).concat(splitAddrs(e.cc_emails));
    var toText = to.length ? to[0] + (to.length > 1 ? ' +' + (to.length - 1) : '') : '';
    var detail =
      '<dl>' +
        '<dt>Subject</dt><dd>' + (e.subject ? escHtml(e.subject) : '<span class="fom-muted">(no subject)</span>') + '</dd>' +
        '<dt>Mailbox</dt><dd>' + escHtml(ownerLabel(e.mailbox_email)) + ' (' + escHtml(e.mailbox_email || '') + ')</dd>' +
        '<dt>From</dt><dd>' + addrListHtml(e.from_email) + '</dd>' +
        '<dt>To</dt><dd>' + addrListHtml(e.to_emails) + '</dd>' +
        '<dt>Cc</dt><dd>' + addrListHtml(e.cc_emails) + '</dd>' +
        '<dt>Bcc</dt><dd>' + addrListHtml(e.bcc_emails) + '</dd>' +
        '<dt>Customers</dt><dd>' + ((e.customers || []).length
          ? e.customers.map(function (c) { return escHtml(c.name) + ' <span class="fom-muted">(' + escHtml(c.domain) + ')</span>'; }).join('<br>')
          : '<span class="fom-muted">No customer matched by domain</span>') + '</dd>' +
      '</dl>';
    return '<tr class="fom-email-row" data-i="' + i + '" aria-expanded="false">' +
        '<td class="fom-nowrap">' + escHtml(fmtEmailDate(e.at)) + '</td>' +
        '<td class="fom-nowrap">' + escHtml(ownerLabel(e.mailbox_email)) + '</td>' +
        '<td class="fom-nowrap"><span class="fom-email-dir ' + (out ? 'out' : 'in') + '">' + (out ? 'Sent' : 'Received') + '</span></td>' +
        '<td><div class="fom-email-subject" title="' + escHtml(e.subject || '') + '">' + (e.subject ? escHtml(e.subject) : '<span class="fom-muted">(no subject)</span>') + '</div></td>' +
        '<td><div class="fom-email-addr" title="' + escHtml(e.from_email || '') + '">' + escHtml(e.from_email || '') + '</div></td>' +
        '<td><div class="fom-email-addr" title="' + escHtml(to.join(', ')) + '">' + escHtml(toText) + '</div></td>' +
        '<td class="fom-nowrap">' + customersHtml(e.customers) + '</td>' +
      '</tr>' +
      '<tr class="fom-email-detail" data-detail="' + i + '"><td colspan="7">' + detail + '</td></tr>';
  }

  function renderEmails() {
    var box = $('fom-emails-table');
    box.classList.remove('busy');
    if (!emailsRows.length) {
      box.innerHTML = '<span class="fom-emails-empty">No emails match.</span>';
    } else {
      box.innerHTML = '<table><thead><tr>' +
          '<th>Date</th><th>Owner</th><th></th><th>Subject</th><th>From</th><th>To / Cc</th><th>Customer</th>' +
        '</tr></thead><tbody>' + emailsRows.map(emailRowHtml).join('') + '</tbody></table>';
    }
    $('fom-emails-meta').textContent = emailsRows.length
      ? 'Showing ' + fmtNum(emailsRows.length) + ' of ' + fmtNum(emailsTotal)
      : (emailsTotal ? '' : '0 emails');
    $('fom-emails-more').hidden = emailsRows.length >= emailsTotal;
    $('fom-emails-clear').hidden = !(emailsState.q || emailsState.owner || emailsState.customer);
  }

  // append: the next page (Load more); otherwise a fresh first page.
  function loadEmails(append) {
    var seq = ++emailsSeq;
    var btn = $('fom-emails-refresh');
    var more = $('fom-emails-more');
    btn.disabled = true;
    btn.classList.add('spinning');
    more.disabled = true;
    showStateError('fom-emails-error', '');
    if (!append) {
      if (emailsRows.length) $('fom-emails-table').classList.add('busy');
      else $('fom-emails-table').innerHTML = '<span class="fom-loading"><span class="dd-spinner"></span>Loading…</span>';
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
        emailsRows = append ? emailsRows.concat(rows) : rows;
        emailsTotal = Number(r.total) || 0;
        if (Array.isArray(r.customers)) {
          emailsCustomers = r.customers;
          renderCustomerOptions();
        }
        emailsLoaded = true;
        renderEmails();
      })
      .catch(function (err) {
        if (seq !== emailsSeq) return;
        $('fom-emails-table').classList.remove('busy');
        if (!emailsRows.length) $('fom-emails-table').innerHTML = '';
        showStateError('fom-emails-error', 'Could not load emails: ' + err.message);
      })
      .finally(function () {
        if (seq !== emailsSeq) return;
        btn.disabled = false;
        btn.classList.remove('spinning');
        more.disabled = false;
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
  $('fom-emails-more').addEventListener('click', function () { loadEmails(true); });
  $('fom-emails-refresh').addEventListener('click', function () { loadEmails(false); });
  $('fom-emails-table').addEventListener('click', function (ev) {
    var row = ev.target.closest('.fom-email-row');
    if (!row) return;
    var detail = this.querySelector('[data-detail="' + row.dataset.i + '"]');
    var open = !detail.classList.contains('open');
    detail.classList.toggle('open', open);
    row.setAttribute('aria-expanded', open ? 'true' : 'false');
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
        // Owner names on the Emails tab come from HubSpot users
        renderOwnerOptions();
        if (emailsRows.length) renderEmails();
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
        if (emailsRows.length) renderEmails();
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
  // This only hides the page: the outlook-dash webhook itself is not
  // protected by a session token.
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
  $('fom-emails-search').value = emailsState.q;
  renderOwnerOptions();
  renderCustomerOptions();
  setTab(location.hash === '#dashboard' ? 'dashboard' : location.hash === '#emails' ? 'emails' : 'settings');
  var startSort = startParams.get('sort');
  if (startSort && CHART_SORTS[startSort] && $('fom-chart-sort').querySelector('option[value="' + startSort + '"]')) {
    chartSort = startSort;
    $('fom-chart-sort').value = startSort;
  }
  if (startParams.get('view') === 'table') setChartView('table');
  loadInfo();
  loadSettings();
  loadHsUsers();

})();
