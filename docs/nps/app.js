/* NPS Surveys (2026-12-17, on request). AskNicely survey lists (HubSpot
   lists 792 eComm and 802 branches) and AskNicely survey sends: totals,
   one chart per week (added to the lists against surveys sent) and the
   contacts surveyed, all over the range picked (Last 30 days, per day;
   Last 3 months = 12 weeks; or All time; until 2026-12-18 the totals were the last 30 days).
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
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var SEGMENTS = [
    { key: "all", label: "All" },
    { key: "branches", label: "Branches" },
    { key: "eComm", label: "eComm" },
  ];
  // Range toggle (2026-12-18, Chris: "you should have a toggle for either
  // last 3 months or all time"): weeks= for the report; "all" starts at the
  // week of the first list add or send. Kept in the URL as ?range=all
  // (Last 3 months, the default, is not written).
  // Last 30 days (2026-12-21, Chris: "add another option for last 30 days
  // which shows per-day"): days=30, the chart has one column per day
  // (summary.unit "day"); ?range=30d.
  // Default since 2026-12-21 (Chris: "let's have last 30 days be the
  // default"): no param = 30d; ?range=3m for Last 3 months.
  // Phones (under 640px, checked once at load; Chris, 2026-12-21: "on mobile
  // it should be last 14 instead of last 30"): the same first button, and the
  // same ?range=30d / default, but Last 14 days (days=14).
  var PHONE = !!(window.matchMedia && window.matchMedia("(max-width: 640px)").matches);
  var RANGES = [
    PHONE ? { key: "30d", label: "Last 14 days", query: "days=14" }
          : { key: "30d", label: "Last 30 days", query: "days=30" },
    { key: "3m", label: "Last 3 months", query: "weeks=12" },
    { key: "all", label: "All time", query: "weeks=all" },
  ];
  // Table columns; sort: the key a header click sorts on.
  var COLUMNS = [
    { key: "name", label: "Name", sort: "name", lead: true },
    { key: "email", label: "Email or phone" },
    { key: "segment", label: "Segment" },
    { key: "order_id", label: "Order", sort: "order_id" },
    { key: "writer", label: "Writer", sort: "writer" },
    { key: "sent_at", label: "Last sent", sort: "sent_at" },
    { key: "sends", label: "Sends", sort: "sends" },
    { key: "opened_at", label: "Opened", sort: "opened_at" },
    { key: "answer", label: "Answered", sort: "responded_at" },
    // Last column (Chris, 2026-12-18: "move the HubSpot match column to the very end").
    { key: "matched_by", label: "HubSpot match", sort: "matched_by" },
  ];
  // Lucide icons (as in app.js / rail.js), 20px, 1.75 stroke.
  var ICONS = {
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    arrowUpDown: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  };
  var root = document.getElementById("app");
  var st = { segment: "all", sort: "sent_at", dir: "desc", data: null, q: "", range: urlRange(), seq: 0 };
  function urlRange() {
    var r = new URLSearchParams(window.location.search).get("range");
    return r === "all" || r === "3m" ? r : "30d";
  }
  function rangeQuery() { return RANGES.filter(function (x) { return x.key === st.range; })[0].query; }
  // The chart's columns are days (Last 30 days) or weeks starting Monday.
  function byDay() { return ((st.data || {}).summary || {}).unit === "day"; }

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
      "</div>" +
      '<div class="fcu-toggle" role="group" aria-label="Range">' +
      RANGES.map(function (x) { return '<button type="button" data-range="' + x.key + '">' + esc(x.label) + "</button>"; }).join("") +
      "</div></div>" +
      '<p class="frp-desc">Contacts added to the AskNicely survey lists in HubSpot ("Ask Nicely Survey - eComm NPS" and "Ask Nicely Survey - branches NPS") and the surveys AskNicely sent, email and SMS. The filters apply to the totals, the chart and the table.</p>' +
      '<div data-cell="body"><div class="fnps-loading"><span class="fop-spinner" aria-hidden="true"></span> Loading the report…</div></div>' +
      // Contact search (2026-12-18, Chris: "there should also be a search box
      // for the contact"), the Prospecting / Harvest filter box. Outside the
      // redrawn parts, so typing keeps focus; it filters the table only.
      '<div class="fcu-toolbar fnps-search" data-cell="search" hidden>' +
      '<label class="fcu-search">' + icon("search") +
      '<input type="search" id="fnps-q" placeholder="Filter contacts by name, email, phone or order" aria-label="Filter contacts" autocomplete="off">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear filter" hidden>' + icon("x") + "</button></label></div>" +
      '<div data-cell="list"></div>' +
      "</div>";
  }

  function totalsHtml(s) {
    function tile(l, v) {
      return '<div class="frp-tile"><span class="frp-tile__l">' + esc(l) + '</span><span class="frp-tile__v">' + esc(v) + "</span></div>";
    }
    return '<div class="frp-totals">' +
      // Over the range shown (the last 30 days until the range toggle).
      tile("Added to the lists", fmt(pick(s, "added"))) +
      tile("Surveys sent", fmt(pick(s, "sent"))) +
      tile("Answered", fmt(pick(s, "answered"))) +
      tile("Last survey sent", s.last_sent ? timeLabel(s.last_sent) : "--") +
      "</div>";
  }

  // Per week, two bars: contacts added to the lists (navy) and surveys sent
  // (gold), for the filter's list or both.
  function chartHtml(weeks) {
    // Top: the highest bar shown rounded up to the next 50 (Chris,
    // 2026-12-21: "rounded to the nearest 50 above the highest amount
    // displayed"; it was 1, 2 or 5 x 10^k, so 331 drew against 500).
    var maxV = weeks.reduce(function (m, w) { return Math.max(m, weekVal(w, "entered"), weekVal(w, "sent")); }, 0);
    var top = Math.max(50, Math.ceil(maxV / 50) * 50);
    var pct = function (v) { return (v / top * 100).toFixed(2) + "%"; };
    var grid = [0, 0.5, 1].map(function (f) {
      return '<span class="fnps-grid" style="bottom:' + f * 100 + '%"></span>' +
        '<span class="fnps-ytick" style="bottom:' + f * 100 + '%">' + fmt(top * f) + "</span>";
    }).join("");
    // All time (31 weeks and growing) is too many for a value on every bar
    // and a label under every week (they ran together, 2026-12-18 preview):
    // past 16 weeks the values go (the popup has them) and every 4th week
    // is labelled, counted back from this week.
    var daily = byDay();
    var dense = weeks.length > 16;
    // Phones (2026-12-20, on request: "more readable on mobile"): a label
    // every so many weeks that leaves about 44px for each one, counted back
    // from this week (every other week at 12 weeks ran together at 320px).
    // The plot is the screen less #app's 12px sides, the card's 13px sides
    // and the 30px y axis.
    // Per day (Chris, 2026-12-21: "show the dates underneath as slanted so
    // you have enough space to show every other day"): labels at 45 degrees
    // (.fnps-chart--daily), every other day counted back from today; on
    // phones as often as about 20px a label allows (every 3rd day at 320px).
    var step = daily ? 2 : dense ? 4 : 1;
    if (window.matchMedia && window.matchMedia("(max-width: 640px)").matches) {
      var colW = Math.max(1, (window.innerWidth - 24 - 26 - 30) / Math.max(1, weeks.length));
      step = Math.max(step, 2, Math.ceil((daily ? 20 : 44) / colW));
    }
    var cols = weeks.map(function (w, i) {
      var a = weekVal(w, "entered"), sn = weekVal(w, "sent");
      var skip = (weeks.length - 1 - i) % step !== 0;
      return '<div class="fnps-col" data-i="' + i + '">' +
        '<span class="fnps-bar fnps-bar--added" style="height:' + pct(a) + '"><b>' + fmt(a) + "</b></span>" +
        '<span class="fnps-bar fnps-bar--sent" style="height:' + pct(sn) + '"><b>' + fmt(sn) + "</b></span>" +
        '<span class="fnps-x' + (i % 2 ? " is-odd" : "") + (skip ? " is-skip" : "") + '">' + esc(dayLabel(w.week)) + "</span>" +
        "</div>";
    }).join("");
    var label = "Per " + (daily ? "day" : "week") + ", contacts added to the survey lists and surveys sent" + (st.segment === "all" ? "" : ", " + segLabel()) + ". " +
      weeks.map(function (w) { return (daily ? "" : "Week of ") + dayLabel(w.week) + ": " + weekVal(w, "entered") + " added, " + weekVal(w, "sent") + " sent."; }).join(" ");
    return '<section class="fex-card">' +
      "<h2>Added to the lists vs. surveys sent, per " + (daily ? "day" : "week") + (st.segment === "all" ? "" : ", " + esc(segLabel())) + "</h2>" +
      '<p class="fex-desc">' + (daily ? "Days in US/Eastern time." : "Weeks start Monday.") + ' Added counts a contact who joined both lists once; sent counts every survey, SMS included.</p>' +
      '<div class="fnps-chart' + (dense ? " fnps-chart--dense" : "") + (daily ? " fnps-chart--daily" : "") + '" role="img" aria-label="' + esc(label) + '">' +
        '<div class="fnps-plot">' + grid + '<div class="fnps-cols">' + cols + "</div></div>" +
        '<div class="fex-tip" role="tooltip" hidden></div>' +
      "</div>" +
      '<div class="fex-legend"><span><i class="fex-key fex-navy"></i>Added to the lists</span><span><i class="fex-key fex-gold"></i>Surveys sent</span></div>' +
      "</section>";
  }

  // Notes shown in the popup of every day or week that overlaps from..to
  // (2026-12-22, Chris: say the Dec 8 and 9 jump is the Outlook integration).
  var CHART_NOTES = [
    { from: "2026-12-08", to: "2026-12-09", text: "Most of these were added because the new Outlook integration created a lot of new contacts in HubSpot." }
  ];

  // Week hover popup (2026-12-18, Chris: "the same way that the exec
  // dashboard does"): Exec Dash's .fex-tip markup and styles (from
  // ../order-placement/styles.css) and its show / hide / placement
  // (exTipHtml / exBindTips in order placement's app.js, which this page
  // does not load). Rows: added and sent, each with its eComm / branches
  // split under All, and a note on weeks before the first stored send.
  function tipHtml(w) {
    var all = st.segment === "all";
    function row(cls, label, v, sub) {
      return '<div class="fex-tip__row' + (sub ? " fnps-tip__sub" : "") + '"><i' + (cls ? ' class="fex-key ' + cls + '"' : "") + "></i><span>" +
        esc(label) + "</span><b>" + esc(fmt(v)) + "</b><em></em></div>";
    }
    function block(cls, label, k) {
      return row(cls, label, weekVal(w, k)) +
        (all ? row("", "eComm", w[k + "_ecomm"], true) + row("", "Branches", w[k + "_branches"], true) : "");
    }
    var daily = byDay();
    var h = '<div class="fex-tip__head">' + (daily ? "" : "Week of ") + esc(dayLabel(w.week, true)) + "</div><div class=\"fex-tip__body\">" +
      (all ? "" : '<div class="fex-tip__sub">' + esc(segLabel()) + "</div>") +
      block("fex-navy", "Added to the lists", "entered") +
      block("fex-gold", "Surveys sent", "sent");
    // Weeks before the first stored send (summary.first_sent; the sync
    // holds AskNicely's whole history, from 2026-07-01) say so, not just 0.
    var first = String(((st.data || {}).summary || {}).first_sent || "").slice(0, 10);
    var end = new Date(w.week + "T00:00:00Z"); end.setUTCDate(end.getUTCDate() + (daily ? 1 : 7));
    var from = new Date(w.week + "T00:00:00Z");
    CHART_NOTES.forEach(function (n) {
      if (from <= new Date(n.to + "T00:00:00Z") && end > new Date(n.from + "T00:00:00Z")) h += '<div class="fex-tip__note">' + esc(n.text) + "</div>";
    });
    if (first && end <= new Date(first + "T00:00:00Z")) h += '<div class="fex-tip__note">No surveys stored before ' + esc(dayLabel(first, true)) + ".</div>";
    else if (first && w.week < first) h += '<div class="fex-tip__note">First stored survey ' + esc(dayLabel(first, true)) + ".</div>";
    return h + "</div>";
  }
  function hideTip(chart) {
    var tip = chart.querySelector(".fex-tip");
    if (tip) tip.hidden = true;
    chart.querySelectorAll(".fnps-col--on").forEach(function (c) { c.classList.remove("fnps-col--on"); });
  }
  function showTip(col) {
    var chart = col.closest(".fnps-chart");
    var w = st.data && (st.data.weeks || [])[Number(col.getAttribute("data-i"))];
    if (!chart || !w) return;
    var tip = chart.querySelector(".fex-tip");
    if (!tip.hidden && tip.getAttribute("data-i") === col.getAttribute("data-i")) return;
    hideTip(chart);
    col.classList.add("fnps-col--on");
    tip.innerHTML = tipHtml(w);
    tip.setAttribute("data-i", col.getAttribute("data-i"));
    tip.hidden = false;
    // Beside the column, flipped to the left near the right edge.
    var box = chart.getBoundingClientRect(), c = col.getBoundingClientRect();
    var left = c.right - box.left + 6;
    if (left + tip.offsetWidth > box.width) left = c.left - box.left - tip.offsetWidth - 6;
    tip.style.left = Math.max(0, left) + "px";
    tip.style.top = "4px";
  }
  root.addEventListener("mouseover", function (e) {
    var col = e.target.closest && e.target.closest(".fnps-col");
    if (col) showTip(col);
  });
  root.addEventListener("mouseout", function (e) {
    var chart = e.target.closest && e.target.closest(".fnps-chart");
    if (chart && !(e.relatedTarget && chart.contains(e.relatedTarget) && e.relatedTarget.closest(".fnps-col"))) hideTip(chart);
  });

  // The search: every word must be in the contact's name, email (the
  // send's or the HubSpot contact's), or order number; a word with 3 or
  // more digits also matches the phone's digits, so (785) 555-0100,
  // 785-555 and 5550100 all find the same contact.
  function matchesQ(r) {
    var q = st.q.trim().toLowerCase();
    if (!q) return true;
    var c = r.contact || {};
    var hay = [r.name, r.email, r.order_id, phoneLabel(r.phone || ""), c.firstname, c.lastname]
      .concat(c.emails || []).join(" ").toLowerCase();
    var digits = [r.phone || ""].concat(c.phones || []).map(function (p) { return String(p).replace(/\D/g, ""); });
    return q.split(/\s+/).every(function (w) {
      if (hay.indexOf(w) !== -1) return true;
      var d = w.replace(/\D/g, "");
      return d.length >= 3 && digits.some(function (p) { return p.indexOf(d) !== -1; });
    });
  }

  function sortedRows() {
    var rows = (st.data.contacts || []).filter(function (r) { return inSegment(r) && matchesQ(r); });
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
    st.shown = rows;
    var body = rows.map(function (r, i) {
      var sms = r.delivery === "sms";
      // SMS sends: the phone AskNicely texted (the report drops the made-up
      // ...@sms.asknice.ly address).
      var reach = sms ? (r.phone ? phoneLabel(r.phone) + " (SMS)" : "SMS") : r.email;
      var name = r.name || r.email || (sms ? "SMS contact" : "--");
      var match = r.matched_by ? esc(MATCH[r.matched_by] || r.matched_by) : '<span class="fnps-unmatched">Unmatched</span>';
      // A row opens the contact sidebar (see openRow); "Open in HubSpot" is
      // in the sidebar, so the name is plain text.
      var nameCell = '<span class="fcu-name">' + esc(name) + "</span>";
      var answered = r.responded_at ? esc((r.answer == null ? "" : r.answer + ", ") + timeLabel(r.responded_at)) : '<span class="fcu-empty">--</span>';
      return '<tr data-row="' + i + '"' + (hasCustomer(r) ? ' class="fnps-open"' : ' title="' + esc(noCustomerText(r)) + '"') + ">" +
        '<td class="fcu-lead">' + nameCell + "</td>" +
        "<td>" + cell(reach) + "</td>" +
        "<td>" + cell(r.segment) + "</td>" +
        '<td class="fcu-id">' + cell(r.order_id) + "</td>" +
        "<td>" + cell(r.writer) + "</td>" +
        "<td>" + cell(timeLabel(r.sent_at)) + "</td>" +
        '<td class="fnps-num">' + cell(fmt(r.sends)) + "</td>" +
        "<td>" + cell(timeLabel(r.opened_at)) + "</td>" +
        '<td title="' + esc(r.responded_at ? "Score " + r.answer : "") + '">' + answered + "</td>" +
        "<td>" + match + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }).join("");
    // The report sends at most 2,000 contacts, newest send first.
    var more = total > all
      ? '<div class="fcu-foot">Showing the ' + fmt(all) + " contacts with the newest sends of " + fmt(total) + ".</div>" : "";
    return '<section class="fnps-list">' +
      // Chris, 2026-12-18: "drop the newest send first. And put ... the number
      // of contacts in brackets"; the count follows the filter.
      "<h2>Contacts surveyed (" + fmt(rows.length) + ")</h2>" +
      '<p class="fex-desc">One row per HubSpot contact, over the ' + (byDay() ? "days" : "weeks") + ' in the chart. Email surveys are matched to HubSpot by email, SMS surveys by phone. A survey that matches no contact is listed as Unmatched, one row per AskNicely contact.</p>' +
      '<div class="fcu-frame">' +
      (rows.length
        ? '<table class="fcu-grid"><thead>' + head + "</thead><tbody>" + body + "</tbody></table>" + more
        : '<div class="fcu-empty-state">' + (st.q.trim() ? "No contacts match the filter." : "No surveys were sent in these " + (byDay() ? "days." : "weeks.")) + "</div>") +
      "</div></section>";
  }

  function render() {
    root.querySelectorAll("[data-segment]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-segment") === st.segment ? "true" : "false");
    });
    root.querySelectorAll("[data-range]").forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-range") === st.range ? "true" : "false");
    });
    if (!st.data) return;
    var s = st.data.summary || {};
    root.querySelector('[data-cell="fresh"]').textContent = s.last_send_sync ? "Sends updated daily, last on " + timeLabel(s.last_send_sync) : "";
    // Keep the table's sideways scroll across a sort or filter.
    root.querySelector('[data-cell="body"]').innerHTML = totalsHtml(s) + chartHtml(st.data.weeks || []);
    root.querySelector('[data-cell="search"]').hidden = false;
    renderList();
  }
  // The table alone (the search redraws only this).
  function renderList() {
    var frame = root.querySelector(".fcu-frame");
    var x = frame ? frame.scrollLeft : 0;
    root.querySelector('[data-cell="list"]').innerHTML = tableHtml();
    frame = root.querySelector(".fcu-frame");
    if (frame) frame.scrollLeft = x;
  }

  function showError(msg) {
    root.querySelector('[data-cell="search"]').hidden = true;
    root.querySelector('[data-cell="list"]').innerHTML = "";
    root.querySelector('[data-cell="body"]').innerHTML = '<div class="fop-alert fop-alert--error">' + esc(msg) + "</div>";
  }

  function load() {
    var seq = ++st.seq;
    fetch(API + "?" + rangeQuery(), { headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (r) {
        if (seq !== st.seq) return;   // a newer range was picked meanwhile
        if (!r.ok || !r.body || !r.body.success) {
          showError((r.body && r.body.error) || "The report could not be loaded (" + r.status + ").");
          return;
        }
        st.data = r.body;
        render();
      })
      .catch(function () { if (seq === st.seq) showError("The report could not be loaded. Check your connection and reload."); });
  }

  function hasCustomer(r) {
    return !!(r.contact && r.contact.customers && r.contact.customers.length);
  }
  function noCustomerText(r) {
    return r.hs_contact_id ? "No customer is linked to this contact in HubSpot." : "This survey matches no HubSpot contact, so there is no customer to open.";
  }

  // ── Contact sidebar (2026-12-18, Chris: "clicking on the contact should
  // open that contacts customer ... in the side tab ... in the same way as it
  // works on the contact page"): order placement's own contact sidebar and
  // customer panel (FbContactSidebar.mount in ../order-placement/app.js,
  // loaded by index.html, as on Outlook Sync and Product Lookup). A row opens
  // the contact on its Customers tab; a customer there opens the customer
  // panel. The report sends each matched contact shaped like the Contacts
  // page's rows (r.contact). Mounted on first use outside #app, since
  // render() replaces #app's contents.
  var kit = null;
  function contactKit() {
    if (kit || !window.FbContactSidebar) return kit;
    var host = document.createElement("div");
    host.className = "fnps-panel-host";
    document.body.appendChild(host);
    kit = window.FbContactSidebar.mount(host, {});
    return kit;
  }
  var toastTimer = 0;
  function toast(msg) {
    var t = document.querySelector(".fnps-toast");
    if (!t) {
      t = document.createElement("div");
      t.className = "fnps-toast";
      t.setAttribute("role", "status");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4000);
  }
  function openRow(r) {
    // No customer: a note, and the row stays unlinked (Chris, 2026-12-18:
    // "If a contact has no customer, say so on click").
    // The sidebar of the contact before closes, so the note is not read as
    // being about it (2026-12-18 preview).
    if (!hasCustomer(r)) {
      if (kit && kit.closeContact) kit.closeContact();
      toast(noCustomerText(r));
      return;
    }
    var k = contactKit();
    if (!k) { toast("The contact sidebar could not load. Reload the page."); return; }
    k.openContact(r.contact, { tab: "customers" });
  }

  root.addEventListener("click", function (e) {
    var b;
    // A table row (not a header button): the contact sidebar.
    var tr = e.target.closest && e.target.closest("tr[data-row]");
    if (tr && st.shown && !e.target.closest("a, button")) {
      var r0 = st.shown[Number(tr.getAttribute("data-row"))];
      if (r0) openRow(r0);
      return;
    }
    // Tap a week (phones): its popup; tap elsewhere hides it.
    var col = e.target.closest && e.target.closest(".fnps-col");
    root.querySelectorAll(".fnps-chart").forEach(function (c) { if (!col || !c.contains(col)) hideTip(c); });
    if (col) showTip(col);
    if ((b = e.target.closest('[data-action="clear"]'))) {
      var qb = root.querySelector("#fnps-q");
      qb.value = "";
      setQ("");
      qb.focus();
      return;
    }
    if ((b = e.target.closest("[data-range]"))) {
      var rg = b.getAttribute("data-range");
      if (rg === st.range) return;
      st.range = rg;
      var u = new URL(window.location.href);
      if (rg !== "30d") u.searchParams.set("range", rg); else u.searchParams.delete("range");
      history.replaceState(null, "", u.toString());
      // The whole report reloads for the new weeks; the search box stays.
      st.data = null;
      render();
      root.querySelector('[data-cell="list"]').innerHTML = "";
      root.querySelector('[data-cell="search"]').hidden = true;
      root.querySelector('[data-cell="body"]').innerHTML = '<div class="fnps-loading"><span class="fop-spinner" aria-hidden="true"></span> Loading the report…</div>';
      load();
      return;
    }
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

  function setQ(v) {
    st.q = v;
    root.querySelector('[data-action="clear"]').hidden = !v;
    if (st.data) renderList();
  }
  root.addEventListener("input", function (e) {
    if (e.target && e.target.id === "fnps-q") setQ(e.target.value);
  });
  root.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && e.target && e.target.id === "fnps-q" && e.target.value) { e.target.value = ""; setQ(""); }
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
