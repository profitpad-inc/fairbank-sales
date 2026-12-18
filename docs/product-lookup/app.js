// ===========================================================================
// Fairbank Product Lookup, app.js
// ===========================================================================
//
//   1. Search: the rep types a product name, catalog number or Eclipse id
//      and picks a product (Eclipse products); results are sorted by how
//      many times each was ordered (product-order-counts.json, a snapshot).
//   2. Product, three tabs:
//      - Product (the default; the old Product Inquiry page folded in,
//        2026-12-08, on request): pick a customer, then that customer's
//        price class, volume pricing and stock by branch from Eclipse, with
//        unit cost, margin and list price behind a "Cost and margin" switch.
//      - Orders: every order with a line for that product (HubSpot line
//        items and deals), laid out like order placement's orders list.
//      - Customers: the customers (ship-tos) on those orders.
//      A box filters the Orders and Customers lists on the page, with no
//      request.
//
// An order opens in order placement at the generation that has the product
// (?e_sorder_id=S2738846.0001); a customer opens its orders list there
// (?e_customer_id=…). ?e_product_id=106331 opens a product straight away,
// &view=orders or &view=customers shows that tab, &include=Bid,Invoice
// sets the status filter, and &e_customer_id=60623 is the pricing customer
// on the Product tab (kept when the product changes).
//
// Backend (n8n):
//   e-order-placement/product-lookup?q=…             product search (Eclipse; .246 = by id)    
//   e-order-placement/product-lookup?e_product_id=…  orders with the product (HubSpot)
//   fairbank-product-inquiry?e_customer_name=…       customer search (HubSpot; .60623 = by id)
//   fairbank-product-inquiry?e_customer_id=…&e_product_id=…
//                                                    pricing and stock (Eclipse)
//
// The rep comes from window.FB_USER, set by ../auth.js, which also adds the
// session token to the call.
// ===========================================================================

(function () {
  "use strict";

  var API = "https://n8n.fairbankequipment.com/webhook/e-order-placement/product-lookup";
  // The flow the old Product Inquiry page used (and order placement uses
  // for pricing); auth.js adds the session token (it is in PROTECTED).
  var INQUIRY = "https://n8n.fairbankequipment.com/webhook/fairbank-product-inquiry";
  // The Customers page's list (HubSpot companies with the address and the
  // Bill To / Ship To flag); ?q=.<id>&owner=all finds one customer.
  var CUSTOMERS = "https://n8n.fairbankequipment.com/webhook/e-order-placement/customers";
  var ORDER_PAGE = "../order-placement/";
  // A link into order placement keeps ?e_user_id= (acting as another rep,
  // auth.js) so the next page stays on that rep (2026-12-18, on request:
  // "clicking on an order loses my e_user_id"). path may already have a
  // query string; returns it with &e_user_id= added when acting.
  function orderLink(path) {
    var act = new URLSearchParams(window.location.search).get("e_user_id");
    return act ? path + (path.indexOf("?") < 0 ? "?" : "&") + "e_user_id=" + encodeURIComponent(act) : path;
  }
  // How many times each product has been ordered (user, 2026-12-18: "sort
  // desc in product lookup by that"): a one-off snapshot, product id →
  // distinct Eclipse orders with a line for it (Bid and Cancel left out),
  // from the warehouse's e_sorder_lines. Product search results are sorted
  // by it, most ordered first.
  var ORDER_COUNTS_URL = "product-order-counts.json";
  var COST_KEY = "pl-show-cost"; // the "Cost and margin" switch, remembered
  var LEVELS_KEY = "pl-level-customers-2"; // the level customers' records (with address), kept a day
  var LEVELS_TTL = 24 * 60 * 60 * 1000;
  var PRICE_TTL = 5 * 60 * 1000;          // a product and customer's pricing, kept 5 minutes
  // Price level customers (user, 2026-12-08): the Product tab prices the
  // product for all four as soon as it opens and shows level 4 first; the
  // selector switches between them or to a customer the rep picks.
  var LEVELS = [
    { level: "4", id: "52992" },
    { level: "3", id: "52991" },
    { level: "2", id: "52990" },
    { level: "1", id: "52989" },
  ];

  // Labels for every Eclipse orderStatus (same as order placement).
  var STATUS_LABELS = {
    Bid: "Bid", ShipWhenComplete: "Ship When Complete", ShipWhenAvailable: "Ship When Available",
    ShipWhenSpecified: "Ship When Specified", ShipItemComplete: "Ship Item Complete", Direct: "Vendor Direct",
    CallWhenAvailable: "Call When Available", CallWhenComplete: "Call When Complete",
    CallWhenSpecified: "Call When Specified", PickUpNow: "Pick Up Now", ShipTicket: "Ship Ticket",
    Invoice: "Invoiced", Cancel: "Cancelled",
  };

  function statusLabel(s) { return STATUS_LABELS[s] || s || "Unknown"; }

  // ── Helpers ──────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function money(v) {
    if (v == null || !isFinite(v)) return "-";
    var parts = Number(v).toFixed(2).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return "$" + parts.join(".");
  }

  // 1234.5 → "1,234.5" (quantities can be fractional, e.g. feet).
  function qtyText(v) {
    var n = Math.round(Number(v) * 1000) / 1000;
    var parts = String(n).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return parts.join(".");
  }

  // "2026-04-16" → "Apr 16, 2026" (same look as order placement).
  function dateText(ymd) {
    var m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return ymd || "";
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  // HubSpot product names hold the catalog number and the description on
  // separate lines; show them on one.
  function oneLine(s) { return String(s || "").replace(/\s*\n\s*/g, " ").trim(); }

  // Eclipse's error from the inquiry flow (a JSON string holding errors[]),
  // or null when the answer is good. Same rules as order placement's.
  function inquiryError(d) {
    if (!d || (!d.error_message && d.unit_price !== "error" && d.stock_info !== "error")) return null;
    var msg = "Pricing lookup failed.";
    if (d.error_message) {
      try {
        var parsed = JSON.parse(d.error_message);
        var first = parsed && parsed.errors && parsed.errors[0];
        if (first && first.message) msg = (first.code ? "[" + first.code + "] " : "") + first.message;
      } catch (e) { msg = String(d.error_message); }
    }
    return msg;
  }

  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }

  function getJson(params, base) {
    var u = new URL(base || API);
    Object.keys(params).forEach(function (k) { u.searchParams.set(k, params[k]); });
    return fetch(u.toString()).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || (data && data.error && !data.success)) {
          throw new Error((data && data.error) || ("Server error (status " + res.status + ")"));
        }
        return data;
      });
    });
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  // Rewrite the query string (null removes a key). push adds a history
  // entry (a product picked); otherwise the current entry is replaced.
  function setParams(values, push) {
    var p = new URLSearchParams(window.location.search);
    Object.keys(values).forEach(function (k) {
      if (values[k] == null || values[k] === "") p.delete(k); else p.set(k, values[k]);
    });
    var q = p.toString();
    var url = window.location.pathname + (q ? "?" + q : "");
    if (push) window.history.pushState({ pl: true }, "", url);
    else window.history.replaceState(window.history.state, "", url);
  }

  // ── App ──────────────────────────────────────────────────────────────────

  function initApp(root) {
    initHeader(root, window.FB_USER || {});

    var state = {
      view: "search",       // search | product
      product: null,        // { e_product_id, name, uom }
      tab: "product",       // product | orders | customers
      filter: "",
      statuses: {},         // Eclipse status → "in" (status filter chips that are on)
      deals: null,          // { loading, error, data } for the open product
      pick: "4",            // price level shown: "4" | "3" | "2" | "1" | "choose"
      customer: null,       // the chosen customer (pick "choose") { e_customer_id, name, price_class, address fields once found }
      inqBy: {},            // e_customer_id → { loading, error, data } for the open product
      showCost: readCost(), // unit cost, margin and list price shown
    };
    var ac = null;          // open autocomplete: { kind: "product" | "customer", items, active }
    var dealsSeq = 0;       // ignores answers for a product no longer open
    var levelCust = {};     // level customer id → its record from the id search (name, price class)
    // "product|customer" → { at, data }, answers kept PRICE_TTL. Also kept in
    // sessionStorage["pl-prices"] (2026-12-18, on request: "cache the
    // Product tab pricing too"), so Back from an order or a reload in this
    // tab reuses them; expired entries are dropped on each save.
    var PRICES_KEY = "pl-prices";
    var priceCache = (function () {
      try {
        var c = JSON.parse(sessionStorage.getItem(PRICES_KEY) || "null") || {};
        Object.keys(c).forEach(function (k) { if (!c[k] || Date.now() - c[k].at >= PRICE_TTL) delete c[k]; });
        return c;
      } catch (e) { return {}; }
    })();
    function savePrices() {
      Object.keys(priceCache).forEach(function (k) { if (Date.now() - priceCache[k].at >= PRICE_TTL) delete priceCache[k]; });
      try { sessionStorage.setItem(PRICES_KEY, JSON.stringify(priceCache)); }
      catch (e) { try { sessionStorage.removeItem(PRICES_KEY); } catch (e2) { /* private mode */ } }
    }

    function readCost() {
      try { return localStorage.getItem(COST_KEY) === "1"; } catch (e) { return false; }
    }

    function titleHtml(kicker, title) {
      return '<div class="fop-kicker">' + esc(kicker) + '</div><h1 class="fop-h1">' + esc(title) + "</h1>";
    }

    // ── Search view ──
    function viewSearch() {
      return (
        '<div class="fop-wrap fop-wrap--narrow">' + titleHtml("Product Lookup", "Pricing, stock and orders by product") +
        '<div class="fop-card">' +
        '<label class="fop-label" for="pl-search">Product name, catalog number or Eclipse ID</label>' +
        '<div class="fop-ac">' +
        '<input id="pl-search" class="fop-input" autocomplete="off" spellcheck="false" ' +
        'placeholder="Type at least 2 characters…" role="combobox" aria-expanded="false" aria-controls="pl-search-list">' +
        '<div class="fop-ac__list pl-ac__list" id="pl-search-list" role="listbox"></div>' +
        "</div>" +
        '<div class="fop-hint">↑ ↓ to move, Enter to pick. Every word must be in the product name; the most ordered come first. Prefix with a dot (.1000) to search by ID.</div>' +
        "</div>" +
        '<a class="fop-xlink" href="' + esc(orderLink(ORDER_PAGE)) + '">Place an order</a>' +
        "</div>"
      );
    }

    // Two autocompletes share this: the product search (#pl-search) and the
    // Product tab's customer search (#pl-cust). Only one is open at a time.
    var AC_IDS = { product: "pl-search", customer: "pl-cust" };

    function acItemHtml(kind, it) {
      if (kind === "customer") return '<span class="fop-badge">' + esc(it.e_customer_id) + "</span> " + esc(it.name || "-");
      // Sorted by times ordered, but the count itself is not shown (2026-12-18, on request).
      return '<span class="fop-badge">' + esc(it.e_product_id) + "</span> " + esc(oneLine(it.name) || "-");
    }

    // ── Order counts (product-order-counts.json, loaded once) ──
    var orderCounts = { by: null, asOf: "", ready: null };

    function loadOrderCounts() {
      if (!orderCounts.ready) {
        orderCounts.ready = fetch(ORDER_COUNTS_URL).then(function (res) {
          return res.ok ? res.json() : {};
        }).then(function (d) {
          orderCounts.by = (d && d.counts) || {};
          orderCounts.asOf = (d && d.as_of) || "";
        }).catch(function () { orderCounts.by = {}; /* search still works, unsorted */ });
      }
      return orderCounts.ready;
    }

    function orderCount(id) { return (orderCounts.by && orderCounts.by[String(id)]) || 0; }

    // Most ordered first; an exact id match (.1000) stays on top, and ties
    // keep the flow's order (by name). Array.prototype.sort is stable.
    function sortByOrders(items, q) {
      var id = String(q || "").replace(/^\.\s*/, "");
      return items.slice().sort(function (a, b) {
        return (b.e_product_id === id) - (a.e_product_id === id) || orderCount(b.e_product_id) - orderCount(a.e_product_id);
      });
    }

    function acRender(kind, items, message, more) {
      var list = root.querySelector("#" + AC_IDS[kind] + "-list");
      var input = root.querySelector("#" + AC_IDS[kind]);
      if (!list) return;
      if (!ac || ac.kind !== kind) ac = { kind: kind, items: [], active: 0 };
      ac.items = items || [];
      ac.active = 0;
      if (message) list.innerHTML = '<div class="fop-ac__msg">' + esc(message) + "</div>";
      else {
        list.innerHTML = ac.items.map(function (it, i) {
          return '<div class="fop-ac__item' + (i === 0 ? " fop-ac__item--active" : "") + '" data-ac="' + i + '" role="option">' +
            acItemHtml(kind, it) + "</div>";
        }).join("") + (more ? '<div class="fop-ac__msg">' + esc(more) + "</div>" : "");
      }
      list.classList.add("fop-ac__list--open");
      input.setAttribute("aria-expanded", "true");
    }

    function acClose() {
      ac = null;
      Object.keys(AC_IDS).forEach(function (k) {
        var list = root.querySelector("#" + AC_IDS[k] + "-list");
        var input = root.querySelector("#" + AC_IDS[k]);
        if (list) { list.classList.remove("fop-ac__list--open"); list.innerHTML = ""; }
        if (input) input.setAttribute("aria-expanded", "false");
      });
    }

    function acMove(delta) {
      if (!ac || !ac.items.length) return;
      ac.active = (ac.active + delta + ac.items.length) % ac.items.length;
      var els = root.querySelectorAll("#" + AC_IDS[ac.kind] + "-list .fop-ac__item");
      for (var i = 0; i < els.length; i++) els[i].classList.toggle("fop-ac__item--active", i === ac.active);
      if (els[ac.active]) els[ac.active].scrollIntoView({ block: "nearest" });
    }

    function acPick(i) {
      if (!ac || !ac.items[i]) return;
      if (ac.kind === "customer") pickCustomer(ac.items[i]);
      else pickProduct(ac.items[i], true);
    }

    var acSearch = debounce(function (input) {
      var q = input.value.trim();
      if (document.activeElement !== input) return;
      if (q.length < 2) { acClose(); return; }
      acRender("product", [], "Searching…");
      Promise.all([getJson({ q: q }), loadOrderCounts()]).then(function (r) {
        var d = r[0];
        if (document.activeElement !== input || input.value.trim() !== q) return;
        var items = sortByOrders(d.products || [], q);
        var more = d.total > items.length ? "Showing " + items.length + " of " + d.total.toLocaleString("en-US") + ". Keep typing to narrow it down." : null;
        acRender("product", items, items.length ? null : "No matches", more);
      }).catch(function (err) {
        if (document.activeElement === input) acRender("product", [], "Search failed: " + err.message);
      });
    }, 250);

    // Customer search, the old Product Inquiry page's (HubSpot companies
    // with an Eclipse id; a leading dot, .60623, looks up that id).
    var custSearch = debounce(function (input) {
      var q = input.value.trim();
      if (document.activeElement !== input) return;
      if (q.length < 2) { acClose(); return; }
      acRender("customer", [], "Searching…");
      getJson({ e_customer_name: q }, INQUIRY).then(function (d) {
        if (document.activeElement !== input || input.value.trim() !== q) return;
        var items = Array.isArray(d.e_customers) ? d.e_customers : [];
        acRender("customer", items, items.length ? null : "No matches");
      }).catch(function (err) {
        if (document.activeElement === input) acRender("customer", [], "Search failed: " + err.message);
      });
    }, 300);

    // ── Product view ──
    function pickProduct(p, push) {
      acClose();
      state.view = "product";
      state.product = p;
      state.filter = "";
      // A product picked from the search starts with no status filter; one
      // opened from the URL keeps the URL's (start()).
      if (push) state.statuses = {};
      setParams({ e_product_id: p.e_product_id, view: tabParam() }, push);
      if (push) saveStatuses();
      // The open tab's data first, the other once it answers: on Product the
      // price on screen, then the orders (tab counts show "…" until then);
      // on Orders or Customers the orders, then the pricing.
      state.inqBy = {};
      state.deals = { loading: true, waiting: true };
      state.dealsFromUrl = !push; // opened from the URL: the cache may answer
      if (state.tab === "product") loadAllPricing(startDeals);
      else loadDeals().then(function () { loadAllPricing(); });
      render();
    }

    function tabParam() { return state.tab === "product" ? null : state.tab; }

    // ── Product tab: price levels, a chosen customer, pricing and stock ──
    function levelOf(pick) { return LEVELS.filter(function (l) { return l.level === pick; })[0] || null; }

    // The customer the Product tab shows: a level's customer (with its name
    // and price class once the id search answers), or the chosen one.
    function pricingCustomer() {
      if (state.pick === "choose") return state.customer;
      var l = levelOf(state.pick);
      return l ? (levelCust[l.id] || { e_customer_id: l.id, name: "" }) : null;
    }

    function setPick(p) {
      acClose();
      state.pick = p;
      setParams({ level: p === "4" ? null : p }, false);
      var c = pricingCustomer();
      if (c) loadInquiry(c.e_customer_id);
      render();
      if (p === "choose" && !state.customer) {
        var el = root.querySelector("#pl-cust");
        if (el) el.focus();
      }
    }

    function pickCustomer(c) {
      acClose();
      state.customer = c;
      state.pick = "choose";
      setParams({ e_customer_id: c.e_customer_id, level: "choose" }, false);
      loadInquiry(c.e_customer_id);
      render();
      fillCustomer(c.e_customer_id);
    }

    function clearCustomer() {
      state.customer = null;
      setParams({ e_customer_id: null }, false);
      render();
      var el = root.querySelector("#pl-cust");
      if (el) el.focus();
    }

    // The Customers page's row for a customer id: name, price class,
    // address, Bill To / Ship To flag; then(hit or undefined).
    function findCustomer(id) {
      return getJson({ q: "." + id, owner: "all" }, CUSTOMERS).then(function (d) {
        return (Array.isArray(d.customers) ? d.customers : []).filter(function (x) { return String(x.e_customer_id) === String(id); })[0];
      });
    }

    // Fills the chosen customer (picked from the search, or from the URL)
    // with its full row, if it is still the chosen one.
    function fillCustomer(id) {
      findCustomer(id).then(function (hit) {
        if (hit && state.customer && String(state.customer.e_customer_id) === String(id)) {
          state.customer = hit;
          render();
        }
      }).catch(function () { /* the card keeps what the search gave */ });
    }

    // &e_customer_id: pricing starts at once; the name, price class and
    // address come from the Customers page's list.
    function customerFromUrl(id) {
      state.customer = { e_customer_id: id, name: "" };
      fillCustomer(id);
    }

    // The four level customers' names and price classes: from localStorage
    // when all four were found in the last day, else one id search each
    // (once per page), saved for the next page load.
    function readLevels() {
      try {
        var s = JSON.parse(localStorage.getItem(LEVELS_KEY) || "null");
        if (!s || !s.byId || Date.now() - s.at > LEVELS_TTL) return false;
        if (!LEVELS.every(function (l) { return s.byId[l.id]; })) return false;
        LEVELS.forEach(function (l) { levelCust[l.id] = s.byId[l.id]; });
        return true;
      } catch (e) { return false; }
    }

    function saveLevels() {
      if (!LEVELS.every(function (l) { return levelCust[l.id]; })) return;
      try { localStorage.setItem(LEVELS_KEY, JSON.stringify({ at: Date.now(), byId: levelCust })); } catch (e) { /* private mode */ }
    }

    var levelsAsked = readLevels();
    function resolveLevels() {
      if (levelsAsked) return;
      levelsAsked = true;
      LEVELS.forEach(function (l) {
        findCustomer(l.id).then(function (hit) {
          if (!hit) return;
          levelCust[l.id] = hit;
          saveLevels();
          if (state.view === "product" && state.tab === "product" && state.pick === l.level) render();
        }).catch(function () { levelsAsked = false; /* asked again on the next product */ });
      });
    }

    // Prices the open product for the customer on screen first, then the
    // other level customers and the chosen customer once it answers, so
    // Eclipse isn't asked five times at once. A level clicked before then
    // is asked for at once (setPick).
    function loadAllPricing(after) {
      resolveLevels();
      var map = state.inqBy;
      var shown = pricingCustomer();
      (shown ? loadInquiry(shown.e_customer_id) : Promise.resolve()).then(function () {
        if (state.inqBy !== map) return;
        if (after) after();
        LEVELS.forEach(function (l) { loadInquiry(l.id); });
        if (state.customer) loadInquiry(state.customer.e_customer_id);
      });
    }

    // One customer's pricing and stock for the open product, kept in
    // state.inqBy (emptied when the product changes; an answer for an
    // older product is dropped). Answers are also kept in priceCache for
    // PRICE_TTL, so reopening a product just seen asks nothing. force asks
    // again (Retry). Returns a promise that settles when the answer is in.
    function loadInquiry(cid, force) {
      if (!state.product || !cid) return Promise.resolve();
      var map = state.inqBy;
      if (map[cid] && !force) return Promise.resolve();
      var key = state.product.e_product_id + "|" + cid;
      var hit = priceCache[key];
      if (hit && !force && Date.now() - hit.at < PRICE_TTL) {
        map[cid] = { data: hit.data };
        return Promise.resolve();
      }
      map[cid] = { loading: true };
      return getJson({ e_customer_id: cid, e_product_id: state.product.e_product_id }, INQUIRY).then(function (d) {
        var one = (Array.isArray(d.products) && d.products[0]) || d;
        var err = inquiryError(one) || inquiryError(d);
        if (!err) { priceCache[key] = { at: Date.now(), data: one }; savePrices(); }
        if (state.inqBy !== map) return;
        map[cid] = err ? { error: err } : { data: one };
      }).catch(function (err) {
        if (state.inqBy !== map) return;
        map[cid] = { error: err.message };
      }).then(function () {
        var c = pricingCustomer();
        if (state.inqBy === map && c && String(c.e_customer_id) === String(cid)) render();
      });
    }

    // Starts the orders call if pickProduct() held it back for the price.
    function startDeals() {
      if (state.product && state.deals && state.deals.waiting) loadDeals();
    }

    // ── Orders cache (2026-12-18, on request: "when i go back to product
    // lookup, it has to reload the orders and customers") ──
    // The last product's orders answer (and the product itself, for the
    // title) is kept in sessionStorage for 15 minutes, keyed by product and
    // ?e_user_id=. A product opened from the URL (Back from an order, a
    // reload, a pasted link) uses it; a product picked from the search
    // always asks again. One product only, so storage stays small.
    var DEALS_KEY = "pl-deals", DEALS_TTL = 15 * 60 * 1000, SCROLL_KEY = "pl-scroll";
    function dealsCacheId(id) {
      return id + "|" + (new URLSearchParams(window.location.search).get("e_user_id") || "");
    }
    function dealsCacheGet(id) {
      try {
        var c = JSON.parse(sessionStorage.getItem(DEALS_KEY) || "null");
        return c && c.id === dealsCacheId(id) && Date.now() - c.at < DEALS_TTL ? c : null;
      } catch (e) { return null; }
    }
    function dealsCacheSet(id, d) {
      var p = state.product && state.product.e_product_id === id && state.product.name ? state.product : null;
      try { sessionStorage.setItem(DEALS_KEY, JSON.stringify({ id: dealsCacheId(id), at: Date.now(), data: d, product: p })); }
      catch (e) { try { sessionStorage.removeItem(DEALS_KEY); } catch (e2) { /* private mode */ } }
    }
    // Scroll position, saved as the page is left and put back once a cached
    // answer has drawn the same URL again.
    window.addEventListener("pagehide", function () {
      try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ url: location.pathname + location.search, y: window.scrollY })); } catch (e) { /* private mode */ }
    });
    function restoreScroll() {
      var sv = null;
      try { sv = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || "null"); sessionStorage.removeItem(SCROLL_KEY); } catch (e) { sv = null; }
      if (sv && sv.url === location.pathname + location.search && sv.y > 0) {
        requestAnimationFrame(function () { window.scrollTo(0, sv.y); });
      }
    }

    function loadDeals() {
      var seq = ++dealsSeq;
      var id = state.product.e_product_id;
      if (state.dealsFromUrl) {
        state.dealsFromUrl = false;
        var hit = dealsCacheGet(id);
        if (hit) {
          state.deals = { data: hit.data };
          render();
          setTimeout(restoreScroll, 0); // after pickProduct()'s own render
          return Promise.resolve();
        }
      }
      state.deals = { loading: true };
      return getJson({ e_product_id: id }).then(function (d) {
        if (seq !== dealsSeq) return;
        state.deals = { data: d };
        dealsCacheSet(id, d);
        render();
      }).catch(function (err) {
        if (seq !== dealsSeq) return;
        state.deals = { error: err.message };
        render();
      });
    }

    // ?e_product_id on its own: the name comes from an id-only search
    // (leading dot).
    function openFromUrl(id) {
      var cached = dealsCacheGet(id);
      if (cached && cached.product) { pickProduct(cached.product, false); return; }
      var p = { e_product_id: id, name: "" };
      pickProduct(p, false);
      getJson({ q: "." + id }).then(function (d) {
        var hit = (d.products || []).filter(function (x) { return x.e_product_id === id; })[0];
        if (hit && state.product && state.product.e_product_id === id) {
          state.product = hit;
          // The cache was written before the name came: add it now.
          if (state.deals && state.deals.data) dealsCacheSet(id, state.deals.data);
          render();
        }
      }).catch(function () { /* the title keeps the id */ });
    }

    function allOrders() { return (state.deals && state.deals.data && state.deals.data.orders) || []; }

    // Status filter: when any status is on, a generation passes only with
    // one of them. (Excluding a status was dropped 2026-12-09, on request.)
    function genPasses(g) {
      var mark = state.statuses[g.status];
      var anyIn = Object.keys(state.statuses).some(function (s) { return state.statuses[s] === "in"; });
      return !anyIn || mark === "in";
    }

    // The orders with only their generations that pass the status filter;
    // an order with none left is dropped. Both tabs, their counts, totals
    // and qty use this.
    function orders() {
      return allOrders().map(function (o) {
        var gens = o.generations.filter(genPasses);
        return gens.length === o.generations.length ? o : { order_id: o.order_id, order_date: o.order_date, generations: gens };
      }).filter(function (o) { return o.generations.length; });
    }

    // Every status on the product's generations with its count, in the
    // STATUS_LABELS order (unknown ones last), for the filter chips.
    function statusCounts() {
      var n = {};
      allOrders().forEach(function (o) {
        o.generations.forEach(function (g) { n[g.status] = (n[g.status] || 0) + 1; });
      });
      var order = Object.keys(STATUS_LABELS);
      return Object.keys(n).sort(function (a, b) {
        var ia = order.indexOf(a), ib = order.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
      }).map(function (s) { return { status: s, count: n[s] }; });
    }

    // A click turns a chip on (✓, only these statuses) or off.
    function statusChipsHtml() {
      var list = statusCounts();
      if (!list.length) return "";
      var any = Object.keys(state.statuses).length > 0;
      return '<div class="pl-statuses" role="group" aria-label="Filter by status">' +
        '<span class="pl-statuses__lbl">Status</span>' +
        list.map(function (s) {
          var mark = state.statuses[s.status] || "";
          var title = mark === "in" ? "Included. Click to clear." : "Click to include only this status.";
          return '<button type="button" class="pl-st' + (mark ? " pl-st--" + mark : "") + '" data-status="' + esc(s.status) + '" title="' + title + '" aria-pressed="' + (mark ? "true" : "false") + '">' +
            (mark === "in" ? '<span class="pl-st__mark" aria-hidden="true">✓</span>' : "") +
            esc(statusLabel(s.status)) + ' <span class="pl-st__n">' + s.count.toLocaleString("en-US") + "</span></button>";
        }).join("") +
        (any ? '<button type="button" class="pl-st__clear" data-action="clear-statuses">Clear</button>' : "") +
        "</div>";
    }

    function cycleStatus(s) {
      if (state.statuses[s]) delete state.statuses[s]; else state.statuses[s] = "in";
      saveStatuses();
      render();
    }

    // &include=Bid,Invoice (replaced, not pushed); an old link's &exclude=
    // is ignored and dropped.
    function saveStatuses() {
      var pick = function (mark) {
        return Object.keys(state.statuses).filter(function (s) { return state.statuses[s] === mark; }).join(",") || null;
      };
      setParams({ include: pick("in"), exclude: null }, false);
    }

    function readStatuses(p) {
      state.statuses = {};
      String(p.get("include") || "").split(",").filter(Boolean).forEach(function (s) { state.statuses[s] = "in"; });
    }

    // One entry per ship-to on the product's orders, most recent order first.
    function customers() {
      var by = {};
      orders().forEach(function (o) {
        o.generations.forEach(function (g) {
          var key = g.ship_to_id || g.ship_to_name;
          if (!key) return;
          var c = by[key] || (by[key] = { id: g.ship_to_id, name: g.ship_to_name, bill_to_id: g.bill_to_id, orders: {}, qty: 0, cancelledQty: 0, uom: "", last: "" });
          c.orders[o.order_id] = true;
          if (g.qty != null) { if (g.status === "Cancel") c.cancelledQty += g.qty; else c.qty += g.qty; }
          if (!c.uom && g.uom) c.uom = g.uom;
          if (g.order_date > c.last) c.last = g.order_date;
        });
      });
      return Object.keys(by).map(function (k) {
        var c = by[k];
        c.count = Object.keys(c.orders).length;
        // Qty on live generations; a customer with only cancelled ones (e.g.
        // the Cancelled status filter) shows what was on those instead of 0.
        if (!c.qty) c.qty = c.cancelledQty;
        return c;
      }).sort(function (a, b) { return b.last.localeCompare(a.last) || a.name.localeCompare(b.name); });
    }

    function matches(text) {
      var f = state.filter.trim().toLowerCase();
      if (!f) return true;
      return f.split(/\s+/).every(function (w) { return text.indexOf(w) !== -1; });
    }

    function ordersListHtml() {
      // Only what the row shows (HubSpot's bill-to name holds the city too,
      // so "yuma" would match customers that are not Yuma's).
      var list = orders().filter(function (o) {
        return matches([o.order_id].concat(o.generations.map(function (g) {
          return [g.e_sorder_id, g.ship_to_name, g.ship_to_id, g.po].join(" ");
        })).join(" ").toLowerCase());
      });
      if (!list.length) return '<div class="fop-muted">' + (state.filter.trim() || Object.keys(state.statuses).length ? "No orders match." : "No orders have this product.") + "</div>";
      return '<div class="fop-orders" aria-label="Orders">' + list.map(function (o) {
        var g0 = o.generations[0] || {};
        var total = o.generations.reduce(function (t, g) { return g.status === "Cancel" || g.sales_total == null ? t : t + g.sales_total; }, 0);
        // The product's qty on the live generations; an all-cancelled order
        // shows what was on it instead of 0.
        var live = o.generations.filter(function (g) { return g.status !== "Cancel"; });
        var qty = (live.length ? live : o.generations).reduce(function (t, g) { return g.qty == null ? t : t + g.qty; }, 0);
        var uom = o.generations.map(function (g) { return g.uom; }).filter(Boolean)[0] || "";
        return '<a class="fop-order pl-row" href="' + esc(orderLink(ORDER_PAGE + "?e_sorder_id=" + encodeURIComponent(g0.e_sorder_id))) + '">' +
          '<span class="fop-order__top"><b>' + esc(o.order_id) + "</b>" +
          '<span class="fop-order__date">' + esc(dateText(o.order_date)) + "</span></span>" +
          '<span class="fop-order__mid fop-muted">' + esc(g0.ship_to_name || "") + (g0.ship_to_id ? " (" + esc(g0.ship_to_id) + ")" : "") +
          (g0.po ? " · PO " + esc(g0.po) : "") +
          '<span class="fop-order__total">' + money(total) + "</span></span>" +
          '<span class="fop-order__gens">' + o.generations.map(function (g) {
            return '<span class="fop-status fop-status--sm fop-status--' + esc(String(g.status).toLowerCase()) + '">' +
              esc("Gen " + g.generation_id + " · " + statusLabel(g.status)) + "</span>";
          }).join("") +
          '<span class="pl-qty">Qty ' + esc(qtyText(qty)) + (uom ? " " + esc(uom) : "") + "</span></span></a>";
      }).join("") + "</div>";
    }

    function customersListHtml() {
      var list = customers().filter(function (c) {
        return matches([c.name, c.id, c.bill_to_id].join(" ").toLowerCase());
      });
      if (!list.length) return '<div class="fop-muted">' + (state.filter.trim() || Object.keys(state.statuses).length ? "No customers match." : "No customers have ordered this product.") + "</div>";
      return '<div class="fop-orders" aria-label="Customers">' + list.map(function (c) {
        // Id tile left of the name (it wraps under itself); last order date,
        // bill-to and order count on the second line, qty right.
        var inner =
          '<span class="pl-cust__top">' + (c.id ? '<span class="fop-badge">' + esc(c.id) + "</span>" : "") +
          "<b>" + esc(c.name || "Unknown ship-to") + "</b></span>" +
          '<span class="fop-order__mid fop-muted"><span class="pl-cust__facts">' +
          "Last order " + esc(dateText(c.last)) + " · " + c.count + (c.count === 1 ? " order" : " orders") +
          (c.bill_to_id && c.bill_to_id !== c.id ? " · Bill-to " + esc(c.bill_to_id) : "") + "</span>" +
          '<span class="fop-order__total pl-cust__qty">Qty ' + esc(qtyText(c.qty)) + (c.uom ? " " + esc(c.uom) : "") + "</span></span>";
        return c.id
          ? '<a class="fop-order pl-row" href="' + esc(orderLink(ORDER_PAGE + "?e_customer_id=" + encodeURIComponent(c.id))) + '">' + inner + "</a>"
          : '<div class="fop-order pl-row pl-row--plain">' + inner + "</div>";
      }).join("") + "</div>";
    }

    function listHtml() {
      return state.tab === "customers" ? customersListHtml() : ordersListHtml();
    }

    // Product tab (the old Product Inquiry page): a price level selector
    // (4, 3, 2, 1, Choose), the customer priced, then price class, volume
    // pricing and stock by branch for that customer.
    // The customer the way the Customers table's first column shows it
    // (order-placement app.js cuShortName / cuKind / cuFlagPills / cuAddress):
    // id pill, AG / LP, Bill / Ship, the name up to the first " - ", and the
    // address under it.
    function shortName(name) {
      return String(name || "").trim().replace(/^-\s*/, "").split(" - ")[0].trim();
    }
    function kindOf(name) {
      var m = String(name || "").match(/\s-\s(AG|LP)\s-\s/);
      return m ? m[1] : "";
    }
    // billto_shipto_flag, or the composite name's "Bill" / "Ship" /
    // "Bill/Ship" part while the full row is not in yet.
    function flagOf(c) {
      if (c.billto_shipto_flag) return c.billto_shipto_flag;
      var parts = String(c.name || "").split(" - ").map(function (x) { return x.trim(); });
      if (parts.indexOf("Bill/Ship") !== -1) return "bill_to;ship_to";
      if (parts.indexOf("Bill") !== -1) return "bill_to";
      if (parts.indexOf("Ship") !== -1) return "ship_to";
      return "";
    }
    function flagPill(flag) {
      var parts = String(flag || "").split(";");
      var bill = parts.indexOf("bill_to") !== -1, ship = parts.indexOf("ship_to") !== -1;
      if (bill && ship) {
        return '<span class="fcu-pill fcu-pill--both" title="Bill To / Ship To">' +
          '<span class="fcu-pill__half fcu-pill--bill">B</span><span class="fcu-pill__half fcu-pill--ship">S</span></span>';
      }
      if (bill) return '<span class="fcu-pill fcu-pill--bill" title="Bill To">Bill</span>';
      if (ship) return '<span class="fcu-pill fcu-pill--ship" title="Ship To">Ship</span>';
      return "";
    }
    function addressOf(c) {
      var cityLine = [c.city, [c.state, c.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      return [c.address, c.address2, cityLine].filter(Boolean).join(", ");
    }
    function custHeadHtml(c) {
      // A level customer shows only its id pill (on request, 2026-12-09).
      var level = state.pick !== "choose";
      var kind = level ? "" : kindOf(c.name), addr = addressOf(c);
      // A picked customer (Select Customer) is a link to the Customers page
      // (Cmd / Ctrl-click opens it in a new tab); a plain click opens order
      // placement's customer panel here (openCustomerPanel()). Level
      // customers are not clickable (on request, 2026-12-09).
      var open = level ? '<div class="pl-cust-static">' :
        '<a class="pl-cust-open" data-action="open-customer" href="' + esc(orderLink(ORDER_PAGE + "customers/?open=" + encodeURIComponent(c.e_customer_id))) + '" title="Open the customer">';
      return open +
        '<div class="pl-cust__top">' +
        '<span class="fcu-namepills">' +
        '<span class="fcu-pill fcu-pill--id" title="E customer ID">' + esc(c.e_customer_id) + "</span>" +
        (kind ? '<span class="fcu-pill fcu-pill--' + kind.toLowerCase() + '">' + kind + "</span>" : "") +
        (level ? "" : flagPill(flagOf(c))) +
        "</span>" +
        '<b title="' + esc(c.name || "") + '">' + esc(shortName(c.name) || "Customer " + c.e_customer_id) + "</b></div>" +
        (addr ? '<div class="pl-cust__addr">' + esc(addr) + "</div>" : "") +
        (level ? "</div>" : "</a>");
    }

    // ── Customer panel: order placement's own (FbContactSidebar.mount in
    // ../order-placement/app.js, loaded by index.html), as on Outlook Sync.
    // Mounted on first use in a box outside #app, since render() replaces
    // #app's contents. Its Orders button opens the orders list in a frame
    // (#app's data-base points it at order placement).
    var panelKit = null;
    function customerPanel() {
      if (panelKit || !window.FbContactSidebar) return panelKit;
      var host = document.createElement("div");
      host.className = "pl-panel-host";
      document.body.appendChild(host);
      panelKit = window.FbContactSidebar.mount(host, {});
      return panelKit;
    }

    // false when the panel is not there (the link then opens the
    // Customers page).
    function openCustomerPanel(c) {
      var kit = customerPanel();
      var hs = c && (c.hs_id || c.hs_customer_id);
      if (!kit || !hs) return false;
      kit.openByHsId({ hs_id: hs, name: c.name || "", e_customer_id: c.e_customer_id, billto_shipto_flag: c.billto_shipto_flag || "" });
      return true;
    }

    function customerCardHtml() {
      var seg = function (p, label, title) {
        var on = state.pick === p;
        return '<button type="button" class="pl-seg__btn' + (on ? " pl-seg__btn--on" : "") + '" data-pick="' + p + '" aria-pressed="' + on + '" title="' + esc(title) + '">' + esc(label) + "</button>";
      };
      var picker = '<div class="pl-levels"><span class="fop-label pl-levels__lbl" id="pl-levels-lbl">Price class</span>' +
        '<div class="pl-seg" role="group" aria-labelledby="pl-levels-lbl">' +
        LEVELS.map(function (l) { return seg(l.level, l.level, "Price class " + l.level + " (customer " + l.id + ")"); }).join("") +
        seg("choose", "Select Customer", "Price for a customer you pick").replace("Select Customer<",
          '<span class="pl-seg__long">Select Customer</span><span class="pl-seg__short">Select</span><') + "</div></div>";

      var c = pricingCustomer();
      var who;
      if (!c) {
        who = '<div class="fop-ac pl-cust-search">' +
          '<input id="pl-cust" class="fop-input" autocomplete="off" spellcheck="false" aria-label="Customer for pricing" ' +
          'placeholder="Customer name or .60623" role="combobox" aria-expanded="false" aria-controls="pl-cust-list">' +
          '<div class="fop-ac__list pl-ac__list" id="pl-cust-list" role="listbox"></div>' +
          "</div>" +
          '<div class="fop-hint">Prices and stock come from Eclipse for the customer you pick. ↑ ↓ to move, Enter to pick.</div>';
      } else {
        who = '<div class="pl-cust-card">' +
          '<div class="pl-cust-card__main">' +
          custHeadHtml(c) +
          "</div>" +
          '<div class="pl-cust-card__end">' +
          (state.pick === "choose" ? '<button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="change-customer">Change customer</button>' : "") +
          "</div></div>";
      }
      return '<div class="fop-card pl-pricefor">' + picker + who + "</div>";
    }

    function pricingHtml() {
      var c = pricingCustomer();
      if (!c) return "";
      var q = state.inqBy[c.e_customer_id];
      if (!q || q.loading) return '<div class="fop-card"><div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading pricing and stock…</div></div></div>';
      if (q.error) {
        return '<div class="fop-alert fop-alert--error">' + esc(q.error) + "</div>" +
          '<div class="fop-row"><button class="fop-btn" data-action="retry-inquiry">Retry</button></div>';
      }
      var d = q.data || {};
      var price = num(d.unit_price), cost = num(d.unit_cost), list = num(d.list_price);
      var margin = price != null && cost != null && price > 0 ? (price - cost) / price * 100 : null;

      var stat = function (label, value, extra) {
        return '<div class="pl-stat' + (extra || "") + '"><div class="pl-stat__lbl">' + esc(label) + '</div><div class="pl-stat__val">' + value + "</div></div>";
      };
      var stats = '<div class="pl-stats">' +
        stat("Unit price", esc(money(price))) +
        stat("Price class", esc(c.price_class || "-")) +
        (state.showCost
          ? stat("Unit cost", esc(money(cost))) +
            stat("Margin", margin == null ? "-" : esc(margin.toFixed(1) + "%"), margin != null && margin < 0 ? " pl-stat--neg" : "") +
            stat("List price", list ? esc(money(list)) : "-")
          : "") +
        "</div>" +
        '<label class="fop-toggle pl-cost-toggle"><input type="checkbox" role="switch" data-action="toggle-cost"' + (state.showCost ? " checked" : "") + ">" +
        '<span class="fop-toggle__track" aria-hidden="true"></span>Cost and margin</label>';

      var breaks = Array.isArray(d.quantity_breaks) && d.quantity_breaks.length ? d.quantity_breaks : [{ startQuantity: 0, unitPrice: price }];
      var breaksHtml = '<table class="fop-table pl-table"><thead><tr><th>Quantity</th><th class="pl-num">Unit price</th></tr></thead><tbody>' +
        breaks.map(function (b, i) {
          var from = Number(b.startQuantity) || 0;
          return "<tr" + (i === 0 ? ' class="pl-base"' : "") + "><td>" + esc(qtyText(from || 1)) + "+</td>" +
            '<td class="pl-num">' + esc(money(num(b.unitPrice))) + "</td></tr>";
        }).join("") + "</tbody></table>";

      var stock = Array.isArray(d.stock_info) ? d.stock_info : [];
      var total = 0;
      // "2 - GRAND ISLAND (GRAND ISLAND, NE)" -> "2 - GRAND ISLAND, NE": the
      // part before "(", then the part between "," and ")", in capitals
      // (2026-12-09, on request). Anything else stays as sent, in capitals.
      function branchName(w) {
        var m = /^([^(]*?)\s*\([^,)]*,\s*([^)]*?)\s*\)/.exec(w || "");
        return (m ? m[1] + ", " + m[2] : String(w || "")).toUpperCase();
      }
      var stockRows = stock.map(function (s) {
        var n = parseInt(s.warehouseQty, 10) || 0;
        total += n;
        var cls = n > 5 ? "ok" : n > 0 ? "low" : "none";
        return '<tr><td title="' + esc(s.warehouse || "") + '">' + esc(branchName(s.warehouse) || "-") + '</td><td class="pl-num"><span class="fop-stock fop-stock--' + cls + '">' + esc(qtyText(n)) + "</span></td></tr>";
      }).join("");
      var stockHtml = stock.length
        ? '<table class="fop-table pl-table"><thead><tr><th>Branch</th><th class="pl-num">Qty</th></tr></thead><tbody>' + stockRows +
          '</tbody><tfoot><tr><td>Total stock</td><td class="pl-num"><span class="fop-stock">' + esc(qtyText(total)) + "</span></td></tr></tfoot></table>"
        : '<div class="fop-muted">No stock information available.</div>';

      return '<div class="fop-card">' + stats + "</div>" +
        '<div class="pl-inq">' +
        '<div class="fop-card"><h2 class="fop-h2">Volume pricing</h2>' + breaksHtml + "</div>" +
        '<div class="fop-card"><h2 class="fop-h2">Stock by branch</h2>' + stockHtml + "</div>" +
        "</div>";
    }

    function viewProduct() {
      var p = state.product;
      var dl = state.deals || {};
      var name = oneLine(p.name);
      var listTab = state.tab !== "product";
      var count = function (n) { return dl.data ? n.toLocaleString("en-US") : "…"; };
      var tab = function (key, label, n) {
        var on = state.tab === key;
        return '<button class="fop-tab' + (on ? " fop-tab--active" : "") + '" role="tab" aria-selected="' + on + '" data-tab="' + key + '">' +
          esc(label) + (n != null ? ' <span class="pl-count">' + n + "</span>" : "") + "</button>";
      };
      var bar =
        '<div class="pl-bar">' +
        '<div class="fop-tabs" role="tablist" aria-label="Show">' +
        tab("product", "Product", null) +
        tab("orders", "Orders", count(dl.data ? orders().length : 0)) +
        tab("customers", "Customers", count(dl.data ? customers().length : 0)) + "</div>" +
        (listTab && dl.data
          ? '<input id="pl-filter" class="fop-input pl-filter" type="search" autocomplete="off" spellcheck="false" value="' + esc(state.filter) + '" ' +
            'placeholder="' + (state.tab === "customers" ? "Search customers by name or ID" : "Search orders by customer, order or PO") + '" aria-label="Search the list">'
          // A hidden stand-in of the same size, so the tabs sit at the same
          // height on every tab (desktop; phones hide it).
          : '<input class="fop-input pl-filter pl-filter--ghost" tabindex="-1" aria-hidden="true" disabled>') +
        "</div>";
      var body;
      if (!listTab) body = customerCardHtml() + pricingHtml();
      else if (dl.loading) body = '<div class="fop-card"><div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading orders…</div></div></div>';
      else if (dl.error) {
        body = '<div class="fop-alert fop-alert--error">' + esc(dl.error) + "</div>" +
          '<div class="fop-row"><button class="fop-btn" data-action="retry">Retry</button></div>';
      } else {
        body =
          statusChipsHtml() +
          '<div class="fop-card"><div data-cell="list">' + listHtml() + "</div>" +
          (dl.data && dl.data.truncated ? '<div class="fop-hint">HubSpot returns at most 10,000 lines, so older orders may be missing.</div>' : "") +
          "</div>";
      }
      body = bar + body;
      return (
        '<div class="fop-wrap fop-wrap--orders">' +
        '<div class="fop-top pl-top"><div class="pl-top__main">' +
        '<div class="fop-kicker">Product Lookup</div>' +
        '<h1 class="fop-h1 pl-title"><span class="fop-badge" title="Eclipse product id">' + esc(p.e_product_id) + "</span> " + esc(name || "Product " + p.e_product_id) + "</h1>" +
        "</div>" +
        // A blank kicker and a box one title line tall (it has the title's
        // classes, so its font size follows every .fop-h1 rule): the button
        // sits at the title's first line however many lines the name takes.
        '<div class="fop-row pl-top__side"><div class="fop-kicker pl-top__ghost" aria-hidden="true">&nbsp;</div>' +
        '<div class="fop-h1 pl-top__end"><button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="change-product">Change product</button></div></div></div>' +
        body + "</div>"
      );
    }

    function render() {
      // Orders can finish loading while the rep types a customer name (or
      // pricing while they filter): keep that box's text, caret and focus.
      var was = document.activeElement;
      var keep = was && root.contains(was) && (was.id === "pl-cust" || was.id === "pl-filter")
        ? { id: was.id, value: was.value, start: was.selectionStart, end: was.selectionEnd } : null;
      if (keep && keep.id === "pl-cust") ac = null;
      root.innerHTML = state.view === "product" ? viewProduct() : viewSearch();
      if (state.view === "search") {
        var s = root.querySelector("#pl-search");
        if (s) s.focus();
      } else if (keep) {
        var el = root.querySelector("#" + keep.id);
        if (el) {
          el.value = keep.value;
          el.focus();
          try { el.setSelectionRange(keep.start, keep.end); } catch (e) { /* search inputs */ }
          if (keep.id === "pl-cust" && keep.value.trim().length >= 2) custSearch(el);
        }
      }
    }

    // Filter typing redraws the list only, so the box keeps focus.
    function paintList() {
      var cell = root.querySelector('[data-cell="list"]');
      if (cell) cell.innerHTML = listHtml();
    }

    // The price level and chosen customer stay (and stay in the URL) for
    // the next product.
    function backToSearch() {
      dealsSeq++;
      state.view = "search";
      state.product = null;
      state.deals = null;
      state.inqBy = {};
      state.filter = "";
      state.tab = "product";
      state.statuses = {};
      setParams({ e_product_id: null, view: null, include: null, exclude: null }, true);
      render();
    }

    // ── Events ──
    root.addEventListener("input", function (e) {
      if (e.target.id === "pl-search") acSearch(e.target);
      else if (e.target.id === "pl-cust") custSearch(e.target);
      else if (e.target.id === "pl-filter") { state.filter = e.target.value; paintList(); }
    });

    root.addEventListener("change", function (e) {
      if (e.target.getAttribute("data-action") !== "toggle-cost") return;
      state.showCost = e.target.checked;
      try { localStorage.setItem(COST_KEY, state.showCost ? "1" : "0"); } catch (err) { /* private mode */ }
      render();
    });

    root.addEventListener("keydown", function (e) {
      if (e.target.id === "pl-search" || e.target.id === "pl-cust") {
        if (e.key === "ArrowDown") { e.preventDefault(); acMove(1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); acMove(-1); }
        else if (e.key === "Enter") {
          e.preventDefault();
          if (ac) acPick(ac.active);
        } else if (e.key === "Escape") acClose();
      } else if (e.target.id === "pl-filter" && e.key === "Escape" && e.target.value) {
        e.preventDefault();
        e.target.value = state.filter = "";
        paintList();
      }
    });

    // Press-down picks, so the input's blur never closes the list first.
    root.addEventListener("mousedown", function (e) {
      var item = e.target.closest("[data-ac]");
      if (item && ac) { e.preventDefault(); acPick(Number(item.getAttribute("data-ac"))); }
    });

    root.addEventListener("click", function (e) {
      var t = e.target.closest("[data-tab], [data-action], [data-status], [data-pick]");
      if (!t || t.getAttribute("data-action") === "toggle-cost") return;
      if (t.getAttribute("data-action") === "open-customer") {
        // Cmd / Ctrl / Shift / middle click: the link (Customers page).
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        if (openCustomerPanel(pricingCustomer())) e.preventDefault();
        return;
      }
      if (t.hasAttribute("data-pick")) setPick(t.getAttribute("data-pick"));
      else if (t.hasAttribute("data-status")) cycleStatus(t.getAttribute("data-status"));
      else if (t.hasAttribute("data-tab")) {
        state.tab = t.getAttribute("data-tab");
        // A tab clicked before its data was asked for: ask now (both skip
        // what is already loaded or loading).
        if (state.tab !== "product") startDeals();
        else loadAllPricing();
        setParams({ view: tabParam() }, false);
        acClose();
        render();
        var f = root.querySelector("#pl-filter");
        if (f && state.filter) f.focus();
      } else {
        var a = t.getAttribute("data-action");
        if (a === "change-product") backToSearch();
        else if (a === "change-customer") clearCustomer();
        else if (a === "retry") { loadDeals(); render(); }
        else if (a === "retry-inquiry") {
          var rc = pricingCustomer();
          if (rc) { loadInquiry(rc.e_customer_id, true); render(); }
        }
        else if (a === "clear-statuses") { state.statuses = {}; saveStatuses(); render(); }
      }
    });

    root.addEventListener("focusout", function (e) {
      if (e.target.id === "pl-search" || e.target.id === "pl-cust") setTimeout(acClose, 150);
    });

    // "/" jumps to the list search, as on many list pages.
    document.addEventListener("keydown", function (e) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      var tag = (document.activeElement && document.activeElement.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.target.closest && e.target.closest(".pl-panel-host")) return;
      var f = root.querySelector("#pl-filter") || root.querySelector("#pl-cust") || root.querySelector("#pl-search");
      if (f) { e.preventDefault(); f.focus(); }
    });

    // Back / Forward: the URL holds the product and the tab.
    window.addEventListener("popstate", function () { start(); });

    function start() {
      loadOrderCounts(); // fetched once, ahead of the first search
      var p = new URLSearchParams(window.location.search);
      var id = String(p.get("e_product_id") || "").trim();
      var v = p.get("view");
      state.tab = v === "orders" || v === "customers" ? v : "product";
      readStatuses(p);
      // Price level (&level=3 | 2 | 1 | choose; none = 4) and the chosen
      // customer (&e_customer_id=60623).
      var lv = p.get("level");
      state.pick = lv === "choose" || levelOf(lv) ? lv : "4";
      var cid = String(p.get("e_customer_id") || "").trim();
      if (!/^\d+$/.test(cid)) state.customer = null;
      else if (!state.customer || String(state.customer.e_customer_id) !== cid) customerFromUrl(cid);
      if (/^\d+$/.test(id)) {
        if (state.product && state.product.e_product_id === id && state.view === "product") {
          loadAllPricing(); // only asks for customers not priced yet
          render();
          return;
        }
        openFromUrl(id);
      } else {
        dealsSeq++;
        state.view = "search";
        state.product = null;
        state.deals = null;
        state.inqBy = {};
        state.filter = "";
        render();
      }
    }

    start();
    // A reload with the customer panel open (?hs_customer_id=, &orders=1,
    // written by the panel) opens it again.
    if (/^\d+$/.test(new URLSearchParams(window.location.search).get("hs_customer_id") || "")) {
      var kit0 = customerPanel();
      if (kit0) kit0.restore(new URLSearchParams(window.location.search));
    }
  }

  // ── Left rail (shared with order placement) ──────────────────────────────
  // The same sidebar as every other page (2026-11-26, on request: "the find
  // orders by product should have the same sidebar as everything else"):
  // built by ../order-placement/rail.js (FbRail.build(), loaded before this
  // script in index.html, mounted early by an inline script there), with
  // Product Lookup marked current. Rail on desktop, bottom bar on phones;
  // styles in ../order-placement/styles.css. It replaces this page's old
  // dark header bar and its Tools menu (as on order placement).
  function initHeader(root, user) {
    window.FbRail.build({
      user: user,
      current: "product-lookup",
      base: "../order-placement/",
    });
  }

  function boot() {
    initApp(document.getElementById("app"));
  }

  // Acting as another rep (?e_user_id=, auth.js): wait for their user.
  if (window.FB_USER) (window.FB_USER_READY || Promise.resolve()).then(boot);
  else window.addEventListener("fb:auth", boot, { once: true });
})();
