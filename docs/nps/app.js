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
   2026-12-23 (on request): the NPS score card on top (score, change, Trend
   or Map, promoters / passives / detractors) and an NPS score column.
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
    // The contact's newest answer, 0 to 10 (2026-12-23, on request: "the
    // contacts surveyed list needs a column for their nps score").
    { key: "nps_score", label: "NPS score", sort: "nps_score" },
    // What the customer wrote (2026-12-23, on request).
    { key: "nps_comment", label: "Comment" },
    { key: "email", label: "Email or phone" },
    { key: "segment", label: "Segment" },
    { key: "order_id", label: "Order", sort: "order_id" },
    { key: "writer", label: "Writer", sort: "writer" },
    { key: "sent_at", label: "Last sent", sort: "sent_at" },
    { key: "sends", label: "Sends", sort: "sends" },
    { key: "opened_at", label: "Opened", sort: "opened_at" },
    { key: "answer", label: "Answered", sort: "nps_at" },
    // Last column (Chris, 2026-12-18: "move the HubSpot match column to the very end").
    { key: "matched_by", label: "HubSpot match", sort: "matched_by" },
  ];
  // Lucide icons (as in app.js / rail.js), 20px, 1.75 stroke.
  var ICONS = {
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    mapPin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    trend: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    arrowUpDown: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  };
  var root = document.getElementById("app");
  var st = { segment: urlSegment(), sort: urlSort().sort, dir: urlSort().dir, data: null, q: new URLSearchParams(window.location.search).get("q") || "", range: urlRange(), seq: 0,
    // The top card's tab: "trend" (default), "map" or "sends"; ?view=.
    view: urlView(),
    // The list's All / Answered toggle; ?answered=1.
    answered: new URLSearchParams(window.location.search).get("answered") === "1", trend: [] };
  function urlRange() {
    var r = new URLSearchParams(window.location.search).get("range");
    return r === "all" || r === "3m" ? r : "30d";
  }
  function urlView() {
    var v = new URLSearchParams(window.location.search).get("view");
    return v === "map" || v === "sends" ? v : "trend";
  }
  // Segment filter and sort (2026-12-23, on request): ?segment=branches|ecomm
  // and ?sort=<key>&dir=asc|desc. The defaults (All; Last sent, newest first)
  // are not written, and anything unknown falls back to them.
  function urlSegment() {
    var v = (new URLSearchParams(window.location.search).get("segment") || "").toLowerCase();
    return (SEGMENTS.filter(function (s) { return s.key.toLowerCase() === v; })[0] || SEGMENTS[0]).key;
  }
  // Dates and numbers start newest / highest first, text A to Z.
  function firstDir(key) { return /_at$|^sends$|^nps_score$/.test(key) ? "desc" : "asc"; }
  function urlSort() {
    var p = new URLSearchParams(window.location.search), k = p.get("sort"), d = p.get("dir");
    if (!COLUMNS.some(function (c) { return c.sort && c.sort === k; })) return { sort: "sent_at", dir: "desc" };
    return { sort: k, dir: d === "asc" || d === "desc" ? d : firstDir(k) };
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
      '<div class="fcu fcu--full fnps">' +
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
      // The search, the list's heading and the column headers freeze at the top
      // while the page scrolls (.fnps-freeze, 2026-12-23, on request: "i don't
      // want two scrollboxes here").
      '<div class="fnps-freeze">' +
      '<div class="fcu-toolbar fnps-search" data-cell="search" hidden>' +
      '<label class="fcu-search">' + icon("search") +
      '<input type="search" id="fnps-q" placeholder="Filter contacts by name, email, phone or order" aria-label="Filter contacts" autocomplete="off" value="' + esc(st.q) + '">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear filter"' + (st.q ? "" : " hidden") + ">" + icon("x") + "</button></label>" +
      // Phones: the column headers' sorting (the cards have none), as on the
      // Customers page.
      '<div class="fcu-sortwrap"><button type="button" class="fcu-sortbtn" data-action="sortmenu" aria-label="Sort" aria-haspopup="menu" aria-expanded="false">' + icon("arrowUpDown") + "</button>" +
      '<div class="fcu-menu" role="menu" data-cell="sortmenu" hidden></div></div>' +
      // All / Answered (2026-12-23, on request): the list only.
      '<div class="fcu-toggle fnps-answered" role="group" aria-label="Contacts shown">' +
      '<button type="button" data-answered="0" aria-pressed="' + !st.answered + '">All</button>' +
      '<button type="button" data-answered="1" aria-pressed="' + st.answered + '">Answered</button></div></div>' +
      '<div data-cell="listhead"></div></div>' +
      '<div data-cell="list"></div>' +
      "</div>";
  }

  // The Survey sends tab's left side, in place of the score (2026-12-23, on
  // request; they were tiles under the card).
  function sendsSideHtml(s) {
    return '<dl class="fnps-sends"><dt>Surveys sent</dt><dd class="is-big">' + fmt(pick(s, "sent")) + "</dd>" +
      "<dt>Last survey sent</dt><dd>" + esc(s.last_sent ? timeLabel(s.last_sent) : "--") + "</dd></dl>";
  }

  // ── NPS score card (2026-12-23, on request: "add actual nps scores ... need
  // the nps over time"; "i really like the map vs over time feature that
  // asknicely has") ─────────────────────────────────────────────────────────
  // NPS = % promoters (9, 10) less % detractors (0 to 6). Answers count on
  // the day they came in (US/Eastern), as in AskNicely. The report sends every
  // answer ever as { d, a, s }, so the score for the range shown, the one for
  // the same length of time before it and the trend are all worked out here.
  var DAY = 864e5;
  function dayMs(ymd) { return Date.parse(ymd + "T00:00:00Z"); }
  function addDays(ymd, n) { return new Date(dayMs(ymd) + n * DAY).toISOString().slice(0, 10); }
  function band(a) { return a >= 9 ? "pro" : a >= 7 ? "pas" : "det"; }
  var BAND = { pro: "Promoter", pas: "Passive", det: "Detractor" };
  // An NPS score's color: good from 50, middling from 0, bad below 0.
  function npsBand(n) { return n >= 50 ? "pro" : n >= 0 ? "pas" : "det"; }
  function tally(list) {
    var t = { n: list.length, pro: 0, pas: 0, det: 0, nps: null };
    list.forEach(function (r) { t[band(r.a)]++; });
    if (t.n) t.nps = (t.pro - t.det) / t.n * 100;
    return t;
  }
  function npsText(v) { return v == null ? "--" : (Math.round(v * 10) / 10).toFixed(1).replace(/^-0\.0$/, "0.0"); }
  // Answers from..to (days, both included), for the segment filter.
  function answersIn(from, to) {
    return (st.data.answers || []).filter(function (r) {
      return (st.segment === "all" || r.s === st.segment) && r.d >= from && r.d <= to;
    });
  }
  function today() { return st.data.summary.today; }
  function shownAnswers() { return answersIn(st.data.summary.first_week, today()); }

  // The trend's points. All time: one per calendar month, from the first
  // answer. The shorter ranges: one per column of the Survey sends chart (day or
  // week), each the score over the 30 days ending then; a day has only a few
  // answers, so its own score would jump between -100 and 100.
  function trendPoints() {
    var out = [];
    if (st.range === "all") {
      var first = ((st.data.answers || [])[0] || {}).d;
      if (!first) return out;
      for (var m = first.slice(0, 7); m <= today().slice(0, 7);) {
        var next = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 10);
        out.push({ label: MONTHS[+m.slice(5) - 1], head: MONTHS[+m.slice(5) - 1] + " " + m.slice(0, 4), t: tally(answersIn(m + "-01", addDays(next, -1))) });
        m = next.slice(0, 7);
      }
      return out;
    }
    return (st.data.weeks || []).map(function (w) {
      var end = byDay() ? w.week : addDays(w.week, 6);
      if (end > today()) end = today();
      return { label: dayLabel(end), head: "Avg. of " + dayLabel(addDays(end, -29)) + " to " + dayLabel(end, true), t: tally(answersIn(addDays(end, -29), end)) };
    });
  }

  // AskNicely's industry average, the dashed line on the trend. Typed in from
  // their dashboard on 2026-12-23 (Chris: "just hardcode the industry average
  // that's fine"); their API does not give it, so change it here.
  var INDUSTRY_NPS = 64.4;
  function trendHtml() {
    var pts = st.trend = trendPoints();
    var vals = pts.filter(function (p) { return p.t.n; }).map(function (p) { return p.t.nps; });
    if (!vals.length) return '<div class="fnps-none">No answers in this range.</div>';
    // 0 to 100, or down to -50 or -100 when a point is below 0.
    var low = Math.min.apply(null, vals), min = low >= 0 ? 0 : low >= -50 ? -50 : -100;
    var y = function (v) { return (v - min) / (100 - min) * 100; };
    var ticks = min === 0 ? [0, 50, 100] : min === -50 ? [-50, 0, 50, 100] : [-100, -50, 0, 50, 100];
    var grid = ticks.map(function (v) {
      return '<span class="fnps-grid" style="bottom:' + y(v) + '%"></span><span class="fnps-ytick" style="bottom:' + y(v) + '%">' + v + "</span>";
    }).join("");
    // The line breaks where there were no answers.
    var runs = [], run = null;
    pts.forEach(function (p, i) {
      if (!p.t.n) { run = null; return; }
      if (!run) runs.push(run = []);
      run.push([i + 0.5, 100 - y(p.t.nps)]);
    });
    var paths = runs.map(function (q) {
      var line = q.map(function (c) { return c[0] + " " + c[1].toFixed(2); }).join("L");
      return '<path class="fnps-area" d="M' + q[0][0] + " 100L" + line + "L" + q[q.length - 1][0] + ' 100Z"/><path class="fnps-line" d="M' + line + '"/>';
    }).join("");
    var daily = byDay() && st.range !== "all";
    var step = labelStep(pts.length, daily, false);
    var few = pts.length <= 16;
    var cols = pts.map(function (p, i) {
      var skip = (pts.length - 1 - i) % step !== 0;
      // A lone point has no line to show it, so its dot always shows.
      var lone = p.t.n && !(pts[i - 1] && pts[i - 1].t.n) && !(pts[i + 1] && pts[i + 1].t.n);
      return '<div class="fnps-col" data-i="' + i + '">' +
        (p.t.n ? '<i class="fnps-dot' + (few || lone ? " is-on" : "") + '" style="bottom:' + y(p.t.nps).toFixed(2) + '%"></i>' : "") +
        '<span class="fnps-x' + (skip ? " is-skip" : "") + '">' + esc(p.label) + "</span></div>";
    }).join("");
    var label = "NPS over time" + (st.segment === "all" ? "" : ", " + segLabel()) + ", industry average " + INDUSTRY_NPS + ". " + pts.map(function (p) {
      return p.head + ": " + (p.t.n ? npsText(p.t.nps) + " from " + p.t.n + (p.t.n === 1 ? " answer" : " answers") : "no answers") + ".";
    }).join(" ");
    return '<div class="fnps-chart fnps-trend' + (daily ? " fnps-chart--daily" : "") + '" role="img" aria-label="' + esc(label) + '">' +
      '<div class="fnps-plot">' + grid +
      '<span class="fnps-avg" style="bottom:' + y(INDUSTRY_NPS).toFixed(2) + '%"></span>' +
      '<svg class="fnps-svg" viewBox="0 0 ' + pts.length + ' 100" preserveAspectRatio="none" aria-hidden="true">' + paths + "</svg>" +
      '<div class="fnps-cols">' + cols + "</div></div>" +
      '<div class="fex-tip" role="tooltip" hidden></div></div>' +
      '<div class="fex-legend"><span><i class="fex-key fnps-key--nps"></i>NPS</span><span><i class="fnps-key--avg"></i>Industry average ' + INDUSTRY_NPS + "</span></div>" +
      '<p class="fex-desc fnps-note">' + (st.range === "all"
        ? "Each point is the NPS for that month, based on when customers answered."
        : "Each point shows the rolling 30-day average NPS up to that date.") + "</p>";
  }
  function trendTipHtml(p) {
    function row(b, label) {
      return '<div class="fex-tip__row"><i class="fex-key fnps-k--' + b + '"></i><span>' + label + "</span><b>" + fmt(p.t[b]) + "</b><em></em></div>";
    }
    return '<div class="fex-tip__head">' + esc(p.head) + '</div><div class="fex-tip__body">' +
      (st.segment === "all" ? "" : '<div class="fex-tip__sub">' + esc(segLabel()) + "</div>") +
      '<div class="fex-tip__row fex-tip__line"><i></i><span>NPS</span><b>' + npsText(p.t.nps) + "</b><em></em></div>" +
      row("pro", "Promoters (9 to 10)") + row("pas", "Passives (7 to 8)") + row("det", "Detractors (0 to 6)") +
      '<div class="fex-tip__row fex-tip__total"><i></i><span>Answers</span><b>' + fmt(p.t.n) + "</b><em></em></div></div>";
  }

  function scoreHtml(s) {
    var t = tally(shownAnswers()), sent = pick(s, "sent");
    // Against the same number of days just before; not for All time, nor when
    // surveys had not started by then.
    var delta = "";
    var len = Math.round((dayMs(today()) - dayMs(s.first_week)) / DAY) + 1;
    var from = addDays(s.first_week, -len);
    if (st.range !== "all" && t.n && s.first_sent && from >= s.first_sent.slice(0, 10)) {
      var was = tally(answersIn(from, addDays(s.first_week, -1)));
      if (was.n) {
        var d = Math.round((t.nps - was.nps) * 10) / 10;
        delta = '<span class="fnps-delta' + (d > 0 ? " is-up" : d < 0 ? " is-down" : "") + '" title="' +
          esc(npsText(was.nps) + " from " + was.n + " answers, " + dayLabel(from, true) + " to " + dayLabel(addDays(s.first_week, -1), true)) + '">' +
          (d ? icon(d > 0 ? "arrowUp" : "arrowDown") : "") + npsText(Math.abs(d)) + "<small>vs. the " + len + " days before</small></span>";
      }
    }
    function stat(l, v, cls) { return "<div><dt>" + l + "</dt><dd" + (cls ? ' class="' + cls + '"' : "") + ">" + v + "</dd></div>"; }
    function btn(k, ic, l) { return '<button type="button" data-view="' + k + '" aria-pressed="' + (st.view === k) + '">' + icon(ic) + l + "</button>"; }
    var sends = st.view === "sends";
    var range = '<p class="fex-desc">' + esc(dayLabel(st.range === "all" ? (s.first_sent || s.first_week) : s.first_week, true) + " to " + dayLabel(today(), true)) + "</p>";
    return '<section class="fex-card fnps-score">' +
      '<div class="fnps-score__top"><h2>' + (sends ? "Survey sends" : "NPS score") + (st.segment === "all" ? "" : ", " + esc(segLabel())) + "</h2>" +
      '<div class="fcu-toggle" role="group" aria-label="View">' + btn("trend", "trend", "Trend") + btn("map", "mapPin", "Map") + btn("sends", "send", "Survey sends") + "</div></div>" +
      '<div class="fnps-score__body"><div class="fnps-score__side">' +
      (sends ? sendsSideHtml(s) + range :
        '<div class="fnps-big"><b>' + npsText(t.nps) + "</b>" + delta + "</div>" + range +
        '<div class="fnps-gauge" aria-hidden="true"><div class="fnps-gauge__l"><span>-100</span><span>0</span><span>100</span></div>' +
        '<div class="fnps-gauge__b">' + (t.n ? '<i style="left:' + ((t.nps + 100) / 2).toFixed(1) + '%"></i>' : "") + "</div></div>") +
      '</div><div class="fnps-score__view" data-cell="view">' + (sends ? chartHtml(st.data.weeks || []) : st.view === "trend" ? trendHtml() : "") + "</div></div>" +
      '<dl class="fnps-stats' + (sends ? " fnps-stats--sends" : "") + '">' +
      // Surveys sent is the big number on the Survey sends tab, so there this
      // row has Added to the lists instead, last (2026-12-23, on request).
      (sends ? "" : stat("Surveys sent", fmt(sent))) + stat("Responses", fmt(t.n)) +
      stat("Response rate", sent ? (t.n / sent * 100).toFixed(1) + "%" : "--") +
      stat("Promoters", fmt(t.pro), "is-pro") + stat("Passives", fmt(t.pas)) + stat("Detractors", fmt(t.det), "is-det") +
      (sends ? stat("Added to the lists", fmt(pick(s, "added"))) : "") +
      "</dl></section>";
  }

  // ── The map: Google Maps with the key and map ID Sales Blitz uses
  // (FbMaps, ../order-placement/app.js), loaded only when Map is picked. One
  // map for the page's life, moved into the card on each redraw, since every
  // new one is billed. A dot is an answer in the range shown, at the
  // contact's customer; dots that would overlap join into one with their
  // count, colored by the NPS of the group. ──────────────────────────────
  var mp = null;   // { el, note, g, map, info, marks, zoom }
  function mapRows() { return shownAnswers().filter(function (r) { return r.lat != null && r.lng != null; }); }
  function mapNote(msg) { mp.note.textContent = msg; mp.note.hidden = !msg; }
  function showMap() {
    var cellEl = root.querySelector('[data-cell="view"]');
    if (!cellEl) return;
    if (!mp) {
      mp = { el: document.createElement("div"), note: document.createElement("p"), marks: [], g: null };
      mp.el.className = "fnps-map";
      mp.note.className = "fex-desc fnps-note";
      if (!window.FbMaps) mapNote("The map could not load. Reload the page.");
      else window.FbMaps.load().then(function (g) {
        mp.g = g;
        mp.map = new g.Map(mp.el, {
          center: { lat: 39.5, lng: -98.35 }, zoom: 4, maxZoom: 16, mapId: window.FbMaps.mapId,
          colorScheme: document.documentElement.getAttribute("data-theme") === "light" ? "LIGHT" : "DARK",
          mapTypeControl: false, streetViewControl: false, fullscreenControl: false, clickableIcons: false, gestureHandling: "cooperative",
        });
        mp.info = new g.InfoWindow();
        // Drawn once the map has settled on its first view, so the groups are
        // made for that zoom.
        g.event.addListenerOnce(mp.map, "idle", function () { mp.ready = true; drawMarks(); });
        mp.map.addListener("zoom_changed", function () { mp.info.close(); drawMarks(); });
        if (st.data && st.view === "map") fillMap();
      }).catch(function () { mapNote("Google Maps could not load. The Trend view still works."); });
    }
    cellEl.appendChild(mp.el);
    cellEl.appendChild(mp.note);
    if (mp.g) fillMap();
  }
  function fillMap() {
    var rows = mapRows(), off = shownAnswers().length - rows.length;
    mp.info.close();
    mapNote((rows.length ? "Each dot is a customer who answered, placed near their ZIP code. Click one for the scores." : "No answers with a location in this range.") +
      (off ? " Not on the map, no customer location: " + fmt(off) + "." : ""));
    if (rows.length) {
      var b = new mp.g.LatLngBounds();
      // Fitted to the lower 48 when anyone is there: one customer in Alaska
      // would otherwise shrink everyone else to a corner.
      var near = rows.filter(function (r) { return r.lat > 24 && r.lat < 50 && r.lng > -125 && r.lng < -66; });
      (near.length ? near : rows).forEach(function (r) { b.extend({ lat: r.lat, lng: r.lng }); });
      mp.map.fitBounds(b, 40);
      if (rows.length === 1) mp.g.event.addListenerOnce(mp.map, "idle", function () { if (mp.map.getZoom() > 9) mp.map.setZoom(9); });
    }
    drawMarks();
  }
  // Web Mercator, in pixels at the zoom.
  function px(r, z) {
    var k = 256 * Math.pow(2, z), sin = Math.sin(r.lat * Math.PI / 180);
    return { x: (r.lng + 180) / 360 * k, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * k };
  }
  function drawMarks() {
    mp.marks.forEach(function (m) { m.map = null; });
    mp.marks = [];
    if (!mp.ready || !st.data) return;
    var z = mp.map.getZoom() || 4, groups = [];
    mapRows().forEach(function (r) {
      var q = px(r, z);
      var hit = groups.filter(function (c) { return Math.hypot(c.x - q.x, c.y - q.y) < 50; })[0];
      if (hit) hit.rows.push(r); else groups.push({ x: q.x, y: q.y, rows: [r] });
    });
    groups.forEach(function (c) {
      var n = c.rows.length, t = tally(c.rows);
      var el = document.createElement("div");
      el.className = "fnps-pin fnps-k--" + (n === 1 ? band(c.rows[0].a) : npsBand(t.nps)) + (n === 1 ? " fnps-pin--one" : "");
      if (n > 1) { el.textContent = fmt(n); el.style.setProperty("--d", Math.min(52, 26 + Math.sqrt(n) * 3) + "px"); }
      var pos = { lat: 0, lng: 0 };
      c.rows.forEach(function (r) { pos.lat += r.lat / n; pos.lng += r.lng / n; });
      var m = new mp.g.marker.AdvancedMarkerElement({
        map: mp.map, position: pos, content: el, gmpClickable: true,
        title: n === 1 ? (c.rows[0].customer || c.rows[0].name || "Answer") + ": " + c.rows[0].a : n + " answers, NPS " + npsText(t.nps),
      });
      m.addEventListener("gmp-click", function () { openMark(c, m, t); });
      mp.marks.push(m);
    });
  }
  function openMark(c, m, t) {
    var spread = c.rows.some(function (r) { return Math.abs(r.lat - c.rows[0].lat) > 0.002 || Math.abs(r.lng - c.rows[0].lng) > 0.002; });
    if (spread && mp.map.getZoom() < 16) {
      var b = new mp.g.LatLngBounds();
      c.rows.forEach(function (r) { b.extend({ lat: r.lat, lng: r.lng }); });
      var z = mp.map.getZoom();
      mp.map.fitBounds(b, 60);
      // Always at least one step in, or the same group would come back.
      mp.g.event.addListenerOnce(mp.map, "idle", function () { if (mp.map.getZoom() <= z) mp.map.setZoom(z + 1); });
      return;
    }
    var rows = c.rows.slice().reverse();   // newest first
    mp.info.setContent('<div class="fnps-info">' +
      (rows.length > 1 ? "<h3>" + rows.length + " answers, NPS " + npsText(t.nps) + "</h3>" : "") +
      rows.slice(0, 12).map(function (r) {
        return '<div class="fnps-info__row">' + scoreChip(r.a) + "<div><b>" + esc(r.name || r.customer || "No name") + "</b>" +
          (r.name && r.customer ? "<span>" + esc(r.customer) + "</span>" : "") +
          "<span>" + esc([[r.city, r.state].filter(Boolean).join(", "), dayLabel(r.d, true)].filter(Boolean).join(" · ")) + "</span>" +
          (r.c ? '<span class="fnps-info__said">' + esc(r.c) + "</span>" : "") + "</div></div>";
      }).join("") + (rows.length > 12 ? "<p>and " + (rows.length - 12) + " more</p>" : "") + "</div>");
    mp.info.open({ map: mp.map, anchor: m });
  }
  function scoreChip(a) {
    return '<span class="fnps-chip fnps-k--' + band(a) + '" title="' + BAND[band(a)] + '">' + Number(a) + "</span>";
  }

  // A date label every this many columns, counted back from the newest (see
  // the notes in chartHtml).
  function labelStep(n, daily, dense) {
    var step = daily ? 2 : dense ? 4 : 1;
    if (window.matchMedia && window.matchMedia("(max-width: 640px)").matches) {
      var colW = Math.max(1, (window.innerWidth - 24 - 26 - 30) / Math.max(1, n));
      step = Math.max(step, daily || dense || n > 8 ? 2 : 1, Math.ceil((daily ? 20 : 44) / colW));
    }
    return step;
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
    var step = labelStep(weeks.length, daily, dense);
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
    return '<div class="fnps-chart' + (dense ? " fnps-chart--dense" : "") + (daily ? " fnps-chart--daily" : "") + '" role="img" aria-label="' + esc(label) + '">' +
        '<div class="fnps-plot">' + grid + '<div class="fnps-cols">' + cols + "</div></div>" +
        '<div class="fex-tip" role="tooltip" hidden></div>' +
      "</div>" +
      '<div class="fex-legend"><span><i class="fex-key fex-navy"></i>Added to the lists</span><span><i class="fex-key fex-gold"></i>Surveys sent</span></div>' +
      '<p class="fex-desc fnps-note">' + (daily ? "Per day, US/Eastern time." : "Per week, starting Monday.") + " Added counts a contact who joined both lists once; sent counts every survey, SMS included.</p>";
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
    var trend = !!chart && chart.classList.contains("fnps-trend");
    var w = st.data && (trend ? st.trend : st.data.weeks || [])[Number(col.getAttribute("data-i"))];
    if (!chart || !w) return;
    var tip = chart.querySelector(".fex-tip");
    if (!tip.hidden && tip.getAttribute("data-i") === col.getAttribute("data-i")) return;
    hideTip(chart);
    col.classList.add("fnps-col--on");
    tip.innerHTML = trend ? trendTipHtml(w) : tipHtml(w);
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
    var hay = [r.name, r.email, r.order_id, r.nps_comment, phoneLabel(r.phone || ""), c.firstname, c.lastname]
      .concat(c.emails || []).join(" ").toLowerCase();
    var digits = [r.phone || ""].concat(c.phones || []).map(function (p) { return String(p).replace(/\D/g, ""); });
    return q.split(/\s+/).every(function (w) {
      if (hay.indexOf(w) !== -1) return true;
      var d = w.replace(/\D/g, "");
      return d.length >= 3 && digits.some(function (p) { return p.indexOf(d) !== -1; });
    });
  }

  // The contact's score: its newest answer (nps_score; answer is the newest
  // send's, all the report sent before 2026-12-23).
  function scoreOf(r) { return r.nps_score != null ? r.nps_score : r.answer; }

  function sortedRows() {
    var rows = (st.data.contacts || []).filter(function (r) { return inSegment(r) && (!st.answered || scoreOf(r) != null) && matchesQ(r); });
    var k = st.sort, sign = st.dir === "asc" ? 1 : -1;
    function v(r) {
      if (k === "name") return String(r.name || r.email || "").toLowerCase();
      if (k === "nps_score") return scoreOf(r) == null ? "" : ("00" + scoreOf(r)).slice(-2);
      if (k === "nps_at") return String(r.nps_at || r.responded_at || "");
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

  // Phones (as in order placement's app.js): cards instead of the table
  // (2026-12-23, Chris: "any table should always do that on mobile ... have
  // it show NPS, email/phone, segment, last sent").
  var PHONE_MQ = window.matchMedia ? window.matchMedia("(max-width: 767px)") : null;
  function isPhone() { return !!(PHONE_MQ && PHONE_MQ.matches); }
  var wasPhone = isPhone();
  window.addEventListener("resize", function () {
    if (isPhone() === wasPhone) return;
    wasPhone = isPhone();
    sortMenu(false);
    if (st.data) renderList();
  });
  // The email or phone the survey went to (the report drops the made-up
  // ...@sms.asknice.ly address of SMS sends).
  function reachOf(r) {
    return r.delivery === "sms" ? (r.phone ? phoneLabel(r.phone) + " (SMS)" : "SMS") : r.email;
  }
  function nameOf(r) { return r.name || r.email || (r.delivery === "sms" ? "SMS contact" : "--"); }
  // The table's comment (2026-12-23, on request): the first line only, "…"
  // when there is more; the full text is in the hover title and the sidebar.
  function firstLine(t) {
    var lines = String(t || "").split("\n");
    return lines[0] + (lines.length > 1 ? "…" : "");
  }
  function cardsHtml(rows) {
    function field(l, v) {
      return '<span class="fcu-card__field"><span class="fcu-card__lbl">' + l + '</span><span class="fcu-card__val">' + v + "</span></span>";
    }
    return '<ul class="fcu-cards">' + rows.map(function (r, i) {
      var score = scoreOf(r);
      return '<li><button type="button" class="fcu-card" data-row="' + i + '"><span class="fcu-card__title">' + esc(nameOf(r)) + "</span>" +
        field("NPS", score == null ? cell("") : scoreChip(score)) +
        (r.nps_comment ? '<span class="fcu-card__field fnps-said"><span class="fcu-card__lbl">Comment</span><span class="fcu-card__val">' + esc(r.nps_comment) + "</span></span>" : "") +
        field(r.delivery === "sms" ? "Phone" : "Email", cell(reachOf(r))) +
        field("Segment", cell(r.segment)) +
        field("Last sent", cell(timeLabel(r.sent_at))) + "</button></li>";
    }).join("") + "</ul>";
  }
  // The heading's "i": a click or tap keeps it open (hover shows it too).
  function listInfo(open) {
    var el = root.querySelector(".fnps-i");
    if (!el) return;
    el.classList.toggle("is-open", open);
    el.firstChild.setAttribute("aria-expanded", String(open));
  }
  function sortMenu(open) {
    var menu = root.querySelector('[data-cell="sortmenu"]');
    if (!menu || menu.hidden === !open) return;
    if (open) {
      menu.innerHTML = '<div class="fcu-menu__lbl">Sort by</div>' + COLUMNS.filter(function (c) { return c.sort; }).map(function (c) {
        var on = st.sort === c.sort;
        return '<button type="button" role="menuitemradio" aria-checked="' + on + '" data-sort="' + c.sort + '"' + (on ? ' class="fcu-menu__on"' : "") + '><span class="fcu-menu__t">' + esc(c.label) + "</span>" +
          (on ? '<span class="fcu-menu__dir">' + icon(st.dir === "asc" ? "arrowUp" : "arrowDown") + "</span>" : "") + "</button>";
      }).join("");
    }
    menu.hidden = !open;
    root.querySelector('[data-action="sortmenu"]').setAttribute("aria-expanded", String(open));
  }
  document.addEventListener("click", function (e) {
    if (!(e.target.closest && e.target.closest(".fcu-sortwrap"))) sortMenu(false);
    if (!(e.target.closest && e.target.closest(".fnps-i"))) listInfo(false);
  });

  // Draws the list: its heading and column headers into the frozen part, the
  // rows below. The headers are a table of their own, since a table that
  // scrolls sideways cannot freeze its header against the page; the rows'
  // table keeps a flat copy of them (.fnps-ghost) for the column widths, and
  // sizeHead() copies those over.
  function drawTable() {
    var rows = sortedRows();
    var phone = isPhone();
    var all = (st.data.contacts || []).length;
    var total = Number((st.data.summary || {}).contacts_total || 0);
    var ghost = "<tr>" + COLUMNS.map(function (c) {
      return "<th" + (c.lead ? ' class="fcu-lead"' : "") + '><div><span class="fcu-sort">' + esc(c.label) + (c.sort ? icon("arrowUpDown") : "") + "</span></div></th>";
    }).join("") + '<th class="fcu-fill"></th></tr>';
    var head = "<tr>" + COLUMNS.map(function (c) {
      if (!c.sort) return "<th>" + esc(c.label) + "</th>";
      var on = st.sort === c.sort;
      var ic = on ? icon(st.dir === "asc" ? "arrowUp" : "arrowDown") : icon("arrowUpDown", "fcu-sort-idle");
      return '<th class="' + (c.lead ? "fcu-lead" : "") + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
        '<button type="button" class="fcu-sort" data-sort="' + c.sort + '">' + esc(c.label) + ic + "</button></th>";
    }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    st.shown = rows;
    var body = phone ? "" : rows.map(function (r, i) {
      var reach = reachOf(r), name = nameOf(r);
      var match = r.matched_by ? esc(MATCH[r.matched_by] || r.matched_by) : '<span class="fnps-unmatched">Unmatched</span>';
      // A row opens the contact sidebar (see openRow); "Open in HubSpot" is
      // in the sidebar, so the name is plain text.
      var nameCell = '<span class="fcu-name">' + esc(name) + "</span>";
      var score = scoreOf(r);
      return '<tr data-row="' + i + '"' + (r.contact ? ' class="fnps-open"' : ' title="' + NO_CONTACT + '"') + ">" +
        '<td class="fcu-lead">' + nameCell + "</td>" +
        '<td class="fnps-num">' + (score == null ? cell("") : scoreChip(score)) + "</td>" +
        '<td class="fnps-comment"' + (r.nps_comment ? ' title="' + esc(r.nps_comment) + '"' : "") + "><div>" + cell(firstLine(r.nps_comment)) + "</div></td>" +
        "<td>" + cell(reach) + "</td>" +
        "<td>" + cell(r.segment) + "</td>" +
        '<td class="fcu-id">' + cell(r.order_id) + "</td>" +
        "<td>" + cell(r.writer) + "</td>" +
        "<td>" + cell(timeLabel(r.sent_at)) + "</td>" +
        '<td class="fnps-num">' + cell(fmt(r.sends)) + "</td>" +
        "<td>" + cell(timeLabel(r.opened_at)) + "</td>" +
        "<td>" + cell(timeLabel(r.nps_at || r.responded_at)) + "</td>" +
        "<td>" + match + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }).join("");
    // The report sends the 2,000 contacts with the newest sends, and every
    // contact with a score.
    var more = total > all
      ? '<div class="fcu-foot">Showing the ' + fmt(all) + " of " + fmt(total) + " contacts: the newest 2,000 surveyed, and everyone who answered.</div>" : "";
    // The "i" beside the heading (2026-12-23, on request; it was a paragraph
    // under it), in Sales Blitz's style.
    var note = '<span class="fnps-i"><button type="button" class="fbz-ign__btn" data-action="listinfo" aria-label="About this list" aria-expanded="false">' + icon("info") + '</button>' +
      '<span class="fbz-ign__pop" role="note">One row per HubSpot contact, over the ' + (byDay() ? "days" : "weeks") + ' in the chart. Email surveys are matched to HubSpot by email, SMS surveys by phone. A survey that matches no contact is listed as Unmatched, one row per AskNicely contact.</span></span>';
    root.querySelector('[data-cell="listhead"]').innerHTML = '<div class="fnps-list">' +
      // Chris, 2026-12-18: "drop the newest send first. And put ... the number
      // of contacts in brackets"; the count follows the filter.
      '<div class="fnps-lead"><h2>Contacts surveyed (' + fmt(rows.length) + ")</h2>" + note + "</div>" + (rows.length && !phone ? '<div class="fnps-headrow"><table class="fcu-grid"><thead>' + head + "</thead></table></div>" : "") + "</div>";
    root.querySelector('[data-cell="list"]').innerHTML = '<div class="fnps-list">' +
      '<div class="fcu-frame' + (rows.length && !phone ? "" : " is-whole") + '">' +
      (rows.length && phone ? cardsHtml(rows) + more
        : rows.length
        ? '<table class="fcu-grid"><thead class="fnps-ghost" aria-hidden="true">' + ghost + "</thead><tbody>" + body + "</tbody></table>" + more
        : '<div class="fcu-empty-state">' + (st.q.trim() ? "No contacts match the filter." : st.answered && (st.data.contacts || []).some(inSegment) ? "No one surveyed in these " + (byDay() ? "days" : "weeks") + " has answered." : "No surveys were sent in these " + (byDay() ? "days." : "weeks.")) + "</div>") +
      "</div>" + (rows.length && !phone ? '<div class="fnps-xbar" aria-hidden="true"><div></div></div>' : "") + "</div>";
    sizeHead();
    if (sizer) {
      sizer.disconnect();
      var grid = root.querySelector('[data-cell="list"] .fcu-grid');
      if (grid) { sizer.observe(grid); sizer.observe(grid.parentNode); }
    }
  }
  var sizer = window.ResizeObserver ? new ResizeObserver(function () { sizeHead(); }) : null;
  function listParts() {
    return { frame: root.querySelector(".fnps-list .fcu-frame"), head: root.querySelector(".fnps-headrow"), bar: root.querySelector(".fnps-xbar") };
  }
  // Where the browser can (Chrome, Edge, Safari 26), the frozen headers follow
  // the rows' sideways scroll in CSS (scroll-timeline, styles.css), in the
  // same frame; copying scrollLeft over in a scroll event ran a frame or two
  // behind (2026-12-23, on request). Others still get the copy.
  // Read from the page's own styles, not from what the browser supports: with
  // an older styles.css still cached, the headers would not move at all.
  var CSS_SYNC = false;
  function sizeHead() {
    var p = listParts();
    paintStuck();
    if (!p.head || !p.frame) return;
    CSS_SYNC = getComputedStyle(p.head.firstChild).animationName === "fnps-head";
    var from = p.frame.querySelectorAll(".fnps-ghost th"), to = p.head.querySelectorAll("th");
    var table = p.frame.querySelector(".fcu-grid");
    var w = Array.prototype.map.call(from, function (th) { return th.getBoundingClientRect().width; });
    w.forEach(function (n, i) { to[i].style.width = to[i].style.minWidth = to[i].style.maxWidth = n + "px"; });
    p.head.firstChild.style.width = table.getBoundingClientRect().width + "px";
    // The scrollbar goes exactly as far as the rows do.
    var max = Math.max(0, p.frame.scrollWidth - p.frame.clientWidth);
    p.bar.hidden = !max;
    p.bar.firstChild.style.width = p.bar.clientWidth + max + "px";
    p.head.style.setProperty("--fnps-max", max + "px");
    p.bar.scrollLeft = p.frame.scrollLeft;
    if (!CSS_SYNC) p.head.scrollLeft = p.frame.scrollLeft;
  }
  // The rows, the frozen headers and the sideways scrollbar at the bottom of
  // the window move together (scroll events do not bubble: capture).
  root.addEventListener("scroll", function (e) {
    var p = listParts(), t = e.target;
    if (!p.head || (t !== p.frame && t !== p.head && t !== p.bar)) return;
    if (CSS_SYNC && t === p.head) {
      // Tabbing to a header off to the side scrolls the header row itself:
      // hand that to the rows, which carry the headers along.
      if (t.scrollLeft) { p.frame.scrollLeft += t.scrollLeft; t.scrollLeft = 0; }
      return;
    }
    (CSS_SYNC ? [p.frame, p.bar] : [p.frame, p.head, p.bar]).forEach(function (el) { if (el !== t && el.scrollLeft !== t.scrollLeft) el.scrollLeft = t.scrollLeft; });
  }, true);
  // Solid only while stuck: in dark the page is a gradient, and the block
  // would show on it.
  function paintStuck() {
    var f = root.querySelector(".fnps-freeze");
    if (f) f.classList.toggle("is-stuck", f.getBoundingClientRect().top < 1);
  }
  window.addEventListener("scroll", paintStuck, { passive: true });
  window.addEventListener("resize", paintStuck);
  // A new sort or filter while scrolled into the list: back to its first row.
  function listToTop() {
    var y = root.querySelector('[data-cell="list"]').getBoundingClientRect().top + window.pageYOffset - root.querySelector(".fnps-freeze").offsetHeight;
    if (window.pageYOffset > y) window.scrollTo(window.pageXOffset, y);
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
    renderCard();
    root.querySelector('[data-cell="search"]').hidden = false;
    renderList();
  }
  // The top card alone: switching its tabs leaves the list as it is (redrawing
  // that too took about 0.4 s, 2026-12-23).
  function renderCard() {
    root.querySelector('[data-cell="body"]').innerHTML = scoreHtml(st.data.summary || {});
    if (st.view === "map") showMap();
  }
  // The table alone (the search redraws only this).
  function renderList() {
    var frame = listParts().frame;
    var x = frame ? frame.scrollLeft : 0;
    drawTable();
    frame = listParts().frame;
    if (frame) { frame.scrollLeft = x; sizeHead(); }
  }

  function clearList() {
    ["listhead", "list"].forEach(function (k) { root.querySelector('[data-cell="' + k + '"]').innerHTML = ""; });
  }

  function showError(msg) {
    root.querySelector('[data-cell="search"]').hidden = true;
    clearList();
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
        reopenContact();
      })
      .catch(function () { if (seq === st.seq) showError("The report could not be loaded. Check your connection and reload."); });
  }

  var NO_CONTACT = "This survey matches no HubSpot contact, so there is nothing to open.";

  // ── Contact sidebar (2026-12-18, Chris: "clicking on the contact should
  // open that contacts customer ... in the side tab ... in the same way as it
  // works on the contact page"): order placement's own contact sidebar and
  // customer panel (FbContactSidebar.mount in ../order-placement/app.js,
  // loaded by index.html, as on Outlook Sync and Product Lookup). A row opens
  // the contact on its Customers tab; a customer there opens the customer
  // panel. The report sends each matched contact shaped like the Contacts
  // page's rows (r.contact). Mounted on first use outside #app, since
  // render() replaces #app's contents.
  // The open contact stays in the URL (2026-12-23, on request): ?contact=
  // its HubSpot id, and &tab=emails on the Emails tab. A reload or a shared
  // link opens it again once the report is in (reopenContact()).
  function contactUrl(state) {
    var u = new URL(window.location.href);
    if (state) u.searchParams.set("contact", state.contact.id); else u.searchParams.delete("contact");
    if (state && state.tab === "emails") u.searchParams.set("tab", "emails"); else u.searchParams.delete("tab");
    history.replaceState(null, "", u.toString());
  }
  var reopen = new URLSearchParams(window.location.search);
  function reopenContact() {
    var id = reopen && reopen.get("contact"), tab = reopen && reopen.get("tab");
    reopen = null;   // on the first load only, not on a range change
    if (!id) return;
    var r = (st.data.contacts || []).filter(function (x) { return x.contact && String(x.contact.id) === id; })[0];
    // Not surveyed in the range shown: the link has nothing to open.
    if (r) openRow(r, tab === "emails" ? "emails" : "customers"); else contactUrl(null);
  }
  var kit = null;
  function contactKit() {
    if (kit || !window.FbContactSidebar) return kit;
    var host = document.createElement("div");
    host.className = "fnps-panel-host";
    document.body.appendChild(host);
    kit = window.FbContactSidebar.mount(host, { contactState: contactUrl });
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
  function openRow(r, tab) {
    // A contact with no customer opens too, its Customers tab empty
    // (2026-12-23, on request; it was a note until then). Only a survey that
    // matches no HubSpot contact still gets the note, and the sidebar of the
    // contact before closes, so the note is not read as being about it.
    if (!r.contact) {
      if (kit && kit.closeContact) kit.closeContact();
      toast(NO_CONTACT);
      return;
    }
    var k = contactKit();
    if (!k) { toast("The contact sidebar could not load. Reload the page."); return; }
    // The score and what they wrote, under the phones (2026-12-23, on request).
    var score = scoreOf(r), info = [];
    info.push({ label: "NPS", html: score == null ? cell("") : scoreChip(score) + ' <span class="fnps-when">' + esc(timeLabel(r.nps_at || r.responded_at)) + "</span>" });
    if (score == null) info.push({ label: "Last sent", html: esc(timeLabel(r.sent_at)) || "--" });   // not answered: when they were surveyed
    if (score != null) info.push({ label: "Comment", html: r.nps_comment ? '<div class="fnps-full">' + esc(r.nps_comment) + "</div>" : cell("") });
    k.openContact(r.contact, { tab: tab || "customers", info: info, focus: false });
  }

  root.addEventListener("click", function (e) {
    var b;
    // A table row or a phone card: the contact sidebar.
    var tr = e.target.closest && e.target.closest("[data-row]");
    if (tr && st.shown) {
      var r0 = st.shown[Number(tr.getAttribute("data-row"))];
      if (r0) openRow(r0);
      return;
    }
    // Tap a week (phones): its popup; tap elsewhere hides it.
    var col = e.target.closest && e.target.closest(".fnps-col");
    root.querySelectorAll(".fnps-chart").forEach(function (c) { if (!col || !c.contains(col)) hideTip(c); });
    if (col) showTip(col);
    if ((b = e.target.closest('[data-action="listinfo"]'))) {
      listInfo(b.getAttribute("aria-expanded") !== "true");
      return;
    }
    if ((b = e.target.closest('[data-action="sortmenu"]'))) {
      sortMenu(b.getAttribute("aria-expanded") !== "true");
      return;
    }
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
      clearList();
      root.querySelector('[data-cell="search"]').hidden = true;
      root.querySelector('[data-cell="body"]').innerHTML = '<div class="fnps-loading"><span class="fop-spinner" aria-hidden="true"></span> Loading the report…</div>';
      load();
      return;
    }
    if ((b = e.target.closest("[data-answered]"))) {
      st.answered = b.getAttribute("data-answered") === "1";
      root.querySelectorAll("[data-answered]").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
      var au = new URL(window.location.href);
      if (st.answered) au.searchParams.set("answered", "1"); else au.searchParams.delete("answered");
      history.replaceState(null, "", au.toString());
      if (st.data) { renderList(); listToTop(); }
      return;
    }
    if ((b = e.target.closest("[data-view]"))) {
      st.view = b.getAttribute("data-view");
      var vu = new URL(window.location.href);
      if (st.view !== "trend") vu.searchParams.set("view", st.view); else vu.searchParams.delete("view");
      history.replaceState(null, "", vu.toString());
      renderCard();
      root.querySelector('[data-view="' + st.view + '"]').focus();
      return;
    }
    if ((b = e.target.closest("[data-segment]"))) {
      st.segment = b.getAttribute("data-segment");
      var gu = new URL(window.location.href);
      if (st.segment !== "all") gu.searchParams.set("segment", st.segment.toLowerCase()); else gu.searchParams.delete("segment");
      history.replaceState(null, "", gu.toString());
      render();
    } else if ((b = e.target.closest("[data-sort]"))) {
      var s = b.getAttribute("data-sort");
      if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
      else { st.sort = s; st.dir = firstDir(s); }
      var su = new URL(window.location.href);
      if (st.sort === "sent_at" && st.dir === "desc") { su.searchParams.delete("sort"); su.searchParams.delete("dir"); }
      else { su.searchParams.set("sort", st.sort); su.searchParams.set("dir", st.dir); }
      history.replaceState(null, "", su.toString());
      renderList();
      listToTop();
      sortMenu(false);
      (root.querySelector('.fnps-headrow [data-sort="' + s + '"]') || root.querySelector('[data-action="sortmenu"]')).focus({ preventScroll: true });
    }
  });

  var qTimer = 0;
  function setQ(v) {
    st.q = v;
    // Kept in the URL as ?q= (2026-12-23, on request), like Customers. Once
    // the typing pauses: Safari refuses too many URL changes in a row.
    clearTimeout(qTimer);
    qTimer = setTimeout(function () {
      var qu = new URL(window.location.href);
      if (st.q.trim()) qu.searchParams.set("q", st.q.trim()); else qu.searchParams.delete("q");
      history.replaceState(null, "", qu.toString());
    }, 300);
    root.querySelector('[data-action="clear"]').hidden = !v;
    if (st.data) { renderList(); listToTop(); }
  }
  root.addEventListener("input", function (e) {
    if (e.target && e.target.id === "fnps-q") setQ(e.target.value);
  });
  root.addEventListener("keydown", function (e) {
    if (e.key === "Escape") listInfo(false);
    var menuOpen = root.querySelector('[data-action="sortmenu"][aria-expanded="true"]');
    if (e.key === "Escape" && menuOpen) { sortMenu(false); menuOpen.focus(); return; }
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
