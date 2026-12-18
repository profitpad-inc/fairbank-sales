/* NPS Surveys (2026-12-17, on request). AskNicely survey lists (HubSpot
   lists 792 eComm and 802 branches) and AskNicely survey sends: totals for
   the last 30 days, one chart per week (added to the lists against surveys
   sent), and the list of surveys sent in the last 30 days.
   2026-12-18 (on request), in steps: the HubSpot survey-sent property went
   stale, so the page first showed list additions only; it was restyled like
   the other report pages (shared sidebar, fcu header, toolbar and table)
   with an All / Branches / eComm filter, a sticky table header and sorting;
   then the AskNicely API turned out to list every send, and Chris chose to
   show sends here ("Like on the NPS page"), pulled daily into the warehouse
   (n8n-flows/asknicely-sends-sync.sdk.js). SMS sends are listed too, as
   AskNicely has them. Then (Chris: "map it to the HubSpot contacts via
   phone slash email") the table became one row per contact with its newest
   send: email sends matched to HubSpot by email, SMS sends by phone (digits
   only, last 10); sends that match no contact stay, marked Unmatched.
   Data: GET e-order-placement/nps-report (n8n-flows/nps-report.sdk.js),
   which auth.js signs with the session token. The page is reached by URL;
   its sidebar item shows only here (rail.js). */
(function () {
  "use strict";

  var API = "https://n8n.fairbankequipment.com/webhook/e-order-placement/nps-report";
  var HS_CONTACT = "https://app.hubspot.com/contacts/43793456/record/0-1/";
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var SEGMENTS = [
    { key: "all", label: "All" },
    { key: "branches", label: "Branches" },
    { key: "eComm", label: "eComm" },
  ];
  // Table columns; sort: the key a header click sorts on.
  var COLUMNS = [
    { key: "name", label: "Name", sort: "name", lead: true },
    { key: "email", label: "Email or phone" },
    { key: "matched_by", label: "HubSpot match", sort: "matched_by" },
    { key: "segment", label: "Segment" },
    { key: "order_id", label: "Order", sort: "order_id" },
    { key: "writer", label: "Writer", sort: "writer" },
    { key: "sent_at", label: "Last sent", sort: "sent_at" },
    { key: "sends", label: "Sends", sort: "sends" },
    { key: "opened_at", label: "Opened", sort: "opened_at" },
    { key: "answer", label: "Answered", sort: "responded_at" },
  ];
  // Lucide icons (as in app.js / rail.js), 20px, 1.75 stroke.
  var ICONS = {
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
    arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    arrowUpDown: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  };
  var root = document.getElementById("app");
  var st = { segment: "all", sort: "sent_at", dir: "desc", data: null };

  function icon(name, cls) {
    return '<svg class="fop-rail__icon' + (cls ? " " + cls : "") + '" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + "</svg>";
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(n) { return Number(n || 0).toLocaleString("en-US"); }
  // "YYYY-MM-DD" (a calendar day) -> "Dec 8"; with year -> "Dec 8, 2026".
  function dayLabel(ymd, withYear) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ""));
    if (!m) return "";
    return MONTHS[+m[2] - 1] + " " + +m[3] + (withYear ? ", " + m[1] : "");
  }
  // An ISO time -> "Dec 7, 2026" in the browser's time zone.
  function timeLabel(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return "";
    return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }
  // Round chart top: 1, 2, 5 x 10^k at or above max.
  function niceTop(max) {
    if (max <= 5) return 5;
    var p = Math.pow(10, Math.floor(Math.log10(max)));
    var steps = [1, 2, 5, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= max) return steps[i] * p;
    return 10 * p;
  }
  // Digits -> "(555) 123-4567" when it is 10 digits (or 11 with a leading 1).
  function phoneLabel(d) {
    var m = /^1?(\d{3})(\d{3})(\d{4})$/.exec(String(d || ""));
    return m ? "(" + m[1] + ") " + m[2] + "-" + m[3] : String(d || "");
  }
  var MATCH = { email: "Email", phone: "Phone" };
  function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }
  function inSegment(r) { return st.segment === "all" || r.segment === st.segment; }
  // A summary count for the filter: pick(s, "sent") -> sent_total,
  // sent_ecomm or sent_branches.
  function pick(o, k) { return Number(o[k + (st.segment === "all" ? "_total" : st.segment === "eComm" ? "_ecomm" : "_branches")] || 0); }
  function weekVal(w, k) { return Number(w[k + (st.segment === "all" ? "" : st.segment === "eComm" ? "_ecomm" : "_branches")] || 0); }
  function segLabel() {
    return SEGMENTS.filter(function (s) { return s.key === st.segment; })[0].label;
  }

  // The sidebar (rail.js), mounted early by index.html; this redraws its
  // user rows once signed in. "nps" shows the NPS Surveys item, only here.
  function initRail(user) {
    if (window.FbRail) window.FbRail.build({ user: user, current: "nps", base: "../order-placement/" });
  }

  function shell() {
    root.innerHTML =
      '<div class="fcu fnps">' +
      '<header class="fcu-head">' +
      '<div class="fcu-title">' + icon("smile") + "<h1>NPS Surveys</h1></div>" +
      '<span class="fcu-count" data-cell="fresh"></span>' +
      "</header>" +
      '<div class="fcu-toolbar">' +
      '<div class="fcu-toggle" role="group" aria-label="Survey list">' +
      SEGMENTS.map(function (s) { return '<button type="button" data-segment="' + s.key + '">' + esc(s.label) + "</button>"; }).join("") +
      "</div></div>" +
      '<p class="frp-desc">Contacts added to the AskNicely survey lists in HubSpot ("Ask Nicely Survey - eComm NPS" and "Ask Nicely Survey - branches NPS") and the surveys AskNicely sent, email and SMS. The filter applies to the totals, the chart and the table.</p>' +
      '<div data-cell="body"><div class="fnps-loading"><span class="fop-spinner" aria-hidden="true"></span> Loading the report…</div></div>' +
      "</div>";
  }

  function totalsHtml(s) {
    function tile(l, v) {
      return '<div class="frp-tile"><span class="frp-tile__l">' + esc(l) + '</span><span class="frp-tile__v">' + esc(v) + "</span></div>";
    }
    return '<div class="frp-totals">' +
      tile("Added to the lists, 30 days", fmt(pick(s, "added"))) +
      tile("Surveys sent, 30 days", fmt(pick(s, "sent"))) +
      tile("Answered", fmt(pick(s, "answered"))) +
      tile("Last survey sent", s.last_sent ? timeLabel(s.last_sent) : "--") +
      "</div>";
  }

  // Per week, two bars: contacts added to the lists (navy) and surveys sent
  // (gold), for the filter's list or both.
  function chartHtml(weeks) {
    var top = niceTop(weeks.reduce(function (m, w) { return Math.max(m, weekVal(w, "entered"), weekVal(w, "sent")); }, 0));
    var pct = function (v) { return (v / top * 100).toFixed(2) + "%"; };
    var grid = [0, 0.5, 1].map(function (f) {
      return '<span class="fnps-grid" style="bottom:' + f * 100 + '%"></span>' +
        '<span class="fnps-ytick" style="bottom:' + f * 100 + '%">' + fmt(top * f) + "</span>";
    }).join("");
    var cols = weeks.map(function (w, i) {
      var a = weekVal(w, "entered"), sn = weekVal(w, "sent");
      var tip = "Week of " + dayLabel(w.week, true) + ": " + fmt(a) + " added, " + fmt(sn) + " surveys sent" +
        (st.segment === "all" ? " (" + fmt(w.sent_ecomm) + " eComm, " + fmt(w.sent_branches) + " branches)" : "");
      return '<div class="fnps-col" title="' + esc(tip) + '">' +
        '<span class="fnps-bar fnps-bar--added" style="height:' + pct(a) + '"><b>' + fmt(a) + "</b></span>" +
        '<span class="fnps-bar fnps-bar--sent" style="height:' + pct(sn) + '"><b>' + fmt(sn) + "</b></span>" +
        '<span class="fnps-x' + (i % 2 ? " is-odd" : "") + '">' + esc(dayLabel(w.week)) + "</span>" +
        "</div>";
    }).join("");
    var label = "Per week, contacts added to the survey lists and surveys sent" + (st.segment === "all" ? "" : ", " + segLabel()) + ". " +
      weeks.map(function (w) { return "Week of " + dayLabel(w.week) + ": " + weekVal(w, "entered") + " added, " + weekVal(w, "sent") + " sent."; }).join(" ");
    return '<section class="fex-card">' +
      "<h2>Added to the lists vs. surveys sent, per week" + (st.segment === "all" ? "" : ", " + esc(segLabel())) + "</h2>" +
      '<p class="fex-desc">Weeks start Monday. Added counts a contact who joined both lists once; sent counts every survey, SMS included.</p>' +
      '<div class="fnps-chart" role="img" aria-label="' + esc(label) + '">' +
        '<div class="fnps-plot">' + grid + '<div class="fnps-cols">' + cols + "</div></div>" +
      "</div>" +
      '<div class="fex-legend"><span><i class="fex-key fex-navy"></i>Added to the lists</span><span><i class="fex-key fex-gold"></i>Surveys sent</span></div>' +
      "</section>";
  }

  function sortedRows() {
    var rows = (st.data.contacts || []).filter(inSegment);
    var k = st.sort, sign = st.dir === "asc" ? 1 : -1;
    function v(r) {
      if (k === "name") return String(r.name || r.email || "").toLowerCase();
      // Numbers sort as numbers (padded); unmatched sorts as a word.
      if (k === "sends") return ("000000" + Number(r.sends || 0)).slice(-6);
      if (k === "matched_by") return r.matched_by ? MATCH[r.matched_by] || r.matched_by : "unmatched";
      return String(r[k] == null ? "" : r[k]).toLowerCase();
    }
    return rows.slice().sort(function (a, b) {
      var x = v(a), y = v(b);
      // Blanks last either way.
      if (!x !== !y) return x ? -1 : 1;
      if (x !== y) return (x < y ? -1 : 1) * sign;
      return a.sent_at < b.sent_at ? 1 : a.sent_at > b.sent_at ? -1 : 0;
    });
  }

  function tableHtml() {
    var rows = sortedRows();
    var all = (st.data.contacts || []).length;
    var total = Number((st.data.summary || {}).contacts_total || 0);
    var head = "<tr>" + COLUMNS.map(function (c) {
      if (!c.sort) return "<th>" + esc(c.label) + "</th>";
      var on = st.sort === c.sort;
      var ic = on ? icon(st.dir === "asc" ? "arrowUp" : "arrowDown") : icon("arrowUpDown", "fcu-sort-idle");
      return '<th class="' + (c.lead ? "fcu-lead" : "") + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
        '<button type="button" class="fcu-sort" data-sort="' + c.sort + '">' + esc(c.label) + ic + "</button></th>";
    }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    var body = rows.map(function (r) {
      var sms = r.delivery === "sms";
      // SMS sends: the phone AskNicely texted (the report drops the made-up
      // ...@sms.asknice.ly address).
      var reach = sms ? (r.phone ? phoneLabel(r.phone) + " (SMS)" : "SMS") : r.email;
      var name = r.name || r.email || (sms ? "SMS contact" : "--");
      var match = r.matched_by ? esc(MATCH[r.matched_by] || r.matched_by) : '<span class="fnps-unmatched">Unmatched</span>';
      var nameCell = r.hs_contact_id
        ? '<a class="fcu-name" href="' + esc(HS_CONTACT + r.hs_contact_id) + '" target="_blank" rel="noopener">' + esc(name) + "</a>"
        : '<span class="fcu-name">' + esc(name) + "</span>";
      var answered = r.responded_at ? esc((r.answer == null ? "" : r.answer + ", ") + timeLabel(r.responded_at)) : '<span class="fcu-empty">--</span>';
      return "<tr>" +
        '<td class="fcu-lead">' + nameCell + "</td>" +
        "<td>" + cell(reach) + "</td>" +
        "<td>" + match + "</td>" +
        "<td>" + cell(r.segment) + "</td>" +
        '<td class="fcu-id">' + cell(r.order_id) + "</td>" +
        "<td>" + cell(r.writer) + "</td>" +
        "<td>" + cell(timeLabel(r.sent_at)) + "</td>" +
        '<td class="fnps-num">' + cell(fmt(r.sends)) + "</td>" +
        "<td>" + cell(timeLabel(r.opened_at)) + "</td>" +
        '<td title="' + esc(r.responded_at ? "Score " + r.answer : "") + '">' + answered + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }).join("");
    // The report sends at most 2,000 contacts, newest send first.
    var more = total > all
      ? '<div class="fcu-foot">Showing the ' + fmt(all) + " contacts with the newest sends of " + fmt(total) + ".</div>" : "";
    return '<section class="fnps-list">' +
      "<h2>Contacts surveyed, newest send first" + (st.segment === "all" ? "" : ", " + esc(segLabel())) + ' <span class="fcu-count">' + fmt(rows.length) + "</span></h2>" +
      '<p class="fex-desc">One row per HubSpot contact, over the weeks in the chart. Email surveys are matched to HubSpot by email, SMS surveys by phone. A survey that matches no contact is listed as Unmatched, one row per AskNicely contact.</p>' +
      '<div class="fcu-frame">' +
      (rows.length
        ? '<table class="fcu-grid"><thead>' + head + "</thead><tbody>" + body + "</tbody></table>" + more
        : '<div class="fcu-empty-state">No surveys were sent in these weeks.</div>') +
      "</div></section>";
  }

  function render() {
    root.querySelectorAll("[data-segment]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-segment") === st.segment ? "true" : "false");
    });
    if (!st.data) return;
    var s = st.data.summary || {};
    root.querySelector('[data-cell="fresh"]').textContent = s.last_send_sync ? "Sends updated daily, last on " + timeLabel(s.last_send_sync) : "";
    // Keep the table's sideways scroll across a sort or filter.
    var frame = root.querySelector(".fcu-frame");
    var x = frame ? frame.scrollLeft : 0;
    root.querySelector('[data-cell="body"]').innerHTML = totalsHtml(s) + chartHtml(st.data.weeks || []) + tableHtml();
    frame = root.querySelector(".fcu-frame");
    if (frame) frame.scrollLeft = x;
  }

  function showError(msg) {
    root.querySelector('[data-cell="body"]').innerHTML = '<div class="fop-alert fop-alert--error">' + esc(msg) + "</div>";
  }

  function load() {
    fetch(API, { headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (r) {
        if (!r.ok || !r.body || !r.body.success) {
          showError((r.body && r.body.error) || "The report could not be loaded (" + r.status + ").");
          return;
        }
        st.data = r.body;
        render();
      })
      .catch(function () { showError("The report could not be loaded. Check your connection and reload."); });
  }

  root.addEventListener("click", function (e) {
    var b;
    if ((b = e.target.closest("[data-segment]"))) {
      st.segment = b.getAttribute("data-segment");
      render();
    } else if ((b = e.target.closest("[data-sort]"))) {
      var s = b.getAttribute("data-sort");
      if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
      // Dates start newest first, text A to Z.
      else { st.sort = s; st.dir = /_at$|^sends$/.test(s) ? "desc" : "asc"; }
      render();
    }
  });

  // auth.js sets FB_USER once signed in (otherwise it shows its sign-in).
  function boot() {
    initRail(window.FB_USER || {});
    shell();
    render();
    load();
  }
  if (window.FB_USER) (window.FB_USER_READY || Promise.resolve()).then(boot);
})();
