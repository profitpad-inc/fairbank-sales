/* NPS Surveys (2026-12-17, on request). One chart: per week, new contacts in
   the two AskNicely survey segments (HubSpot lists 792 eComm and 802
   branches) next to surveys sent. Under it, recent contacts not surveyed, for
   spot checks. Data: GET e-order-placement/nps-report (n8n-flows/
   nps-report.sdk.js), which auth.js signs with the session token. The page is
   not linked anywhere (URL only). */
(function () {
  "use strict";

  var API = "https://n8n.fairbankequipment.com/webhook/e-order-placement/nps-report";
  var HS_CONTACT = "https://app.hubspot.com/contacts/43793456/record/0-1/";
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var box = document.getElementById("app");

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
  function daysAgo(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return null;
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  }
  function ago(n) { return n === 0 ? "today" : n === 1 ? "yesterday" : n + " days ago"; }
  // Round chart top: 1, 2, 5 x 10^k at or above max.
  function niceTop(max) {
    if (max <= 5) return 5;
    var p = Math.pow(10, Math.floor(Math.log10(max)));
    var steps = [1, 2, 5, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= max) return steps[i] * p;
    return 10 * p;
  }

  function summaryHtml(s) {
    var n = daysAgo(s.last_survey_sent);
    var stalled = n == null || n >= 3;
    var last = s.last_survey_sent
      ? "Last survey sent <strong>" + esc(timeLabel(s.last_survey_sent)) + "</strong> (" + esc(ago(n)) + ")."
      : "No survey sends on record.";
    return '<div class="fnps-status' + (stalled ? " is-stalled" : "") + '">' + last + "</div>" +
      '<p class="fnps-sum">Last 30 days: <strong>' + fmt(s.recent_total) + "</strong> new contacts in the survey segments. " +
      "<strong>" + fmt(s.recent_surveyed) + "</strong> surveyed, " +
      "<strong>" + fmt(s.recent_skipped) + "</strong> skipped (already surveyed in the 6 months before), " +
      "<strong>" + fmt(s.recent_missing) + "</strong> not surveyed.</p>";
  }

  function chartHtml(weeks) {
    var max = weeks.reduce(function (m, w) { return Math.max(m, w.entered, w.surveyed); }, 0);
    var top = niceTop(max);
    var pct = function (v) { return (v / top * 100).toFixed(2) + "%"; };
    var grid = [0, 0.5, 1].map(function (f) {
      return '<span class="fnps-grid" style="bottom:' + f * 100 + '%"></span>' +
        '<span class="fnps-ytick" style="bottom:' + f * 100 + '%">' + fmt(top * f) + "</span>";
    }).join("");
    var cols = weeks.map(function (w, i) {
      var tip = "Week of " + dayLabel(w.week, true) + ": " + fmt(w.entered) + " new (" +
        fmt(w.entered_ecomm) + " eComm, " + fmt(w.entered_branches) + " branches), " + fmt(w.surveyed) + " surveyed";
      return '<div class="fnps-col" title="' + esc(tip) + '">' +
        '<span class="fnps-bar fnps-bar--in" style="height:' + pct(w.entered) + '"><b>' + fmt(w.entered) + "</b></span>" +
        '<span class="fnps-bar fnps-bar--sent" style="height:' + pct(w.surveyed) + '"><b>' + fmt(w.surveyed) + "</b></span>" +
        '<span class="fnps-x' + (i % 2 ? " is-odd" : "") + '">' + esc(dayLabel(w.week)) + "</span>" +
        "</div>";
    }).join("");
    var label = "Per week: new contacts in the survey segments against surveys sent. " + weeks.map(function (w) {
      return "Week of " + dayLabel(w.week) + ": " + w.entered + " new, " + w.surveyed + " surveyed.";
    }).join(" ");
    return '<section class="fnps-card">' +
      '<h2>New contacts vs. surveys sent, per week</h2>' +
      '<ul class="fnps-legend"><li><span class="fnps-sw fnps-sw--in"></span>New contacts in the survey segments</li>' +
      '<li><span class="fnps-sw fnps-sw--sent"></span>Surveys sent</li></ul>' +
      '<div class="fnps-chart" role="img" aria-label="' + esc(label) + '">' +
        '<div class="fnps-plot">' + grid + '<div class="fnps-cols">' + cols + "</div></div>" +
      "</div>" +
      '<p class="fnps-note">Weeks start Monday. A contact who joins both segments counts once.</p>' +
      "</section>";
  }

  function listHtml(rows, total) {
    var body = rows.length ? rows.map(function (r) {
      var name = r.name || r.email || "Contact " + r.contact_id;
      return "<tr>" +
        '<td data-label="Name"><a href="' + esc(HS_CONTACT + r.contact_id) + '" target="_blank" rel="noopener">' + esc(name) + "</a></td>" +
        '<td data-label="Email">' + esc(r.email || "") + "</td>" +
        '<td data-label="Segment">' + esc(r.segments || "") + "</td>" +
        '<td data-label="Order">' + esc(r.order_id || "") + "</td>" +
        '<td data-label="Writer">' + esc(r.writer || "") + "</td>" +
        '<td data-label="Ship date">' + esc(dayLabel(r.ship_date, true)) + "</td>" +
        '<td data-label="Added">' + esc(timeLabel(r.added_at)) + "</td>" +
        "</tr>";
    }).join("") : '<tr class="fnps-none"><td colspan="7">Everyone who joined in the last 30 days was surveyed or skipped.</td></tr>';
    var more = total > rows.length ? '<p class="fnps-note">Showing the newest ' + fmt(rows.length) + " of " + fmt(total) + ".</p>" : "";
    return '<section class="fnps-card">' +
      "<h2>Not surveyed, last 30 days</h2>" +
      '<p class="fnps-note">Joined a survey segment and got no survey, and none in the 6 months before. Newest first.</p>' +
      '<div class="fnps-table"><table><thead><tr><th>Name</th><th>Email</th><th>Segment</th><th>Order</th><th>Writer</th><th>Ship date</th><th>Added</th></tr></thead>' +
      "<tbody>" + body + "</tbody></table></div>" + more +
      "</section>";
  }

  function render(d) {
    var s = d.summary || {};
    box.innerHTML = '<header class="fnps-head"><h1>NPS Surveys</h1>' +
      '<p class="fnps-sub">Are customers who order getting surveyed?</p></header>' +
      summaryHtml(s) +
      chartHtml(d.weeks || []) +
      listHtml(d.missing || [], Number(s.recent_missing || 0)) +
      '<p class="fnps-foot">From HubSpot: segments "Ask Nicely Survey - eComm NPS" and "Ask Nicely Survey - branches NPS", and each contact\'s most recent survey send. Updated hourly' +
      (s.last_sync ? ", last on " + esc(timeLabel(s.last_sync)) : "") + ".</p>";
  }

  function load() {
    box.innerHTML = '<div class="fnps-loading"><span class="fop-spinner" aria-hidden="true"></span> Loading the report…</div>';
    fetch(API, { headers: { Accept: "application/json" } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (r) {
        if (!r.ok || !r.body || !r.body.success) {
          var msg = (r.body && r.body.error) || "The report could not be loaded (" + r.status + ").";
          box.innerHTML = '<div class="fop-alert fop-alert--error">' + esc(msg) + "</div>";
          return;
        }
        render(r.body);
      })
      .catch(function () {
        box.innerHTML = '<div class="fop-alert fop-alert--error">The report could not be loaded. Check your connection and reload.</div>';
      });
  }

  // auth.js sets FB_USER once signed in (otherwise it shows its sign-in).
  if (window.FB_USER) (window.FB_USER_READY || Promise.resolve()).then(load);
})();
