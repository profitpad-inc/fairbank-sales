// ===========================================================================
// Fairbank Order Placement, app.js
// ===========================================================================
//
// Keyboard-first order entry, modelled on Eclipse e-term:
//
//   1. Customer: ?e_customer_id=… from the HubSpot customer card, or a
//      search box when the parameter is absent.
//   2. Orders: the customer's recent orders (one opens it) and "New order".
//   3. Ship-to: for a new order on a bill-to, the rep picks a ship-to.
//   4. Order grid: header (branch, ship via, status, dates, PO, notes) and
//      a line chart (product, description, qty, price, ext, stock).
//   5. Place as Bid (Alt+B) or as an Order (Alt+O), confirm, done.
//
// ?e_sorder_id=S123.0001 opens an existing order instead. A Bid can have
// its lines and shipping header changed (Update Bid, Alt+B) and be turned
// into an order (Convert to Order, Alt+O); customers, PO and release stay
// locked. Any order that is not already cancelled can be cancelled; on an
// invoiced order or a printed ticket the Cancel dialog warns the rep to
// call the ship branch first (cancelWarning).
//
// Each line ships from the branch picked on its inventory tiles (default:
// the header's ship branch). Lines on several branches are placed as one
// generation per branch.
//
// Backends (all n8n):
//   e-order-placement/create-order  creates the Eclipse sales order
//   e-order-placement/order         reads an existing order (one generation)
//   e-order-placement/update-bid    changes a bid (lines, header, status)
//   e-order-placement/cancel-order  sets an order's status to Cancel
//   e-order-placement/update-po     changes the PO, shipping instructions
//                                   and internal notes of an order that is
//                                   not a bid, invoiced or cancelled
//   e-order-placement/customer      one call per customer: the customer,
//                                   its bill-to and ship-tos (Eclipse) plus
//                                   HubSpot record ids and coordinates
//   fairbank-product-inquiry        customer search (only when searching),
//                                   product search, price/stock (the same
//                                   flow docs/product-inquiry uses)
//
// Ship via is required and chosen by the rep; terms and blank PO/release
// are filled in server-side by create-order from the Eclipse customer.
//
// The rep (writer, email, territories, default territory, default branch) comes from
// window.FB_USER, set by ../auth.js.
//
// Rendering: full re-render on structural changes (view change, add/remove
// line, product picked); targeted cell updates for prices, stock, and
// totals so typing never loses focus.
// ===========================================================================

(function () {
  "use strict";

  var N8N = "https://n8n.fairbankequipment.com/webhook/";
  var API = {
    createOrder: N8N + "e-order-placement/create-order",
    order: N8N + "e-order-placement/order",
    updateBid: N8N + "e-order-placement/update-bid",
    cancelOrder: N8N + "e-order-placement/cancel-order",
    updatePo: N8N + "e-order-placement/update-po",
    pickUpNow: N8N + "e-order-placement/pick-up-now",
    customer: N8N + "e-order-placement/customer",
    // Every Eclipse field of an order, its ship-to and bill-to, or of a
    // customer and its bill-to; admins only (Raw JSON links, 2026-12-03).
    raw: N8N + "e-order-placement/raw",
    customerOrders: N8N + "e-order-placement/customer-orders",
    orderChangelog: N8N + "e-order-placement/order-changelog",
    orderChangelogComment: N8N + "e-order-placement/order-changelog-comment",
    // Quote PDF made on the n8n server and kept in HubSpot Files (2026-11-27;
    // replaced the HubSpot quote object flows quote / create-quote).
    quotePdf: N8N + "e-order-placement/quote-pdf",
    sendQuote: N8N + "e-order-placement/send-quote",
    // Order confirmation email, once a ticket has printed (2026-11-27).
    sendOrderConfirmation: N8N + "e-order-placement/send-order-confirmation",
    newCustomer: N8N + "e-order-placement/new-customer",
    // HubSpot company only, never Eclipse (2026-11-27).
    newProspect: N8N + "e-order-placement/new-prospect",
    newCustomerCheck: N8N + "e-order-placement/new-customer/check",
    newCustomerOptions: N8N + "e-order-placement/new-customer/options",
    newCustomerAddress: N8N + "e-order-placement/new-customer/address",
    newCustomerBillTos: N8N + "e-order-placement/new-customer/bill-tos",
    settings: N8N + "e-order-placement/settings",
    inquiry: N8N + "fairbank-product-inquiry",
  };
  var HS_COMPANY = "https://app.hubspot.com/contacts/43793456/record/0-2/";
  // Customer panel's Open in Google Maps (2026-12-02): + the address.
  var GMAPS_SEARCH = "https://www.google.com/maps/search/?api=1&query=";
  var HS_DEAL = "https://app.hubspot.com/contacts/43793456/record/0-3/";
  var HS_CONTACT = "https://app.hubspot.com/contacts/43793456/record/0-1/";
  // The contact sidebar's "Open in HubSpot" (2026-12-07, on request: "for
  // just me specifically (becchr, this should not show when i'm "signed in
  // as") i want a link to the HubSpot contact"): BECCHR's own login only;
  // acting as a rep (auth.js sets acting_for) hides it.
  function hsContactLinks() {
    var u = window.FB_USER || {};
    return !u.acting_for && String(u.e_user_id || "").toUpperCase() === "BECCHR";
  }
  // Links back to HubSpot (HS Customer, HS Deal, Open in HubSpot, Open user
  // in HubSpot) show only for the people who can see the Executive Dash
  // (2026-12-02, on request): FbRail.isExec() on the page's user, so an exec
  // acting as another rep sees what that rep sees. Everyone else gets no link.
  function hsLinks() {
    return !!(window.FbRail && FbRail.isExec && FbRail.isExec(window.FB_USER || {}));
  }

  // Raw JSON links (2026-12-03, on request: "for me specifically, can i have
  // a button below 'open in HubSpot' that just opens a new tab displaying the
  // raw JSON response of the full customer? and then add the same button to
  // orders for the full order response"). Only for ADMIN_USERS in rail.js
  // (BECCHR), checked on the page's user like Sales Blitz, so it is hidden
  // while acting as another rep. A click opens a blank tab at once (so the
  // popup blocker lets it through), GETs the webhook fresh (no cache) and
  // shows the answer there, indented. Kinds: "customer" (by Eclipse id; a
  // record with no Eclipse id shows its customers-list row, kept in
  // rawJsonRows by HubSpot id) and "order"; both read the raw-records flow.
  // data-raw-ship (rawShipId()) is no longer read: the flow finds the
  // order's ship-to itself.
  function rawJsonOn() {
    return !!(window.FbRail && FbRail.isAdmin && FbRail.isAdmin(window.FB_USER || {}));
  }
  var rawJsonRows = {};
  function rawJsonAttrs(kind, id, shipId) {
    return 'href="#" data-raw-json="' + esc(kind) + '" data-raw-id="' + esc(id) + '"' +
      (shipId ? ' data-raw-ship="' + esc(shipId) + '"' : "");
  }
  // An order's ship-to id (its bill-to when it has none), for the order's
  // Raw JSON link. ex: state.existing (the open generation).
  function rawShipId(ex) {
    return String((ex && (ex.ship_to_id || ex.bill_to_id)) || "");
  }
  // The tab's page (later on 2026-12-03, on request: "can this be in an
  // editor where i can fold objects?"): a self-contained HTML page, no
  // library, laid out like a code editor (later the same day, on request:
  // "the headerish thing like this, and line numbers", with a VS Code
  // screenshot): one row per line of the indented JSON with its line number,
  // a fold arrow on every object and array (click the arrow or the number),
  // and a sticky header naming the scopes the top line sits in. It opens
  // with the top-level keys folded. Buttons: Expand all, Collapse all, Copy
  // JSON (indented; its lines match the numbers). The data sits in a JSON script tag ("<" escaped) and is
  // only ever written with textContent.
  var RAW_JSON_VIEW_CSS =
    "html,body{height:100%}body{margin:0;display:flex;flex-direction:column;font:13px/20px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#fff;color:#1f2328}" +
    ".bar{flex:none;display:flex;gap:8px;align-items:center;padding:8px 12px;background:#f6f8fa;border-bottom:1px solid #d0d7de}" +
    ".bar b{margin-right:auto;font-weight:600}" +
    "button{font:inherit;padding:1px 10px;border:1px solid #d0d7de;border-radius:6px;background:#fff;color:inherit;cursor:pointer}" +
    "#w{position:relative;flex:1;min-height:0}#t{height:100%;overflow:auto}" +
    "#st{position:absolute;top:0;left:0;right:14px;z-index:2;overflow:hidden;background:#fff;box-shadow:0 2px 4px rgba(0,0,0,.2)}#st:empty{display:none}#st .l{cursor:pointer}#st .h{display:none}" +
    ".l{display:flex;height:20px;white-space:pre;width:max-content;min-width:100%}.l:hover{background:#f6f8fa}" +
    ".g{flex:none;width:6ch;padding-right:1ch;text-align:right;color:#8c959f;user-select:none;cursor:pointer}" +
    ".f{flex:none;width:2ch;text-align:center;color:#8c959f;user-select:none;cursor:pointer}.l:not(.z) .h{display:none}" +
    ".k{color:#0550ae}.s{color:#0a3069}.num{color:#953800}.b{color:#8250df}.n,.h{color:#6e7781}" +
    "@media (prefers-color-scheme:dark){body,#st{background:#0d1117;color:#e6edf3}.bar{background:#161b22;border-color:#30363d}" +
    "button{background:#21262d;border-color:#30363d}.l:hover{background:#161b22}#st{box-shadow:0 2px 4px rgba(0,0,0,.6)}" +
    ".k{color:#79c0ff}.s{color:#a5d6ff}.num{color:#ffa657}.b{color:#d2a8ff}.n,.h{color:#8b949e}}";
  // L: one entry per line of the indented JSON (d depth, p the line that
  // opens its parent, k key; an opener also has o bracket, c its closing
  // line, n child count, z folded). R: the rows. V: the lines now shown, in
  // order (every row is 20px tall, so V[scrollTop / 20] is the top line).
  var RAW_JSON_VIEW_JS =
    "(function(){var data=JSON.parse(document.getElementById('d').textContent);" +
    "var t=document.getElementById('t'),st=document.getElementById('st'),H=20,MAX=6,L=[],R=[],V=[],key='';" +
    "function el(tag,c,x){var e=document.createElement(tag);if(c)e.className=c;if(x!=null)e.textContent=x;return e;}" +
    "function prim(v){if(v===null)return el('span','n','null');var y=typeof v;return el('span',y==='string'?'s':y==='number'?'num':'b',y==='string'?JSON.stringify(v):String(v));}" +
    "function walk(k,v,d,p,last){var comma=last?'':',';var arr=Array.isArray(v);var keys=v&&typeof v==='object'?(arr?v:Object.keys(v)):null;" +
    "if(!keys||!keys.length){L.push({d:d,p:p,k:k,v:v,e:keys?(arr?'[]':'{}'):null,t:comma});return;}" +
    "var i=L.length;var o={d:d,p:p,k:k,o:arr?'[':'{',n:keys.length,a:arr,t:comma};L.push(o);" +
    "for(var j=0;j<keys.length;j++)walk(arr?null:keys[j],arr?v[j]:v[keys[j]],d+1,i,j===keys.length-1);" +
    "o.c=L.length;L.push({d:d,p:p,x:(arr?']':'}')+comma});}" +
    "walk(null,data,0,-1,true);" +
    "function content(o){var s=el('span','x');s.style.paddingLeft=(o.d*2)+'ch';" +
    "if(o.k!=null){s.appendChild(el('span','k',JSON.stringify(o.k)));s.appendChild(document.createTextNode(': '));}" +
    "if(o.x)s.appendChild(document.createTextNode(o.x));" +
    "else if(o.o){s.appendChild(document.createTextNode(o.o));s.appendChild(el('span','h',' '+o.n+(o.a?(o.n===1?' item ':' items '):(o.n===1?' key ':' keys '))+(o.a?']':'}')+o.t));}" +
    "else if(o.e)s.appendChild(document.createTextNode(o.e+o.t));" +
    "else{s.appendChild(prim(o.v));s.appendChild(document.createTextNode(o.t));}return s;}" +
    "function mk(i){var o=L[i];var r=el('div','l');r._i=i;r.appendChild(el('span','g',String(i+1)));r.appendChild(el('span','f',o.o?'\\u25be':''));r.appendChild(content(o));return r;}" +
    "var frag=document.createDocumentFragment();for(var i=0;i<L.length;i++){R.push(mk(i));frag.appendChild(R[i]);}t.appendChild(frag);" +
    "function mark(i,z){L[i].z=z;R[i].classList.toggle('z',z);R[i].children[1].textContent=z?'\\u25b8':'\\u25be';}" +
    "function layout(){V=[];for(var i=0;i<L.length;i++){R[i].style.display='';V.push(i);var o=L[i];if(o.o&&o.z){for(var j=i+1;j<=o.c;j++)R[j].style.display='none';i=o.c;}}key='-';upd();}" +
    "function all(z){for(var i=1;i<L.length;i++)if(L[i].o)mark(i,z);layout();}" +
    "function anc(i){var a=[],p=L[i].p;while(p>0){a.unshift(p);p=L[p].p;}return a;}" +
    // The sticky header: the openers of the scopes around the first line
    // below it (the root brace left out), at most MAX, like an editor's
    // sticky scroll. A click on one scrolls to it.
    "function upd(){var top=Math.floor(t.scrollTop/H),n=0,a=[];" +
    "for(var it=0;it<12;it++){var i=V[top+n];if(i==null){a=[];break;}a=anc(i).slice(0,MAX);if(a.length===n)break;n=a.length;}" +
    "var k=a.join(',');if(k===key)return;key=k;st.textContent='';" +
    "a.forEach(function(i,pos){var r=mk(i);r.children[1].textContent='';r.onclick=function(){t.scrollTop=Math.max(0,(V.indexOf(i)-pos)*H);};st.appendChild(r);});}" +
    "t.addEventListener('scroll',upd);" +
    "t.addEventListener('click',function(e){var c=e.target;if(!c.classList||!(c.classList.contains('g')||c.classList.contains('f')))return;" +
    "var i=c.parentNode._i;if(L[i].o){mark(i,!L[i].z);layout();}});" +
    "for(var q=1;q<L.length;q++)if(L[q].o&&L[q].d===1)mark(q,true);layout();" +
    "document.getElementById('x').onclick=function(){all(false);};" +
    "document.getElementById('c').onclick=function(){all(true);};" +
    "document.getElementById('y').onclick=function(){var b=this;navigator.clipboard.writeText(JSON.stringify(data,null,2)).then(function(){b.textContent='Copied';},function(){b.textContent='Copy failed';});setTimeout(function(){b.textContent='Copy JSON';},1200);};" +
    "})();";
  function rawJsonViewHtml(title, data) {
    return '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + "</title><style>" + RAW_JSON_VIEW_CSS + "</style></head><body>" +
      '<div class="bar"><b>' + esc(title) + '</b><button id="x" type="button">Expand all</button><button id="c" type="button">Collapse all</button><button id="y" type="button">Copy JSON</button></div>' +
      '<div id="w"><div id="st"></div><div id="t"></div></div><script type="application/json" id="d">' + JSON.stringify(data).replace(/</g, "\\u003c") + "<\/script>" +
      "<script>" + RAW_JSON_VIEW_JS + "<\/script></body></html>";
  }
  function rawJsonShow(w, title, text) {
    var out = text;
    var blob;
    try {
      var data = JSON.parse(text);
      out = JSON.stringify(data, null, 2);
      blob = new Blob([rawJsonViewHtml(title, data)], { type: "text/html;charset=utf-8" });
    } catch (e) {
      // not JSON: show it as it came
      blob = new Blob([out], { type: "text/plain;charset=utf-8" });
    }
    try {
      w.location.replace(URL.createObjectURL(blob));
    } catch (e) {
      try { w.document.title = title; w.document.body.innerHTML = "<pre></pre>"; w.document.body.firstChild.textContent = out; } catch (e2) { /* tab closed */ }
    }
  }
  function openRawJson(kind, id, shipId) {
    var title = "Raw JSON: " + kind + " " + id;
    var w = window.open("", "_blank");
    if (!w) return;
    try { w.document.title = title; w.document.body.textContent = "Loading…"; } catch (e) { /* still opens */ }
    if (kind === "customer-row") { rawJsonShow(w, title, JSON.stringify(rawJsonRows[id] || null)); return; }
    // Every Eclipse field (later on 2026-12-03, on request: "fetch literally
    // every field for the 2 customers and the sorder"): the raw-records flow
    // (n8n-flows/raw-records.json, admins only) reads the full Eclipse
    // records. An order answers { ship_to, bill_to, order, request }, a
    // customer { customer, bill_to, request }. Eclipse wraps each record as
    // { metadata, results: [record] }; a single result is shown as the record.
    var u = new URL(API.raw);
    u.searchParams.set(kind === "order" ? "e_sorder_id" : "e_customer_id", id);
    fetch(u.toString()).then(function (res) { return res.text(); }).then(function (text) {
      try {
        var d = JSON.parse(text);
        ["ship_to", "customer", "bill_to", "order"].forEach(function (k) {
          var v = d && d[k];
          if (v && Array.isArray(v.results) && v.results.length === 1) d[k] = v.results[0];
        });
        // Shown as "sorder" (2026-12-03, on request); the flow still sends
        // "order". Rebuilt key by key so it keeps its place.
        if (d && typeof d === "object" && !Array.isArray(d) && "order" in d) {
          var named = {};
          Object.keys(d).forEach(function (k) { named[k === "order" ? "sorder" : k] = d[k]; });
          d = named;
        }
        text = JSON.stringify(d);
      } catch (e) { /* not JSON: show it as it came */ }
      rawJsonShow(w, title, text);
    }, function (err) {
      rawJsonShow(w, title, JSON.stringify({ error: (err && err.message) || "Request failed" }));
    });
  }
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("[data-raw-json]");
    if (!a) return;
    e.preventDefault();
    if (rawJsonOn()) openRawJson(a.getAttribute("data-raw-json"), a.getAttribute("data-raw-id"), a.getAttribute("data-raw-ship") || "");
  });

  // Account application forms (GoSuppli, 2026-12-02, on request): one for a
  // cash account without credit terms, one for a credit terms application.
  // Only for a bill-to with no credit limit (noCreditLimit()): in the
  // Customers panel's links once its customer data loads, and in a hover
  // popup on the order page's Bill to card in place of credit available.
  // No credit limit: no Eclipse / AR credit limit, or one of $0 or less.
  function noCreditLimit(bt) {
    var m = bt && bt.credit_limit;
    return !m || m.value == null || !isFinite(m.value) || m.value <= 0;
  }
  var ACCOUNT_FORMS = [
    ["Cash account form", "https://customer.gosuppli.com/fairbankequipment/credit_app/cash-account-activation-form"],
    ["Credit application", "https://customer.gosuppli.com/fairbankequipment/credit_app/default-credit-app"],
  ];
  // The info icon after a dotted label that opens a popup (.fop-credit).
  var INFO_ICON = '<svg class="fop-credit__icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
    '<path d="M8 7.2v4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="4.9" r="1" fill="currentColor"/></svg>';
  function accountFormLinksHtml(cls) {
    return ACCOUNT_FORMS.map(function (f) {
      return '<a class="' + cls + '" target="_blank" rel="noopener" href="' + f[1] + '">' + f[0] + EXT_ICON + "</a>";
    }).join("");
  }

  // External-link icon (HubSpot's ExternalLink glyph), after every link that
  // opens in a new tab. Sized and coloured by .fop-ext in styles.css.
  var EXT_ICON = '<svg class="fop-ext" role="img" aria-label="Link opens in a new window" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" focusable="false">' +
    '<path d="M13.31 20.69c-.29 0-.58-.11-.81-.33a1.14 1.14 0 0 1 0-1.62L27.04 4.2c.45-.45 1.17-.45 1.62 0s.45 1.17 0 1.62L14.12 20.36c-.22.22-.52.33-.81.33"></path>' +
    '<path d="M27.86 15.29c-.63 0-1.14-.51-1.14-1.14v-8h-8a1.14 1.14 0 1 1 0-2.28h9.14c.63 0 1.14.51 1.14 1.14v9.14c0 .63-.51 1.14-1.14 1.14M23.29 29H5c-.63 0-1.14-.51-1.14-1.14V9.57c0-.63.51-1.14 1.14-1.14h9.14a1.14 1.14 0 1 1 0 2.28h-8v16h16v-8a1.14 1.14 0 1 1 2.28 0v9.14c0 .63-.51 1.14-1.14 1.14Z"></path></svg>';

  // Branch ids and names, same list as the v1 inventory flow.
  var BRANCHES = [
    ["1", "Wichita"], ["2", "Grand Island"], ["3", "Yankton"], ["4", "El Reno"],
    ["5", "Grain Valley"], ["6", "Garden City"], ["7", "Caldwell"], ["8", "Evans"],
    ["9", "Brush"], ["12", "Pasco"], ["14", "Stockton"], ["15", "Fresno"],
    ["16", "Salinas"], ["17", "Yuma"],
  ];

  // Branch GPS coordinates, copied from BRANCH_COORDS in the v1 inventory
  // flow (eclipseInventoryLookup.js), for ship-to → branch distances.
  var BRANCH_COORDS = {
    "1":  [37.6369, -97.3503],  "2":  [40.8755, -98.3492],  "3":  [42.8943, -97.4106],
    "4":  [35.5335, -97.9549],  "5":  [39.0189, -94.2255],  "6":  [37.9546, -100.8354],
    "7":  [43.6749, -116.7025], "8":  [40.3775, -104.7214], "9":  [40.2694, -103.6214],
    "12": [46.2378, -119.0906], "14": [37.9392, -121.3115], "15": [36.6975, -119.7423],
    "16": [36.6433, -121.5898], "17": [32.6841, -114.5683],
  };

  // Straight-line ("as the crow flies") miles, same haversine as v1.
  function milesBetween(lat1, lng1, lat2, lng2) {
    var R = 3958.8;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLng = (lng2 - lng1) * Math.PI / 180;
    var a = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.pow(Math.sin(dLng / 2), 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // [label, value]. The first 9 are the common ones.
  var SHIP_VIAS = [
    ["SEE INSTRUCTION", "SEE INSTRUCTION"], ["SALESMAN DELIVERY", "SALESMAN DELIVR"], ["CPU PICK UP", "CPU PICK UP"],
    ["UPS", "UPS"], ["BW BEST WAY", "BW BEST WAY"], ["OT OUR TRUCK", "OT OUR TRUCK"],
    ["FEDEX AIR", "FEDEX AIR"], ["FEDEX FRT", "FEDEX FRT"], ["FEDEX GRD", "FEDEX GRD"],
    ["ACI", "ACI"], ["ARCBEST", "ARCBEST"], ["ASAP EXPRESS", "ASAP EXPRESS"],
    ["ASAP EXPRESS CC", "ASAP EXPRESS CC"], ["BC FREIGHTWAYS", "BC FREIGHTWAYS"], ["BEAVER", "BEAVER"],
    ["BW BEST WAY CC", "BW BEST WAY CC"], ["CAPITAL EXPRESS", "CAPITAL EXPRESS"],
    ["CC COMMON CARRY", "CC COMMON CARRY"], ["CHIEF", "CHIEF"], ["CON-WAY", "CON-WAY"],
    ["CORE CREDIT", "CORE CREDIT"], ["COUNTER SALE", "COUNTER SALE"], ["COUNTER SALE CC", "COUNTER SALE CC"],
    ["CPU PICK UP CC", "CPU PICK UP CC"], ["CPU SET OUTSIDE", "CPU SET OUTSIDE"], ["CPU-BR-AG", "CPU-BR-AG"],
    ["CREDIT MEMO", "CREDIT MEMO"], ["CROSS COUNTRY", "CROSS COUNTRY"], ["CS SHIP TICKET", "CS SHIP TICKET"],
    ["CS SHIPTICKET CC", "CS SHIPTICKET CC"], ["DAYTON FREIGHT", "DAYTON FREIGHT"], ["DELIVER", "DELIVER"],
    ["DELIVERY CC", "DELIVERY CC"], ["DORHN", "DORHN"], ["DUGAN", "DUGAN"],
    ["EAGLE GLOBAL LOG", "EAGLE GLOBAL LOG"], ["ESTES", "ESTES"], ["FOODMASTER", "FOODMASTER"],
    ["FOODMASTER LOGIS", "FOODMASTER LOGIS"], ["GI CONT CARRIER", "GI CONT CARRIER"],
    ["GO-FER IT EXPRES", "GO-FER IT EXPRES"], ["HI - HENRY IND", "HI - HENRY IND"],
    ["HVH TRANSPORT", "HVH TRANSPORT"], ["JOBBOX", "JOBBOX"], ["JOBBOX CC", "JOBBOX CC"],
    ["MAGNUM FREIGHT", "MAGNUM FREIGHT"], ["METRO", "METRO"], ["MIDWEST MOTOR", "MIDWEST MOTOR"],
    ["MIDWEST TRANSFER", "MIDWEST TRANSFER"], ["OLD DOMINION", "OLD DOMINION"], ["PANAMA", "PANAMA"],
    ["PPI", "PPI"], ["PREPAID", "PREPAID"], ["PRICE", "PRICE"], ["QUOTE / BID", "QUOTE / BID"],
    ["R&L CARRIERS", "R&L CARRIERS"], ["RAC TRANSPORT", "RAC TRANSPORT"], ["SAIA", "SAIA"],
    ["SALESMAN DELIVERY CC", "SALESMAN DELI CC"], ["SERVICE CALL", "SERVICE CALL"], ["SPEE-DEE", "SPEE-DEE"],
    ["SPEE-DEE CC", "SPEE-DEE CC"], ["UPS CC", "UPS CC"], ["UPS COLLECT", "UPS COLLECT"],
    ["UPS FREIGHT", "UPS FREIGHT"], ["UPS RED SAVER", "UPS RED SAVER"], ["UPS RESIDENTIAL", "UPS RESIDENTIAL"],
    ["UPS.BLUE", "UPS.BLUE"], ["UPS.RED", "UPS.RED"], ["US ROAD", "US ROAD"],
    ["VENDOR DIRECT", "VENDOR DIRECT"], ["WCPU WILL CPU", "WCPU WILL CPU"], ["WEEKLY", "WEEKLY"],
    ["XPO", "XPO"], ["UPS.RED CC", "UPS.RED CC"], ["PONY EXPRESS", "PONY EXPRESS"],
    ["WC WILL CALL", "WC WILL CALL"], ["SHOP ASSEMBLY", "SHOP ASSEMBLY"], ["OVERNIGHT", "OVERNIGHT"],
  ];
  var COMMON_SHIP_VIAS = 9;

  // The label a ship via value shows with (SALESMAN DELI CC shows as
  // "SALESMAN DELIVERY CC"); the value itself when it is not in the list.
  function viaLabel(v) {
    var o = SHIP_VIAS.filter(function (x) { return x[1] === v; })[0];
    return o ? o[0] : String(v || "");
  }

  // Recommended ship vias (values) by the bill-to's terms, shown first in
  // a "Recommended" group (2026-10-28): credit card terms (CC_TERMS) and
  // credit customers (NET_TERMS). Any other terms keep the Common group.
  var CC_SHIP_VIAS = [
    "SEE INSTRUCTION", "SALESMAN DELIVR", "SALESMAN DELI CC", "CPU PICK UP", "CPU PICK UP CC",
    "UPS", "UPS CC", "BW BEST WAY", "BW BEST WAY CC", "OT OUR TRUCK", "WCPU WILL CPU",
  ];
  var CREDIT_SHIP_VIAS = [
    "SEE INSTRUCTION", "SALESMAN DELIVR", "CPU PICK UP", "UPS", "BW BEST WAY", "OT OUR TRUCK", "WCPU WILL CPU",
  ];

  // SALESMAN DELI CC is only offered at ship branch 8 (2026-11-02): with a
  // product line on any other branch it is grayed out in the ship via list
  // and left out of the Recommended group (deliCcOff()).
  var DELI_CC_SHIP_VIA = "SALESMAN DELI CC";
  var DELI_CC_BRANCH = "8";

  // A ship via whose last 2 characters are "CC" adds a 3% credit card
  // surcharge to the subtotal area (display only; nothing extra is sent
  // to Eclipse).
  var CC_SHIP_VIA = /CC$/;
  var CC_SURCHARGE = 0.03;

  // Order statuses, in the order reps asked for: the common ones first,
  // then the rest alphabetically. Values are the Eclipse orderStatus enum.
  // "Vendor Direct" is Eclipse's "Direct" status (the enum has no
  // separate VendorDirect value). Bid is not here: Place as Bid (Alt+B)
  // is the only way to place a bid.
  var ORDER_STATUSES = [
    ["Ship When Complete", "ShipWhenComplete"],
    ["Ship When Available", "ShipWhenAvailable"],
    ["Ship When Specified", "ShipWhenSpecified"],
    ["Ship Item Complete", "ShipItemComplete"],
    ["Vendor Direct", "Direct"],
    // Hidden for now at the user's request; add back here when needed:
    // ["Call When Available", "CallWhenAvailable"],
    // ["Call When Complete", "CallWhenComplete"],
    // ["Call When Specified", "CallWhenSpecified"],
    // ["Pick Up Now", "PickUpNow"],
    // ["Ship Ticket", "ShipTicket"],
  ];

  // Labels for every Eclipse orderStatus an existing order can have.
  var STATUS_LABELS = {
    Bid: "Bid", ShipWhenComplete: "Ship When Complete", ShipWhenAvailable: "Ship When Available",
    ShipWhenSpecified: "Ship When Specified", ShipItemComplete: "Ship Item Complete", Direct: "Vendor Direct",
    CallWhenAvailable: "Call When Available", CallWhenComplete: "Call When Complete",
    CallWhenSpecified: "Call When Specified", PickUpNow: "Pick Up Now", ShipTicket: "Ship Ticket",
    Invoice: "Invoiced", Cancel: "Cancelled",
  };

  function statusLabel(s) { return STATUS_LABELS[s] || s || "Unknown"; }

  // Pick Up Now: first (and the default) in Place Order and Convert to Order
  // when every line is in stock at the ship branch; the rep then picks a
  // printer at that branch, and the order is invoiced and its ticket printed.
  var PICK_UP_NOW = ["Pick Up Now", "PickUpNow"];
  // Eclipse's change log entry once the ticket has printed, e.g. ' Printed
  // Ship Ticket on printer "15-Shipping" using "Automatically Select".'
  var PRINTED_RE = /^Printed .*Ticket on printer/i;

  // Printers by ship branch id: [printerId, printerName, show], from the
  // user's 2026-10-28 table. show: omitted = "yes"; "default" = picked when
  // the printer box opens; "hidden" = "no", listed only with
  // ?showAllPrinters=true.
  var PRINTERS = {
    "1": [[17, "01-CanonOFC-LP1", "hidden"], [23, "01-CFO-LP8", "hidden"], [29, "01-Sales1-LP15"], [33, "01-Purchasing-LP44", "hidden"], [38, "01-ReceivingLaser-LP46", "hidden"], [48, "01-WHSEOffice1-LP45", "hidden"], [55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16", "default"], [86, "01-Starship", "hidden"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "2": [[55, "09-Laser1-LP36"], [57, "02-GI Laser-LP6"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping", "default"], [78, "05-Shipping"], [79, "03-Shipping"], [84, "02-Office-HP", "hidden"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "3": [[49, "03-Laser1-LP12", "hidden"], [55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping", "default"], [81, "03-Counter"], [85, "01-Warehouse1-LP16", "hidden"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "4": [[3, "04-Laser1-LP19", "hidden"], [50, "04-CTR", "hidden"], [55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping", "default"], [97, "17-Shipping"]],
    "5": [[51, "05-Laser1-LP21"], [55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping", "default"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "6": [[52, "06-Laser1-LP27"], [55, "09-Laser1-LP36"], [59, "06-Shipping", "default"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "7": [[53, "07-Office1-LP24"], [55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping", "default"], [92, "07-Counter"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "8": [[55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [89, "08-Shipping"], [90, "08-Counter", "default"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "9": [[55, "09-Laser1-LP36", "default"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "12": [[55, "09-Laser1-LP36"], [58, "12-Reports1-Lp34", "hidden"], [59, "06-Shipping"], [65, "12-Shipping", "default"], [67, "14-Shipping"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "14": [[55, "09-Laser1-LP36"], [59, "06-Shipping"], [61, "14-Counter"], [65, "12-Shipping"], [67, "14-Shipping", "default"], [68, "14-BudOffice", "hidden"], [69, "14-Accounting2", "hidden"], [72, "15-Shipping"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [82, "14-EdOffice", "hidden"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [95, "Brothers Model HL-L6200DW", "hidden"], [97, "17-Shipping"]],
    "15": [[55, "09-Laser1-LP36"], [59, "06-Shipping"], [65, "12-Shipping"], [67, "14-Shipping"], [71, "15-ManagerOffice", "hidden"], [72, "15-Shipping", "default"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [83, "Fresno Counter"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "16": [[55, "09-Laser1-LP36"], [59, "06-Shipping"], [62, "16-Warehouse"], [63, "16-Marlon", "hidden"], [65, "12-Shipping"], [67, "14-Shipping"], [72, "15-Shipping"], [76, "16-Counter", "default"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping"]],
    "17": [[55, "09-Laser1-LP36"], [59, "06-Shipping"], [62, "16-Warehouse"], [65, "12-Shipping"], [66, "17-Counter"], [67, "14-Shipping"], [72, "15-Shipping"], [73, "17-IP50-HPColorLaserJetProMFPM479", "hidden"], [74, "17-IP42-HPPageWidePro", "hidden"], [75, "17-IP114", "hidden"], [77, "02-Shipping"], [78, "05-Shipping"], [79, "03-Shipping"], [85, "01-Warehouse1-LP16"], [90, "08-Counter"], [91, "07-Shipping"], [94, "04- Shipping"], [97, "17-Shipping", "default"]],
  };

  // Net terms (NET15D, NET30D, ...): the only bill-tos customer-lookup runs
  // an AR inquiry for, and the only ones whose card shows credit available.
  var NET_TERMS = /^NET\d+D$/i;
  // Credit card terms: COD.CC and COD.CO.CHECK (the user, 2026-10-28).
  var CC_TERMS = /^COD\.(CC|CO\.CHECK)$/i;

  // Lost reasons for the Cancel dialog (the user, 2026-10-29), sent as
  // lost_reason; cancel-order saves it on the HubSpot deal property
  // lost_reason, with the details (CANCEL_DETAILS_MIN characters at least)
  // as closed_lost_reason.
  var LOST_REASONS = [
    "Competitor had Better Solution",
    "Competitor had Relationship",
    "Decision Timeline",
    "Duplicate",
    "Price",
    "Missed Deadline",
    "Availability",
    "Project Cancelled",
    "Shipping Cost too High",
    "Unresponsive",
  ];
  var CANCEL_DETAILS_MIN = 5;

  // HubSpot user property maximum_price_decrease → minimum markup on unit
  // cost (markupFloor()). 0 means cost + $0.01. Blank or anything else: 15%.
  var MARKUP_FLOORS = {
    "15pct_over_cost": 0.15,
    "12pct_over_cost": 0.12,
    "1cent_over_cost": 0,
  };

  // Grid columns that hold an input, in keyboard order.
  var COLS = ["product", "qty", "price"];

  // ── Helpers ──────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // A failed Place / Update / Cancel. Eclipse refuses any change (403) while
  // someone has the order open; that one gets a plain-English message instead
  // of the raw error. Anything else keeps the raw text and the failing step.
  function placeErrorFrom(err) {
    var m = /Not allow(?:ed)? to edit .*?order ID:\s*([A-Z0-9]+(?:\.\d+)?)\.?\s*Order is being edited by\s*([A-Za-z0-9_.-]+)/i.exec(err.message || "");
    if (m) return { lockedBy: m[2], orderId: m[1] };
    return err.message + (err.data && err.data.step ? " (step: " + err.data.step + ")" : "");
  }

  function placeErrorHtml(pe) {
    if (!pe) return "";
    if (typeof pe === "string") return '<div class="fop-alert fop-alert--error">' + esc(pe) + "</div>";
    return '<div class="fop-alert fop-alert--warning fop-alert--lock">' +
      '<div class="fop-alert__title">' + esc(pe.orderId) + " is open in Eclipse by " + esc(pe.lockedBy) + "</div>" +
      "<div>Eclipse won't accept changes while someone else has the order open. Ask " + esc(pe.lockedBy) +
      " to close it, then try again. Your edits are still here.</div>" +
      '<div class="fop-alert__note">Some changes may already have saved before Eclipse stopped the update.</div>' +
      "</div>";
  }

  // Unit prices keep Eclipse's third decimal when there is one (183.619).
  function unitText(v) {
    if (v == null || !isFinite(v)) return "";
    var n = Math.round(Number(v) * 1000) / 1000;
    return Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 ? n.toFixed(3) : n.toFixed(2);
  }

  function unitMoney(v) {
    if (v == null || !isFinite(v)) return "-";
    var t = unitText(v).split(".");
    t[0] = t[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return "$" + t.join(".");
  }

  function money(v) {
    if (v == null || !isFinite(v)) return "-";
    var parts = Number(v).toFixed(2).split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return "$" + parts.join(".");
  }

  // Local date as YYYY-MM-DD (Eclipse validates dates in US Central, so a
  // UTC-based toISOString can land on the wrong day).
  // weekdayOnly pushes a Saturday or Sunday forward to Monday.
  function isoDate(offsetDays, weekdayOnly) {
    var d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    if (weekdayOnly) {
      if (d.getDay() === 6) d.setDate(d.getDate() + 2);
      else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
    }
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  // "17 - YUMA (YUMA, AZ)" → "17"; "17" → "17"
  function branchIdOf(v) {
    var s = String(v == null ? "" : v).trim();
    if (/^\d+$/.test(s)) return s;
    var m = s.match(/^(\d+)\s*-/);
    return m ? m[1] : "";
  }

  // timeoutMs: give up after that long and explain the failure. Order lookup
  // and customer lookup stop their own run after 12 seconds when Eclipse does
  // not answer (workflow executionTimeout); n8n then answers 500, which the
  // flows never send themselves, so a 500 means the Eclipse API is down.
  // No answer at all by timeoutMs, or a network error, means n8n is not
  // reachable.
  function getJson(url, params, timeoutMs) {
    var u = new URL(url);
    Object.keys(params || {}).forEach(function (k) {
      if (params[k] != null && params[k] !== "") u.searchParams.set(k, params[k]);
    });
    if (!timeoutMs) return fetch(u.toString()).then(readJson);
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctl && setTimeout(function () { ctl.abort(); }, timeoutMs);
    return fetch(u.toString(), ctl ? { signal: ctl.signal } : {}).then(readJson).catch(function (err) {
      if (err && err.status === 500) throw new Error(ECLIPSE_DOWN_MSG);
      if (err && err.name === "AbortError") throw new Error("Can't reach n8n (no answer after " + Math.round(timeoutMs / 1000) + " seconds). Check your internet connection and try again. If the issue persists, please email " + SUPPORT_EMAIL + ".");
      // fetch rejects with a TypeError when the request never reaches n8n.
      if (err && err.name === "TypeError") throw new Error("Can't reach n8n. Check your internet connection and try again. If the issue persists, please email " + SUPPORT_EMAIL + ".");
      throw err;
    }).finally(function () { clearTimeout(timer); });
  }

  // # Last-answer cache (2026-11-27, performance): the Executive Dash and the
  // Project Harvest reports show the last answer for the same filters at once
  // (from this tab's sessionStorage, at most 15 minutes old, the same as the
  // warehouse refresh), then fetch fresh numbers behind it. Keys include every
  // request parameter, e_user_id too, so acting as another rep never shows
  // someone else's answer. Storage errors (private mode, full) just skip it.
  var VIEW_CACHE_PREFIX = "fb-view-cache:";
  var VIEW_CACHE_MS = 15 * 60 * 1000;
  function viewCacheKey(name, params) { return VIEW_CACHE_PREFIX + name + ":" + JSON.stringify(params); }
  function viewCacheGet(key) {
    try {
      var raw = window.sessionStorage.getItem(key);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.d || Date.now() - o.t > VIEW_CACHE_MS) return null;
      return o.d;
    } catch (e) { return null; }
  }
  function viewCacheSet(key, data) {
    var raw;
    try { raw = JSON.stringify({ t: Date.now(), d: data }); } catch (e) { return; }
    try { window.sessionStorage.setItem(key, raw); return; } catch (e) { /* full: clear ours below */ }
    try {
      for (var i = window.sessionStorage.length - 1; i >= 0; i--) {
        var k = window.sessionStorage.key(i);
        if (k && k.indexOf(VIEW_CACHE_PREFIX) === 0) window.sessionStorage.removeItem(k);
      }
      window.sessionStorage.setItem(key, raw);
    } catch (e) { /* not saved */ }
  }

  // # GET cache, 5 minutes (2026-11-30, on request: "the browser doesn't
  // cache orders right now, but it should (5 min ttl)"). Used for the orders
  // list's two loads (customer, customer-orders) so reopening a customer's
  // orders, and the Customers panel's pre-load, answer at once. Kept in this
  // tab's sessionStorage, which the Customers page and its orders frame share
  // (same origin, same tab); other tabs keep their own. A request already on
  // its way is shared too (on the top same-origin window), so a pre-load and
  // the frame never fetch the same thing twice. Keys include the page's
  // e_user_id, so acting as another rep never reuses someone else's answer.
  // Every POST (postJson: orders, bids, cancels, new customers, edits)
  // clears it, so this tab never shows a list from before its own change.
  var GET_CACHE_PREFIX = "fb-get-cache:";
  var GET_CACHE_MS = 5 * 60 * 1000;
  function getCacheKey(url, params) {
    var uid = (window.FB_USER && window.FB_USER.e_user_id) || "";
    return GET_CACHE_PREFIX + uid + "|" + url + "|" + JSON.stringify(params || {});
  }
  function getCacheRead(key) {
    try {
      var raw = window.sessionStorage.getItem(key);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || Date.now() - o.t > GET_CACHE_MS) { window.sessionStorage.removeItem(key); return null; }
      return o.d;
    } catch (e) { return null; }
  }
  function getCacheWrite(key, data) {
    var raw;
    try { raw = JSON.stringify({ t: Date.now(), d: data }); } catch (e) { return; }
    try { window.sessionStorage.setItem(key, raw); return; } catch (e) { /* full: drop ours and retry */ }
    getCacheClear();
    try { window.sessionStorage.setItem(key, raw); } catch (e) { /* not saved */ }
  }
  function getCacheClear() {
    try {
      for (var i = window.sessionStorage.length - 1; i >= 0; i--) {
        var k = window.sessionStorage.key(i);
        if (k && k.indexOf(GET_CACHE_PREFIX) === 0) window.sessionStorage.removeItem(k);
      }
    } catch (e) { /* nothing cached */ }
    var fl = getInflight();
    Object.keys(fl).forEach(function (k) { delete fl[k]; });
  }
  // Requests on their way, on the top same-origin window (the Customers page
  // when framed in it), so the frame can join the page's pre-load.
  function getInflight() {
    var w = window;
    try { if (window.parent !== window && window.parent.location.origin === window.location.origin) w = window.parent; } catch (e) { /* cross-site parent */ }
    try { return w.__fbGetInflight || (w.__fbGetInflight = {}); } catch (e) { return window.__fbGetInflight || (window.__fbGetInflight = {}); }
  }
  // getJson with the 5 minute cache. Each caller gets its own copy (callers
  // add fields to the answer).
  function cachedGetJson(url, params, timeoutMs) {
    var key = getCacheKey(url, params);
    var hit = getCacheRead(key);
    if (hit) return Promise.resolve(hit);
    var fl = getInflight();
    if (!fl[key]) {
      fl[key] = getJson(url, params, timeoutMs).then(function (d) {
        // a POST since this left clears fl: then the answer may be stale
        if (fl[key] === p) getCacheWrite(key, d);
        return JSON.stringify(d);
      });
      var p = fl[key];
      var done = function () { if (fl[key] === p) delete fl[key]; };
      p.then(done, done);
    }
    return fl[key].then(function (s) { return JSON.parse(s); });
  }

  // Order and customer loads behind the "Loading…" spinner (3 seconds more
  // than the flows' own 12 second timeout).
  var LOAD_TIMEOUT_MS = 15000;
  var SUPPORT_EMAIL = "chris.becher@profitpad.com";
  var ECLIPSE_DOWN_MSG = "The Eclipse API is down temporarily, please try again in a minute. If the issue persists, please email " + SUPPORT_EMAIL + ".";

  // The orders list's two loads, through the 5 minute cache: shared by order
  // placement (resolveCustomer, fetchOrders) and the Customers panel's
  // pre-load (cuPreload), so both build the same cache keys.
  function loadCustomerData(id) {
    return cachedGetJson(API.customer, { e_customer_id: String(id) }, LOAD_TIMEOUT_MS);
  }
  function loadOrdersData(billToId) {
    return cachedGetJson(API.customerOrders, { e_customer_id: String(billToId) });
  }

  function postJson(url, body) {
    // Any change may move the orders list: drop the 5 minute GET cache
    // before and after (a GET that lands meanwhile is not kept).
    getCacheClear();
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(readJson).then(function (d) { getCacheClear(); return d; }, function (err) { getCacheClear(); throw err; });
  }

  function readJson(res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok || (data && data.error && !data.success)) {
        var err = new Error((data && data.error) || ("Server error (status " + res.status + ")"));
        err.data = data;
        err.status = res.status;
        throw err;
      }
      return data;
    });
  }

  // product-inquiry returns error_message as a JSON string from Eclipse.
  function inquiryError(data) {
    if (!data || (!data.error_message && data.unit_price !== "error" && data.stock_info !== "error")) return null;
    var msg = "Pricing lookup failed.";
    if (data.error_message) {
      try {
        var parsed = JSON.parse(data.error_message);
        var first = parsed && parsed.errors && parsed.errors[0];
        if (first && first.message) msg = first.message;
      } catch (e) { msg = String(data.error_message); }
    }
    return msg;
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  // URL params, tolerating "?" used in place of "&" between parameters
  // (e.g. ?e_customer_id=1?e_product_ids=2 or a trailing "?").
  function readParams() {
    var q = window.location.search.replace(/^\?/, "").replace(/\?/g, "&");
    return new URLSearchParams(q);
  }

  // Shortcut modifier: Control on a Mac (Option+I / Option+N are accent dead
  // keys there and type "ˆ" / "˜" whatever the page does), Alt elsewhere.
  var isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  function altKey(letter) { return (isMac ? "\u2303" : "Alt+") + letter; }
  function isShortcutMod(e) { return isMac ? e.ctrlKey && !e.altKey && !e.metaKey : e.altKey && !e.ctrlKey && !e.metaKey; }

  // Rewrite one query param (null removes it). Also normalizes a URL that
  // used "?" between params into a proper "&"-joined query. Keeps the
  // entry's history state (syncHistory in initApp).
  function setUrlParam(key, value) {
    var p = readParams();
    if (value == null) p.delete(key); else p.set(key, value);
    var q = p.toString().replace(/%2C/gi, ",");
    window.history.replaceState(window.history.state, "", window.location.pathname + (q ? "?" + q : "") + window.location.hash);
  }

  // ?e_product_ids=106331,110723&quantities=50,1 → [{id, qty}]. Missing or
  // invalid quantities default to 1; non-numeric ids are skipped.
  function productsFromParams(params) {
    var ids = String(params.get("e_product_ids") || "").split(",").map(function (x) { return x.trim(); });
    var qtys = String(params.get("quantities") || "").split(",").map(function (x) { return x.trim(); });
    var out = [];
    ids.forEach(function (id, i) {
      if (!/^\d+$/.test(id)) return;
      var n = Math.round(Number(qtys[i]));
      out.push({ id: id, qty: isFinite(n) && n > 0 ? n : 1 });
    });
    return out;
  }

  // ── App ──────────────────────────────────────────────────────────────────

  function initApp(root) {
    var user = window.FB_USER || {};
    var header = initHeader(root, user);
    var feedback = feedbackNote(root);
    // No HS Deal / HS Customer / Raw JSON in the sidebar (2026-12-07, on
    // request: "they shouldn't be in the sidebar"); the rail's hdr-links
    // slot stays empty.
    function paintHeader() {
      // The feedback note only on a new or existing order.
      feedback.show(state.view === "order");
      // In the Settings panel, which initHeader() moves to <body>.
      document.querySelector('[data-cell="hdr-feedback"]').href =
        feedbackUrl(user, pricingCustomerId(), state.existing && state.existing.e_sorder_id);
      // Framed in the Customers orders panel: tell it which view is showing,
      // so an order (new or existing) and its done page get the whole
      // screen right of the sidebar (2026-11-26, on request). fopModal: a
      // dialog is open, so the parent dims its drawer × like the rest of the
      // page (2026-11-30, on request; render() sets fop-modal-open first).
      if (document.documentElement.classList.contains("fop-embed")) {
        try {
          window.parent.postMessage({ fopView: state.view, fopModal: document.documentElement.classList.contains("fop-modal-open") }, window.location.origin);
        } catch (err) { /* parent gone */ }
      }
    }
    // Framed in the Customers orders panel: the parent asks this before Back
    // closes the panel, so an unsaved order is not lost without a prompt.
    if (fopEmbedded()) {
      window.fopCanLeave = function () {
        return !(state.view === "order" || (state.view === "shipto" && state.keepOrder)) || confirmLeave();
      };
    }
    // Sidebar mark, Search and Order placement: the customer search in
    // place (leaving an order with unsaved changes asks first, as Exit
    // does), its box focused. A Cmd / Ctrl / Shift / middle click keeps the
    // plain link, so it opens a fresh page in a new tab or window. The phone
    // bottom bar's Search (.fop-tabbar) does the same.
    document.addEventListener("click", function (e) {
      var a = e.target.closest('.fop-rail [data-side="home"], .fop-rail [data-side="search"], .fop-tabbar [data-side="search"]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
      e.preventDefault();
      if ((state.view === "order" || (state.view === "shipto" && state.keepOrder)) && !confirmLeave()) return;
      goToCustomerSearch();
      var box = root.querySelector("#fop-customer-search");
      if (box) box.focus();
    });
    // Layout variant: <main id="app" data-layout="side"> (side.html)
    // shows stock + qty breaks for every line in a box to the
    // right of the lines, open by default. data-layout="details"
    // (details.html) has no box: a Details button on each line opens a dialog
    // with its stock, qty breaks and comment. index.html (the default) has no
    // data-layout and shows stock, qty breaks and the comment in a strip under the
    // focused line.
    var layout = root.getAttribute("data-layout") || "inline";
    var sideLayout = layout === "side";
    var detailsLayout = layout === "details";
    var inlineLayout = !sideLayout && !detailsLayout;
    var params = readParams();
    var urlProducts = productsFromParams(params);
    loadShipViaSettings();
    // ?e_customer_id with both e_product_ids and quantities skips the orders
    // list once and starts a new order with those lines.
    // &new_order=1 does the same without products: the new-customer page
    // sends it after a ship-to was added because New order found none.
    var urlAutoNew = (!!(params.get("e_product_ids") && params.get("quantities")) && urlProducts.length > 0) ||
      params.get("new_order") === "1";
    if (params.get("new_order")) setUrlParam("new_order", null);
    // ?e_sorder_id with showChangelog=true opens the change log once the
    // order has loaded (render keeps the param in step with the dialog).
    var urlShowLog = params.get("showChangelog") === "true" && !!params.get("e_sorder_id");
    // ?showAllPrinters=true: the Pick Up Now printer box also lists the ship
    // branch's "hidden" printers (show "no" in the user's table).
    var urlAllPrinters = params.get("showAllPrinters") === "true";
    // &ship_to=<id> (Clone order, 2026-11-06): the new order goes straight
    // to that ship-to, even when it is a bill-to that would show the picker.
    var urlShipTo = params.get("ship_to") || "";
    if (urlShipTo) setUrlParam("ship_to", null);

    var state = {
      view: "customer",          // customer | loading | orders | shipto | order | done | error
      error: null,
      customerId: params.get("e_customer_id") || "",
      customer: null,            // /customer response
      shipTo: null,              // chosen ship-to { e_customer_id, name, address }
      header: null,              // order header values
      lines: [],                 // [{ key, productId, description, qty, price, priceOverride, quote }]
      customModal: null,         // { r (-1 = new), at, draft, errors }: "Custom line" dialog
      focus: { r: 0, c: 0 },     // last focused grid cell
      placing: false,
      confirm: null,             // { mode: "bid" | "order" }
      placeError: null,
      result: null,
      orderId: params.get("e_sorder_id") || "",
      existing: null,            // the open generation of an existing order (+ order-level fields)
      order: null,               // full /order response: every generation of the open order
      genEdits: {},              // generation_id → { lines, focus, dirty }: unsaved edits per tab
      ordersList: null,          // { billTo, loading, error, data } from customer-orders
      listCustomer: null,        // { id, data }: the customer the orders list was opened for (Exit returns to it)
      ordersShipToOnly: true,    // orders list: only the picked ship-to's orders
      logModal: false,           // "Change log" dialog open
      logGenOnly: false,         // change log filtered to the open generation
      changeLog: null,           // { orderId, loading, error, data } from order-changelog
      logNote: { text: "", busy: false, error: "" },   // change log comment box (order-changelog-comment)
      cancelAsk: false,          // "Cancel this order?" dialog open
      cloneAsk: false,           // "Clone order" dialog open (cloneHtml)
      cloneError: "",            // the browser blocked the clone's new tab
      certAsk: false,            // "Certification needed" popup open (certHtml), a place / bid click blocked by certReason()
      cancelLost: { reason: "", details: "", tried: false },   // the Cancel dialog's lost reason and details
      sidePanel: true,           // side layout only: stock / breaks box open
      detailsModal: null,        // details layout only: { r, comment } "Line details" dialog
      notice: null,              // { text, hubspotError }: "Bid / Order placed" note after a save
      quoteModal: null,          // { id, quote, emails, sending, note }: "View Quote" dialog
      quoteError: null,          // View Quote could not make a quote (shown above the action bar)
    };
    // Inline layout: the line whose stock / qty breaks / comment strip is shown.
    var stripRow = -1;
    var lineSeq = 0;
    var quoteCache = {};         // productId → { loading, error, data }
    var sentLogs = {};           // e_sorder_id → the deal's quote sent log (quote lookup sent_log)
    var confLogs = {};           // e_sorder_id → the deal's order confirmation sent log (order-lookup confirmation_sent_log)
    var hsQuotes = {};           // e_sorder_id → "making": View Quote's quote-pdf call in flight (nothing cached)
    var newDraft = null;         // { customerId, shipTo }: the new order on the grid, kept for Back / Forward

    function newLine() {
      // comment: the line's Eclipse line comment (lineItemProduct.comments).
      // branch: the branch this line ships from, picked on its inventory
      // tiles; "" follows the header's ship branch (lineBranch()).
      return { key: ++lineSeq, productId: "", description: "", qty: 1, price: null, priceOverride: false, comment: "", branch: "" };
    }

    // Existing order: the customers are always locked. A Bid unlocks its
    // lines, the shipping fields of its header, PO and outside sales
    // (BID_HEAD, sent by Update Bid). Any other order that is not invoiced or
    // cancelled unlocks only its PO, shipping instructions and internal notes
    // (ORDER_HEAD, sent by Update Order; 2026-11-06, on request). Release
    // stays locked.
    // headLocked(key): that header field; headLocked(): the whole header.
    var BID_HEAD = ["shipVia", "shipBranch", "shipDate", "requiredDate", "shippingInstructions", "internalNotes", "outsideSales", "po"];
    function headLocked(key) {
      var ex = state.existing;
      if (!ex) return false;
      if (!ex.editable) return !(ex.cancellable && key != null && ORDER_HEAD.indexOf(key) >= 0);
      return key != null && BID_HEAD.indexOf(key) < 0;
    }
    var ORDER_HEAD = ["po", "shippingInstructions", "internalNotes"];
    // An order that is not a bid, invoiced or cancelled (Update Order).
    function orderFieldsOnly() {
      var ex = state.existing;
      return !!(ex && !ex.editable && ex.cancellable);
    }
    // Its ORDER_HEAD fields that differ from Eclipse: [{ key, label, from, to }].
    function orderFieldChanges() {
      var ex = state.existing, h = state.header;
      if (!orderFieldsOnly()) return [];
      var t = function (v) { return String(v == null ? "" : v).trim(); };
      return [
        { key: "po", label: "PO", from: ex.po, to: h.po },
        { key: "shippingInstructions", label: "Shipping instructions", from: ex.shipping_instructions, to: h.shippingInstructions },
        { key: "internalNotes", label: "Internal notes", from: ex.internal_notes, to: h.internalNotes },
      ].filter(function (c) { return t(c.from) !== t(c.to); })
        .map(function (c) { return { key: c.key, label: c.label, from: t(c.from), to: t(c.to) }; });
    }
    function linesLocked() { return !!state.existing && !state.existing.editable; }

    // Default ship branch: the ship-to's Eclipse home branch, else the
    // bill-to's, else the rep's default branch.
    function defaultShipBranch(shipTo) {
      var bt = (state.customer && state.customer.bill_to) || {};
      return branchIdOf(shipTo && shipTo.home_branch) || branchIdOf(bt.home_branch) || branchIdOf(user.default_branch) || "";
    }

    // Email a new order starts with: the ship-to's HubSpot
    // e_recent_order_email (customer-lookup recent_order_email), else the
    // bill-to's, else blank.
    function recentEmail(shipTo) {
      var bt = (state.customer && state.customer.bill_to) || {};
      return String((shipTo && shipTo.recent_order_email) || bt.recent_order_email || "").trim().toLowerCase();
    }

    function defaultHeader() {
      // Ship via starts blank (required for bids and orders).
      // Customer release # is pre-filled from the bill-to's Eclipse default
      // release number; a blank PO falls back to the customer's default PO
      // in create-order.
      var bt = (state.customer && state.customer.bill_to) || {};
      return {
        shipBranch: defaultShipBranch(state.shipTo),
        priceBranch: defaultPriceBranch(),  // newPriceBranch(); the rep can pick another
        shipVia: "",
        orderStatus: "",         // picked in the Place Order dialog; blank until then
        shipDate: isoDate(0),
        requiredDate: isoDate(7, true),
        po: "",
        release: bt.release_number || "",
        internalNotes: "",
        shippingInstructions: "",
        outsideSales: String(user.default_territory || "").trim(),  // outsideSalesOptions()
        email: recentEmail(state.shipTo),  // emailField(); sent as email
        branches: {},            // shipping of the other ship branches (shipOf())
      };
    }

    // Outside sales choices: the rep's territories (HubSpot
    // e_user_all_territories) plus their default territory
    // (e_user_default_territory), once each, as [text, value] pairs.
    function outsideSalesOptions() {
      var list = (user.territories || []).concat([user.default_territory || ""]);
      return list.map(function (v) { return String(v).trim(); })
        .filter(function (v, i, a) { return v && a.indexOf(v) === i; })
        .map(function (v) { return [v, v]; });
    }

    // Prices are looked up for the ship-to (2026-11-05, on request; it was
    // the bill-to), else the bill-to while no ship-to is picked.
    function pricingCustomerId() {
      return (state.shipTo && state.shipTo.e_customer_id) ||
        (state.customer && state.customer.bill_to && state.customer.bill_to.e_customer_id) || state.customerId;
    }

    // quoteCache holds one customer's prices. When the pricing customer
    // changes (another ship-to picked), it is emptied and every line's
    // product is priced again; answers still in flight for the old one are
    // dropped (pumpQueue). render() calls this first.
    var quoteCacheCust = "";
    function syncPricingCustomer() {
      var c = String(pricingCustomerId() || "");
      if (c === quoteCacheCust) return;
      var had = quoteCacheCust;
      quoteCacheCust = c;
      if (!had) return;
      quoteCache = {};
      (state.lines || []).forEach(function (l) { if (!l.custom && l.productId) fetchQuote(l.productId); });
    }

    // ── Data loading ───────────────────────────────────────────────────────

    // A picked customer (search or ?e_customer_id) opens its orders list:
    // the bill-to's recent orders plus a "New order" button.
    function loadCustomer(id) {
      state.customerId = String(id);
      state.view = "loading";
      state.loadingMsg = "";
      state.error = null;
      setUrlParam("e_customer_id", state.customerId);
      render();

      resolveCustomer(state.customerId)
        .then(function (data) {
          state.customer = data;
          state.listCustomer = { id: state.customerId, data: data };
          quoteCache = {};
          state.ordersShipToOnly = true;
          // Always ask again here (the 5 minute cache answers at once; any
          // POST clears it, so an order placed in this tab shows up).
          state.ordersList = null;
          state.view = "orders";
          // A picked ship-to shows as the Ship to card on the orders list.
          state.shipTo = pickedShipTo();
          if (data.bill_to) fetchOrders(String(data.bill_to.e_customer_id));
          if (urlAutoNew) { urlAutoNew = false; newOrderFromList(); return; }
          render();
        })
        .catch(function (err) {
          state.view = "error";
          state.error = err.message;
          render();
        });
    }

    // One call to e-order-placement/customer resolves the customer, its
    // bill-to and its ship-tos from Eclipse (names, addresses, branch,
    // price class, credit limit) plus HubSpot record ids and coordinates.
    function resolveCustomer(id) {
      return loadCustomerData(id).then(function (d) {
        var party = function (p) {
          if (!p) return null;
          p.address_lines = addressLines(p);
          p.address = p.address_lines.join(", ");
          return p;
        };
        return {
          customer: party(d.customer),
          bill_to: party(d.bill_to),
          ship_tos: (d.ship_tos || []).map(party),
          ship_to: party(d.ship_to),
          needs_ship_to_choice: !!d.needs_ship_to_choice,
        };
      });
    }

    // ["717 BRIDGE ST", "SUITE 2", "YUBA CITY, CA 95991"]
    function addressLines(a) {
      var zip = String(a.postal_code || "");
      if (/^\d{9}$/.test(zip)) zip = zip.slice(0, 5) + "-" + zip.slice(5);
      var cityLine = [a.city, [a.state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      return [a.address_line1, a.address_line2, cityLine].filter(function (x) { return x && String(x).trim(); });
    }

    // The picked customer when it is a ship-to other than its bill-to.
    function pickedShipTo() {
      var c = state.customer || {};
      var p = c.customer, bt = c.bill_to;
      return p && bt && String(p.e_customer_id) !== String(bt.e_customer_id) ? p : null;
    }

    // "New order" on the orders list: a bill-to with ship-tos picks one
    // first, otherwise straight to the grid.
    function newOrderFromList() {
      var c = state.customer;
      var want = urlShipTo;
      urlShipTo = "";
      var wanted = want && [c.ship_to, c.customer].concat(c.ship_tos || []).filter(function (p) { return p && String(p.e_customer_id) === String(want); })[0];
      if (wanted) {
        startOrder(wanted);
      } else if (c.needs_ship_to_choice) {
        state.keepOrder = false;
        state.view = "shipto";
        render();
      } else if (c.ship_to) {
        startOrder(c.ship_to);
      } else if (c.bill_to && c.bill_to.is_bill_to && !(c.ship_tos || []).length) {
        // A bill-to with no ship-tos: add one first, then the order starts
        // on it (new-customer page, then=order).
        window.location.href = newShipToUrl(c.bill_to.e_customer_id, true);
      } else {
        state.view = "error";
        state.error = "This customer has no ship-to to place an order against.";
        render();
      }
    }

    // new-customer/ links: a new ship-to on a bill-to (thenOrder: start a
    // new order on it once created), or a new customer. They keep an
    // admin's ?e_user_id= (acting as another rep).
    function newCustomerUrl(q) {
      var p = new URLSearchParams(q || {});
      var actAs = readParams().get("e_user_id");
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return "new-customer/" + (s ? "?" + s : "");
    }
    function newShipToUrl(billToId, thenOrder) {
      var q = { e_bill_to_id: billToId };
      if (thenOrder) q.then = "order";
      return newCustomerUrl(q);
    }
    // The New ship-to button: on any customer whose bill-to is a bill-to.
    // keyCls: show the Alt+S (Control+S on a Mac) hint in that key style.
    function newShipToBtnHtml(cls, keyCls) {
      var bt = state.customer && state.customer.bill_to;
      if (!bt || !bt.is_bill_to) return "";
      return '<a class="' + cls + '" data-action="new-ship-to" href="' + esc(newShipToUrl(bt.e_customer_id)) + '">+ New ship-to' +
        (keyCls ? ' <span class="' + keyCls + '">' + altKey("S") + "</span>" : "") + "</a>";
    }
    // Alt+S (Control+S on a Mac): follows the New ship-to button, if shown.
    function goNewShipTo() {
      var a = root.querySelector("[data-action=new-ship-to]");
      if (a) window.location.href = a.href;
    }

    function startOrder(shipTo) {
      // Changing the ship-to mid-order keeps the lines and header.
      if (state.keepOrder && state.header) {
        state.keepOrder = false;
        // Follow the new ship-to's home branch unless the rep picked one.
        if (state.header.shipBranch === defaultShipBranch(state.shipTo)) {
          state.header.shipBranch = defaultShipBranch(shipTo);
        }
        // Same for the email, unless the rep changed it.
        if (state.header.email === recentEmail(state.shipTo)) state.header.email = recentEmail(shipTo);
        state.shipTo = shipTo;
        if (newDraft) newDraft.shipTo = shipTo;
        state.view = "order";
        render();
        return;
      }
      state.keepOrder = false;
      state.shipTo = shipTo;
      newDraft = { customerId: state.customerId, shipTo: shipTo };
      state.header = defaultHeader();
      state.lines = [newLine()];
      state.customModal = null;
      state.detailsModal = null;
      state.focus = { r: 0, c: 0 };
      // Products from the URL (?e_product_ids=…&quantities=…) seed the first
      // order only; "New order" and later orders start blank.
      if (urlProducts.length) {
        state.lines = urlProducts.map(function (p) {
          var line = newLine();
          line.productId = p.id;
          line.qty = p.id === FREIGHT_PRODUCT_ID ? 1 : p.qty;
          line.lookingUp = true;
          return line;
        }).concat([newLine()]);
        state.focus = { r: state.lines.length - 1, c: 0 };
        urlProducts.forEach(function (p) { fetchQuote(p.id); lookupDescription(p.id); });
        urlProducts = [];
      }
      // Phones and touch screens: no field focused on open, so the keyboard
      // stays down until the rep taps a box.
      if (phoneDates()) state.focus = { r: -1, c: 0 };
      state.placeError = null;
      state.result = null;
      state.view = "order";
      render();
    }

    // ?e_sorder_id=S123.0001: read the order, resolve its customers with
    // e-order-placement/customer (on the bill-to, so every ship-to is known),
    // then open the grid with the order's header and lines.
    // One call returns every generation (Eclipse GET on the base order id);
    // the tabs then switch between them without another request. An id
    // without a suffix (S2659464) opens the lowest generation.
    // pre: the order already read (the customer search's order lookup), so
    // it is not read again.
    function loadExistingOrder(id, pre) {
      state.orderId = String(id).trim().toUpperCase();
      state.view = "loading";
      state.loadingMsg = "Loading order " + state.orderId + "…";
      state.notice = null;
      state.error = null;
      state.genEdits = {};
      state.changeLog = null;
      state.logModal = false;
      state.logNote = { text: "", busy: false, error: "" };
      state.quoteModal = null;
      hsQuotes = {};
      render();

      (pre ? Promise.resolve(pre) : getJson(API.order, { e_sorder_id: state.orderId }, LOAD_TIMEOUT_MS))
        .then(function (o) {
          state.order = o;
          // The id's own generation: a pre-read order's top level is
          // whichever generation it was read on, not the one picked
          // (2026-11-25 fix: picking S2745318.001 opened .0001, not .0003).
          var m = state.orderId.match(/\.(\d{4})$/);
          var want = m && (o.generations || []).filter(function (g) { return Number(g.generation_id) === Number(m[1]); })[0];
          return openGen(want ? want.generation_id : o.generation_id);
        })
        .catch(function (err) {
          state.view = "error";
          state.error = err.message;
          render();
        });
    }

    // The bill-to (with its ship-tos) and the ship-to for a generation.
    // Reuses the loaded customer when the bill-to is the same one.
    function partiesFor(gen) {
      var billTo = String(gen.bill_to_id || gen.ship_to_id);
      var have = state.customer && state.customer.bill_to && String(state.customer.bill_to.e_customer_id) === billTo;
      return (have ? Promise.resolve(state.customer) : resolveCustomer(billTo)).then(function (data) {
        var all = [data.ship_to, data.customer].concat(data.ship_tos || []);
        var st = all.filter(function (p) { return p && String(p.e_customer_id) === String(gen.ship_to_id); })[0];
        // A ship-to that is not under this bill-to: resolve it on its own.
        if (st || !gen.ship_to_id) return { data: data, shipTo: st || data.ship_to || data.customer, same: have };
        return resolveCustomer(gen.ship_to_id).then(function (d2) {
          return { data: data, shipTo: d2.customer, same: have };
        });
      });
    }

    function genLabel(g, short) {
      return (short ? "Gen. " : "Generation ") + g.generation_id +
        (g.invoice_number != null ? (short ? " / Inv. " : " / Invoice ") + g.invoice_number : "");
    }

    // Keep the open tab's lines and header (and whether they differ from
    // Eclipse) so switching away and back does not lose a bid's unsaved edits.
    function saveGenEdits() {
      var ex = state.existing;
      if (!ex || !ex.editable || state.view !== "order") return;
      state.genEdits[ex.generation_id] = { lines: state.lines, header: state.header, focus: state.focus, dirty: bidChanges().any };
    }

    function hasUnsavedEdits() {
      saveGenEdits();
      if (orderFieldChanges().length) return true;
      return Object.keys(state.genEdits).some(function (k) { return state.genEdits[k].dirty; });
    }

    // Open one generation of the loaded order (first load and tab clicks).
    function openGen(genId) {
      var o = state.order;
      var gen = (o.generations || []).filter(function (g) { return String(g.generation_id) === String(genId); })[0];
      if (!gen) return Promise.resolve();
      saveGenEdits();
      return partiesFor(gen).then(function (res) {
        if (!res.same) quoteCache = {};
        state.customer = res.data;
        state.customerId = String(gen.bill_to_id || gen.ship_to_id);
        state.orderId = gen.e_sorder_id;
        setUrlParam("e_sorder_id", gen.e_sorder_id);
        openExisting(Object.assign({}, gen, {
          order_id: o.order_id, last_modified: o.last_modified, last_modified_by: o.last_modified_by,
        }), res.shipTo, state.genEdits[gen.generation_id]);
        if (urlShowLog) { urlShowLog = false; openChangeLog(); }
        else loadChangeLog();
      });
    }

    function openExisting(order, shipTo, saved) {
      newDraft = null;
      state.existing = order;
      state.shipTo = shipTo;
      state.keepOrder = false;
      state.header = {
        shipBranch: branchIdOf(order.ship_branch),
        shipVia: order.ship_via || "",
        orderStatus: order.status,
        shipDate: order.ship_date || "",
        requiredDate: order.required_date || "",
        po: order.po || "",
        release: order.release || "",
        internalNotes: order.internal_notes || "",
        shippingInstructions: order.shipping_instructions || "",
        outsideSales: order.outside_sales || "",
        branches: {},
      };
      // A bid's unsaved header edits on this tab.
      if (saved && saved.header) state.header = saved.header;
      // Loaded lines keep the order's price (keepPrice) until the rep edits
      // it; orig is what Eclipse has, so Update Bid sends only the changes.
      state.lines = saved ? saved.lines : (order.lines || []).map(function (l) {
        var line = newLine();
        line.productId = String(l.product_id);
        line.description = l.description || "";
        line.qty = Number(l.qty) || 1;
        // Eclipse's unit on the order line, shown when HubSpot has no e_uom.
        line.orderUm = l.um || "";
        line.price = l.unit_price;
        line.priceOverride = l.unit_price != null;
        line.keepPrice = l.unit_price != null;
        line.orig = { lineId: l.line_id, qty: Number(l.qty) || 0, price: l.unit_price };
        // Eclipse's own line comments (order-lookup), shown under the description.
        line.eclipseComments = Array.isArray(l.comments) ? l.comments.filter(Boolean).map(String) : [];
        // The COGS saved on the order line (Eclipse `cogs`, not `cost`, which
        // is 0 on some lines that have a real COGS).
        line.orderCost = l.unit_cogs != null && isFinite(l.unit_cogs) ? Number(l.unit_cogs) : null;
        return line;
      });
      if (!saved && (order.editable || !state.lines.length)) state.lines.push(newLine());
      state.customModal = null;
      state.detailsModal = null;
      state.quoteModal = null;
      state.quoteError = null;
      state.lines.forEach(function (l) { if (l.productId) fetchQuote(l.productId); });
      // The deal's quote sent log comes with the order (order-lookup sent_log).
      if (Array.isArray(order.sent_log)) sentLogs[order.e_sorder_id] = order.sent_log;
      if (Array.isArray(order.confirmation_sent_log)) confLogs[order.e_sorder_id] = order.confirmation_sent_log;
      // Nothing is focused or highlighted on load (r -1), so the page opens at
      // its top; only a brand new order jumps to its new line. Alt+L or a
      // click still moves into the lines.
      state.focus = saved ? saved.focus : { r: -1, c: 0 };
      state.confirm = null;
      state.cancelAsk = false;
      state.cloneAsk = false;
      state.certAsk = false;
      state.placeError = null;
      state.result = null;
      state.view = "order";
      render();
      // Opened from a long orders list: start at the top, not where it was scrolled.
      if (!saved) window.scrollTo(0, 0);
    }

    // Leave an existing order (Change customer, New order).
    function leaveExisting() {
      state.notice = null;
      state.existing = null;
      state.order = null;
      state.genEdits = {};
      state.orderId = "";
      setUrlParam("e_sorder_id", null);
    }

    // Description for a product id: product-inquiry product search with a
    // leading dot (".106331" = exact id), matching e_product_id exactly.
    function lookupDescription(pid) {
      getJson(API.inquiry, { e_customer_id: pricingCustomerId(), e_product_name: "." + pid })
        .then(function (d) {
          var list = Array.isArray(d.e_products) ? d.e_products : [];
          var hit = list.filter(function (p) { return String(p.e_product_id) === String(pid); })[0];
          return hit || null;
        })
        .catch(function () { return null; })
        .then(function (hit) {
          state.lines.forEach(function (l, r) {
            if (String(l.productId) !== String(pid) || !l.lookingUp) return;
            l.lookingUp = false;
            l.description = hit ? (hit.description || "") : "";
            l.uom = hit ? (hit.uom || "") : "";
            l.notFound = !hit;
            l.certCodes = hit ? certList(hit.cert_codes) : null;
            if (state.view === "order") refreshRow(r);
          });
        });
    }

    function fetchQuote(productId) {
      var pid = String(productId);
      if (quoteCache[pid] && !quoteCache[pid].error) return;
      quoteCache[pid] = { loading: true };
      if (inquiryQueue.indexOf(pid) < 0) inquiryQueue.push(pid);
      // Products asked for in the same pass (a loaded order, a customer
      // change, URL products) go out together on the next tick.
      if (!pumpTimer) pumpTimer = setTimeout(function () { pumpTimer = null; pumpQueue(); }, 0);
    }

    // Pricing lookups (2026-11-06, on request): the product-inquiry flow
    // prices several products in one call (e_product_id=60144,246) and lists
    // them under products, so queued products go in batches of up to
    // INQUIRY_BATCH, at most 3 calls in flight. Products in inquirySingles
    // are asked for one per call: a batch the flow could not answer per
    // product (a flow without the products list answers for the first
    // product only, and one bad product id can fail the whole Eclipse call).
    var INQUIRY_BATCH = 25;
    var inquiryQueue = [];
    var inquirySingles = [];
    var inFlight = 0;
    var pumpTimer = null;
    function pumpQueue() {
      while (inFlight < 3 && (inquirySingles.length || inquiryQueue.length)) {
        sendInquiry(inquirySingles.length ? [inquirySingles.shift()] : inquiryQueue.splice(0, INQUIRY_BATCH));
      }
    }

    function sendInquiry(pids) {
      inFlight++;
      var cust = String(pricingCustomerId() || "");
      // An answer for a pricing customer that is no longer current is dropped.
      var stale = function () { return quoteCacheCust && cust !== quoteCacheCust; };
      var settle = function (pid, entry) { if (quoteCache[pid] && quoteCache[pid].loading) quoteCache[pid] = entry; };
      getJson(API.inquiry, { e_customer_id: cust, e_product_id: pids.join(",") })
        .then(function (data) {
          if (stale()) return;
          var list = Array.isArray(data.products) ? data.products : null;
          if (pids.length > 1) {
            var allFailed = list && list.length && list.every(function (d) { return inquiryError(d); });
            if (!list || (allFailed && data.error_message)) {
              inquirySingles = inquirySingles.concat(pids);
              pids = [];
              return;
            }
          }
          var byId = {};
          (list || [Object.assign({}, data, { e_product_id: pids[0] })]).forEach(function (d) { byId[String(d.e_product_id)] = d; });
          pids.forEach(function (pid) {
            var d = byId[pid];
            var err = d ? inquiryError(d) : "Pricing lookup failed.";
            settle(pid, err ? { error: err } : { data: d });
          });
        })
        .catch(function (err) {
          if (!stale()) pids.forEach(function (pid) { settle(pid, { error: err.message }); });
        })
        .then(function () {
          inFlight--;
          pids.forEach(function (pid) {
            refreshLinesFor(pid);
            if (state.customModal && String(state.customModal.draft.variationSku) === pid) refreshCustomOrig();
          });
          pumpQueue();
        });
    }

    // ── Pricing / stock derivations ────────────────────────────────────────

    // The line's unit, lower case ("ft", "ea"): the product search's uom,
    // else the unit on the loaded order line, else none.
    function uomOf(line) {
      if (!line.productId || isFreightLine(line)) return "";
      return String(line.uom || line.orderUm || "").toLowerCase();
    }

    // Qty box: the input always holds the bare number. While it is not
    // focused and the line has a unit, its text is hidden and the overlay
    // shows "50 ft" (unit in grey), matching the input's own padding,
    // alignment and font, so the number does not move on focus. Its colour
    // comes from styles.css (theme tokens), so a theme switch repaints it.
    var QTY_STYLE = ["paddingLeft", "paddingRight", "textAlign", "fontFamily", "fontSize", "fontWeight"];
    function showQty(r) {
      var el = cellInput(r, 1);
      var line = state.lines[r];
      if (!el || !line) return;
      el.value = String(line.qty);
      var box = el.parentNode;
      var show = box.querySelector(".fop-qty__show");
      var um = uomOf(line);
      var on = !!um && document.activeElement !== el;
      box.classList.toggle("fop-qty--unit", on);
      if (!show) return;
      if (!on) { show.innerHTML = ""; return; }
      var cs = getComputedStyle(el);
      QTY_STYLE.forEach(function (k) { show.style[k] = cs[k]; });
      // The overlay covers the border too, so add the border to the padding.
      show.style.paddingLeft = (parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth)) + "px";
      show.style.paddingRight = (parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth)) + "px";
      show.innerHTML = "<span>" + esc(line.qty) + ' <span class="fop-qty__um">' + esc(um) + "</span></span>";
    }

    function showAllQty() {
      if (state.view !== "order") return;
      state.lines.forEach(function (l, r) { if (!l.custom) showQty(r); });
    }

    function quoteOf(line) {
      return line.productId ? quoteCache[String(line.productId)] : null;
    }

    // Unit price for a qty from the cached quantity breaks.
    function breakPrice(data, qty) {
      var base = parseFloat(data.unit_price);
      var breaks = Array.isArray(data.quantity_breaks) ? data.quantity_breaks : [];
      var price = isFinite(base) ? base : null;
      for (var i = 0; i < breaks.length; i++) {
        var start = Number(breaks[i].startQuantity) || 0;
        var p = parseFloat(breaks[i].unitPrice);
        if (start <= qty && isFinite(p)) price = p;
      }
      return price;
    }

    // Unit cost: a loaded order line's own Eclipse COGS (orderCost, from
    // e-order-placement/order), else unit_cost from the product-inquiry price
    // lookup. NaN when neither is known.
    function lineCost(line) {
      if (line.orderCost != null) return line.orderCost;
      var q = quoteOf(line);
      return q && q.data ? parseFloat(q.data.unit_cost) : NaN;
    }

    // Lowest quantity break price in the product's pricing lookup. Null
    // when it has no breaks.
    function lowestBreak(line) {
      var q = quoteOf(line);
      var breaks = q && q.data && Array.isArray(q.data.quantity_breaks) ? q.data.quantity_breaks : [];
      var low = null;
      breaks.forEach(function (b) {
        var p = parseFloat(b.unitPrice);
        if (isFinite(p) && (low == null || p < low)) low = p;
      });
      return low;
    }

    // Minimum markup on unit cost for the rep (2026-10-26): HubSpot user
    // property maximum_price_decrease (MARKUP_FLOORS), 15% when blank.
    function markupFloor() {
      var f = MARKUP_FLOORS[String(user.maximum_price_decrease || "").trim().toLowerCase()];
      return f == null ? 0.15 : f;
    }

    // The cost floor alone: cost + the rep's markup, rounded up to the cent,
    // never under cost + $0.01. Null when cost is unknown.
    function costFloor(line) {
      var cost = lineCost(line);
      if (!isFinite(cost)) return null;
      var m = Math.max(cost + 0.01, Math.ceil(cost * (1 + markupFloor()) * 100 - 1e-6) / 100);
      return Math.round(m * 1000) / 1000;
    }

    // Floor for any unit price: costFloor(), unless the lowest quantity
    // break is under that, then the lowest break (breaks win over the cost
    // floor, 2026-10-22). Null when cost is unknown. The freight line has no
    // floor.
    function minPrice(line) {
      if (isFreightLine(line)) return null;
      var m = costFloor(line);
      if (m == null) return null;
      var low = lowestBreak(line);
      return low != null && low < m ? low : m;
    }

    // True when minPrice() is the lowest quantity break, not the cost floor.
    function floorIsBreak(line) {
      var low = lowestBreak(line), m = minPrice(line), f = costFloor(line);
      return low != null && m != null && f != null && low === m && low < f;
    }

    // "15% over cost" (or "cost + $0.01" with no markup floor), for the
    // "Price raised to the minimum" note.
    function floorText() {
      var f = markupFloor();
      return f ? Math.round(f * 100) + "% over cost" : "cost + $0.01";
    }

    // Eclipse's own price for the qty (quantity breaks), before the floor.
    function autoPrice(line) {
      var q = quoteOf(line);
      if (!q || !q.data) return null;
      return breakPrice(q.data, Number(line.qty) || 0);
    }

    // True when the order must send an explicit unitPrice: the rep typed
    // one, or Eclipse's price is under the floor (minPrice()).
    function sendsPrice(line) {
      if (line.priceOverride) return true;
      var a = autoPrice(line), m = minPrice(line);
      return a != null && m != null && a < m;
    }

    // A new line's price before the rep typed one: Eclipse's price for the
    // qty (autoPrice()), sent as original_price so create-order / update-bid
    // can save price_change_record on the HubSpot line item (2026-10-29).
    // Null when the rep did not change it, the price only rose to the floor
    // on its own, or Eclipse's price is unknown. Loaded bid lines need none:
    // update-bid takes the old price from Eclipse.
    function originalPrice(line) {
      if (!line.priceOverride || line.keepPrice || line.orig) return null;
      var a = autoPrice(line), p = linePrice(line);
      return a != null && p != null && Math.abs(a - p) >= 0.0005 ? a : null;
    }

    function linePrice(line) {
      // A loaded line's own Eclipse price, untouched: no floor (bids often
      // carry $0 kit components) and no re-pricing on a qty change.
      if (line.keepPrice) return line.price;
      var m = minPrice(line);
      if (line.priceOverride) return m != null && line.price < m ? m : line.price;
      var a = autoPrice(line);
      if (a != null && m != null && a < m) return m;
      var q = quoteOf(line);
      if (!q || !q.data) return null;
      return breakPrice(q.data, Number(line.qty) || 0);
    }

    // ── Ship branch per line ───────────────────────────────────────────────
    // A line ships from the branch picked on its inventory tiles, else the
    // header's ship branch. Lines on different branches are placed (or saved
    // on a bid) as one generation per branch.

    // Custom lines take their branch from the Custom line dialog (2026-11-05,
    // on request: "select a branch for custom lines"); before, they always
    // shipped from the header's.
    function lineBranch(line) {
      return (line && !isFreightLine(line) && line.branch) || (state.header ? state.header.shipBranch : "") || "";
    }

    // Branches the lines ship from, in line order.
    function orderBranches() {
      var out = [];
      sentLines().forEach(function (l) {
        var b = lineBranch(l);
        if (b && out.indexOf(b) < 0) out.push(b);
      });
      return out;
    }

    function branchName(id) {
      var nm = branchNameOf(id);
      return id ? id + (nm ? " - " + nm : "") : "";
    }

    // A branch's name: BRANCHES, else the name seen on a stock row (13 and
    // 18 are not in BRANCHES), else "".
    function branchNameOf(id) {
      var known = BRANCHES.filter(function (b) { return b[0] === String(id); })[0];
      return known ? known[1] : branchSeenNames[String(id)] || "";
    }

    // ── Branches only some reps may use (2026-11-05, on request: "branch 13
    // is only for user RAMSTE", "branch 18 is only for user VASRAU") ───────
    // Row branch_users of the fairbank_sales_settings table, read with the
    // ship vias through e-order-placement/settings:
    // { "<branch id>": [e_user_id, ...] }. A listed branch is left out of
    // the ship branch and price branch lists, the inventory tiles and the +
    // list for everyone else (a line or order already on it keeps it).
    // The listed reps get it in those lists even when BRANCHES lacks it.
    // Until the GET answers, every branch in BRANCHES is offered as before.
    var branchUsers = null;
    var branchSeenNames = {};

    function branchOpen(id) {
      var list = branchUsers && branchUsers[branchIdOf(id)];
      if (!Array.isArray(list)) return true;
      var me = String(user.e_user_id || "").trim().toUpperCase();
      return !!me && list.some(function (u) { return String(u).trim().toUpperCase() === me; });
    }

    // [id, name] of every branch this rep may pick, by branch number.
    function myBranches() {
      var out = BRANCHES.filter(function (b) { return branchOpen(b[0]); });
      Object.keys(branchUsers || {}).forEach(function (id) {
        if (branchOpen(id) && !out.some(function (b) { return b[0] === id; })) out.push([id, branchNameOf(id)]);
      });
      return out.sort(function (a, b) { return Number(a[0]) - Number(b[0]); });
    }

    // "13 - SOME TOWN (SOME TOWN, ST)" on a stock row → "Some Town".
    function learnBranchName(id, warehouse) {
      if (!id || branchSeenNames[id] || BRANCHES.some(function (b) { return b[0] === id; })) return;
      var nm = String(warehouse || "").replace(/^\d+\s*-\s*/, "").replace(/\s*\(.*$/, "").trim();
      if (nm) branchSeenNames[id] = nm.toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
    }

    // Branch colours (2026-11-05, on request from a sales rep): while the
    // order ships from several branches, each ship tab gets a colour, and
    // the product id tile and the Br: Inv branch number of every line on
    // that branch share it (styles.css .fop-br-c; whole-row fills, solid or
    // fading, were tried and dropped on request).
    // One branch: no colours.
    // Stable (on request): a branch keeps the colour it first got for the
    // whole page session, whatever happens to the tab order or the branch
    // count. A new branch takes the first colour no branch has had this
    // session, else the first no shown branch is using (more than seven
    // branches: they repeat). Two shown branches never share one: if a
    // returning branch's colour went to another branch while it was away,
    // the branch that got it later moves to a free colour (2026-11-05, Yuma
    // and El Reno matched).
    var BRANCH_COLORS = ["#FBDDD8", "#FBEDCE", "#DAEFE1", "#CEF8F5", "#D1E8F5", "#E5E1FA", "#FBDBE9"];
    var branchColorOf = {};   // branch id -> colour index
    var branchColorSeq = {};  // branch id -> when it got that colour
    var branchColorN = 0;
    function branchColor(b) {
      var rows = shipRows();
      if (rows.length < 2 || rows.indexOf(b) < 0) return "";
      // Oldest colour first, so the earlier holder keeps it.
      var order = rows.slice().sort(function (x, y) {
        var sx = branchColorSeq[x], sy = branchColorSeq[y];
        if (sx == null && sy == null) return rows.indexOf(x) - rows.indexOf(y);
        if (sx == null) return 1;
        if (sy == null) return -1;
        return sx - sy;
      });
      var taken = {};
      order.forEach(function (x) {
        var c = branchColorOf[x];
        if (c == null || taken[c]) {
          var owned = {};
          Object.keys(branchColorOf).forEach(function (k) { if (k !== x) owned[branchColorOf[k]] = true; });
          var pick = -1, k;
          for (k = 0; k < BRANCH_COLORS.length && pick < 0; k++) if (!taken[k] && !owned[k]) pick = k;
          for (k = 0; k < BRANCH_COLORS.length && pick < 0; k++) if (!taken[k]) pick = k;
          if (pick < 0) pick = branchColorN % BRANCH_COLORS.length;
          branchColorOf[x] = c = pick;
          branchColorSeq[x] = ++branchColorN;
        }
        taken[c] = true;
      });
      return BRANCH_COLORS[branchColorOf[b]];
    }
    // The colour of a line ("" for custom, freight and empty lines).
    function lineColor(line) {
      if (!line || line.custom || !line.productId || isFreightLine(line)) return "";
      return branchColor(lineBranch(line));
    }
    // style attribute carrying a colour (--br-c).
    function colorAttr(c) {
      return c ? ' style="--br-c:' + c + '"' : "";
    }
    // Repaints every line's tile and Br: Inv (the branch set or a line's
    // branch changed).
    function paintBranchColors() {
      state.lines.forEach(function (l, r) {
        var el = rowEl(r);
        if (!el || l.custom) return;
        var c = lineColor(l);
        el.querySelectorAll(".fop-pid, .fop-line__id").forEach(function (t) {
          t.classList.toggle("fop-br-c", !!c);
          if (c) t.style.setProperty("--br-c", c); else t.style.removeProperty("--br-c");
        });
        var av = el.querySelector('[data-cell="avail"]');
        if (av) av.innerHTML = availHtml(l);
      });
    }

    // ── Shipping per branch (2026-11-04) ───────────────────────────────────
    // Every ship branch the lines use is its own Eclipse generation, so each
    // gets its own ship via, ship date, required date and shipping
    // instructions: one row (a tab, with several) per branch at the top of
    // the header (shipRowsHtml()). The header's own fields (state.header.
    // shipVia / shipDate / requiredDate / shippingInstructions) are the
    // header ship branch's; header.branches[id] holds every other branch's.

    // The shipping of branch b: the header itself for the header's branch.
    function shipOf(b) {
      var h = state.header;
      if (!b || b === h.shipBranch) return h;
      if (!h.branches) h.branches = {};
      if (!h.branches[b]) h.branches[b] = newBranchShip(b);
      return h.branches[b];
    }

    // A branch row's starting values: on a bid, the order's other Bid
    // generation on that branch (the lines join it); else the header's
    // (SALESMAN DELI CC only where it is allowed).
    function newBranchShip(b) {
      var h = state.header;
      var ex = state.existing;
      var g = ex && state.order ? ((state.order.generations || []).filter(function (x) {
        return x.status === "Bid" && branchIdOf(x.ship_branch) === b && String(x.generation_id) !== String(ex.generation_id);
      })[0]) : null;
      if (g) return { shipVia: g.ship_via || "", shipDate: g.ship_date || "", requiredDate: g.required_date || "", shippingInstructions: g.shipping_instructions || "" };
      return { shipVia: (h.shipVia === DELI_CC_SHIP_VIA && deliCcOff(b)) || !viaAllowed(b, h.shipVia) ? "" : h.shipVia, shipDate: h.shipDate, requiredDate: h.requiredDate, shippingInstructions: h.shippingInstructions };
    }

    // The rows: every branch a sent line ships from, the header's first;
    // just the header's while there are no lines.
    function shipRows() {
      var h = state.header;
      var bs = orderBranches();
      if (!bs.length) return [h.shipBranch];
      if (bs.indexOf(h.shipBranch) > 0) bs = [h.shipBranch].concat(bs.filter(function (b) { return b !== h.shipBranch; }));
      return bs;
    }

    // The shipping an input belongs to: data-branch marks another branch's
    // row; without it, the header.
    function shipTargetOf(el) {
      var b = el && el.getAttribute && el.getAttribute("data-branch");
      return b ? shipOf(b) : state.header;
    }

    // { "<branch>": { ship_via, ship_date, required_date, shipping_instructions } } for every row
    // but the header's (create-order and update-bid take it as branches).
    function branchShipPayload() {
      var out = {};
      shipRows().forEach(function (b) {
        if (!b || b === state.header.shipBranch) return;
        var s = shipOf(b);
        out[b] = { ship_via: s.shipVia, ship_date: s.shipDate, required_date: s.requiredDate, shipping_instructions: s.shippingInstructions || "" };
      });
      return out;
    }

    function anyShipVia(test) {
      return shipRows().some(function (b) { return test(String(shipOf(b).shipVia || "").trim()); });
    }

    // The ship branch picked while there is one row (several rows show the
    // branch as text): the header and the lines that follow it move there,
    // and lines already on that branch join them.
    function moveShipRow(to) {
      var h = state.header;
      if (!h.branches) h.branches = {};
      if (to && to !== h.shipBranch) {
        state.lines.forEach(function (l) { if (l.branch === to) l.branch = ""; });
        delete h.branches[to];
        h.shipBranch = to;
      }
      // Stay on the ship branch box: the redraw would otherwise put focus
      // back in the selected line's qty (2026-12-01).
      noRefocus = true;
      render();
      var sb = root.querySelector('#fop-head [data-ship-row] [data-head="shipBranch"]');
      if (sb) sb.focus({ preventScroll: true });
    }

    // An inventory tile picked: line r ships from that branch. When every
    // line with a product then ships from one branch, that becomes the
    // header's ship branch (and the lines follow it again).
    function pickBranch(r, id) {
      var line = state.lines[r];
      // Custom lines too (2026-11-05): their tiles under the line.
      if (!line || isFreightLine(line) || linesLocked() || !id) return;
      if (!branchOpen(id) && id !== lineBranch(line)) return;
      line.branch = id === state.header.shipBranch ? "" : id;
      state.branchMenu = null;
      // The freight line follows the header, so it never holds the header
      // back from moving to the products' branch.
      var ls = state.lines.filter(function (l) { return !l.custom && !isFreightLine(l) && l.productId; });
      var first = ls.length ? lineBranch(ls[0]) : "";
      if (first && ls.every(function (l) { return lineBranch(l) === first; })) {
        var h = state.header;
        var moved = first !== h.shipBranch && h.branches && h.branches[first];
        // The header takes that branch's row values (ship via, dates, instructions).
        if (moved) {
          h.shipVia = moved.shipVia; h.shipDate = moved.shipDate; h.requiredDate = moved.requiredDate;
          h.shippingInstructions = moved.shippingInstructions || "";
          delete h.branches[first];
        }
        h.shipBranch = first;
        // A custom line keeps a branch picked in its dialog.
        state.lines.forEach(function (l) { if (!l.custom || l.branch === first) l.branch = ""; });
      }
      state.focus = { r: r, c: state.focus.c };
      render();
    }

    function lineStock(line) {
      var q = quoteOf(line);
      if (!q || !q.data) return null;
      // Rows with no branch in `warehouse` (" - ", seen 2026-10-23 on product
      // 246: 25 rows of qty 1 after the real branches) are dropped, so they
      // get no tile and are not counted in All.
      var stock = (Array.isArray(q.data.stock_info) ? q.data.stock_info : []).filter(function (x) { return branchIdOf(x.warehouse); });
      var branch = lineBranch(line);
      var atBranch = 0, total = 0;
      for (var i = 0; i < stock.length; i++) {
        var qty = parseInt(stock[i].warehouseQty, 10) || 0;
        total += qty;
        if (branch && branchIdOf(stock[i].warehouse) === branch) atBranch += qty;
      }
      return { atBranch: atBranch, total: total, rows: stock };
    }

    // The same product can be on several lines (allowed), so a branch's
    // stock has to cover all of them: line's qty plus every other line of
    // that product shipping from branch (2026-11-02, on request: two lines
    // of 2 showed Wichita's 2 as enough).
    function branchNeed(line, branch) {
      var need = Number(line.qty) || 1;
      state.lines.forEach(function (l) {
        if (l !== line && !l.custom && l.productId && String(l.productId) === String(line.productId) && lineBranch(l) === branch) need += Number(l.qty) || 0;
      });
      return need;
    }

    function filledLines() {
      return state.lines.filter(function (l) { return l.productId && Number(l.qty) > 0; });
    }

    function orderTotal() {
      var total = 0, unknown = false, cost = 0, costUnknown = false;
      filledLines().forEach(function (l) {
        var p = linePrice(l);
        if (p == null) unknown = true;
        else total += p * Number(l.qty);
        // Same unit cost as the line's Unit cost cell.
        var c = lineCost(l);
        if (!isFinite(c)) costUnknown = true;
        else cost += c * Number(l.qty);
      });
      // Custom lines: the rep's own price and estimated COGS.
      customLines().forEach(function (l) {
        var cl = l.custom;
        total += cl.price * cl.qty;
        cost += cl.cogs * cl.qty;
      });
      return { total: total, unknown: unknown, cost: cost, costUnknown: costUnknown };
    }

    // ── Custom lines ───────────────────────────────────────────────────────
    // A line for something that is not an Eclipse product yet (a one-off or
    // a variation of an existing product). New orders and bids; an order with
    // any custom line can only be placed as a bid (it needs approval), and a
    // bid can't be converted while one is unsaved. They go to Eclipse as
    // product 15680 ("ITEM:") with their text in the line comment, so once
    // saved they come back as regular lines.
    // Custom lines sit in state.lines like any other line (line.custom holds
    // the dialog's values), so they keep the position the rep added them at.

    // A saved custom line comes back from Eclipse as a regular line on
    // product 15680 ("ITEM:"). Its id shows as "Custom", and it has no
    // inventory or quantity breaks to show.
    var ITEM_PRODUCT_ID = "15680";
    function isItemLine(line) { return !!line && String(line.productId) === ITEM_PRODUCT_ID; }
    function pidText(line) { return isItemLine(line) ? "Custom" : line.productId; }

    // Freight in (2026-10-23): the rep adds a line on product 10508 (typed
    // ".10508") instead of the old Freight in box. Qty is always 1 with no
    // unit, the price has no floor, it shows no inventory or quantity
    // breaks, and it always ships from the header's branch, so it never
    // makes a generation of its own.
    var FREIGHT_PRODUCT_ID = "10508";
    function isFreightLine(line) { return !!line && !line.custom && String(line.productId) === FREIGHT_PRODUCT_ID; }
    // Lines with no inventory or quantity breaks to show.
    function noStockLine(line) { return isItemLine(line) || isFreightLine(line); }
    // Product id cell of the confirm dialogs: 15680 as a Custom tag.
    function pidCellHtml(id) { return String(id) === ITEM_PRODUCT_ID ? '<span class="fop-badge">Custom</span>' : esc(id); }

    function customLines() {
      return state.lines.filter(function (l) { return l.custom; });
    }

    // Lines that go out with a placement, in page order: filled regular
    // lines and custom lines.
    function sentLines() {
      return state.lines.filter(function (l) { return l.custom || (l.productId && Number(l.qty) > 0); });
    }

    function emptyCustomDraft() {
      return { name: "", idealSku: "", qty: "1", price: "", cogs: "", variation: false, variationSku: "", variationDesc: "", serial: "", customizations: "" };
    }

    function customDraftFrom(cl) {
      return {
        name: cl.name, idealSku: cl.idealSku, qty: String(cl.qty), price: String(cl.price), cogs: String(cl.cogs),
        variation: !!cl.variationSku, variationSku: cl.variationSku, pickedSku: cl.variationSku, variationDesc: cl.variationDesc, serial: cl.serial, customizations: cl.customizations.join("\n"),
      };
    }

    // Draft (strings from the dialog) → { line, errors }. Errors are keyed
    // by field; line is null while any field is invalid.
    function customLineFrom(d) {
      var errors = {};
      var num = function (v) { var s = String(v).trim(); return s === "" ? NaN : Number(s); };
      var name = d.name.trim();
      var qty = num(d.qty), price = num(d.price), cogs = num(d.cogs);
      if (!name) errors.name = "Enter a name.";
      if (!(qty > 0) || Math.round(qty) !== qty) errors.qty = "Enter a whole number above 0.";
      if (!isFinite(price) || price < 0) errors.price = "Enter a price (0 or more).";
      if (!isFinite(cogs) || cogs < 0) errors.cogs = "Enter the estimated COGS (0 or more).";
      if (!errors.price && !errors.cogs && price < cogs) errors.price = BELOW_COGS;
      if (!errors.name && customSameName(d)) errors.name = SAME_NAME;
      var vSku = d.variation ? d.variationSku.trim() : "";
      // The existing SKU must be picked from the product search (variationDesc
      // is set on pick and cleared when the rep types over it).
      if (d.variation && (!vSku || !d.variationDesc)) errors.variationSku = vSku ? "Pick the product from the list." : "Search for the product it is a variation of.";
      if (Object.keys(errors).length) return { line: null, errors: errors };
      return {
        errors: {},
        line: {
          name: name,
          idealSku: d.idealSku.trim(),
          qty: qty,
          price: Math.round(price * 1000) / 1000,
          cogs: Math.round(cogs * 1000) / 1000,
          variationSku: vSku,
          variationDesc: d.variation ? d.variationDesc : "",
          serial: d.variation ? d.serial.trim() : "",
          // One customization per line of the text box.
          customizations: d.customizations.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean),
        },
      };
    }

    // r: the custom line to edit, or -1 for a new one. A new line goes where
    // the rep is: in place of the focused line when that one is blank (the
    // blank moves down), else right after it.
    function openCustomModal(r) {
      if (linesLocked()) return;
      var line = r >= 0 ? state.lines[r] : null;
      var at = state.lines.length;
      var f = state.lines[state.focus.r];
      if (f) at = !f.custom && !f.productId ? state.focus.r : state.focus.r + 1;
      state.customModal = {
        r: line && line.custom ? r : -1, at: at,
        draft: line && line.custom ? customDraftFrom(line.custom) : emptyCustomDraft(), errors: {},
      };
      // Ship branch (2026-11-05): the line's own, else the header's.
      state.customModal.draft.branch = line && line.custom ? lineBranch(line) : (state.header && state.header.shipBranch) || "";
      // The variation's own pricing, for the "Original" hints.
      if (state.customModal.draft.variationSku) fetchQuote(state.customModal.draft.variationSku);
      render();
    }

    // Qty typed (or stepped) on a custom line: a whole number of 1 or more,
    // else the box goes back to the line's qty.
    function setCustomQty(r, raw) {
      var line = state.lines[r];
      if (!line || !line.custom || linesLocked()) return;
      var n = Number(String(raw).trim());
      if (n >= 1 && Math.round(n) === n) line.custom.qty = n;
      render();
    }

    function closeCustomModal() {
      state.customModal = null;
      render();
    }

    function saveCustomModal() {
      var m = state.customModal;
      var res = customLineFrom(m.draft);
      if (!res.line) { m.errors = res.errors; render(); return; }
      // "" = ship from the header's branch (and follow it when it changes).
      var br = branchIdOf(m.draft.branch);
      if (br === (state.header && state.header.shipBranch)) br = "";
      if (m.r >= 0) { state.lines[m.r].custom = res.line; state.lines[m.r].branch = br; }
      else {
        var line = newLine();
        line.custom = res.line;
        line.branch = br;
        state.lines.splice(m.at, 0, line);
        // Focus stays on (or moves to) the next regular line.
        var nr = nextGridRow(m.at, 1);
        if (nr >= 0) state.focus = { r: nr, c: 0 };
      }
      state.customModal = null;
      render();
    }

    // Custom lines as create-order and update-bid take them (both send them
    // to Eclipse as product 15680, "ITEM:", with the text in the line
    // comment). line_number: the line's place among all sent lines (regular
    // and custom, 1-based, in page order).
    function customPayload() {
      return sentLines().map(function (l, i) { return { l: l, n: i + 1 }; }).filter(function (x) { return x.l.custom; }).map(function (x) {
        var cl = x.l.custom;
        return {
          line_number: x.n,
          name: cl.name,
          ideal_sku: cl.idealSku,
          quantity: cl.qty,
          unit_price: cl.price,
          est_cogs: cl.cogs,
          variation_of: cl.variationSku ? { product_id: cl.variationSku, description: cl.variationDesc, serial_number: cl.serial } : null,
          customizations: cl.customizations,
          ship_branch: lineBranch(x.l),
        };
      });
    }

    // Header fields a bid can change (BID_HEAD), as update-bid takes them.
    function headerPayload() {
      var h = state.header;
      return {
        ship_via: h.shipVia, ship_branch: h.shipBranch, ship_date: h.shipDate, required_date: h.requiredDate,
        shipping_instructions: h.shippingInstructions, internal_notes: h.internalNotes,
        outside_sales: h.outsideSales, po: String(h.po || "").trim(),
        // The other branch rows (lines moved off the bid's branch).
        branches: branchShipPayload(),
      };
    }

    // The bid's header fields that differ from Eclipse: [{ label, from, to }].
    function headChanges() {
      var ex = state.existing, h = state.header;
      var t = function (v) { return String(v == null ? "" : v).trim(); };
      var out = [];
      var add = function (label, from, to, show) {
        if (t(from) !== t(to)) out.push({ label: label, from: show ? show(t(from)) : t(from), to: show ? show(t(to)) : t(to) });
      };
      add("Ship via", ex.ship_via, h.shipVia);
      add("Ship branch", branchIdOf(ex.ship_branch), h.shipBranch, branchName);
      add("Ship date", ex.ship_date, h.shipDate, dateText);
      add("Required date", ex.required_date, h.requiredDate, dateText);
      add("Shipping instructions", ex.shipping_instructions, h.shippingInstructions);
      add("Internal notes", ex.internal_notes, h.internalNotes);
      add("Outside sales", ex.outside_sales, h.outsideSales);
      add("PO", ex.po, h.po);
      // The other branch rows: their lines go to that branch's generation
      // (an existing bid one, or a new one) with these values.
      shipRows().forEach(function (b) {
        if (!b || b === h.shipBranch) return;
        var s = shipOf(b);
        out.push({ label: "Branch " + branchName(b), from: "", to: (s.shipVia || "No ship via") + ", ship " + dateText(s.shipDate) + ", required " + dateText(s.requiredDate) +
          (String(s.shippingInstructions || "").trim() ? ', instructions "' + String(s.shippingInstructions).trim() + '"' : "") });
      });
      return out;
    }

    // Update Bid payload: the header, and every line the bid should end up
    // with. Loaded lines carry line_id (unitPrice only when the price
    // changed; comments when the rep added one, which re-creates the line);
    // new lines have none. Each line says the branch it ships from: a line
    // on another branch than the bid's moves to that branch's generation.
    // Loaded lines left out (removed, or product retyped) are deleted by the
    // update-bid flow.
    function bidChanges() {
      var ex = state.existing;
      var kept = {};
      var added = 0, changed = 0, moved = 0, commented = 0;
      var home = branchIdOf(ex.ship_branch);
      var lines = filledLines().map(function (l) {
        var qty = Number(l.qty);
        var br = lineBranch(l);
        var cmt = lineComment(l);
        if (l.orig) {
          kept[l.orig.lineId] = true;
          var out = { line_id: l.orig.lineId, productId: l.productId, quantity: qty, ship_branch: br };
          var p = linePrice(l);
          var priceChanged = p != null && (l.orig.price == null || Math.abs(p - l.orig.price) >= 0.0005);
          if (priceChanged) out.unitPrice = p;
          if (cmt) { out.comments = cmt; commented++; }
          if (br !== home) moved++;
          else if (priceChanged || qty !== l.orig.qty) changed++;
          return out;
        }
        added++;
        var line = { productId: l.productId, quantity: qty, ship_branch: br };
        if (sendsPrice(l)) line.unitPrice = linePrice(l);
        if (originalPrice(l) != null) line.original_price = originalPrice(l);
        if (cmt) line.comments = cmt;
        return line;
      });
      var custom = customPayload();
      added += custom.length;
      var removed = (ex.lines || []).filter(function (l) { return !kept[l.line_id]; }).length;
      var head = headChanges();
      return {
        header: headerPayload(), lines: lines, custom_lines: custom, head: head,
        added: added, changed: changed, removed: removed, moved: moved, commented: commented,
        any: added + changed + removed + moved + commented + head.length > 0,
      };
    }

    // The comment sent with a line (create-order and update-bid pass it to
    // Eclipse as lineItemProduct.comments); "" for none. On a loaded bid
    // line it is added to the line's comments (update-bid re-creates it).
    function lineComment(l) {
      return String(l.comment || "").trim();
    }

    // Over the bill-to's credit available (Eclipse AR inquiry). A bid goes
    // through as usual; an order (and Convert to Order) can still be placed
    // but goes into the credit review queue, so Pick Up Now is not offered
    // and the confirm dialog says so (2026-10-28). Only net terms
    // (NET_TERMS) are checked; COD and other terms pay up front or have no
    // AR figure.
    function creditLimitReason() {
      var bt = state.customer && state.customer.bill_to;
      var ca = bt && bt.credit_available;
      if (!bt || !ca || ca.value == null || !isFinite(ca.value)) return null;
      if (!NET_TERMS.test(String(bt.terms_code || "").trim())) return null;
      if (orderTotal().total <= ca.value) return null;
      return "Over the available credit (" + money(ca.value) + "); an order goes into the credit review queue.";
    }

    // Ship via "SEE INSTRUCTION" is not useful on its own: require real
    // shipping instructions (at least 1 character, 2026-10-28; 5 before) before a bid, order,
    // update or convert, in every mode.
    // Per branch row (2026-11-04): each generation has its own instructions.
    function seeInstructionRow() {
      return shipRows().filter(function (b) {
        var s = shipOf(b);
        return s.shipVia === "SEE INSTRUCTION" && !String(s.shippingInstructions || "").trim();
      })[0];
    }
    function seeInstructionReason() {
      var b = seeInstructionRow();
      if (b == null) return null;
      return 'Ship via is "SEE INSTRUCTION": add Shipping instructions' + (shipRows().length > 1 ? " for branch " + branchName(b) : "") + ".";
    }

    // True when ship branch b can't use SALESMAN DELI CC (every branch but 8).
    // Per branch row since 2026-11-04 (before: any product line off branch 8).
    // Ship vias valid at each branch (2026-11-04): row ship_vias_by_branch of
    // the fairbank_sales_settings table, refreshed from Eclipse every day at
    // 5 AM and read once per page load through e-order-placement/settings.
    // { "<branch id>": [ship via values] }. Until it loads, or for a branch
    // it does not list, every ship via is offered (the old behaviour).
    var shipViasByBranch = null;

    function loadShipViaSettings() {
      getJson(API.settings, {}).then(function (d) {
        // Branches only some reps may use (row branch_users).
        var bu = d && d.branch_users && d.branch_users.branches;
        if (bu && typeof bu === "object") {
          branchUsers = bu;
          if (state.view === "order" && !state.customModal) render();
        }
        var m = d && d.ship_vias_by_branch && d.ship_vias_by_branch.branches;
        if (!m || typeof m !== "object") return;
        shipViasByBranch = m;
        if (state.view !== "order") return;
        var box = root.querySelector("#fop-head-ship");
        if (box) box.removeAttribute("data-key");
        refreshShipRows();
        refreshAllRows();
        refreshRequiredMarks();
      }).catch(function () { /* not loaded: every ship via stays offered */ });
    }

    // Is ship via v allowed at branch b? Unknown branch or list: yes.
    function viaAllowed(b, v) {
      var list = shipViasByBranch && shipViasByBranch[branchIdOf(b)];
      return !v || !Array.isArray(list) || list.indexOf(v) >= 0;
    }

    function deliCcOff(b) {
      return branchIdOf(b) !== DELI_CC_BRANCH;
    }

    // The first row with SALESMAN DELI CC on a branch that can't use it.
    function deliCcRow() {
      return shipRows().filter(function (b) { return shipOf(b).shipVia === DELI_CC_SHIP_VIA && deliCcOff(b); })[0];
    }

    function deliCcReason() {
      var b = deliCcRow();
      if (b == null) return null;
      return "SALESMAN DELI CC ships from branch " + DELI_CC_BRANCH + " only: pick another ship via" +
        (shipRows().length > 1 ? " for branch " + branchName(b) : "") + ".";
    }

    // The first branch row missing a ship via or date (or with the required
    // date before the ship date): { msg, branch, key }, else null. One row
    // keeps the old messages; several name the branch.
    function shipProblem() {
      var rows = shipRows();
      var on = function (b) { return rows.length > 1 ? " for branch " + branchName(b) : ""; };
      for (var i = 0; i < rows.length; i++) {
        var b = rows[i], s = shipOf(b);
        if (!b) return { msg: "Pick a ship branch.", branch: b, key: "shipBranch" };
        if (!s.shipVia) return { msg: "Pick a ship via" + on(b) + ".", branch: b, key: "shipVia" };
        if (!viaAllowed(b, s.shipVia)) return { msg: viaLabel(s.shipVia) + " is not available at branch " + branchName(b) + ": pick another ship via.", branch: b, key: "shipVia" };
        if (!s.shipDate) return { msg: "Pick a ship date" + on(b) + ".", branch: b, key: "shipDate" };
        if (!s.requiredDate) return { msg: "Pick a required date" + on(b) + ".", branch: b, key: "requiredDate" };
        // Neither date can be before today (2026-11-06, on request: a bid
        // keeps its old dates, so Update Bid checks them too). keys: every
        // past date in the row, all flashed.
        var today = isoDate(0);
        var past = ["shipDate", "requiredDate"].filter(function (k) { return s[k] < today; });
        if (past.length) {
          var what = past.length > 1 ? "Ship date and required date are" : past[0] === "shipDate" ? "Ship date is" : "Required date is";
          return { msg: what + " before today" + on(b) + ": pick " + (past.length > 1 ? "new dates." : "a new date."), branch: b, key: past[0], keys: past };
        }
        if (s.requiredDate < s.shipDate) return { msg: "Required date cannot be before ship date" + on(b) + ".", branch: b, key: "requiredDate" };
      }
      return null;
    }

    // Eclipse keeps one generation per ship branch, ship date and status (the
    // required date does not count): it refuses a new generation that matches
    // one the order already has, and merges two that come to match (tested
    // 2026-12-02). Update Bid / Convert move lines to a new generation when a
    // branch's required date changes (update-bid's Plan), so a new required
    // date with the same ship date can't be saved. The message for the first
    // branch where that would happen, else "". status: "Bid" for Update Bid,
    // the picked order status for Convert (2026-12-02, on request; update-bid
    // answers 409 with the same message). dupGeneration() also names the
    // branch row, for flashBlockedField().
    function dupGenerationReason(status) {
      var d = dupGeneration(status);
      return d ? d.msg : "";
    }

    function dupGeneration(status) {
      var ex = state.existing;
      if (!ex || !state.order || !status) return null;
      var home = branchIdOf(ex.ship_branch);
      var gens = (state.order.generations || []).filter(function (g) { return g.status !== "Cancel"; });
      var bs = orderBranches();
      for (var i = 0; i < bs.length; i++) {
        var b = bs[i], s = shipOf(b);
        if (!s.shipDate || !s.requiredDate) continue;
        // The lines stay on the bid, or join another bid generation with that
        // branch and required date: nothing new is created.
        if (b === home && s.requiredDate === (ex.required_date || "")) continue;
        if (gens.some(function (g) {
          return g.status === "Bid" && String(g.generation_id) !== String(ex.generation_id) &&
            branchIdOf(g.ship_branch) === b && g.required_date === s.requiredDate;
        })) continue;
        var hit = gens.filter(function (g) {
          return branchIdOf(g.ship_branch) === b && g.ship_date === s.shipDate && g.status === status;
        })[0];
        if (hit) {
          // Short on request (2026-12-02): the rep only needs what to do.
          return { branch: b, keys: ["shipDate", "requiredDate"], msg: "To change the required date, you must also change the ship date" +
            (orderBranches().length > 1 ? " for branch " + b : "") + "." };
        }
      }
      return null;
    }

    function placeBlockedReason(mode) {
      var h = state.header;
      if (!filledLines().length && !customLines().length) return "Add at least one product with a quantity.";
      var missing = state.lines.filter(function (l) { return l.productId && l.notFound; })[0];
      if (missing) return "Product " + missing.productId + " was not found. Fix or remove that line.";
      if (certReason()) return certReason();
      if (seeInstructionReason()) return seeInstructionReason();
      if (deliCcReason()) return deliCcReason();
      if (mode === "update" || mode === "convert") {
        if (!state.existing || !state.existing.editable) return "Only a bid can be " + (mode === "update" ? "updated." : "converted.");
        if (!h.shipBranch) return "Pick a ship branch.";
        // Custom lines that are not saved yet keep it a bid (same rule as a
        // new order). Ship via and required date are needed for an update
        // too, like a new bid, and so is the ship date (2026-10-23).
        if (mode === "convert" && customLines().length) return "An order with custom lines can only be placed as a bid.";
        if (shipProblem()) return shipProblem().msg;
        if (!user.e_user_id) return "Sign in again: no Eclipse user on this session.";
        if (mode === "convert") return null;
        if (dupGenerationReason("Bid")) return dupGenerationReason("Bid");
        return bidChanges().any ? null : "No changes to save.";
      }
      if (state.existing) return "This order already exists.";
      // Custom lines need approval, so only a bid can carry them.
      if (mode === "order" && customLines().length) return "An order with custom lines can only be placed as a bid.";
      if (!h.shipBranch) return "Pick a ship branch.";
      // Ship via, ship date and required date are required for a bid and an
      // order (2026-10-23; a bid could go without a ship via before), on
      // every branch row (2026-11-04).
      if (shipProblem()) return shipProblem().msg;
      if (String(h.email || "").trim() && !EMAIL_RE.test(String(h.email).trim().toLowerCase())) return "Enter a valid email.";
      if (!user.e_user_id) return "Sign in again: no Eclipse user on this session.";
      return null;
    }

    // ── Rendering ──────────────────────────────────────────────────────────

    function render() {
      var html;
      syncPricingCustomer();
      switch (state.view) {
        case "customer": html = viewCustomerSearch(); break;
        case "loading": html = viewLoading(state.loadingMsg || "Loading customer…"); break;
        case "orders": html = viewOrders(); break;
        case "shipto": html = viewShipTo(); break;
        case "order": html = viewOrder(); break;
        case "done": html = viewDone(); break;
        default: html = viewError();
      }
      // Keep the stock card's own scroll position across full re-renders.
      var oldSide = root.querySelector('[data-cell="side"]');
      var sideTop = oldSide ? oldSide.scrollTop : 0;
      // The tab strip's scroll, so a tab click slides from where it was.
      var oldTabs = root.querySelector(".fop-tabs");
      if (oldTabs) tabsWas = { order: tabsOrderId(), left: oldTabs.scrollLeft };
      var ae = document.activeElement;
      gridFocusBefore = !!(ae && ae.classList && ae.classList.contains("fop-grid-in") && root.contains(ae));
      cqtyFocusBefore = !!(ae && ae.hasAttribute && ae.hasAttribute("data-cqty") && root.contains(ae));
      root.innerHTML = html;
      // While a dialog is open the page behind it doesn't scroll: on phones
      // a swipe in the dialog scrolled the page instead (2026-11-05).
      document.documentElement.classList.toggle("fop-modal-open", !!root.querySelector(".fop-modal"));
      var newSide = root.querySelector('[data-cell="side"]');
      if (newSide) newSide.scrollTop = sideTop;
      scrollActiveTab();
      paintHeader();
      syncLogParam();
      syncHistory();
      afterRender();
    }

    // Phones: the generation tabs scroll sideways, so bring the selected one
    // into view (the strip only; scrollIntoView would also scroll the page).
    // Switching tabs on the same order slides from the strip's last position;
    // opening or reloading an order jumps straight there.
    var tabsWas = null;
    function tabsOrderId() { return state.order ? String(state.order.order_id) : ""; }
    function scrollActiveTab() {
      var strip = root.querySelector(".fop-tabs");
      var tab = strip && strip.querySelector(".fop-tab--active");
      if (!tab) return; // e.g. a loading screen between tabs: keep tabsWas
      if (strip.scrollWidth <= strip.clientWidth) { tabsWas = null; return; }
      var slide = tabsWas && tabsWas.order === tabsOrderId();
      if (slide) strip.scrollLeft = tabsWas.left;
      tabsWas = null;
      var left = tab.offsetLeft - strip.offsetLeft, target = strip.scrollLeft;
      if (left < target) target = left;
      else if (left + tab.offsetWidth > target + strip.clientWidth) target = left + tab.offsetWidth - strip.clientWidth;
      if (target === strip.scrollLeft) return;
      if (slide) strip.scrollTo({ left: target, behavior: "smooth" });
      else strip.scrollLeft = target;
    }

    // Phones: the action bar is `position: fixed`, so the page needs bottom
    // padding at least as tall as it, or content underneath (the header's
    // notes fields, the last line) renders hidden behind it. The bar's
    // height varies (Last modified on its own row, the number of buttons,
    // whether they wrap to a second row), so it's measured after every
    // render instead of guessed at in CSS (--fop-bar-h on <html>, read by
    // .fop-app's padding-bottom).
    function syncBarSpace() {
      var bar = root.querySelector(".fop-bar");
      if (!bar) { document.documentElement.style.removeProperty("--fop-bar-h"); return; }
      document.documentElement.style.setProperty("--fop-bar-h", (bar.offsetHeight + 16) + "px");
    }

    // Grow a notes textarea to fit its text (never below its 1.5-line CSS minimum).
    function autosize(el) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + 2 + "px";
    }

    // The header's notes boxes (each branch's shipping instructions, and
    // internal notes), each its own height since 2026-11-04 (they no longer
    // sit side by side). A box in a closed branch tab is skipped (it has no
    // height yet; openShipTab() sizes it). On phones an empty, unfocused one
    // is only its label (styles.css stretches the box over the row), so it
    // takes no height of its own.
    function autosizeNotesPair() {
      root.querySelectorAll("#fop-head .fop-notes").forEach(function (el) {
        if (el.closest(".fop-head__grid--tabbed:not(.is-active)")) return;
        if (getComputedStyle(el).position === "absolute") el.style.height = "";
        else autosize(el);
      });
    }

    function autosizeNotes(el) {
      if (el) autosize(el);
    }

    // Date fields use Flatpickr (vendor/, same setup as the camo-cpq
    // quote expiration picker): the native date popup can't be styled.
    // #app's innerHTML is replaced on every render, so old instances are
    // destroyed and new ones attached each time.
    var datePickers = [];

    // s: the shipping the dates belong to (a branch row; the header by default).
    function dateErrorOn(s) {
      var h = s || state.header;
      // An order that can't be edited (invoiced, cancelled, non-bid) shows its
      // dates as Eclipse has them (e.g. a cancelled ship date in 2241); there
      // is nothing to fix, so no red outline.
      if (linesLocked()) return false;
      // A bid as Eclipse has it can already have its dates the wrong way
      // round: red only once the rep has changed something (2026-11-06, on
      // request), like the past ship date (pastShipDateOn).
      if (state.existing && !bidChanges().any) return false;
      return !!(h && h.requiredDate && h.shipDate && h.requiredDate < h.shipDate);
    }

    // A bid with changes on the page whose ship date (that branch row's) is
    // before today: the ship date box turns red (2026-11-06, on request),
    // since Update Bid won't save until it moves (shipProblem()).
    function pastShipDateOn(s) {
      var ex = state.existing;
      if (!ex || !ex.editable || !bidChanges().any) return false;
      return !!(s && s.shipDate && s.shipDate < isoDate(0));
    }

    function refreshDateError() {
      datePickers.forEach(function (fp) {
        if (!fp.altInput || !fp.input.closest("#fop-head")) return;
        var key = fp.input.getAttribute("data-date");
        if (key === "requiredDate") fp.altInput.classList.toggle("fop-input--err", dateErrorOn(shipTargetOf(fp.input)));
        if (key === "shipDate") fp.altInput.classList.toggle("fop-input--err", pastShipDateOn(shipTargetOf(fp.input)));
      });
    }

    // "2026-10-20" (also 2026/10/20 or 2026-10-2) → Date, else null.
    function isoDateOnly(s) {
      var m = /^\s*(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})\s*$/.exec(s || "");
      if (!m) return null;
      var d = new Date(+m[1], +m[2] - 1, +m[3]);
      return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
    }

    // Flatpickr parseDate for one picker: typed YYYY-MM-DD first, then the
    // given format ("M j, Y" for the visible field, "Y-m-d" for state). The
    // static flatpickr.parseDate has no config, so this isn't called again.
    // Typed text (read with altFormat) that isn't a date, or is outside the
    // allowed range, keeps the current date instead of clearing it (an empty
    // field still clears). Internal parses (minDate, setDate) use dateFormat.
    function typedDateParser(getFp) {
      return function (str, format) {
        var d = isoDateOnly(str) || window.flatpickr.parseDate(str, format);
        var fp = getFp();
        var typed = fp && fp.config && format === fp.config.altFormat;
        if (typed && (!d || !fp.isEnabled(d))) return fp.selectedDates[0];
        return d || undefined;
      };
    }

    // Phone width (the styles.css breakpoint) or a touch screen without
    // hover: date fields can't be typed in and keep "Oct 26, 2026".
    function phoneDates() {
      return !!(window.matchMedia && window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)").matches);
    }

    // While the calendar is open, the visible field shows YYYY-MM-DD
    // (only where it can be typed in).
    function showIso(fp) {
      if (fp && fp.isOpen && fp.altInput && fp.config.allowInput) fp.altInput.value = fp.input.value;
    }

    // Earliest pickable date: today (ship date) or the ship date (required
    // date). On a bid a date already in the past stays pickable, because
    // flatpickr clears a selected date that falls below minDate.
    function dateMin(key, s) {
      var h = s || state.header;
      var min = key === "requiredDate" && h.shipDate ? h.shipDate : isoDate(0);
      if (state.existing && h[key] && h[key] < min) min = h[key];
      return min;
    }

    function initDatePickers() {
      datePickers.forEach(function (fp) { fp.destroy(); });
      datePickers = [];
      if (!window.flatpickr || state.view !== "order") return;
      var els = root.querySelectorAll(".fop-date");
      for (var i = 0; i < els.length; i++) {
        (function (el) {
          var key = el.getAttribute("data-date");
          var locked = headLocked(key);
          // A branch row's dates (data-branch), else the header's.
          var bkey = el.getAttribute("data-branch") || "";
          var tgt = shipTargetOf(el);
          var sameRow = function (p) { return (p.input.getAttribute("data-branch") || "") === bkey; };
          var fp = window.flatpickr(el, {
            dateFormat: "Y-m-d",           // state + create-order keep YYYY-MM-DD
            altInput: true,
            altFormat: "M j, Y",           // "Oct 26, 2026"
            altInputClass: "fop-input fop-date-alt",
            defaultDate: tgt[key] || undefined,
            // A locked order's dates can be in the past. Required date cannot
            // be before the ship date.
            minDate: locked ? null : dateMin(key, tgt),
            clickOpens: !locked,
            disableMobile: true,           // keep the themed calendar on phones
            // The field can be typed in. While the calendar is open it shows
            // YYYY-MM-DD (onOpen / onValueUpdate below); typed text is read
            // on Enter or blur by typedDateParser(). Not on phones or touch
            // tablets (on request): there the field stays a plain tap-to-open
            // "Oct 26, 2026", with no keyboard.
            allowInput: !phoneDates(),
            parseDate: typedDateParser(function () { return fp; }),
            onChange: function (_dates, dateStr) {
              tgt[key] = dateStr;
              // The same date in another box (the dialog's Ship date and the
              // header's) follows it; false = no onChange loop.
              datePickers.forEach(function (p) {
                if (p !== fp && sameRow(p) && p.input.getAttribute("data-date") === key && p.input.value !== dateStr) {
                  if (dateStr) p.setDate(dateStr, false); else p.clear(false);
                }
              });
              if (key === "shipDate" && !headLocked("requiredDate")) {
                datePickers.forEach(function (p) {
                  if (sameRow(p) && p.input.getAttribute("data-date") === "requiredDate") p.set("minDate", dateStr || "today");
                });
              }
              refreshDateError();
              refreshTotals();
              var cd = root.querySelector('[data-cell="confirm-ship"]');
              if (cd) cd.innerHTML = confirmShipHtml();
            },
            // Opening Required date while it is before Ship date moves it to
            // the ship date (selected, so closing keeps it).
            onOpen: function () {
              var h = tgt;
              if (key === "requiredDate" && h.shipDate && (!h.requiredDate || h.requiredDate < h.shipDate)) {
                fp.setDate(h.shipDate, true);
              }
              showIso(fp);
              // Selected, so typing replaces the date.
              if (fp.altInput && fp.config.allowInput && document.activeElement === fp.altInput) fp.altInput.select();
            },
            onValueUpdate: function () { showIso(fp); },
            // Back to "Oct 26, 2026" once closed (an unparseable entry
            // falls back to the selected date).
            onClose: function () {
              if (fp.altInput) fp.altInput.value = fp.selectedDates.length ? fp.formatDate(fp.selectedDates[0], fp.config.altFormat) : "";
            },
          });
          // Typing a full YYYY-MM-DD moves the calendar to that month.
          // Emptying the box clears the date (2026-10-23): flatpickr kept the
          // old one, so a bid placed with the box empty went out with it.
          if (fp.altInput) fp.altInput.addEventListener("input", function () {
            if (!fp.altInput.value.trim()) { if (fp.selectedDates.length) fp.clear(); return; }
            var d = isoDateOnly(fp.altInput.value);
            if (d && fp.isOpen) fp.jumpToDate(d);
          });
          if (fp.altInput) fp.altInput.setAttribute("aria-label", (key === "shipDate" ? "Ship date" : "Required date") + (bkey ? ", branch " + bkey : ""));
          if (fp.altInput && locked) fp.altInput.disabled = true;
          datePickers.push(fp);
        })(els[i]);
      }
      refreshDateError();
    }

    function afterRender() {
      initDatePickers();
      showAllQty();
      // Empty header values read "--" (HubSpot's empty property). After the
      // date pickers, whose visible inputs are created there.
      var heads = root.querySelectorAll(".fop-head input.fop-input:not([placeholder]), .fop-head textarea.fop-input:not([placeholder])");
      for (var hp = 0; hp < heads.length; hp++) heads[hp].placeholder = "--";
      // A locked select with no value (e.g. no ship via) shows "--" too.
      var hsel = root.querySelectorAll(".fop-head select.fop-input:disabled");
      for (var hs = 0; hs < hsel.length; hs++) {
        var opt = hsel[hs].options[hsel[hs].selectedIndex];
        if (opt && !opt.text.trim()) opt.text = "--";
      }
      var notes = root.querySelectorAll(".fop-notes");
      for (var n = 0; n < notes.length; n++) autosize(notes[n]);
      autosizeNotesPair();
      // Inline line comment: only the shown one (a hidden box measures 0).
      var lcs = root.querySelectorAll("[data-comment]");
      for (var k = 0; k < lcs.length; k++) if (!lcs[k].closest("[hidden]")) autosize(lcs[k]);
      if (state.view === "customer") {
        var cs = root.querySelector("#fop-customer-search");
        if (cs) cs.focus();
      } else if (state.view === "orders") {
        var nb0 = root.querySelector("[data-action=new-from-list]");
        if (nb0) nb0.focus();
      } else if (state.view === "shipto") {
        var first = root.querySelector("[data-shipto]");
        if (first) first.focus();
      } else if (state.view === "order") {
        var skipRefocus = noRefocus;
        noRefocus = false;
        if (state.quoteModal) {
          fitQuoteFrame();
          // The email box (no scroll, so the quote shows from its top). Not on
          // touch screens: the keyboard would cover the quote on open.
          var qin = root.querySelector("#fop-quote-email");
          if (qin && !(window.matchMedia && window.matchMedia("(hover: none)").matches)) qin.focus({ preventScroll: true });
        } else if (state.logModal) {
          var lc = root.querySelector(".fop-btn[data-action=close-log]");
          // Close sits below the log: no scroll, so the log opens at the top.
          // After a failed comment, back in the comment box to fix or retry.
          var ln = state.logNote.error && root.querySelector("#fop-log-note");
          if (ln) ln.focus({ preventScroll: true });
          else if (lc) lc.focus({ preventScroll: true });
        } else if (state.cancelAsk) {
          // The lost reason first (Esc still keeps the order); while
          // cancelling, the safe choice. cancelOrder() moves focus to a
          // field that needs fixing itself.
          var cr = !state.placing && !state.cancelLost.tried && root.querySelector("#fop-cancel-reason");
          var keep = root.querySelector("[data-action=keep-order]");
          if (cr) cr.focus();
          else if (keep && !root.querySelector(".fop-modal").contains(document.activeElement)) keep.focus();
        } else if (state.cloneAsk) {
          var clb = root.querySelector("[data-action=confirm-clone]");
          if (clb && !root.querySelector(".fop-modal").contains(document.activeElement)) clb.focus();
        } else if (state.certAsk) {
          var ctb = root.querySelector("[data-action=close-cert]");
          if (ctb) ctb.focus();
        } else if (state.confirm) {
          // Phones and touch screens: no focus on open, since focusing the
          // order status dropdown popped its picker up straight away
          // (2026-11-05, on request).
          var ok = root.querySelector("#fop-confirm-status") || root.querySelector("[data-action=confirm-place]");
          var touch = !!(window.matchMedia && window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)").matches);
          if (ok && !touch) ok.focus();
        } else if (state.customModal) {
          // First field with an error, else the name.
          var errKey = ["name", "qty", "price", "cogs", "variationSku"].filter(function (k) { return state.customModal.errors[k]; })[0];
          var cfEl = root.querySelector("#fop-cf-" + (errKey || "name"));
          if (cfEl) { cfEl.focus(); if (errKey) cfEl.select(); }
        } else if (state.detailsModal) {
          // Qty (selected), else Close on a read-only order.
          var dc = root.querySelector("#fop-details-comment");
          if (dc) autosize(dc);
          var dq = root.querySelector("#fop-dm-qty:not([readonly])");
          if (dq) { dq.focus(); dq.select(); }
          else { var dx = root.querySelector("[data-action=close-details]"); if (dx) dx.focus(); }
        } else if (state.focus.r >= 0) {
          // Phones and touch screens: only back into a line's box when focus
          // was in one before the redraw. Closing the place / bid dialog put
          // focus in the last line's qty and raised the keyboard (2026-11-05).
          var touchNow = !!(window.matchMedia && window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)").matches);
          // A selected custom line stays selected (its branch tiles open):
          // focusCell would step over it into the next regular line's box,
          // which closed the tiles on a click on the + (2026-11-05). Its qty
          // box gets focus back only if it had it before the redraw.
          var selCustom = state.lines[state.focus.r] && state.lines[state.focus.r].custom;
          if (selCustom) {
            var cq = cqtyFocusBefore && root.querySelector('[data-cqty="' + state.focus.r + '"]');
            if (cq && !skipRefocus) cq.focus({ preventScroll: true });
          } else if (!skipRefocus && (!touchNow || gridFocusBefore)) focusCell(state.focus.r, state.focus.c);
        }
      } else if (state.view === "done") {
        var nb = root.querySelector("[data-action=new-order]");
        if (nb) nb.focus();
      }
      syncBarSpace();
    }

    function titleHtml(kicker, title) {
      return '<div class="fop-kicker">' + esc(kicker) + '</div><h1 class="fop-h1">' + esc(title) + "</h1>";
    }

    function viewLoading(msg) {
      return '<div class="fop-center"><div class="fop-spinner"></div><div>' + esc(msg) + "</div></div>";
    }

    function viewError() {
      return (
        '<div class="fop-wrap">' + backLinkHtml() + titleHtml("Order Placement", "Something went wrong") +
        '<div class="fop-alert fop-alert--error">' + esc(state.error || "Unknown error").split(SUPPORT_EMAIL).join('<a href="mailto:' + SUPPORT_EMAIL + '">' + SUPPORT_EMAIL + "</a>") + "</div>" +
        '<div class="fop-row">' +
        (state.orderId ? '<button class="fop-btn" data-action="retry-order">Retry</button>'
          : state.customerId ? '<button class="fop-btn" data-action="retry-customer">Retry</button>' : "") +
        "</div></div>"
      );
    }

    function viewCustomerSearch() {
      return (
        '<div class="fop-wrap fop-wrap--narrow">' + titleHtml("Order Placement", "Choose a customer or order") +
        '<div class="fop-card">' +
        '<label class="fop-label" for="fop-customer-search">Customer name, Eclipse ID or order number</label>' +
        '<div class="fop-ac">' +
        '<input id="fop-customer-search" class="fop-input" autocomplete="off" spellcheck="false" ' +
        'placeholder="Type at least 2 characters…" role="combobox" aria-expanded="false" aria-controls="fop-customer-list">' +
        '<div class="fop-ac__list" id="fop-customer-list" role="listbox"></div>' +
        "</div>" +
        '<div class="fop-hint">↑ ↓ to move, Enter to pick. Prefix with a dot (.12345) to search by ID. Start with an S (S2741194) to find an order.</div>' +
        "</div>" +
        '<div class="fop-row fop-xlinks"><a class="fop-xlink" href="../product-lookup/">Find an order by product</a>' +
        // Opens the Customers page with the New customer panel open
        // (2026-11-26, on request).
        '<a class="fop-xlink" href="' + esc(newCustomerUrl({ create: "1" }).replace(/^new-customer\//, "customers/")) + '">New customer</a></div>' +
        "</div>"
      );
    }

    // Bill-to and ship-to side by side, each with its Eclipse address. The
    // Eclipse id sits in a tile top right (after topExtra, e.g. the ship-to's
    // "Change" link); nameExtra (the bill-to's price level) follows the name.
    function partyHtml(label, p, nameExtra, topExtra, corner) {
      if (!p) return "";
      var lines = p.address_lines || [];
      return (
        '<div class="fop-party">' +
        '<div class="fop-party__top"><span class="fop-party__lbl">' + esc(label) + "</span>" +
        '<span class="fop-party__topr">' + (topExtra || "") + '<span class="fop-badge" title="Eclipse customer id">' + esc(p.e_customer_id) + "</span></span></div>" +
        '<div class="fop-party__name">' + esc(p.name) + (nameExtra ? " " + nameExtra : "") + "</div>" +
        '<div class="fop-party__body"><div class="fop-party__addr">' +
        (lines.length
          ? lines.map(function (l) { return "<div>" + esc(l) + "</div>"; }).join("")
          : '<span class="fop-muted">' + (p.missing ? "Not found in Eclipse" : "No address on file") + "</span>") +
        "</div>" + (corner || "") + "</div></div>"
      );
    }

    // Bottom-right of the Ship to card: the ship-to's own Eclipse home branch.
    function homeBranchHtml(st) {
      var id = st && branchIdOf(st.home_branch);
      if (!id) return "";
      var known = BRANCHES.filter(function (b) { return b[0] === id; })[0];
      return '<div class="fop-party__corner"><span class="fop-party__lbl2">Home branch</span>' +
        '<span class="fop-party__amt">' + esc(id + (known ? " - " + known[1] : "")) + "</span></div>";
    }

    // A { value, currency } amount: whole dollars without cents.
    function creditAmt(m) {
      if (!m || m.value == null || !isFinite(m.value)) return "";
      var whole = Math.round(m.value) === m.value;
      var amt = whole ? "$" + String(m.value).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : money(m.value);
      return amt + (m.currency && m.currency !== "USD" ? " " + m.currency : "");
    }

    // Bottom-right of the Bill to card. Net terms (NET_TERMS): credit
    // available from the Eclipse AR inquiry; hover (or focus, for taps)
    // shows a popup with credit available, credit limit and the AR terms
    // text ("NET 30 DAYS"). Any other terms, or no AR figure: just the
    // Eclipse defaultTerms (terms_code), no popup.
    // No credit limit (2026-12-02, on request): the corner shows Terms (or
    // "No credit limit" with no terms code) with the same dotted label and
    // info icon as Credit available; hover / focus opens a popup with the
    // account application form links (ACCOUNT_FORMS).
    function acctFormsHtml(code) {
      return '<div class="fop-party__corner fop-credit fop-acctforms" tabindex="0">' +
        '<span class="fop-party__lbl2">' + (code ? "Terms" : "No credit limit") + INFO_ICON + "</span>" +
        (code ? '<span class="fop-party__amt">' + esc(code) + "</span>" : "") +
        '<div class="fop-credit__pop fop-acctforms__pop">' +
        '<div class="fop-acctforms__note">No credit limit. Send the customer a form:</div>' +
        '<div class="fop-acctforms__links">' + accountFormLinksHtml("fcu-link") + "</div></div></div>";
    }
    function creditHtml(bt) {
      var code = String((bt && bt.terms_code) || "").trim();
      if (bt && noCreditLimit(bt)) return acctFormsHtml(code);
      var avail = NET_TERMS.test(code) ? creditAmt(bt.credit_available) : "";
      if (!avail) {
        return code ? '<div class="fop-party__corner"><span class="fop-party__lbl2">Terms</span>' +
          '<span class="fop-party__amt">' + esc(code) + "</span></div>" : "";
      }
      var terms = (bt.terms || code).trim();
      var rows = [["Credit available", avail], ["Credit limit", creditAmt(bt.credit_limit)], ["Terms", terms]]
        .filter(function (r) { return r[1]; })
        .map(function (r) {
          return '<div class="fop-credit__row"><span class="fop-credit__lbl">' + esc(r[0]) + "</span>" +
            '<span class="fop-credit__val">' + esc(r[1]) + "</span></div>";
        }).join("");
      return '<div class="fop-party__corner fop-credit" tabindex="0">' +
        '<span class="fop-party__lbl2">Credit available' + INFO_ICON + "</span>" +
        '<span class="fop-party__amt">' + esc(avail) + "</span>" +
        '<div class="fop-credit__pop" role="tooltip">' + rows + "</div></div>";
    }

    function customerSummaryHtml() {
      var c = state.customer || {};
      var bt = c.bill_to || {};
      // Orders list with no picked ship-to: a customer with exactly one
      // ship-to (often the bill-to shipping to itself) shows it too
      // (2026-10-19, on request). Display only; the list is not filtered.
      var only = (c.ship_tos || []).length === 1 ? c.ship_tos[0] : null;
      var st = state.shipTo || (state.view === "orders" ? only : null);
      // The ship-to's price class (2026-11-05, on request; it was the
      // bill-to's). No ship-to shown yet: the bill-to's.
      var lvl = st ? st.price_class : bt.price_class;
      var level = '<span class="fop-level" title="Price level">' + esc(lvl || "Price level unknown") + "</span>";
      var change = st && (c.ship_tos || []).length > 1 && state.view === "order" && !state.existing
        ? '<button class="fop-linkbtn" data-action="change-shipto">Change</button>' : "";
      return (
        '<div class="fop-parties">' +
        partyHtml("Bill to", bt, level, "", creditHtml(bt)) +
        (st ? partyHtml("Ship to", st, "", change, homeBranchHtml(st)) : "") +
        "</div>"
      );
    }

    // Home branch on the right of each ship-to in the picker (spans, since
    // it sits inside a <button>).
    function pickBranchHtml(st) {
      var id = branchIdOf(st && st.home_branch);
      if (!id) return "";
      var known = BRANCHES.filter(function (b) { return b[0] === id; })[0];
      return '<span class="fop-pick__branch"><span class="fop-party__lbl2">Home branch</span>' +
        '<span class="fop-party__amt">' + esc(id + (known ? " - " + known[1] : "")) + "</span></span>";
    }

    // Step 2: the customer's orders (customer-orders on the bill-to) and a
    // "New order" button. A picked ship-to filters the list to its orders;
    // "Show orders from other ShipTos" (unchecked by default) lists the
    // whole bill-to's.
    function viewOrders() {
      var st = pickedShipTo();
      var filter = st && state.ordersShipToOnly ? st.e_customer_id : null;
      return (
        '<div class="fop-wrap fop-wrap--narrow fop-wrap--orders">' + backLinkHtml() +
        '<div class="fop-top"><div>' + titleHtml("Order Placement", "Orders") + "</div></div>" +
        customerSummaryHtml() +
        '<div class="fop-row">' +
        // Phones: floats fixed in the bottom right of the screen (.fop-fab).
        '<button class="fop-btn fop-fab" data-action="new-from-list">New order <span class="fop-key fop-key--dark">' + altKey("O") + '</span></button>' +
        // Phones: floats fixed in the bottom left, no key hint (.fop-fab--left).
        // Not inside the Customers orders panel: there it sits under the
        // customer panel's Orders button (2026-11-26, on request).
        (embeddedNow() ? "" : newShipToBtnHtml("fop-btn fop-btn--ghost fop-fab fop-fab--left", "fop-key")) +
        (st ? '<label class="fop-check"><input type="checkbox" data-action="orders-shipto-only"' + (state.ordersShipToOnly ? "" : " checked") + "> " +
          "Show orders from other ShipTos</label>" : "") +
        "</div>" +
        '<div class="fop-card">' + ordersBodyHtml(filter) +
        '<div class="fop-hint fop-hint--keys">↑ ↓ to move, Enter to open, ' + altKey("O") + ' for a new order, ' + (embeddedNow() ? "" : altKey("S") + ' for a new ship-to, ') + 'Esc to go back.</div>' +
        "</div></div>"
      );
    }

    function viewShipTo() {
      var list = (state.customer.ship_tos || []).map(function (s, i) {
        return (
          '<button class="fop-pick" data-shipto="' + i + '">' +
          '<span class="fop-pick__num">' + (i < 9 ? i + 1 : "") + "</span>" +
          '<span class="fop-pick__main"><b>' + esc(s.name) + '</b> <span class="fop-badge">' + esc(s.e_customer_id) + "</span>" +
          ((s.address_lines || []).length ? '<span class="fop-muted fop-block">' + (s.address_lines || []).map(esc).join("<br>") + "</span>" : "") +
          "</span>" + pickBranchHtml(s) + "</button>"
        );
      }).join("");
      return (
        '<div class="fop-wrap fop-wrap--narrow">' + backLinkHtml() + titleHtml("Order Placement", "Choose a ship-to") +
        customerSummaryHtml() +
        '<div class="fop-card"><div class="fop-picklist" role="listbox">' +
        (list || '<div class="fop-muted">No ship-tos on this bill-to.</div>') +
        "</div>" +
        // Leaves the page, so not while a new order is open behind the picker.
        (state.keepOrder ? "" : '<div class="fop-row fop-xlinks">' + newShipToBtnHtml("fop-xlink") + "</div>") +
        '<div class="fop-hint fop-hint--keys">↑ ↓ to move, Enter or 1–9 to pick, Esc to ' + (state.keepOrder ? "go back to the order" : "go back to the orders") + ".</div>" +
        "</div></div>"
      );
    }

    // Header inputs are disabled on an existing order, except a bid's
    // shipping fields (headLocked(key)).
    function lockAttr(key) { return headLocked(key) ? " disabled" : ""; }

    // off: option values shown grayed out (disabled).
    // branch: another branch row's select (data-branch, its own id).
    // tail: { label, options } listed last in their own group, every one
    // grayed out (ship vias the branch does not allow).
    function selectHtml(field, options, value, placeholder, groups, groupLabel, off, branch, tail) {
      var html = '<select class="fop-input" data-head="' + field + '" id="fop-h-' + field + (branch ? "-" + esc(branch) : "") + '"' +
        (branch ? ' data-branch="' + esc(branch) + '"' : "") + lockAttr(field) + ">";
      // Placeholder only while nothing is picked (both selects are required).
      // A locked field (existing order) shows a blank box, not "Select…".
      if (placeholder && !value) html += '<option value="" selected disabled>' + (headLocked(field) ? "" : esc(placeholder)) + "</option>";
      var opt = function (o) {
        return '<option value="' + esc(o[1]) + '"' + (String(o[1]) === String(value) ? " selected" : "") +
          (off && off.indexOf(o[1]) >= 0 ? " disabled" : "") + ">" + esc(o[0]) + "</option>";
      };
      if (groups) {
        html += '<optgroup label="' + esc(groupLabel || "Common") + '">' + options.slice(0, groups).map(opt).join("") + "</optgroup>";
        html += '<optgroup label="All">' + options.slice(groups).map(opt).join("") + "</optgroup>";
      } else {
        html += options.map(opt).join("");
      }
      if (tail && tail.options.length) {
        html += '<optgroup label="' + esc(tail.label) + '">' + tail.options.map(function (o) {
          return '<option value="' + esc(o[1]) + '" disabled' + (String(o[1]) === String(value) ? " selected" : "") + ">" + esc(o[0]) + "</option>";
        }).join("") + "</optgroup>";
      }
      // Keep an unknown current value (e.g. a customer default not in the list).
      var known = options.concat(tail ? tail.options : []).some(function (o) { return String(o[1]) === String(value); });
      if (value && !known) html += '<option value="' + esc(value) + '" selected>' + esc(field === "shipVia" ? viaLabel(value) : value) + "</option>";
      return html + "</select>";
    }

    // Ship via of branch row b: the bill-to's recommended ship vias first
    // (by terms), else the usual Common group. SALESMAN DELI CC is grayed
    // out, and left out of Recommended, on every branch but 8.
    function shipViaSelectHtml(value, b) {
      var code = String((state.customer && state.customer.bill_to && state.customer.bill_to.terms_code) || "").trim();
      var rec = CC_TERMS.test(code) ? CC_SHIP_VIAS : NET_TERMS.test(code) ? CREDIT_SHIP_VIAS : null;
      var row = b == null ? state.header.shipBranch : b;
      var off = deliCcOff(row) ? [DELI_CC_SHIP_VIA] : [];
      var attr = row && row !== state.header.shipBranch ? row : null;
      // The ship vias this branch allows (viaAllowed()); the others are
      // listed last, grayed out, under "Not available at branch …".
      var vias = SHIP_VIAS.filter(function (o) { return viaAllowed(row, o[1]); });
      var tail = { label: "Not available at branch " + branchName(row), options: SHIP_VIAS.filter(function (o) { return !viaAllowed(row, o[1]); }) };
      if (!rec) {
        var common = SHIP_VIAS.slice(0, COMMON_SHIP_VIAS).filter(function (o) { return viaAllowed(row, o[1]); }).length;
        return selectHtml("shipVia", vias, value, "Select…", common, null, off, attr, tail);
      }
      rec = rec.filter(function (v) { return off.indexOf(v) < 0 && viaAllowed(row, v); });
      var byVal = {};
      SHIP_VIAS.forEach(function (o) { byVal[o[1]] = o; });
      var first = rec.map(function (v) { return byVal[v]; });
      var rest = vias.filter(function (o) { return rec.indexOf(o[1]) < 0; });
      return selectHtml("shipVia", first.concat(rest), value, "Select…", first.length, "Recommended", off, attr, tail);
    }

    // The branch rows (shipRowsHtml()), keyed by branch and line count.
    // The line numbers (as the line chart numbers them) that ship from b.
    function branchLineNums(b) {
      var out = [];
      state.lines.forEach(function (l, i) {
        if ((l.custom || (l.productId && Number(l.qty) > 0)) && lineBranch(l) === b) out.push(i + 1);
      });
      return out;
    }

    // "Line number 2" / "Line numbers 2, 3, 5, 8" under a branch's Ship branch box.
    function branchLinesText(b) {
      var n = branchLineNums(b);
      return (n.length === 1 ? "Line number " : "Line numbers ") + n.join(", ");
    }

    function shipRowsKey() {
      return shipRows().map(function (b) { return b + ":" + branchLineNums(b).join(","); }).join("|");
    }

    // Redraws the branch rows when a line change adds or drops a branch, or
    // changes a row's line count (the rows stay as they are otherwise, so a
    // focused box keeps focus).
    function refreshShipRows() {
      var box = root.querySelector("#fop-head-ship");
      if (!box) return;
      var key = shipRowsKey();
      if (box.getAttribute("data-key") === key) { refreshShipTabDots(); return; }
      box.setAttribute("data-key", key);
      box.innerHTML = shipRowsHtml();
      // The branch set or a line's branch changed: the tiles' colours follow.
      paintBranchColors();
      initDatePickers();
      refreshRequiredMarks();
    }

    // req: the header key of a required field. Its label gets a red
    // asterisk while the field can be edited; Shipping instructions only
    // while ship via is "SEE INSTRUCTION" (refreshRequiredMarks()).
    // branch: the branch row a required mark belongs to (shipping
    // instructions are per branch).
    function field(label, inner, cls, req, branch) {
      return '<div class="fop-field ' + (cls || "") + '"><label class="fop-label">' + esc(label) +
        (req ? '<span class="fop-req" data-req="' + req + '"' + (branch ? ' data-req-branch="' + esc(branch) + '"' : "") +
          ' aria-hidden="true"' + (requiredMark(req, branch) ? "" : " hidden") + ">*</span>" : "") +
        "</label>" + inner + "</div>";
    }
    function requiredMark(key, branch) {
      if (headLocked(key)) return false;
      return key !== "shippingInstructions" || shipOf(branch || "").shipVia === "SEE INSTRUCTION";
    }
    function refreshRequiredMarks() {
      root.querySelectorAll("[data-req]").forEach(function (el) { el.hidden = !requiredMark(el.getAttribute("data-req"), el.getAttribute("data-req-branch")); });
    }

    // Miles from the ship-to to branch id, or null (no ship-to coordinates,
    // or a branch with none).
    function shipToMiles(id) {
      var st = state.shipTo || {};
      var c = BRANCH_COORDS[id];
      if (st.latitude == null || st.longitude == null || !c) return null;
      return milesBetween(st.latitude, st.longitude, c[0], c[1]);
    }

    // Sort {id} rows closest to the ship-to first; branches with no distance
    // (and every branch, without ship-to coordinates) follow in
    // branch-number order.
    function byShipToDistance(a, b) {
      var ma = shipToMiles(a.id), mb = shipToMiles(b.id);
      if (ma != null || mb != null) return (ma == null ? 1e9 : ma) - (mb == null ? 1e9 : mb);
      return (Number(a.id) || 999) - (Number(b.id) || 999);
    }

    // Ship branch options with distance from the ship-to, closest first.
    // Without ship-to coordinates the list keeps branch-number order.
    // Only the branches this rep may use (myBranches(); a current value
    // outside it still shows, selectHtml keeps unknown values).
    function branchOptions() {
      var list = myBranches().map(function (b) {
        return { id: b[0], name: b[1], mi: shipToMiles(b[0]) };
      });
      list.sort(byShipToDistance);
      return list.map(function (b) {
        return [b.id + (b.name ? " - " + b.name : "") + (b.mi != null ? " · " + Math.round(b.mi).toLocaleString("en-US") + " mi" : ""), b.id];
      });
    }

    // "2026-04-16" → "Apr 16, 2026" (same look as the date pickers).
    function dateText(ymd) {
      var m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (!m) return ymd || "";
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
        .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }

    // "2026-04-28T01:00:11Z" → "Apr 27, 2026, 8:00 PM CDT" in the browser's
    // time zone, with its short name (outside the US this can be "GMT+1").
    function dateTimeText(iso) {
      var d = new Date(iso);
      if (!iso || isNaN(d)) return iso || "";
      return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    }

    // Existing orders that are not bids also show writer, outside sales,
    // inside sales, order date and print status, in that order (read-only,
    // from e-order-placement/order). Print status is Eclipse's one-letter
    // code as stored.
    // Default price branch of a new order (2026-10-23): the writer's home
    // branch (HubSpot e_user_default_branch, FB_USER.default_branch). A rep
    // with none falls back to the bill-to's Eclipse home branch, which
    // create-order also uses when no price_branch is sent.
    function defaultPriceBranch() {
      var bt = (state.customer && state.customer.bill_to) || {};
      return branchIdOf(user.default_branch) || branchIdOf(bt.home_branch);
    }

    // Price branch sent with a new order (price_branch): the one picked in
    // the header (2026-11-03, on request), else the default.
    function newPriceBranch() {
      return branchIdOf(state.header && state.header.priceBranch) || defaultPriceBranch();
    }

    // Top right of the header. A new order: a select of every branch in
    // branch-number order, starting on the writer's home branch. An existing
    // order: its own price branch, read-only (update-bid never changes it).
    function priceBranchField(cls) {
      if (!state.existing) {
        var opts = myBranches().map(function (b) { return [b[0] + (b[1] ? " - " + b[1] : ""), b[0]]; });
        return field("Price branch", selectHtml("priceBranch", opts, newPriceBranch(), "Select…"), cls);
      }
      var id = branchIdOf(state.existing.price_branch);
      var known = BRANCHES.filter(function (b) { return b[0] === id; })[0];
      var text = id ? id + (known ? " - " + known[1] : "") : "";
      return field("Price branch", '<input class="fop-input" value="' + esc(text) + '" disabled>', cls);
    }

    // Read-only order info for an existing order that is not a bid; "" on a
    // new order or a bid. cls is extra field classes (row start).
    function orderInfoField(key, cls) {
      var ex = state.existing;
      if (!ex || ex.editable) return "";
      var info = {
        writer: ["Writer", ex.writer], outsideSales: ["Outside sales", ex.outside_sales],
        insideSales: ["Inside sales", ex.inside_sales],
        printStatus: ["Print status", ex.print_status],
      }[key];
      return field(info[0], '<input class="fop-input" value="' + esc(info[1] || "") + '" disabled>', cls);
    }

    // Writer, read-only on every order: the signed-in rep on a new order,
    // the order's own writer on an existing one.
    function writerField(cls) {
      var v = state.existing ? state.existing.writer : user.e_user_id;
      return field("Writer", '<input class="fop-input" value="' + esc(v || "") + '" disabled>', cls);
    }

    // Outside sales: a dropdown on a new order or a bid (outsideSalesOptions(),
    // defaulting to the rep's default territory); read-only on other orders.
    // Only one choice (the rep's one territory, or the bid's own value when
    // it is that one): read-only like Writer, no dropdown (2026-11-04, on
    // request). The value is still sent.
    function outsideSalesField(cls) {
      if (linesLocked()) return orderInfoField("outsideSales", cls);
      var opts = outsideSalesOptions();
      var cur = String(state.header.outsideSales || "").trim();
      var choices = opts.map(function (o) { return o[1]; });
      if (cur && choices.indexOf(cur) < 0) choices.push(cur);
      if (choices.length <= 1) {
        if (!cur && choices.length) state.header.outsideSales = cur = choices[0];
        return field("Outside sales", '<input class="fop-input" value="' + esc(cur) + '" disabled>', cls);
      }
      return field("Outside sales", selectHtml("outsideSales", opts, state.header.outsideSales, "Select…"), cls);
    }

    // Email: on a new order editable, starting from the last order
    // (recentEmail(); sent to create-order as email); on an existing order
    // the order's own, read-only (order-lookup email). Phone: existing
    // orders only, read-only.
    function emailField(cls) {
      var ex = state.existing;
      if (!ex) {
        return field("Email", '<input class="fop-input" type="text" inputmode="email" autocapitalize="off" data-head="email" autocomplete="off" value="' + esc(state.header.email) + '">' +
          '<span class="fop-branch-hint" data-cell="email-note">' + emailNote() + "</span>", cls);
      }
      return field("Email", '<input class="fop-input" value="' + esc(ex.email || "") + '" disabled>', cls);
    }

    // Under a new order's Email while it still holds the pre-filled address.
    function emailNote() {
      var h = state.header;
      return h.email && h.email === recentEmail(state.shipTo) ? "From the last order." : "";
    }

    function poField(cls) {
      var h = state.header;
      return field("Customer P/O #", '<input class="fop-input" data-head="po" maxlength="30" value="' + esc(h.po) + '"' + lockAttr("po") + ">", cls);
    }

    // Escaped text with every http(s) URL turned into a link (new tab).
    // Only http:// and https:// match, so nothing else becomes clickable;
    // trailing punctuation stays outside the link.
    function linkifyText(text) {
      return esc(text).replace(/https?:\/\/[^\s<"']+/gi, function (url) {
        var tail = url.match(/[).,;:!?]+$/);
        var core = tail ? url.slice(0, -tail[0].length) : url;
        return '<a href="' + core + '" target="_blank" rel="noopener noreferrer">' + core + "</a>" + (tail ? tail[0] : "");
      });
    }

    // HubSpot Tracking Details (delivery_details) is one block per package,
    // separated by a dashed line (" - - - - -"):
    //   Status: On the Way / Pickup Date: 2026-10-16 / Delivery Date: 2026-10-21 /
    //   https://www.ups.com/track?tracknum=1Z… / Recent Update: / Departed from Facility (2026-10-17)
    // Returns [{ status, pickup, delivery, url, tracking, update, updateDate, extra[] }],
    // or null when nothing in it looks like a package (the raw text is shown then).
    function parseTracking(text) {
      var blocks = String(text || "").split(/^\s*-(?:\s*-)+\s*$/m);
      var pkgs = blocks.map(function (b) {
        var pkg = { status: "", pickup: "", delivery: "", url: "", tracking: "", update: "", updateDate: "", extra: [] };
        var lines = b.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
        for (var i = 0; i < lines.length; i++) {
          var l = lines[i], m;
          if ((m = l.match(/^status\s*:\s*(.*)$/i))) pkg.status = m[1];
          else if ((m = l.match(/^pickup date\s*:\s*(.*)$/i))) pkg.pickup = m[1];
          else if ((m = l.match(/^delivery date\s*:\s*(.*)$/i))) pkg.delivery = m[1];
          else if ((m = l.match(/^recent update\s*:\s*(.*)$/i))) {
            // The update is usually on the next line ("Recent Update:" then the text).
            pkg.update = m[1] || (lines[i + 1] && !/^[a-z ]+:/i.test(lines[i + 1]) ? lines[++i] : "");
          } else if (/^https?:\/\/\S+$/i.test(l) && !pkg.url) pkg.url = l;
          else pkg.extra.push(l);
        }
        var d = pkg.update.match(/^(.*?)\s*\((\d{4}-\d{2}-\d{2})\)\s*$/);
        if (d) { pkg.update = d[1]; pkg.updateDate = d[2]; }
        if (pkg.url) {
          var t = pkg.url.match(/[?&](?:tracknum|tracknumbers?|trknbr|tLabels)=([^&#]+)/i);
          pkg.tracking = t ? decodeURIComponent(t[1]) : "";
        }
        return pkg;
      }).filter(function (p) { return p.status || p.url || p.pickup || p.delivery || p.update || p.extra.length; });
      var parsed = pkgs.filter(function (p) { return p.status || p.url || p.delivery; }).length;
      return pkgs.length && parsed ? pkgs : null;
    }

    function isDelivered(st) { return /deliver(ed|y complete)/i.test(st) && !/out for/i.test(st); }

    function pkgStatusClass(st) {
      return isDelivered(st) ? "fop-status--invoice"
        : /exception|delay|return|fail|cancel/i.test(st) ? "fop-status--cancel" : "";
    }

    function tdate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) ? dateText(v) : v; }

    function trackingPackagesHtml(pkgs) {
      var uniq = function (k) { return pkgs.map(function (p) { return p[k]; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }); };
      var statuses = uniq("status"), deliveries = uniq("delivery");
      var sum = [pkgs.length + (pkgs.length === 1 ? " package" : " packages")];
      // One status: "On the Way"; several: "2 On the Way, 1 Delivered".
      if (statuses.length === 1) sum.push(statuses[0]);
      else if (statuses.length > 1) sum.push(statuses.map(function (st) {
        return pkgs.filter(function (p) { return p.status === st; }).length + " " + st;
      }).join(", "));
      if (deliveries.length === 1) sum.push("Delivery " + tdate(deliveries[0]));
      return '<div class="fop-pkgs">' +
        '<div class="fop-pkgs__sum">' + sum.map(esc).join(" · ") + "</div>" +
        '<div class="fop-pkgs__grid">' + pkgs.map(function (p, i) {
          var row = function (label, v) { return v ? "<dt>" + esc(label) + "</dt><dd>" + esc(v) + "</dd>" : ""; };
          var trk = p.url
            ? '<a class="fop-pkg__trk" href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(p.url) + '">' +
              esc(p.tracking || "Track package") + EXT_ICON + "</a>"
            : "";
          return '<div class="fop-pkg">' +
            '<div class="fop-pkg__top"><span class="fop-pkg__n">Package ' + (i + 1) + (pkgs.length > 1 ? " of " + pkgs.length : "") + "</span>" +
            (p.status ? '<span class="fop-status fop-status--sm ' + pkgStatusClass(p.status) + '">' + esc(p.status) + "</span>" : "") + "</div>" +
            trk +
            '<dl class="fop-pkg__dates">' + row("Pickup", tdate(p.pickup)) + row("Delivery", tdate(p.delivery)) + "</dl>" +
            // A delivered package skips "Latest" (it only repeats DELIVERED and the date).
            (p.update && !isDelivered(p.status) && !isDelivered(p.update) ? '<div class="fop-pkg__upd"><span class="fop-pkg__lbl">Latest</span> ' + esc(p.update) +
              (p.updateDate ? ' <span class="fop-muted">· ' + esc(tdate(p.updateDate)) + "</span>" : "") + "</div>" : "") +
            (p.extra.length ? '<div class="fop-pkg__extra">' + p.extra.map(linkifyText).join("<br>") + "</div>" : "") +
            "</div>";
        }).join("") + "</div></div>";
    }

    // Row under the notes on an existing order: HubSpot's Tracking Details
    // (delivery_details), read-only, full width: a summary and one card per
    // package (parseTracking). Text that doesn't parse is shown as written
    // with its links clickable. It replaced a separate Tracking link field
    // (HubSpot delivery_tracking_link), since the details carry every link.
    function trackingHtml() {
      var ex = state.existing;
      if (!ex) return "";
      var text = String(ex.tracking_details || "").replace(/\s+$/, "");
      // No tracking in HubSpot: no row at all (on request).
      if (!text) return "";
      var pkgs = parseTracking(text);
      var inner = pkgs ? trackingPackagesHtml(pkgs)
        : '<div class="fop-input fop-linkbox fop-trackbox">' + linkifyText(text) + "</div>";
      return field("Tracking details", inner, "fop-field--full");
    }

    // ── Branch tabs (2026-11-04, on request: phones first, "on mobile it has
    // to be tabs", then desktop too). With several rows, a tab per branch and
    // only the open tab's row shows (phones also hide its Ship branch field:
    // the tab names it). A tab with a missing ship via or date shows a red
    // dot.
    var shipTabPick = "";
    function shipTab() {
      var rows = shipRows();
      return rows.indexOf(shipTabPick) >= 0 ? shipTabPick : rows[0];
    }
    function shipRowIncomplete(b) {
      var s = shipOf(b);
      return !s.shipVia || !s.shipDate || !s.requiredDate || s.requiredDate < s.shipDate;
    }
    function shipTabsHtml(rows, tab) {
      if (rows.length < 2) return "";
      // The generation tabs' look (.fop-tabs / .fop-tab, 2026-11-04, on request).
      return '<div class="fop-tabs fop-ship-tabs" role="tablist" aria-label="Ship branches">' + rows.map(function (b) {
        var known = BRANCHES.filter(function (x) { return x[0] === String(b); })[0];
        var n = sentLines().filter(function (l) { return lineBranch(l) === b; }).length;
        var c = branchColor(b);
        return '<button type="button" class="fop-tab fop-ship-tab' + (b === tab ? " fop-tab--active" : "") + (c ? " fop-br-c" : "") + '"' + colorAttr(c) + ' role="tab" data-action="ship-tab" data-branch-tab="' + esc(b) + '"' +
          ' aria-selected="' + (b === tab) + '" aria-controls="fop-ship-panel-' + esc(b) + '" title="' + esc(branchName(b) + ", " + n + " line" + (n === 1 ? "" : "s")) + '">' +
          // "16 Salinas" (2026-11-05, on request; before, the name alone).
          esc(known ? b + " " + known[1] : b) + ' <span class="fop-ship-tab__sub">· ' + n + " line" + (n === 1 ? "" : "s") + "</span>" +
          '<span class="fop-ship-tab__dot" aria-label="Missing ship via or date"' + (shipRowIncomplete(b) && !linesLocked() ? "" : " hidden") + "></span></button>";
      }).join("") + "</div>";
    }
    // Opens branch b's tab (no redraw, so focus and pickers stay).
    function openShipTab(b) {
      var rows = shipRows();
      var from = rows.indexOf(shipTab());
      shipTabPick = b;
      // Nudge direction: from the right when moving to a later tab.
      var dir = rows.indexOf(b) >= from ? "fop-tab-in--r" : "fop-tab-in--l";
      root.querySelectorAll("#fop-head-ship [data-branch-tab]").forEach(function (t) {
        var on = t.getAttribute("data-branch-tab") === b;
        t.classList.toggle("fop-tab--active", on);
        t.setAttribute("aria-selected", String(on));
      });
      root.querySelectorAll("#fop-head-ship [data-ship-row]").forEach(function (r) {
        var on = r.getAttribute("data-ship-row") === b;
        var was = r.classList.contains("is-active");
        r.classList.toggle("is-active", on);
        // A 90ms nudge on the new tab's values: in from the side moved
        // toward, with a fade (labels stay), so the switch shows (2026-11-04,
        // on request; styles.css .fop-tab-in).
        if (on && !was) {
          r.classList.remove("fop-tab-in--r", "fop-tab-in--l");
          void r.offsetWidth;
          r.classList.add(dir);
        }
      });
      autosizeNotesPair();
    }
    function refreshShipTabDots() {
      root.querySelectorAll("#fop-head-ship [data-branch-tab]").forEach(function (t) {
        var dot = t.querySelector(".fop-ship-tab__dot");
        if (dot) dot.hidden = !(shipRowIncomplete(t.getAttribute("data-branch-tab")) && !linesLocked());
      });
    }

    // Branch b as the ship branch dropdown shows it ("1 - Wichita · 1,338 mi").
    function branchLabel(b) {
      var o = branchOptions().filter(function (x) { return String(x[1]) === String(b); })[0];
      return o ? o[0] : branchName(b);
    }

    // One header grid per ship branch: ship branch, ship via, ship date and
    // required date, then that branch's shipping instructions across the
    // full width. Several branches: one tab each (shipTabsHtml(), desktop
    // and phones since 2026-11-04) and only the open one's grid shows. The
    // header branch's row edits the header; the others carry data-branch.
    // Flatpickr calendars (initDatePickers) replace the date inputs.
    function shipRowsHtml() {
      var h = state.header;
      var rows = shipRows();
      var multi = rows.length > 1;
      var branches = branchOptions();
      var tab = shipTab();
      return shipTabsHtml(rows, tab) + rows.map(function (b) {
        var s = shipOf(b);
        var other = b && b !== h.shipBranch ? b : null;
        var ba = other ? ' data-branch="' + esc(other) + '"' : "";
        return '<div class="fop-head__grid fop-head__grid--ship' + (multi ? " fop-head__grid--tabbed" : "") +
          (multi && b === tab ? " is-active" : "") + '" data-ship-row="' + esc(b) + '"' + (multi ? ' role="tabpanel" id="fop-ship-panel-' + esc(b) + '"' : "") + ">" +
          // Phones: ship branch and ship via each take a full row (--mfull).
          // Several branches (2026-11-04, on request): the branch is a grayed
          // box with the dropdown's text (name and distance), not clickable
          // (lines change branch on their inventory tiles); one branch keeps
          // the dropdown.
          (multi
            ? field("Ship branch", '<input class="fop-input fop-input--fixed" value="' + esc(branchLabel(b)) + '" disabled>' +
                '<span class="fop-branch-hint">' + esc(branchLinesText(b)) + "</span>", "fop-field--mfull")
            : field("Ship branch", selectHtml("shipBranch", branches, b, "Select…"), "fop-field--mfull", "shipBranch")) +
          // Phones hide the Ship branch box (the tab names the branch), so
          // its line numbers go above Ship via instead (2026-11-05, on
          // request). Desktop hides this one.
          (multi ? '<div class="fop-ship-lines">' + esc(branchLinesText(b)) + "</div>" : "") +
          field("Ship via", shipViaSelectHtml(s.shipVia, b), "fop-field--mfull", "shipVia") +
          field("Ship date", '<input class="fop-input fop-date" data-date="shipDate"' + ba + ' value="' + esc(s.shipDate) + '"' + lockAttr("shipDate") + ">", "", "shipDate") +
          field("Required date", '<input class="fop-input fop-date" data-date="requiredDate"' + ba + ' value="' + esc(s.requiredDate) + '"' + lockAttr("requiredDate") + ">", "", "requiredDate") +
          // Per generation too (2026-11-04, on request), full width under
          // the branch's ship via and dates. Multi-line, grows with its text.
          field("Shipping instructions", '<textarea class="fop-input fop-notes" rows="1" data-head="shippingInstructions"' + ba + lockAttr("shippingInstructions") + ">" +
            esc(s.shippingInstructions || "") + "</textarea>", "fop-field--full", "shippingInstructions", other) +
          "</div>";
      }).join("") +
        (multi && !linesLocked() ? '<div class="fop-head__ship-note">One generation per ship branch, each with its own ship via and dates.</div>' : "");
    }

    function headerHtml() {
      var h = state.header;
      return (
        // Always open (no longer collapsible, on request).
        '<section class="fop-head' + (headLocked() ? " fop-head--locked" : "") + '" id="fop-head" aria-labelledby="fop-head-title">' +
        '<div class="fop-head__sum" id="fop-head-title">Header</div>' +
        // Rows of up to three (user's order); fop-field--row starts a new row.
        // Inside sales and print status only on an existing order that is
        // not a bid.
        // Shipping, one row per ship branch (2026-11-04, on request), then
        // the fields every branch shares.
        '<div class="fop-head__ship" id="fop-head-ship" data-key="' + esc(shipRowsKey()) + '">' + shipRowsHtml() + "</div>" +
        '<div class="fop-head__grid fop-head__grid--main">' +
        // Four columns on desktop, like the ship rows (2026-11-04, on
        // request): outside sales, writer, order date (the fourth left
        // blank); then price branch, customer P/O, email and, on an existing
        // order, phone. Order date is never editable: the order's own, or
        // today on a new order (Eclipse dates it when it is created).
        outsideSalesField("fop-field--row") + writerField() +
        field("Order date", '<input class="fop-input" value="' + esc(dateText(state.existing ? state.existing.order_date : isoDate(0))) + '" disabled>') +
        priceBranchField("fop-field--row") + poField() + emailField() +
        (state.existing ? field("Phone", '<input class="fop-input" value="' + esc(state.existing.phone || "") + '" disabled>') : "") +
        // An order that is not a bid adds a row: inside sales, release and
        // print status. Release is hidden on a new order and a bid (a new
        // order still sends the bill-to's default release).
        orderInfoField("insideSales", "fop-field--row") +
        (linesLocked() ? field("Customer release #", '<input class="fop-input" data-head="release" maxlength="30" value="' + esc(h.release) + '"' + lockAttr("release") + ">") : "") +
        orderInfoField("printStatus") +
        // Last: internal notes across the full width (2026-11-04, on request;
        // shipping instructions moved up into each branch's row). Grows with
        // its text (autosize()).
        field("Internal notes (no credit cards)", '<textarea class="fop-input fop-notes" rows="1" data-head="internalNotes"' + lockAttr("internalNotes") + ">" + esc(h.internalNotes) + "</textarea>", "fop-field--full") +
        trackingHtml() +
        "</div></section>"
      );
    }

    function lineRowHtml(line, r) {
      // A non-bid existing order shows its lines read-only (arrows still move).
      var ro = linesLocked() ? " readonly" : "";
      // The freight line's qty is fixed at 1: no steppers, read-only box.
      var qro = ro || (isFreightLine(line) ? " readonly" : "");
      var edited = line.priceOverride && !line.keepPrice;
      return (
        // fop-line--sel: the selected line (state.focus.r). Phones show every
        // other editable line compact, like a locked order's (styles.css).
        '<div class="fop-line' + (r % 2 ? " fop-line--alt" : "") + (ro ? " fop-line--ro" : "") + (r === state.focus.r && !lineClosed ? " fop-line--sel" : "") +
          // Phones hide qty and price until a product is picked (styles.css).
          (!ro && !line.productId ? " fop-line--noprod" : "") + '" data-row="' + r + '" role="row">' +
        '<div class="fop-cell fop-cell--num" role="cell">' + (r + 1) + "</div>" +
        '<div class="fop-cell fop-cell--product' + (!ro && line.productId ? " fop-cell--tiled" : "") + '" role="cell">' +
        '<label class="fop-mlabel">Product</label>' +
        // An editable line with a product shows its id as a tile (like the
        // customer id tiles); a click, or focus reaching the box (arrows,
        // Tab), turns it back into the product box (tileProduct).
        (ro ? "" : '<button type="button" class="fop-badge fop-pid' + (lineColor(line) ? " fop-br-c" : "") + '"' + colorAttr(lineColor(line)) + ' tabindex="-1" data-action="edit-product" data-r="' + r + '" ' +
          'title="Change product" aria-label="Change product, line ' + (r + 1) + '">' + esc(pidText(line)) + "</button>") +
        '<div class="fop-ac">' +
        '<input class="fop-input fop-grid-in" data-r="' + r + '" data-c="0" autocomplete="off" spellcheck="false" ' +
        'placeholder="' + (ro ? "" : "Search…") + '" value="' + esc(ro ? pidText(line) : line.productId) + '" aria-label="Product, line ' + (r + 1) + '"' + ro + ">" +
        '<div class="fop-ac__list" role="listbox"></div></div>' +
        // Phones: a read-only line shows its product id in a tile top right
        // instead of the (read-only) product box.
        (ro && line.productId ? '<span class="fop-badge fop-line__id' + (lineColor(line) ? " fop-br-c" : "") + '"' + colorAttr(lineColor(line)) + ">" + esc(pidText(line)) + "</span>" : "") +
        "</div>" +
        '<div class="fop-cell fop-cell--desc" role="cell" data-cell="desc">' + descHtml(line) + "</div>" +
        '<div class="fop-cell fop-cell--qty" role="cell">' +
        '<label class="fop-mlabel">Qty</label>' +
        '<div class="fop-qty">' +
        (qro ? "" : '<button class="fop-step" tabindex="-1" data-action="qty-dec" data-r="' + r + '" aria-label="Decrease">−</button>') +
        // The box holds the bare number; showQty lays "50 ft" over it
        // (unit in grey) while it is not focused.
        '<span class="fop-qty__box">' +
        '<input class="fop-input fop-grid-in fop-num" data-r="' + r + '" data-c="1" inputmode="numeric" autocomplete="off" ' +
        'value="' + esc(line.qty) + '" aria-label="Quantity, line ' + (r + 1) + '"' + qro + ">" +
        '<span class="fop-qty__show" aria-hidden="true"></span></span>' +
        (qro ? "" : '<button class="fop-step" tabindex="-1" data-action="qty-inc" data-r="' + r + '" aria-label="Increase">+</button>') +
        "</div></div>" +
        '<div class="fop-cell fop-cell--price" role="cell">' +
        '<label class="fop-mlabel">Unit price</label>' +
        '<input class="fop-input fop-grid-in fop-num' + (edited ? " fop-input--override" : "") + '" data-r="' + r + '" data-c="2" autocomplete="off" ' +
        'inputmode="decimal" value="' + esc(priceText(line)) + '" aria-label="Unit price, line ' + (r + 1) + '"' + ro + ">" +
        "</div>" +
        '<div class="fop-cell fop-cell--cost fop-num" role="cell" data-cell="cost">' + costHtml(line) + "</div>" +
        '<div class="fop-cell fop-cell--ext fop-num" role="cell" data-cell="ext">' + extHtml(line) + "</div>" +
        // No stock columns at all on an invoiced / cancelled order.
        (noStock() ? "" : '<div class="fop-cell fop-cell--stock fop-num" role="cell" data-cell="avail">' + availHtml(line) + "</div>" +
          (inlineLayout ? '<div class="fop-cell fop-cell--stock fop-num" role="cell" data-cell="total">' + totalStockHtml(line) + "</div>" : "")) +
        '<div class="fop-cell fop-cell--del" role="cell">' +
        (detailsLayout ? '<span data-cell="details-btn">' + detailsBtnHtml(line, r) + "</span>" : "") +
        (ro ? "" : '<button class="fop-icon-btn" tabindex="-1" data-action="remove-line" data-r="' + r + '" aria-label="Remove line ' + (r + 1) + '">×</button>') +
        "</div>" +
        (inlineLayout ? inlineStripsHtml(line, r) : "") +
        "</div>"
      );
    }

    // Inline layout: stock, qty breaks and the line comment in one panel
    // under the focused line only (stripShown). The comment box is drawn once
    // here and only shown / hidden afterwards, so typing in it never loses
    // focus to a refresh.
    function stripShown(r) {
      var line = state.lines[r];
      // Invoiced / cancelled: no stock, and their lines take no comment.
      return inlineLayout && r === state.focus.r && !lineClosed && !!line && !line.custom && !!line.productId &&
        (!noStock() || commentEditable(line));
    }

    function inlineStripsHtml(line, r) {
      var on = stripShown(r);
      var hid = on ? "" : " hidden";
      var shid = on && !noStockLine(line) ? "" : " hidden";
      var withStock = !noStock();
      return (withStock ? '<div class="fop-stockstrip" data-cell="strip"' + shid + ">" + (on ? stockStripHtml(line, false, r) : "") + "</div>" : "") +
        (withStock ? '<div class="fop-stockstrip" data-cell="breaks"' + shid + ">" + (on ? breaksStripHtml(line) : "") + "</div>" : "") +
        '<div class="fop-stockstrip fop-stockstrip--comment' + (withStock ? "" : " fop-stockstrip--solo") +
        (commentClosed(line) ? " fop-stockstrip--cmt-closed" : "") + '" data-cell="comment"' + hid + ">" +
        commentFieldHtml(line, r, "fop-ic-" + line.key) + "</div>";
    }

    // Line comment box (inline strip and the Line details dialog). Every
    // line of a new order or a bid takes one. On a loaded bid line it is
    // added to the line's Eclipse comments (shown under the description):
    // Eclipse cannot edit a line's comments, so update-bid re-creates the line.
    function commentEditable(line) { return !linesLocked() && !line.custom; }

    // Phones: an empty comment box stays folded behind an "Add line comment"
    // button (CSS shows the button only under 768px; desktop always shows the
    // box). It folds again when left empty.
    function commentClosed(line) { return commentEditable(line) && !(line.comment || "").trim(); }

    function commentFieldHtml(line, r, id, value) {
      var lbl = '<label class="fop-strip__lbl" for="' + id + '">Line comment</label>';
      if (!commentEditable(line)) return lbl + '<span class="fop-muted">Comments can only be added on a new order or a bid.</span>';
      return lbl + '<textarea class="fop-input fop-line-comment" id="' + id + '" data-comment="' + r + '" rows="1" maxlength="500" ' +
        (line.orig ? 'placeholder="Added to this line\'s comments on Update Bid" ' : "") +
        'aria-label="Comment, line ' + (r + 1) + '">' + esc(value != null ? value : line.comment) + "</textarea>" +
        '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fop-addcmt" tabindex="-1" data-action="open-comment" data-r="' + r + '">+ Add line comment</button>';
    }

    // Details layout: the button left of the × on a line with a product. It
    // is gold-dotted when the line has a comment.
    function detailsBtnHtml(line, r) {
      if (!line.productId || (noStock() && !commentEditable(line))) return "";
      var has = !!(line.comment && line.comment.trim());
      return '<button class="fop-icon-btn fop-detail-btn' + (has ? " fop-detail-btn--has" : "") + '" tabindex="-1" data-action="open-details" data-r="' + r + '" ' +
        'aria-label="Details, line ' + (r + 1) + (has ? " (has a comment)" : "") + '" title="Inventory, quantity breaks and line comment (' + altKey("D") + ')">' +
        '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h10M3 12h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>' +
        "</button>";
    }

    // A custom line, numbered with the others: a Custom tag with the ideal
    // SKU (click to edit), the name with its variation and customizations,
    // and the rep's qty / price / est. COGS. It has no inputs, so the arrow
    // keys skip it (nextGridRow); edited in the Custom line dialog.
    function customRowHtml(cl, r) {
      var sub = [];
      if (cl.variationSku) sub.push("Variation of " + cl.variationSku + (cl.variationDesc ? " " + cl.variationDesc : "") + (cl.serial ? " · SN " + cl.serial : ""));
      if (cl.customizations.length) sub.push(cl.customizations.join(" · "));
      return (
        '<div class="fop-line fop-line--custom' + (r % 2 ? " fop-line--alt" : "") + '" data-custom="' + r + '" role="row">' +
        '<div class="fop-cell fop-cell--num" role="cell">' + (r + 1) + "</div>" +
        '<div class="fop-cell fop-cell--product" role="cell">' +
        '<button class="fop-custom-tag" data-action="edit-custom" data-r="' + r + '" title="Edit custom line">' +
        '<span class="fop-badge">Custom</span>' + (cl.idealSku ? '<span class="fop-custom-tag__sku">' + esc(cl.idealSku) + "</span>" : "") +
        "</button></div>" +
        '<div class="fop-cell fop-cell--desc" role="cell">' + esc(cl.name) +
        (sub.length ? '<span class="fop-muted fop-block">' + esc(sub.join(" · ")) + "</span>" : "") + "</div>" +
        // Qty is edited right on the line (2026-11-05, on request: "need to
        // modify the quantity on custom lines"); the box is not a grid box,
        // so the arrow keys still step over the line.
        '<div class="fop-cell fop-cell--qty fop-custom-qty" role="cell"><label class="fop-mlabel" for="fop-cqty-' + r + '">Qty</label>' +
        '<div class="fop-qty">' +
        '<button class="fop-step" tabindex="-1" data-action="cqty-dec" data-r="' + r + '" aria-label="Decrease">−</button>' +
        '<span class="fop-qty__box"><input class="fop-input fop-num" id="fop-cqty-' + r + '" data-cqty="' + r + '" inputmode="numeric" autocomplete="off" ' +
        'value="' + esc(cl.qty) + '" aria-label="Quantity, custom line ' + (r + 1) + '"></span>' +
        '<button class="fop-step" tabindex="-1" data-action="cqty-inc" data-r="' + r + '" aria-label="Increase">+</button>' +
        "</div></div>" +
        '<div class="fop-cell fop-cell--price fop-num fop-custom-num" role="cell"><span class="fop-mlabel">Unit price </span>' + unitMoney(cl.price) + "</div>" +
        '<div class="fop-cell fop-cell--cost fop-num" role="cell" title="Estimated COGS"><span class="fop-mlabel">Est. COGS </span>' + money(cl.cogs) + "</div>" +
        '<div class="fop-cell fop-cell--ext fop-num" role="cell"><span class="fop-mlabel">Ext </span>' + money(cl.price * cl.qty) + marginHtml(cl.price, cl.cogs) + "</div>" +
        // Br: Inv shows the branch the line ships from (picked in the
        // dialog; no stock for a custom line).
        (noStock() ? "" : '<div class="fop-cell fop-cell--stock fop-num" role="cell" data-cell="avail">' +
          (lineBranch(state.lines[r]) ? '<span class="fop-mlabel">Ships from </span><span class="fop-muted" title="Ships from ' + esc(branchName(lineBranch(state.lines[r]))) + '">' +
            brNumHtml(lineBranch(state.lines[r])) + "</span>" : "") + "</div>" +
          (inlineLayout ? '<div class="fop-cell fop-cell--stock" role="cell" data-cell="total"></div>' : "")) +
        '<div class="fop-cell fop-cell--del" role="cell">' +
        '<button class="fop-icon-btn" tabindex="-1" data-action="remove-line" data-r="' + r + '" aria-label="Remove line ' + (r + 1) + '">×</button>' +
        "</div>" +
        '<div class="fop-stockstrip fop-stockstrip--solo fop-stockstrip--custom" data-cell="cstrip"' + (customStripShown(r) ? "" : " hidden") + ">" +
        customStripHtml(state.lines[r], r) + "</div>" +
        "</div>"
      );
    }

    // Branch tiles under a custom line (2026-11-05, on request: "once they
    // hit save they should also be able to do it in the lines table, just
    // like any other product (just don't show a # for inventory, and no qty
    // breaks)"). Shown while the line is selected (a click on it; a click
    // away closes it, like the strips under a product line), in every
    // layout, since a custom line has no side box section or Details
    // dialog. Tiles: every branch the rep may use, closest first, no + list.
    // No stock counts, no qty breaks.
    function customStripShown(r) {
      return r === state.focus.r && !lineClosed && !linesLocked() && !!state.lines[r] && !!state.lines[r].custom;
    }

    function customStripHtml(line, r) {
      if (!line || !line.custom) return "";
      var ship = lineBranch(line);
      // Every branch this rep may use (plus the line's own), no + list:
      // a custom line has no stock anywhere, so there is nothing to sort
      // tiles from the rest by (2026-11-05, on request).
      var ids = myBranches().map(function (b) { return b[0]; });
      if (ship && ids.indexOf(ship) < 0) ids.push(ship);
      var rows = ids.map(function (id) { return { id: id, name: branchNameOf(id) }; });
      rows.sort(byShipToDistance);
      return '<span class="fop-strip__lbl">Ship branch</span>' + rows.map(function (x) {
        var on = x.id === ship;
        return '<button type="button" class="fop-chip fop-chip--pick fop-chip--nocount' + (on ? " fop-chip--ship" : "") + '" tabindex="-1" data-action="pick-branch" data-r="' + r +
          '" data-branch="' + esc(x.id) + '" aria-pressed="' + on + '" title="' + (on ? "Ships from " : "Ship this line from ") + esc(x.id + " " + x.name) + '">' +
          '<span class="fop-chip__br">' + esc(x.id) + (x.name ? " " + esc(x.name) : "") + "</span></button>";
      }).join("");
    }

    // Show only the selected custom line's branch tiles.
    function refreshCustomStrips() {
      root.querySelectorAll('[data-cell="cstrip"]').forEach(function (el) {
        var row = el.closest("[data-custom]");
        el.hidden = !(row && customStripShown(Number(row.getAttribute("data-custom"))));
      });
    }

    // Custom line dialog: the branch the line ships from (2026-11-05, on
    // request: "select a branch for custom lines"). Same list as the
    // header's Ship branch (closest first, only branches this rep may use).
    // A line on another branch than the header's gets its own generation,
    // like a product line moved on its inventory tiles.
    function customBranchFieldHtml(d) {
      var opts = branchOptions();
      var v = String(d.branch || "");
      var known = opts.some(function (o) { return String(o[1]) === v; });
      return '<div class="fop-field fop-custom-form__wide"><label class="fop-label" for="fop-cf-branch">Ship branch</label>' +
        '<select class="fop-input" id="fop-cf-branch" data-cf="branch">' +
        (v ? "" : '<option value="" selected>Same as the order</option>') +
        (v && !known ? '<option value="' + esc(v) + '" selected>' + esc(branchName(v)) + "</option>" : "") +
        opts.map(function (o) {
          return '<option value="' + esc(o[1]) + '"' + (String(o[1]) === v ? " selected" : "") + ">" + esc(o[0]) + "</option>";
        }).join("") + "</select></div>";
    }

    // "Custom line" dialog: add or edit one custom line.
    function customModalHtml() {
      var m = state.customModal, d = m.draft, er = m.errors;
      var input = function (key, label, attrs, cls, origCell) {
        return '<div class="fop-field ' + (cls || "") + '"><label class="fop-label" for="fop-cf-' + key + '">' + label + "</label>" +
          '<input class="fop-input' + (er[key] ? " fop-input--err" : "") + '" id="fop-cf-' + key + '" data-cf="' + key + '" autocomplete="off" ' +
          (attrs || "") + ' value="' + esc(d[key]) + '">' +
          (origCell ? '<span class="fop-muted fop-block fop-custom-orig" data-cell="' + origCell + '">' + customOrigHtml(d, key) + "</span>" : "") +
          (er[key] ? '<span class="fop-warn-text fop-block">' + esc(er[key]) + "</span>" : "") + "</div>";
      };
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-custom-title">' +
        '<div class="fop-modal__box">' +
        '<h2 class="fop-h2" id="fop-custom-title">' + (m.r >= 0 ? "Edit custom line " + (m.r + 1) : "Add custom line") + "</h2>" +
        '<div class="fop-custom-form">' +
        // Slider switch (a styled checkbox, so Space and the change events still work).
        // First, so a picked product can fill the name, price and COGS below.
        '<label class="fop-toggle fop-custom-form__wide"><input type="checkbox" role="switch" data-cf="variation"' + (d.variation ? " checked" : "") + ">" +
        '<span class="fop-toggle__track" aria-hidden="true"></span>Variation of an existing product</label>' +
        '<div class="fop-custom-form__wide fop-custom-var" data-cell="custom-var"' + (d.variation ? "" : " hidden") + ">" +
        variationFieldHtml(d, er) +
        input("serial", 'Serial number <span class="fop-muted">(optional)</span>', 'maxlength="60" spellcheck="false"') +
        "</div>" +
        input("name", "Suggested Name", 'maxlength="120"', "fop-custom-form__wide") +
        input("qty", "Quantity", 'inputmode="numeric"') +
        input("price", "Unit price", 'inputmode="decimal" placeholder="0.00"', "", "orig-price") +
        input("cogs", "Unit COGS (estimate)", 'inputmode="decimal" placeholder="0.00"', "", "orig-cogs") +
        customBranchFieldHtml(d) +
        '<div class="fop-custom-form__wide fop-custom-margin" data-cell="custom-margin">' + customMarginHtml(d) + "</div>" +
        '<div class="fop-field fop-custom-form__wide"><label class="fop-label" for="fop-cf-customizations">Customizations <span class="fop-muted">(one per line, e.g. 3" rear fill)</span></label>' +
        '<textarea class="fop-input fop-notes" id="fop-cf-customizations" data-cf="customizations" rows="3">' + esc(d.customizations) + "</textarea></div>" +
        "</div>" +
        '<div class="fop-alert fop-alert--info">' + (state.existing ? "Saved to the bid with Update Bid, as Eclipse product 15680 (ITEM:) with these details in its line comment. A bid with unsaved custom lines can't be converted to an order."
          : "An order with custom lines can only be placed as a bid. They go to Eclipse as product 15680 (ITEM:) with these details in the line comment.") + "</div>" +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="close-custom">Cancel <span class="fop-key">Esc</span></button>' +
        '<button class="fop-btn" data-action="save-custom"' + (customSaveBlock(d) ? ' aria-disabled="true" title="' + customSaveBlock(d) + '"' : "") + ">" + (m.r >= 0 ? "Save" : "Add line") + ' <span class="fop-key fop-key--dark">Enter</span></button>' +
        "</div></div></div>"
      );
    }

    // Existing SKU: the same product search as the grid's Product cell
    // (acSearch kind "variation"). A picked product shows as one box with a
    // small id tile inside it, before the name (2026-10-22, was the tile
    // beside the box); a click on it, or focus reaching the search box,
    // turns it back into the search box (tileVariation).
    function variationFieldHtml(d, er) {
      var picked = !!(d.variationSku && d.variationDesc);
      return '<div class="fop-field"><label class="fop-label" for="fop-cf-variationSku">Existing product</label>' +
        '<div class="fop-cpick' + (picked ? " fop-cpick--tiled" : "") + '" data-cell="variation-pick">' +
        '<div class="fop-input fop-cpick__name" data-action="edit-variation" data-cell="variation-desc" title="Change product: ' + esc(d.variationDesc) + '">' +
        '<span class="fop-badge fop-cpick__id">' + esc(d.variationSku) + "</span>" +
        '<span class="fop-cpick__txt">' + esc(d.variationDesc) + "</span></div>" +
        '<div class="fop-ac"><input class="fop-input' + (er.variationSku ? " fop-input--err" : "") + '" id="fop-cf-variationSku" data-cf="variationSku" ' +
        'autocomplete="off" spellcheck="false" placeholder="Search…" aria-expanded="false" value="' + esc(d.variationSku) + '">' +
        '<div class="fop-ac__list" role="listbox"></div></div></div>' +
        (er.variationSku ? '<span class="fop-warn-text fop-block">' + esc(er.variationSku) + "</span>" : "") + "</div>";
    }

    // Custom line dialog: on shows the picked product's box (id tile + name)
    // (only while a product is picked), off shows the search box.
    function tileVariation(on) {
      var m = state.customModal;
      var box = root.querySelector('[data-cell="variation-pick"]');
      if (!m || !box) return;
      var d = m.draft;
      box.querySelector(".fop-cpick__id").textContent = d.variationSku;
      box.querySelector(".fop-cpick__txt").textContent = d.variationDesc;
      box.querySelector(".fop-cpick__name").title = "Change product: " + d.variationDesc;
      box.classList.toggle("fop-cpick--tiled", !!(on && d.variationSku && d.variationDesc));
    }

    // The picked product's own unit price (for the dialog's qty) or unit
    // cost, from the product-inquiry lookup, shown under the Unit price and
    // Unit COGS fields of a variation. Empty with no product picked.
    function customOrigHtml(d, key) {
      if (!d.variation || !d.variationDesc || !d.variationSku) return "";
      var q = quoteCache[String(d.variationSku)];
      if (!q || q.loading) return "Original: loading…";
      if (!q.data) return "Original: not available";
      var v = key === "price" ? breakPrice(q.data, Number(d.qty) || 1) : parseFloat(q.data.unit_cost);
      return v != null && isFinite(v) ? "Original: " + money(v) : "Original: not available";
    }

    // Refresh the "Original" hints and fill Name, Unit price and Unit COGS
    // from the picked product where the rep left them blank.
    function refreshCustomOrig() {
      var m = state.customModal;
      if (!m) return;
      var d = m.draft;
      var q = d.variation && d.variationDesc ? quoteCache[String(d.variationSku)] : null;
      if (q && q.data) {
        var fill = { price: breakPrice(q.data, Number(d.qty) || 1), cogs: parseFloat(q.data.unit_cost) };
        Object.keys(fill).forEach(function (k) {
          if (String(d[k]).trim() !== "" || fill[k] == null || !isFinite(fill[k])) return;
          d[k] = String(Math.round(fill[k] * 100) / 100);
          var inp = root.querySelector("#fop-cf-" + k);
          if (inp) inp.value = d[k];
        });
      }
      refreshCustomMargin(d);
      ["price", "cogs"].forEach(function (k) {
        var el = root.querySelector('[data-cell="orig-' + k + '"]');
        if (el) el.textContent = customOrigHtml(d, k);
      });
    }

    // A custom line can't be added while it is priced below its estimated
    // COGS, or while a variation keeps the picked product's own name: Add
    // line / Save is soft-disabled (a click or Enter still runs the
    // validation, which marks the field).
    var BELOW_COGS = "The price is below the estimated COGS.";
    var SAME_NAME = "Change the name: it matches the original product.";
    function customBelowCogs(d) {
      var p = String(d.price).trim(), c = String(d.cogs).trim();
      return p !== "" && c !== "" && isFinite(p) && isFinite(c) && Number(p) < Number(c);
    }
    // Names compare on letters and digits only, ignoring case, so an added
    // space, dot or other punctuation does not count as a change.
    function customSameName(d) {
      if (!d.variation || !d.variationDesc) return false;
      var norm = function (v) { return String(v).toLowerCase().replace(/[^a-z0-9]/g, ""); };
      return norm(d.name) !== "" && norm(d.name) === norm(d.variationDesc);
    }
    function customSaveBlock(d) {
      return customSameName(d) ? SAME_NAME : customBelowCogs(d) ? BELOW_COGS : "";
    }

    // Live ext and margin, and the Add line button's state, after an edit.
    function refreshCustomMargin(d) {
      var mg = root.querySelector('[data-cell="custom-margin"]');
      if (mg) mg.innerHTML = customMarginHtml(d);
      var btn = root.querySelector('[data-action="save-custom"]');
      if (btn) setSoftDisabled(btn, customSaveBlock(d));
      // Fixing the field clears its error from a save attempt.
      var er = state.customModal.errors;
      [["price", BELOW_COGS, customBelowCogs], ["name", SAME_NAME, customSameName]].forEach(function (c) {
        if (er[c[0]] !== c[1] || c[2](d)) return;
        delete er[c[0]];
        var inp = root.querySelector("#fop-cf-" + c[0]);
        if (inp) {
          inp.classList.remove("fop-input--err");
          var msg = inp.parentNode.querySelector(".fop-warn-text");
          if (msg) msg.remove();
        }
      });
    }

    // Live ext and margin under the price fields while the rep types.
    function customMarginHtml(d) {
      var qty = Number(d.qty), price = Number(d.price), cogs = Number(d.cogs);
      if (!(qty > 0) || String(d.price).trim() === "" || !isFinite(price)) return "";
      var out = "Ext " + money(price * qty);
      if (String(d.cogs).trim() !== "" && isFinite(cogs) && price > 0) {
        var margin = (price - cogs) / price * 100;
        out += " · Margin " + margin.toFixed(1) + "%";
        if (cogs > price) return '<span class="fop-warn-text">' + out + " (price is below the estimated COGS)</span>";
      }
      return '<span class="fop-muted">' + out + "</span>";
    }

    // Quantity breaks for one line, like Eclipse's Quantity Breaks box:
    // break qty and unit price (no extension). The tier the line's
    // qty falls in is outlined in gold.
    function breaksStripHtml(line) {
      var q = quoteOf(line);
      if (!q || q.loading) return '<span class="fop-strip__lbl">Quantity breaks</span><span class="fop-dots">···</span>';
      if (q.error) return '<span class="fop-strip__lbl">Quantity breaks</span><span class="fop-warn-text">' + esc(q.error) + "</span>";
      var breaks = (Array.isArray(q.data.quantity_breaks) ? q.data.quantity_breaks : [])
        .map(function (b) { return { qty: Math.max(1, Number(b.startQuantity) || 0), price: parseFloat(b.unitPrice) }; })
        .filter(function (b) { return isFinite(b.price); })
        .sort(function (a, b) { return a.qty - b.qty; });
      var label = '<span class="fop-strip__lbl">Quantity breaks</span>';
      if (breaks.length <= 1) {
        var base = breaks.length ? breaks[0].price : parseFloat(q.data.unit_price);
        return label + '<span class="fop-muted">None · ' + unitMoney(base) + " each</span>";
      }
      var qty = Number(line.qty) || 0;
      var active = -1;
      breaks.forEach(function (b, i) { if (b.qty <= qty) active = i; });
      return label + breaks.map(function (b, i) {
        return '<span class="fop-chip fop-chip--break' + (i === active ? " fop-chip--ship" : "") + '">' +
          '<span class="fop-chip__br">' + b.qty + "+</span>" +
          "<span>" + unitMoney(b.price) + "</span></span>";
      }).join("");
    }


    // Per-branch stock for one line (side box, inline strip, details dialog).
    // Branches with stock, closest to the ship-to first (branch-number order
    // without ship-to coordinates); the line's ship branch is
    // always shown and highlighted. On a new order or a bid each tile is a
    // button: a click ships line r from that branch (pickBranch).
    // withTotal: label reads "Inventory (1,136)" (side and details layouts, which
    // have no All column).
    function stockStripHtml(line, withTotal, r) {
      var q = quoteOf(line);
      // Labelled in every state, so the strip's columns stay aligned.
      if (!q || q.loading) return '<span class="fop-strip__lbl">Inventory</span><span class="fop-dots">···</span>';
      if (q.error) return '<span class="fop-strip__lbl">Inventory</span><span class="fop-warn-text">' + esc(q.error) + "</span>";
      var s = lineStock(line);
      var ship = lineBranch(line);
      var pick = r != null && r >= 0 && !linesLocked();
      var rows = s.rows.map(function (x) {
        var id = branchIdOf(x.warehouse);
        var known = BRANCHES.filter(function (b) { return b[0] === id; })[0];
        learnBranchName(id, x.warehouse);
        return { id: id, name: known ? known[1] : String(x.warehouse || "").replace(/^\d+\s*-\s*/, ""), qty: parseInt(x.warehouseQty, 10) || 0 };
      }).filter(function (x) {
        // A branch kept for other reps shows only when the line is on it.
        return (x.qty > 0 && branchOpen(x.id)) || (ship && x.id === ship);
      });
      // A ship branch with no stock row at all still gets its tile.
      if (ship && !rows.some(function (x) { return x.id === ship; })) {
        rows.push({ id: ship, name: branchNameOf(ship), qty: 0 });
      }
      // Closest to the ship-to first (2026-10-22), not by quantity.
      rows.sort(byShipToDistance);
      var lbl = '<span class="fop-strip__lbl">Inventory' + (withTotal ? " (" + s.total.toLocaleString("en-US") + ")" : "") + "</span>";
      if (!rows.length) return lbl + '<span class="fop-muted">No stock at any branch.</span>' + (pick ? branchMoreHtml(rows, r) : "");
      return lbl + rows.map(function (x) {
        var on = ship && x.id === ship;
        var inner = '<span class="fop-chip__br">' + esc(x.id) + " " + esc(x.name) + '</span><span class="fop-stock ' +
          stockClass(x.qty, branchNeed(line, x.id)) + '">' + x.qty + "</span>";
        if (!pick || !x.id) return '<span class="fop-chip' + (on ? " fop-chip--ship" : "") + '">' + inner + "</span>";
        return '<button type="button" class="fop-chip fop-chip--pick' + (on ? " fop-chip--ship" : "") + '" tabindex="-1" data-action="pick-branch" data-r="' + r +
          '" data-branch="' + esc(x.id) + '" aria-pressed="' + !!on + '" title="' + (on ? "Ships from " : "Ship this line from ") + esc(x.id + " " + x.name) + '">' + inner + "</button>";
      }).join("") + (pick ? branchMoreHtml(rows, r) : "");
    }

    // The + after the inventory tiles lists the branches without a tile
    // (no stock there), so a line can ship from one anyway. A click on one
    // picks it like a tile (pickBranch); the + closes the list again.
    // noCount: a custom line's tiles (no stock, so no "0").
    function branchMoreHtml(shown, r, noCount) {
      var rest = myBranches().filter(function (b) {
        return !shown.some(function (x) { return x.id === b[0]; });
      }).sort(function (a, b) { return byShipToDistance({ id: a[0] }, { id: b[0] }); });
      if (!rest.length) return "";
      var open = state.branchMenu === r;
      return '<button type="button" class="fop-chip fop-chip--pick fop-chip--more" tabindex="-1" data-action="branch-menu" data-r="' + r +
        '" aria-expanded="' + open + '" title="' + (open ? "Hide the other branches" : noCount ? "Ship from another branch" : "Ship from a branch with no stock") + '">' + (open ? "−" : "+") + "</button>" +
        (open ? rest.map(function (b) {
          return '<button type="button" class="fop-chip fop-chip--pick fop-chip--empty' + (noCount ? " fop-chip--nocount" : "") + '" tabindex="-1" data-action="pick-branch" data-r="' + r +
            '" data-branch="' + esc(b[0]) + '" title="Ship this line from ' + esc(b[0] + (b[1] ? " " + b[1] : "")) + (noCount ? "" : " (no stock)") + '">' +
            '<span class="fop-chip__br">' + esc(b[0]) + (b[1] ? " " + esc(b[1]) : "") + "</span>" +
            (noCount ? "" : '<span class="fop-stock ' + stockClass(0, 1) + '">0</span>') + "</button>";
        }).join("") : "");
    }

    // Side layout: Alt+S / the "Stock & qty breaks" button open or close the
    // box. The inline and details layouts have no toggle.
    function toggleStock() {
      if (noStock() || !sideLayout) return;
      state.sidePanel = !state.sidePanel;
      render();
    }

    function descHtml(line) {
      if (!line.productId) return "";
      if (line.lookingUp) return '<span class="fop-dots">···</span>';
      if (line.notFound) return '<span class="fop-warn-text">Product ' + esc(line.productId) + " not found. Retype it or remove the line.</span>";
      var q = quoteOf(line);
      var err = q && q.error ? '<span class="fop-warn-text fop-block">' + esc(q.error) + "</span>" : "";
      var m = minPrice(line);
      var a = autoPrice(line);
      var autoLow = !line.priceOverride && a != null && m != null && a < m;
      var raised = (line.priceRaised || autoLow) && m != null
        ? '<span class="fop-warn-text fop-block">Price raised to the minimum, ' + (floorIsBreak(line) ? "the lowest quantity break" : floorText()) + " (" + unitMoney(m) + ")</span>" : "";
      return esc(line.description || "") + err + raised + certWarnHtml(line) + eclipseCommentsHtml(line);
    }

    // Product certifications (2026-12-02, on request): Eclipse refuses an
    // order or a bid with a product whose certificationCodes (e.g. "LP") the
    // bill-to does not hold in its productCertifications ("LP Certification
    // Req'r for product 9793", create-order 400). The line warns as soon as
    // the product is on it, and Place Order, Place as Bid, Update Bid and
    // Convert to Order are blocked: a click opens the certHtml() popup
    // (certReason() in placeBlockedReason()). Update Order (PO, notes) is not. cert_codes comes from the product search
    // (fairbank-product-inquiry e_products) and the bill-to's from
    // e-order-placement/customer; null (older flow, loaded order line) means
    // unknown, so no warning.
    function certList(v) {
      return Array.isArray(v) ? v.map(function (c) { return String(c || "").trim().toUpperCase(); }).filter(Boolean) : null;
    }
    function missingCerts(line) {
      var bt = state.customer && state.customer.bill_to;
      var have = bt && certList(bt.cert_codes);
      if (!line.certCodes || !line.certCodes.length || !have) return [];
      return line.certCodes.filter(function (c) { return have.indexOf(c) < 0; });
    }
    function certWarnHtml(line) {
      var miss = missingCerts(line);
      if (!miss.length) return "";
      var bt = state.customer.bill_to;
      return '<span class="fop-warn-text fop-block">Needs ' + esc(miss.join(", ")) + " certification, which bill-to " +
        esc(bt.e_customer_id) + " does not have in Eclipse, so it cannot be placed as an order or a bid. <b>Call the office</b> to have the " +
        esc(miss.join(", ")) + " certification added to the customer.</span>";
    }
    // Lines whose product needs a certification the bill-to lacks:
    // [{ productId, description, codes }], one per product.
    function certProblems() {
      var seen = {};
      return state.lines.filter(function (l) {
        if (!l.productId || seen[l.productId] || !missingCerts(l).length) return false;
        seen[l.productId] = true;
        return true;
      }).map(function (l) { return { productId: l.productId, description: l.description || "", codes: missingCerts(l) }; });
    }
    function certReason() {
      var p = certProblems();
      if (!p.length) return "";
      var codes = [];
      p.forEach(function (x) { x.codes.forEach(function (c) { if (codes.indexOf(c) < 0) codes.push(c); }); });
      return "The bill-to needs the " + codes.join(", ") + " certification for product" + (p.length === 1 ? " " : "s ") +
        p.map(function (x) { return x.productId; }).join(", ") + ". Call the office to have it added.";
    }
    function closeCert() {
      state.certAsk = false;
      render();
    }
    function certHtml() {
      var p = certProblems();
      var bt = (state.customer && state.customer.bill_to) || {};
      var codes = [];
      p.forEach(function (x) { x.codes.forEach(function (c) { if (codes.indexOf(c) < 0) codes.push(c); }); });
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-cert-title" aria-describedby="fop-cert-desc">' +
        '<div class="fop-modal__box fop-modal__box--sm">' +
        '<h2 class="fop-h2" id="fop-cert-title">Certification needed</h2>' +
        '<div class="fop-cancel-desc fop-clone-desc" id="fop-cert-desc">' +
        "<p>Bill-to <b>" + esc(bt.name || "") + (bt.e_customer_id ? " (" + esc(bt.e_customer_id) + ")" : "") + "</b> does not have the " +
        esc(codes.join(", ")) + " certification in Eclipse, which " + (p.length === 1 ? "this product needs" : "these products need") + ":</p>" +
        '<ul class="fop-clone-list">' + p.map(function (x) {
          return "<li><b>" + esc(x.productId) + "</b> " + esc(x.description) + " (" + esc(x.codes.join(", ")) + ")</li>";
        }).join("") + "</ul>" +
        "<p>Eclipse will not take this as an order or a bid. <b>Call the office</b> to have the " + esc(codes.join(", ")) +
        " certification added to the customer, or remove " + (p.length === 1 ? "that line" : "those lines") + ".</p>" +
        "</div>" +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn" data-action="close-cert">OK <span class="fop-key fop-key--dark">Esc</span></button>' +
        "</div></div></div>"
      );
    }

    // A loaded line's Eclipse comments under its description, each on its
    // own line (line breaks inside a comment are kept).
    function eclipseCommentsHtml(line) {
      var list = line.eclipseComments || [];
      if (!list.length) return "";
      return '<span class="fop-line-notes">' + list.map(function (c) {
        return '<span class="fop-line-note">' + esc(c) + "</span>";
      }).join("") + "</span>";
    }

    function priceText(line) {
      return unitText(linePrice(line));
    }

    // Unit cost: the order's own cost on a loaded line, else the price lookup.
    function costHtml(line) {
      if (!line.productId) return "";
      var q = quoteOf(line);
      if (line.orderCost == null && (!q || q.loading)) return '<span class="fop-dots">···</span>';
      var cost = lineCost(line);
      return '<span class="fop-mlabel">Unit cost </span>' + (isFinite(cost) ? money(cost) : "-");
    }

    function extHtml(line) {
      if (!line.productId) return "";
      var p = linePrice(line);
      if (p == null) {
        var q = quoteOf(line);
        return q && q.loading ? '<span class="fop-dots">···</span>' : "-";
      }
      return '<span class="fop-mlabel">Ext </span>' + money(p * (Number(line.qty) || 0)) + marginHtml(p, lineCost(line));
    }

    // Margin under the Ext, desktop only (2026-11-05, on request: "need to
    // show the margin somewhere on the lines, only on desktop"; styles.css
    // hides .fop-line-margin under 768px). Margin on price: (price - cost)
    // / price. Nothing while the cost is unknown or the price is 0.
    function marginHtml(price, cost) {
      if (!(price > 0) || !isFinite(cost)) return "";
      var m = (price - cost) / price * 100;
      return '<span class="fop-line-margin' + (m < 0 ? " fop-line-margin--neg" : "") + '" title="Margin: (unit price - unit cost) / unit price">' +
        m.toFixed(1) + "% margin</span>";
    }

    function stockClass(have, need) {
      return have >= need ? "fop-stock--ok" : have > 0 ? "fop-stock--low" : "fop-stock--none";
    }

    function availHtml(line) {
      if (!line.productId || noStock() || noStockLine(line)) return "";
      var s = lineStock(line);
      if (!s) return '<span class="fop-dots">···</span>';
      // No ship branch picked yet: no branch count to show.
      if (!lineBranch(line)) return '<span class="fop-muted">-</span>';
      // The count is at the line's own branch, prefixed with its id ("4: 8")
      // whenever the order ships from more than one branch, or the line from
      // another branch than the header's (2026-11-04, on request; before,
      // only the latter). The column title is "Br: Inv".
      var b = lineBranch(line);
      var other = b !== state.header.shipBranch || shipRows().length > 1;
      // Other lines of this product from the same branch count too.
      var need = branchNeed(line, b);
      var shared = need > (Number(line.qty) || 1) ? ' title="' + need + " on this order from branch " + esc(branchName(b)) + '"' : "";
      return '<span class="fop-mlabel">At branch </span>' + (other ? '<span class="fop-muted" title="At branch ' + esc(branchName(b)) + '">' + brNumHtml(b) + (branchColor(b) ? '<span class="fop-br-colon">:</span>' : ": ") + "</span>" : "") +
        '<span class="fop-stock ' + stockClass(s.atBranch, need) + '"' + shared + ">" + s.atBranch + "</span>";
    }

    // The branch id in Br: Inv, in the branch's colour (a small tile) while
    // the order ships from several branches.
    function brNumHtml(b) {
      var c = branchColor(b);
      return c ? '<span class="fop-br-num fop-br-c"' + colorAttr(c) + ">" + esc(b) + "</span>" : esc(b);
    }

    function totalStockHtml(line) {
      if (!line.productId || noStock() || noStockLine(line)) return "";
      var s = lineStock(line);
      if (!s) return "";
      return '<span class="fop-mlabel">All branches </span>' + s.total;
    }

    // Subtotal, freight, tax and total. Subtotal is the lines as they are on
    // the page. Freight in / out, handling and sales tax are Eclipse's
    // (order-lookup); a new order has none until Eclipse creates it.
    // Total is Eclipse's own total while an existing order's lines are
    // unchanged, otherwise subtotal + freight + handling + tax.
    // 3% of the lines' subtotal while the ship via ends in "CC"; null otherwise.
    // Several branch rows (2026-11-04): only the lines on rows whose ship via
    // ends in "CC".
    function ccSurcharge(subtotal) {
      var rows = shipRows();
      var cc = rows.filter(function (b) { return CC_SHIP_VIA.test(String(shipOf(b).shipVia || "").trim()); });
      if (!cc.length) return null;
      var base = subtotal;
      if (cc.length < rows.length) {
        base = sentLines().reduce(function (sum, l) {
          if (cc.indexOf(lineBranch(l)) < 0) return sum;
          if (l.custom) return sum + l.custom.price * l.custom.qty;
          var p = linePrice(l);
          return sum + (p == null ? 0 : p * Number(l.qty));
        }, 0);
      }
      return Math.round(base * CC_SURCHARGE * 100) / 100;
    }

    function summary() {
      var t = orderTotal();
      var ex = state.existing;
      var num = function (v) { return v != null && isFinite(v) ? Number(v) : null; };
      // Eclipse leaves freight / tax null when none is billed: $0.00 on an
      // existing order (a field order-lookup does not send at all stays "-").
      var amt = function (k) { return !ex || !(k in ex) ? null : num(ex[k]) || 0; };
      var s = {
        subtotal: t.total, unknown: t.unknown, cost: t.cost, costUnknown: t.costUnknown,
        freightIn: amt("freight_in"), freightOut: amt("freight_out"),
        handling: amt("handling"), tax: amt("tax_total"), surcharge: ccSurcharge(t.total),
      };
      var unchanged = ex && (!ex.editable || !bidChanges().any);
      s.total = unchanged && num(ex.order_total) != null ? num(ex.order_total)
        : s.subtotal + (s.surcharge || 0) + (s.freightIn || 0) + (s.freightOut || 0) + (s.handling || 0) + (s.tax || 0);
      return s;
    }

    // A new order or an editable bid over the bill-to's available credit: a red
    // "Over available credit" tag, title = the full reason. Shown below the
    // subtotal box on desktop (.fop-credit-tag--sum) and next to the Total
    // in the action bar on phones (.fop-credit-tag--bar); CSS picks one.
    function creditTagHtml() {
      var ex = state.existing;
      var overLimit = (!ex || ex.editable) && creditLimitReason();
      return overLimit ? '<span class="fop-status fop-status--cancel" title="' + esc(overLimit) + '">Over available credit</span>' : "";
    }

    // Bottom bar: the order total only (cost is in the summary box).
    function totalsHtml() {
      var s = summary();
      return '<b class="fop-total">' + money(s.total) + "</b>" +
        (s.unknown ? ' <span class="fop-muted">(some prices pending)</span>' : "") +
        '<span class="fop-credit-tag--bar">' + creditTagHtml() + "</span>";
    }

    // The summary box under the lines, right-aligned (like a quote's totals).
    // A new order shows only the Total (freight in is a line on product
    // 10508 since 2026-10-23, so it is in the lines): freight out and
    // tax are unknown until Eclipse creates the order.
    function summaryHtml() {
      var s = summary();
      if (!state.existing) {
        return (s.surcharge != null ? sumRowHtml("Subtotal", s.subtotal) + sumRowHtml("CC surcharge (3%)", s.surcharge) : "") +
          '<div class="fop-sum__row fop-sum__row--total"><span class="fop-sum__lbl">Total</span><span class="fop-sum__val" data-cell="sum-total">' +
          sumTotalHtml(s) + "</span></div>";
      }
      var row = sumRowHtml;
      return (state.existing ? row("Subtotal", s.subtotal) +
        (s.surcharge != null ? row("CC surcharge (3%)", s.surcharge) : "") +
        row("Freight in", s.freightIn) + row("Freight out", s.freightOut) +
        // Handling only when Eclipse has some, so the rows add up to the total.
        (s.handling ? row("Handling", s.handling) : "") +
        row("Sales tax", s.tax) : "") +
        '<div class="fop-sum__row fop-sum__row--total"><span class="fop-sum__lbl">Total</span><span class="fop-sum__val" data-cell="sum-total">' +
        sumTotalHtml(s) + "</span></div>";
    }

    function sumRowHtml(label, v) {
      return '<div class="fop-sum__row"><span class="fop-sum__lbl">' + esc(label) + "</span>" +
        '<span class="fop-sum__val">' + (v == null ? "-" : money(v)) + "</span></div>";
    }

    function sumTotalHtml(s) {
      return money(s.total) +
        (filledLines().length || customLines().length ? '<small class="fop-sum__cost">Cost ' + money(s.cost) + (s.costUnknown ? " (some pending)" : "") + "</small>" : "");
    }

    // Invoiced and cancelled orders show no stock (nothing will ship).
    function noStock() { return !!state.existing && !state.existing.cancellable; }

    function stockShown() { return sideLayout && !noStock() && state.sidePanel; }

    // Side layout: stock + qty breaks for every line with a product, one
    // section per line; the focused line's section is outlined in gold and
    // scrolled into view.
    function sideHtml() {
      var head = '<div class="fop-side__head"><span class="fop-party__lbl">Stock &amp; qty breaks</span>' +
        '<button class="fop-icon-btn" data-action="close-side" aria-label="Close stock and qty breaks" title="Close (' + altKey("S") + ')">×</button></div>';
      var items = state.lines.map(function (line, r) {
        if (!line.productId || noStockLine(line)) return "";
        // Name capped at 35 characters plus "..."; the full name is the tooltip.
        var name = (line.description || ("Product " + line.productId)).trim();
        var short = name.length > 35 ? name.slice(0, 35).replace(/\s+$/, "") + "..." : name;
        return '<div class="fop-side__line' + (r === state.focus.r ? " fop-side__line--active" : "") + '" data-side-row="' + r + '">' +
          '<div class="fop-side__item">' + (r + 1) + " · " +
          '<span class="fop-side__desc" title="' + esc(name) + '">' + esc(short) + "</span></div>" +
          // Stock (left) and qty breaks (right) side by side.
          '<div class="fop-side__cols">' +
          '<div class="fop-side__sec">' + stockStripHtml(line, true, r) + "</div>" +
          '<div class="fop-side__sec">' + breaksStripHtml(line) + "</div></div></div>";
      }).join("");
      return head + (items || '<div class="fop-muted fop-side__empty">Add products to see stock by branch and quantity breaks.</div>');
    }

    var sideRow = -1;
    function refreshSide() {
      if (!sideLayout || !stockShown()) return;
      var el = root.querySelector('[data-cell="side"]');
      if (!el) return;
      el.innerHTML = sideHtml();
      sideRow = state.focus.r;
      var active = el.querySelector(".fop-side__line--active");
      // Scroll only the card, never the page (scrollIntoView would also
      // scroll the window, so the main page jumped as the rep moved lines).
      if (active) {
        var a = active.getBoundingClientRect(), box = el.getBoundingClientRect();
        if (a.top < box.top) el.scrollTop += a.top - box.top - 8;
        else if (a.bottom > box.bottom) el.scrollTop += a.bottom - box.bottom + 8;
      }
    }

    // ── Line details dialog (details layout) ───────────────────────────────
    // Qty and unit price (applied to the line as the rep edits, through the
    // grid's own setQty / setPrice, so pricing rules and totals stay the
    // same), read-only unit cost and ext, stock by branch and qty breaks
    // (live: they redraw as the quote loads or the qty / ship branch
    // changes), and the line comment. Save keeps it all; Esc / Cancel put
    // the line back as it was when the dialog opened and drop the comment edit.

    function openDetails(r) {
      var line = state.lines[r];
      if (!detailsLayout || !line || line.custom || !line.productId) return;
      if (noStock() && !commentEditable(line)) return;
      state.detailsModal = {
        r: r, comment: line.comment || "",
        orig: { qty: line.qty, price: line.price, priceOverride: line.priceOverride, keepPrice: line.keepPrice, priceRaised: line.priceRaised },
        // A branch tile picked here can move the header's ship branch and
        // every line's branch (pickBranch), so Cancel puts all of them back.
        branches: state.lines.map(function (l) { return l.branch; }), shipBranch: state.header.shipBranch,
        // pickBranch can move a branch row's values onto the header.
        ship: JSON.stringify({ shipVia: state.header.shipVia, shipDate: state.header.shipDate, requiredDate: state.header.requiredDate, shippingInstructions: state.header.shippingInstructions, branches: state.header.branches || {} }),
      };
      render();
    }

    // keep: false (Esc / Cancel) restores the line's qty, price and branch.
    function closeDetails(keep) {
      var m = state.detailsModal;
      var line = state.lines[m.r];
      if (!keep && line) {
        Object.assign(line, m.orig);
        state.lines.forEach(function (l, i) { l.branch = m.branches[i]; });
        state.header.shipBranch = m.shipBranch;
        Object.assign(state.header, JSON.parse(m.ship));
      }
      state.detailsModal = null;
      state.focus = { r: m.r, c: state.focus.c };
      render();
    }

    function saveDetails() {
      // Apply a qty / price still being typed before closing.
      var a = document.activeElement;
      if (a && a.hasAttribute && a.hasAttribute("data-dm")) a.dispatchEvent(new Event("change", { bubbles: true }));
      var m = state.detailsModal;
      var line = state.lines[m.r];
      if (line && commentEditable(line)) line.comment = m.comment.trim();
      closeDetails(true);
    }

    function detailsStockHtml(line) {
      if (noStock() || noStockLine(line)) return "";
      return '<div class="fop-details__cols">' +
        '<div class="fop-side__sec" data-cell="details-stock">' + stockStripHtml(line, true, state.detailsModal.r) + "</div>" +
        '<div class="fop-side__sec" data-cell="details-breaks">' + breaksStripHtml(line) + "</div></div>";
    }

    // Qty, Unit price, Unit cost, Ext in one row.
    function detailsNumsHtml(line, r) {
      var ro = linesLocked() ? " readonly" : "";
      var edited = line.priceOverride && !line.keepPrice;
      var cell = function (label, inner, extra) {
        return '<div class="fop-field' + (extra || "") + '"><span class="fop-label">' + label + "</span>" + inner + "</div>";
      };
      return '<div class="fop-details__nums">' +
        '<div class="fop-field"><label class="fop-label" for="fop-dm-qty">Qty</label>' +
        '<input class="fop-input fop-num" id="fop-dm-qty" data-dm="qty" inputmode="numeric" autocomplete="off" value="' + esc(line.qty) + '"' + (ro || (isFreightLine(line) ? " readonly" : "")) + "></div>" +
        '<div class="fop-field"><label class="fop-label" for="fop-dm-price">Unit price</label>' +
        '<input class="fop-input fop-num' + (edited ? " fop-input--override" : "") + '" id="fop-dm-price" data-dm="price" inputmode="decimal" autocomplete="off" value="' +
        esc(priceText(line)) + '"' + ro + "></div>" +
        cell("Unit cost", '<div class="fop-details__val fop-num" data-cell="details-cost">' + costHtml(line) + "</div>") +
        cell("Ext", '<div class="fop-details__val fop-num" data-cell="details-ext">' + extHtml(line) + "</div>") +
        "</div>";
    }

    function detailsModalHtml() {
      var m = state.detailsModal;
      var line = state.lines[m.r];
      var editable = commentEditable(line);
      var canSave = !linesLocked();
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-details-title">' +
        '<div class="fop-modal__box fop-details">' +
        '<h2 class="fop-h2" id="fop-details-title">Line ' + (m.r + 1) + " · " + esc(pidText(line)) + "</h2>" +
        '<div class="fop-details__desc" data-cell="details-desc">' + descHtml(line) + "</div>" +
        detailsNumsHtml(line, m.r) +
        detailsStockHtml(line) +
        '<div class="fop-field fop-details__comment">' +
        (editable
          ? '<label class="fop-label" for="fop-details-comment">Line comment</label>' +
            '<textarea class="fop-input fop-line-comment" id="fop-details-comment" data-details-comment rows="3" maxlength="500"' +
            (line.orig ? ' placeholder="Added to this line\'s comments on Update Bid"' : "") + ">" + esc(m.comment) + "</textarea>"
          : '<span class="fop-label">Line comment</span><span class="fop-muted">Comments can only be added on a new order or a bid.</span>') +
        "</div>" +
        '<div class="fop-row fop-row--end">' +
        (canSave
          ? '<button class="fop-btn fop-btn--ghost" data-action="close-details">Cancel <span class="fop-key">Esc</span></button>' +
            '<button class="fop-btn" data-action="save-details">Save <span class="fop-key fop-key--dark">Ctrl+Enter</span></button>'
          : '<button class="fop-btn fop-btn--ghost" data-action="close-details">Close <span class="fop-key">Esc</span></button>') +
        "</div></div></div>"
      );
    }

    // Title of the order view: "New order", or the existing order's id and
    // its status badge.
    function orderTitleHtml() {
      var ex = state.existing;
      if (!ex) return titleHtml("Order Placement", "New order");
      return '<div class="fop-kicker">Order Placement</div><h1 class="fop-h1">' +
        esc(ex.e_sorder_id) +
        ' <span class="fop-status fop-status--' + esc(String(ex.status).toLowerCase()) + '">' + esc(statusLabel(ex.status)) + "</span>" +
        creditHoldHtml() + printedHtml() + deliveredHtml() + paymentHtml() + "</h1>";
    }

    // This generation's change log entries (and ALL ones), once loaded; null
    // before that.
    function genLogEntries() {
      var ex = state.existing;
      var cl = state.changeLog;
      if (!ex || !cl || cl.orderId !== ex.order_id || !cl.data) return null;
      var gid = String(ex.generation_id);
      return (cl.data.entries || []).filter(function (e) {
        return (e.gens || []).some(function (g) { return g === "ALL" || String(Number(g)) === gid; });
      });
    }

    // A plain grey "Credit Hold" tile (like the printed ticket tiles) after the status when the change log mentions
    // "Credit Hold" (any case, anywhere in the comment), whatever the
    // status (2026-10-28, on request; e.g. S2740335.0001).
    // Tooltip: the newest such entry and its time. A click opens the change
    // log, as on the printed ticket tiles.
    function creditHoldHtml() {
      var entries = genLogEntries();
      if (!entries) return "";
      var hits = entries.filter(function (e) { return /credit hold/i.test(String(e.comment || "")); });
      if (!hits.length) return "";
      var last = hits.reduce(function (a, b) { return new Date(b.at) > new Date(a.at) ? b : a; });
      return '<button type="button" class="fop-status fop-status--log" data-action="change-log" title="' + esc(logTimeText(last.at) + ": " + String(last.comment).trim()) + '">Credit Hold</button>';
    }

    // "Printed Pick Ticket" / "Printed Ship Ticket" tiles after the status
    // when this generation's change log (or an ALL entry) has a "Printed
    // Pick Ticket …" / "Printed Ship Ticket …" entry (2026-10-28, on
    // request). A click opens the change log. Tooltip: the latest such
    // entry and its time. Nothing until the change log has loaded.
    function printedHtml() {
      var entries = genLogEntries();
      if (!entries) return "";
      return ["Pick", "Ship"].map(function (kind) {
        var re = new RegExp("^Printed " + kind + " Ticket", "i");
        var hits = entries.filter(function (e) { return re.test(String(e.comment || "").trim()); });
        if (!hits.length) return "";
        var last = hits.reduce(function (a, b) { return new Date(b.at) > new Date(a.at) ? b : a; });
        return '<button type="button" class="fop-status fop-status--log" data-action="change-log" title="' + esc(logTimeText(last.at) + ": " + String(last.comment).trim()) + '">Printed ' + kind + " Ticket</button>";
      }).join("");
    }

    // Cancel is offered at every stage except an order that is already
    // cancelled (2026-11-30, on request; until then Invoice could not be
    // cancelled and a printed ticket blocked it). Not the server's
    // `cancellable`, which still means "not invoiced or cancelled" for the
    // PO / shipping instructions / notes edits.
    function canCancel() {
      var ex = state.existing;
      return !!ex && ex.status !== "Cancel";
    }

    // The tickets that have printed on this generation, "Pick" / "Ship"
    // (the printed ticket tiles' rule): [] when none, null while the change
    // log loads or when it failed.
    function printedKinds() {
      var entries = genLogEntries();
      if (!entries) return null;
      return ["Pick", "Ship"].filter(function (kind) {
        var re = new RegExp("^Printed " + kind + " Ticket", "i");
        return entries.some(function (e) { return re.test(String(e.comment || "").trim()); });
      });
    }

    function changeLogFailed() {
      var ex = state.existing, cl = state.changeLog;
      return !!(ex && cl && cl.orderId === ex.order_id && cl.error);
    }

    // Why Cancel waits, or "": only while the change log loads, so the
    // printed ticket warning can't be skipped. An invoiced order never
    // waits (it always gets the warning).
    function cancelBlockedReason() {
      var ex = state.existing;
      if (!canCancel() || ex.status === "Invoice" || changeLogFailed()) return "";
      return printedKinds() ? "" : "Checking whether a ticket has printed…";
    }

    // The warning in the Cancel dialog, or "" (2026-11-30, on request):
    // always on an invoiced order; otherwise when a pick or ship ticket has
    // printed (change log), or when the change log failed to load (one may
    // have). The rep should call the ship branch and have the ticket shredded.
    function cancelWarning() {
      var ex = state.existing;
      if (!canCancel()) return "";
      var kinds = printedKinds() || [];
      var printed = kinds.length ? "its " + kinds.join(" and ").toLowerCase() + (kinds.length > 1 ? " tickets have" : " ticket has") + " printed" : "";
      var br = branchName(branchIdOf(ex.ship_branch));
      var call = "Call the ship branch" + (br ? " (" + br + ")" : "") + " to confirm this order should be cancelled, and have them shred the ticket.";
      if (ex.status === "Invoice") return "This order is invoiced" + (printed ? " and " + printed : "") + ". " + call;
      if (printed) return printed.charAt(0).toUpperCase() + printed.slice(1) + ". " + call;
      if (changeLogFailed()) return "The change log could not be read, so a ticket may have printed. " + call;
      return "";
    }

    function cancelBtnHtml() {
      var ex = state.existing;
      var why = cancelBlockedReason();
      return '<button class="fop-btn fop-btn--danger" data-action="ask-cancel"' + (why ? ' aria-disabled="true" title="' + esc(why) + '"' : "") +
        ">Cancel " + (ex.editable ? "Bid" : "Order") + "</button>";
    }

    // The change log answered: refresh the Cancel button and the note under
    // the title in place (no full render, so typing is not disturbed).
    function refreshCancelBlock() {
      var b = root.querySelector('[data-action="ask-cancel"]');
      if (b) b.outerHTML = cancelBtnHtml();
      // A printed ticket turns View Quote into Send Confirmation.
      refreshQuoteBtn();
      var n = root.querySelector('[data-cell="existing-note-msg"]');
      if (n) n.textContent = existingNoteMsg();
    }

    // Payment tile after Delivered: order-lookup's payment_status (Eclipse
    // balanceDue vs salesTotal, the same rule as the HubSpot deal sync's
    // e_payment_status). "Paid" green, "Partially Paid" orange, nothing when
    // unpaid. Bids and cancelled orders show none (nothing is billed).
    function paymentHtml() {
      var ex = state.existing;
      if (!ex || ex.status === "Bid" || ex.status === "Cancel") return "";
      var due = ex.balance_due != null ? " title=\"Balance due " + money(ex.balance_due) + "\"" : "";
      if (ex.payment_status === "fully_paid") return '<span class="fop-status fop-status--invoice">Paid</span>';
      if (ex.payment_status === "partially_paid") return '<span class="fop-status fop-status--partial"' + due + ">Partially Paid</span>";
      return "";
    }

    // A green Delivered tile right of the status once every package in the
    // order's Tracking details (parseTracking) is delivered. Its tooltip
    // carries the delivery date when the packages share one.
    function deliveredHtml() {
      var pkgs = parseTracking(state.existing && state.existing.tracking_details);
      if (!pkgs) return "";
      var withStatus = pkgs.filter(function (p) { return p.status; });
      if (!withStatus.length || !withStatus.every(function (p) { return isDelivered(p.status); })) return "";
      var dates = withStatus.map(function (p) { return p.delivery; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; });
      return '<span class="fop-status fop-status--invoice"' +
        (dates.length === 1 ? ' title="Delivered ' + esc(tdate(dates[0])) + '"' : "") + ">Delivered</span>";
    }

    // Action bar buttons. New order: Place as Bid + Place Order. Existing
    // bid: Update Bid. Any existing order not invoiced or cancelled: Cancel.
    function actionsHtml() {
      var ex = state.existing;
      if (!ex) {
        var bidReason = placeBlockedReason("bid");
        var orderReason = placeBlockedReason("order");
        // Every place / bid button is aria-disabled, not disabled: a disabled
        // button gets no clicks, and a click on a blocked one must reach
        // requestPlace() so it flashes the field at fault (flashBlockedField).
        return '<button class="fop-btn fop-btn--ghost" data-action="place-bid"' + (bidReason ? ' aria-disabled="true" title="' + esc(bidReason) + '"' : "") +
          ">Place as Bid <span class=\"fop-key\">" + altKey("B") + "</span></button>" +
          '<button class="fop-btn" data-action="place-order"' + (orderReason ? ' aria-disabled="true" title="' + esc(orderReason) + '"' : "") +
          ">Place Order <span class=\"fop-key fop-key--dark\">" + altKey("O") + "</span></button>";
      }
      var html = docBtnHtml() + (canCancel() ? cancelBtnHtml() : "");
      if (ex.editable) {
        var updReason = placeBlockedReason("update");
        var convReason = placeBlockedReason("convert");
        // aria-disabled like Place Order, so a blocked click still flashes
        // the field at fault. Convert also saves any changes on the page.
        html += '<button class="fop-btn fop-btn--ghost" data-action="update-bid"' + (updReason ? ' aria-disabled="true" title="' + esc(updReason) + '"' : "") +
          ">Update Bid <span class=\"fop-key\">" + altKey("B") + "</span></button>" +
          '<button class="fop-btn" data-action="convert-bid"' + (convReason ? ' aria-disabled="true" title="' + esc(convReason) + '"' : "") +
          '><span class="fop-lbl-full">Convert to Order</span><span class="fop-lbl-short">To Order</span> <span class="fop-key fop-key--dark">' + altKey("O") + "</span></button>";
      } else if (orderFieldsOnly()) {
        // Not a bid, invoiced or cancelled: only PO, shipping instructions
        // and internal notes can change.
        var ordReason = orderUpdateBlockedReason();
        html += '<button class="fop-btn" data-action="update-order"' + (ordReason ? ' aria-disabled="true" title="' + esc(ordReason) + '"' : "") + ">Update Order</button>";
      }
      return html;
    }

    // Under the title on an existing order: what can be changed here.
    function existingNoteMsg() {
      var ex = state.existing;
      var kinds = printedKinds();
      var printed = !!(kinds && kinds.length);
      var callFirst = "call the ship branch before cancelling.";
      return ex.editable
        ? "On a bid the lines, PO, ship via, ship branch, dates and notes can be changed (Update Bid), and Convert to Order makes it an order." +
          (printed ? " A ticket has printed: " + callFirst : "")
        : ex.cancellable ? "This order is " + statusLabel(ex.status) + ", so only its PO, shipping instructions and internal notes can be changed here (Update Order). " +
          (printed ? "A ticket has printed: " + callFirst : "It can still be cancelled.")
        : "This order is " + statusLabel(ex.status) + ", so it can't be edited here." +
          (canCancel() ? " It can still be cancelled: " + callFirst : "");
    }

    function existingNoteHtml() {
      var ex = state.existing;
      if (!ex) return "";
      var msg = existingNoteMsg();
      var n = state.notice;
      return (n ? '<div class="fop-alert fop-alert--success">' + esc(n.text) + "</div>" +
          (n.warning ? '<div class="fop-alert fop-alert--warning">' + esc(n.warning) + "</div>" : "") +
          (n.hubspotError ? '<div class="fop-alert fop-alert--warning">HubSpot sync did not start: ' + esc(n.hubspotError) +
            ". The deal will appear on the next scheduled sync.</div>" : "") : "") +
        '<div class="fop-alert fop-alert--info" data-cell="existing-note-msg">' + esc(msg) + "</div>";
    }

    // Right side of the action bar on an existing order: Eclipse's last change
    // to the order (lastUpdateDateTime; order-level, not per generation).
    function lastModifiedHtml() {
      var ex = state.existing;
      if (!ex || !ex.last_modified) return "";
      return '<span class="fop-lastmod"><span class="fop-lastmod__lbl">Last modified</span> ' + esc(dateTimeText(ex.last_modified)) + "</span>";
    }

    // Above the customer cards, on an existing order: one tab per generation
    // and "Change log".
    function switcherHtml() {
      if (!state.existing) return "";
      var gens = state.order ? (state.order.generations || []) : [];
      var cur = state.existing.generation_id;
      return '<div class="fop-switch">' +
        (gens.length ? '<div class="fop-tabs" role="tablist" aria-label="Generations">' + gens.map(function (g) {
          var on = g.generation_id === cur;
          return '<button class="fop-tab' + (on ? " fop-tab--active" : "") + '" role="tab" aria-selected="' + on + '" data-gen="' + esc(g.generation_id) +
            '" title="' + esc(g.e_sorder_id + " · " + statusLabel(g.status)) + '">' +
            // Full words on desktop, "Gen. 1 / Inv. 2" on phones (CSS swaps them).
            '<span class="fop-tab__full">' + esc(genLabel(g)) + '</span><span class="fop-tab__short">' + esc(genLabel(g, true)) + "</span>" +
            tabStatusHtml(g) + "</button>";
        }).join("") + "</div>" : "") +
        // Far right of the row (on request): Clone order, Change log, then Exit.
        '<div class="fop-row fop-switch__end">' +
        topBtnsHtml() + "</div>" +
        "</div>";
    }

    // A generation tab's status (2026-10-20, on request): one word in a small
    // tile like the header's status (2026-10-21),
    // Bid (gray), Open (blue: any order status still to ship, e.g. Ship When
    // Complete), Invoiced (green), Cancelled (red). The tab's tooltip keeps
    // Eclipse's full status.
    function tabStatusHtml(g) {
      var s = String(g.status || "");
      var kind = s === "Bid" ? "bid" : s === "Invoice" ? "invoice" : s === "Cancel" ? "cancel" : "open";
      var word = { bid: "Bid", invoice: "Invoiced", cancel: "Cancelled", open: "Open" }[kind];
      return '<span class="fop-tabst fop-tabst--' + kind + '">' + word + "</span>";
    }

    // The buttons at the top of an existing order: Clone order (2026-11-06,
    // on request), Change log. (Exit was here until 2026-11-26; the back
    // link above the title replaces it.)
    function topBtnsHtml() {
      return '<button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="ask-clone">Clone order</button>' +
        '<button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="change-log">Change log</button>' +
        // Raw JSON (2026-12-03, on request; BECCHR only). The only copy on
        // the order page since the sidebar one was dropped (2026-12-07).
        (rawJsonOn() && state.existing
          ? '<a class="fop-btn fop-btn--ghost fop-btn--sm" ' + rawJsonAttrs("order", state.existing.e_sorder_id || state.orderId, rawShipId(state.existing)) +">Raw JSON" + EXT_ICON + "</a>"
          : "");
    }

    // ── Back link (2026-11-26, on request) ──────────────────────────────────
    // One "← <where it goes>" link top left of every screen, one step up the
    // path Search → Orders → Order. Replaces Exit and Change customer.
    // Framed in the Customers orders panel, the orders list (and an error)
    // go back to the customer instead: the link asks the parent to close
    // the panel ({ fopClose }). Alt+Q and, on the orders list and ship-to
    // picker, Esc do the same (navBack()).
    function embeddedNow() { return document.documentElement.classList.contains("fop-embed"); }

    function backTarget() {
      var v = state.view;
      if (v === "customer" || v === "loading") return null;
      if (v === "orders" || v === "error") {
        if (embeddedNow()) {
          var c = state.customer || {};
          var nm = (c.bill_to && c.bill_to.name) || "";
          return { label: nm || "Customer", href: "#", kind: "close" };
        }
        return { label: "Search", href: window.location.pathname + backActAs(), kind: "search" };
      }
      if (v === "shipto" && state.keepOrder) return { label: "Order", href: "#", kind: "shipto" };
      var lc = state.listCustomer;
      var id = (lc && lc.id) || state.customerId || "";
      return { label: "Orders", href: window.location.pathname + backActAs(id), kind: v === "shipto" ? "shipto" : "orders" };
    }

    // ?e_customer_id= (and ?e_user_id= when acting as a rep) for the link's
    // href, so a Cmd / Ctrl click opens that screen in a new tab.
    function backActAs(id) {
      var p = new URLSearchParams();
      if (id) p.set("e_customer_id", id);
      var act = new URLSearchParams(window.location.search).get("e_user_id");
      if (act) p.set("e_user_id", act);
      var q = p.toString();
      return q ? "?" + q : "";
    }

    function backLinkHtml() {
      var t = backTarget();
      if (!t) return "";
      return '<a class="fop-back" data-action="nav-back" href="' + esc(t.href) + '">' +
        '<span class="fop-back__arrow" aria-hidden="true">←</span><span class="fop-back__t">' + esc(t.label) + "</span>" +
        '<span class="fop-key">' + altKey("Q") + "</span></a>";
    }

    function navBack() {
      var t = backTarget();
      if (!t || state.placing) return;
      if (t.kind === "close") {
        try { window.parent.postMessage({ fopClose: true }, window.location.origin); } catch (err) { /* parent gone */ }
      } else if (t.kind === "search") {
        goToCustomerSearch();
      } else if (t.kind === "shipto") {
        leaveShipTo();
      } else if (state.view === "order") {
        if (confirmLeave()) exitToOrders();
      } else {
        exitToOrders();
      }
    }

    // Ship-to picker: back to the order behind it, else the orders list.
    function leaveShipTo() {
      if (state.keepOrder) { state.keepOrder = false; state.view = "order"; render(); return; }
      state.view = "orders";
      state.shipTo = pickedShipTo();
      render();
    }

    // The bill-to's recent orders (customer-orders flow), newest first; a row
    // opens that order at its lowest generation.
    // The orders list itself, for the orders view. shipToId (optional) keeps only orders with a generation
    // for that ship-to.
    function ordersBodyHtml(shipToId) {
      var ol = state.ordersList || {};
      var body;
      if (ol.loading) body = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading orders…</div></div>';
      else if (ol.error) body = '<div class="fop-alert fop-alert--error">' + esc(ol.error) + "</div>";
      else {
        var orders = (ol.data && ol.data.orders) || [];
        if (shipToId) orders = orders.filter(function (o) {
          return o.generations.some(function (g) { return String(g.ship_to_id) === String(shipToId); });
        });
        var openId = state.order ? state.order.order_id : "";
        body = orders.length ? '<div class="fop-orders" role="listbox" aria-label="Orders">' + orders.map(function (o) {
          var g0 = o.generations[0] || {};
          var total = o.generations.reduce(function (t, g) { return g.status === "Cancel" || g.sales_total == null ? t : t + g.sales_total; }, 0);
          return '<button class="fop-order' + (o.order_id === openId ? " fop-order--open" : "") + '" data-open-order="' + esc(o.order_id) + '">' +
            '<span class="fop-order__top"><b>' + esc(o.order_id) + "</b>" +
            (o.order_id === openId ? ' <span class="fop-muted">(open)</span>' : "") +
            '<span class="fop-order__date">' + esc(dateText(o.order_date)) + "</span></span>" +
            '<span class="fop-order__mid fop-muted">' + esc(g0.ship_to_name || "") + (g0.ship_to_id ? " (" + esc(g0.ship_to_id) + ")" : "") +
            (g0.po ? " · PO " + esc(g0.po) : "") + '<span class="fop-order__total">' + money(total) + "</span></span>" +
            '<span class="fop-order__gens">' + o.generations.map(function (g) {
              return '<span class="fop-status fop-status--sm fop-status--' + esc(String(g.status).toLowerCase()) + '">' +
                esc("Gen " + g.generation_id + " · " + statusLabel(g.status)) + "</span>";
            }).join("") + "</span></button>";
        }).join("") + "</div>" : '<div class="fop-muted">' + (shipToId ? "No orders found for this ship-to." : "No orders found for this customer.") + "</div>";
        if (ol.data && ol.data.truncated) body += '<div class="fop-hint">Showing the ' + esc(ol.data.page_size) + " most recent order generations.</div>";
      }
      return body;
    }

    // "2026-10-17T17:12:21Z" → "Oct 17, 2026, 1:12:21 PM EDT" (browser's zone).
    function logTimeText(iso) {
      var d = new Date(iso);
      if (!iso || isNaN(d)) return iso || "";
      return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short" });
    }

    // Eclipse's order change log for the whole order (order-changelog flow),
    // in Eclipse's order. "ALL" entries apply to every generation.
    function changeLogHtml() {
      var cl = state.changeLog || {};
      var ex = state.existing;
      var gid = String(ex.generation_id);
      var body;
      if (cl.loading) body = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading change log…</div></div>';
      else if (cl.error) body = '<div class="fop-alert fop-alert--error">' + esc(cl.error) + "</div>";
      else {
        var all = (cl.data && cl.data.entries) || [];
        var rows = state.logGenOnly ? all.filter(function (e) {
          return e.gens.some(function (g) { return g === "ALL" || String(Number(g)) === gid; });
        }) : all;
        body = rows.length ? '<div class="fop-table-wrap fop-log-wrap"><table class="fop-table fop-log"><thead><tr>' +
          "<th>Gens</th><th>Date &amp; time</th><th>User</th><th>Comment</th></tr></thead><tbody>" +
          rows.map(function (e) {
            var mine = e.gens.some(function (g) { return g === "ALL" || String(Number(g)) === gid; });
            var gens = e.gens.join(", ") || "-";
            // Phones stack each entry (styles.css), so the gens cell carries a
            // label there: "All gens" / "Gen. 1, 2".
            var gensShort = gens === "ALL" ? "All gens" : gens === "-" ? "-" : "Gen. " + gens;
            return '<tr class="' + (mine ? "" : "fop-log--other") + '"><td class="fop-log__gens">' +
              '<span class="fop-log__gfull">' + esc(gens) + '</span><span class="fop-log__gshort">' + esc(gensShort) + "</span></td>" +
              '<td class="fop-log__at">' + esc(logTimeText(e.at)) + '</td><td class="fop-log__user">' + esc(e.user) + '</td><td class="fop-log__c">' + esc(e.comment) + "</td></tr>";
          }).join("") + "</tbody></table></div>"
          : '<div class="fop-muted">' + (all.length ? "No entries for this generation." : "No change log entries for this order.") + "</div>";
        if (all.length) body = '<div class="fop-muted fop-log__count">' + rows.length + (rows.length === all.length ? "" : " of " + all.length) + " entries</div>" + body;
      }
      var note = state.logNote;
      var noteBlock = note.busy ? "Adding the comment…" : !note.text.trim() ? "Type a comment first." : "";
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-log-title">' +
        '<div class="fop-modal__box fop-modal__box--wide">' +
        // Title and × in their own row, which stays at the top on phones while
        // the rest scrolls (styles.css). Wide screens: one row, no ×.
        '<div class="fop-log__head"><div class="fop-log__title"><h2 class="fop-h2" id="fop-log-title">Change log · ' + esc(ex.order_id) + "</h2>" +
        '<button type="button" class="fop-icon-btn fop-quote__x fop-log__x" data-action="close-log" aria-label="Close">×</button></div>' +
        '<label class="fop-check"><input type="checkbox" data-action="log-gen-only"' + (state.logGenOnly ? " checked" : "") + "> " +
        // Phones show the short label, as on the generation tabs.
        '<span class="fop-tab__full">' + esc(genLabel(ex)) + '</span><span class="fop-tab__short">' + esc(genLabel(ex, true)) + "</span> only</label></div>" +
        body +
        // A comment goes on the open generation only (one per call, as the
        // Eclipse node takes it), prefixed with the writer by the flow.
        '<div class="fop-field fop-log__add"><label class="fop-label" for="fop-log-note">Add a comment to ' + esc(genLabel(ex, true)) + "</label>" +
        '<textarea class="fop-input fop-notes" id="fop-log-note" data-log-note rows="2"' + (note.busy ? " disabled" : "") + ">" + esc(note.text) + "</textarea></div>" +
        (note.error ? '<div class="fop-alert fop-alert--error">Not added: ' + esc(note.error) + "</div>" : "") +
        '<div class="fop-row fop-row--end"><button class="fop-btn fop-btn--ghost" data-action="close-log">Close <span class="fop-key">Esc</span></button>' +
        '<button class="fop-btn" data-action="add-log-note"' + (noteBlock ? ' aria-disabled="true" title="' + noteBlock + '"' : "") + ">" +
        (note.busy ? "Adding…" : "Add comment") + ' <span class="fop-key fop-key--dark">Ctrl+Enter</span></button></div>' +
        "</div></div>"
      );
    }

    // Keep ?showChangelog=true in step with the change log dialog, so a copied
    // URL opens it again. Left alone while loading (the order is not open yet).
    function syncLogParam() {
      if (state.view === "loading") return;
      var want = state.view === "order" && state.logModal && state.existing ? "true" : null;
      if (readParams().get("showChangelog") !== want) setUrlParam("showChangelog", want);
    }

    // Add the comment box's text to the open generation's change log, then
    // reload the log so the new entry shows.
    function addLogNote() {
      var ex = state.existing;
      var note = state.logNote;
      var text = note.text.trim();
      if (!ex || note.busy || !text) return;
      note.busy = true;
      note.error = "";
      render();
      var id = ex.order_id;
      postJson(API.orderChangelogComment, { e_sorder_id: ex.e_sorder_id, comment: text, writer: user.e_user_id })
        .then(function () {
          state.logNote = { text: "", busy: false, error: "" };
          state.changeLog = null;
          if (state.logModal && state.existing && state.existing.order_id === id) openChangeLog();
          else render();
        })
        .catch(function (err) {
          note.busy = false;
          note.error = err.message;
          render();
        });
    }

    function openChangeLog() {
      var ex = state.existing;
      if (!ex) return;
      state.logModal = true;
      loadChangeLog();
      render();
    }

    // Fetch the open order's change log unless it is cached or loading.
    // Cached per order for the session (reloading the order refetches). Also
    // run when an order opens, for the printed ticket tiles in the title
    // (printedHtml); when it answers, the dialog (if open) or only the
    // title is redrawn.
    function loadChangeLog() {
      var ex = state.existing;
      if (!ex) return;
      var id = ex.order_id;
      if (state.changeLog && state.changeLog.orderId === id && !state.changeLog.error) return;
      state.changeLog = { orderId: id, loading: true };
      getJson(API.orderChangelog, { e_sorder_id: id })
        .then(function (d) { if (state.changeLog && state.changeLog.orderId === id) state.changeLog = { orderId: id, data: d }; })
        .catch(function (err) { if (state.changeLog && state.changeLog.orderId === id) state.changeLog = { orderId: id, error: err.message }; })
        .then(function () {
          if (state.logModal) { render(); return; }
          var t = root.querySelector('[data-cell="order-title"]');
          if (t) t.innerHTML = orderTitleHtml();
          refreshCancelBlock();
        });
    }

    // ── View Quote (2026-10-19; PDF in HubSpot Files since 2026-11-27) ───
    // An existing order's quote PDF. Every click POSTs quote-pdf, which draws
    // the Eclipse quotation form from the order as Eclipse has it now (on the
    // n8n server), uploads it to HubSpot Files and attaches it to the
    // generation's deal; an order that has not changed gets its existing PDF
    // back. The dialog draws the PDF's public link with pdf.js. Grayed out
    // (disabled) while the PDF is being made. On a bid with unsaved changes a click
    // opens the Update Bid confirm dialog instead (2026-10-22, was grayed out
    // and flashed Update Bid): the quote shows what is saved, so save first;
    // once the bid saves, the quote opens on its own.
    // Not shown on invoiced or cancelled orders (quoteBtnHtml).

    // Why View Quote can't open now, or null when it can.
    function quoteBlockedReason() {
      var ex = state.existing, busy = ex && hsQuotes[ex.e_sorder_id];
      if (busy) return "Making the quote PDF…";
      return null;
    }

    // A bid with unsaved changes: View Quote saves them first (Update Bid).
    function quoteNeedsUpdate() {
      var ex = state.existing;
      return !!(ex && ex.editable && bidChanges().any);
    }

    function quoteBtnHtml() {
      var ex = state.existing;
      if (!ex || ex.status === "Invoice" || ex.status === "Cancel") return "";
      var busy = hsQuotes[ex.e_sorder_id];
      var why = quoteBlockedReason() || (quoteNeedsUpdate() ? "Your changes are saved with Update Bid first, then the quote opens." : null);
      return '<button class="fop-btn fop-btn--ghost" data-action="view-quote"' +
        (busy ? " disabled" : "") +
        (why ? ' title="' + esc(why) + '"' : "") + ">" + (busy ? "Making quote…" : "View Quote") + "</button>";
    }

    // Only the button: a full render would reload an open quote's iframe.
    // View Quote and Send Confirmation share the spot (docBtnHtml).
    function refreshQuoteBtn() {
      var btn = root.querySelector("[data-action=view-quote], [data-action=open-confirmation]");
      if (!btn || !state.existing) return;
      btn.outerHTML = docBtnHtml();
    }

    // ── Send Confirmation (2026-11-27, on request) ───────────────────────
    // Once a pick or ship ticket has printed on the open generation (the
    // same change log entries as the printed ticket tiles), or the order is
    // invoiced, Send Confirmation takes View Quote's place in the action bar.
    // It opens a dialog with the order's totals and the same "Send to" email
    // box as the quote dialog (pre-filled with the order's email); the
    // send-order-confirmation flow emails an HTML summary of the order (lines
    // with prices, tax and total, "freight has not yet been calculated")
    // from the rep's Outlook mailbox. The dialog lives on state.quoteModal
    // with kind "confirmation", so it shares the quote dialog's email box,
    // keys (Esc, Ctrl+Enter, Tab), backdrop close and sent history.

    // True once a ticket has printed on this generation (or it is invoiced).
    // False while the change log is loading or if it failed to load.
    function orderPrinted() {
      var ex = state.existing;
      if (!ex) return false;
      if (ex.status === "Invoice") return true;
      var entries = genLogEntries();
      return !!entries && entries.some(function (e) { return PRINTED_RE.test(String(e.comment || "").trim()); });
    }

    // The action bar's document button: Send Confirmation once printed,
    // View Quote before that, nothing on a cancelled order.
    function docBtnHtml() {
      var ex = state.existing;
      if (!ex || ex.status === "Cancel") return "";
      if (orderPrinted()) return '<button class="fop-btn fop-btn--ghost" data-action="open-confirmation">Send Confirmation</button>';
      return quoteBtnHtml();
    }

    // The order's email (order-lookup email) as chips, when it is a valid address.
    function orderEmails() {
      var ex = state.existing;
      return String((ex && ex.email) || "").toLowerCase().split(/[,;\s]+/).filter(function (em, i, a) {
        return EMAIL_RE.test(em) && a.indexOf(em) === i;
      });
    }

    function openConfirmation() {
      var ex = state.existing;
      if (!ex || state.quoteModal || !orderPrinted()) return;
      state.quoteModal = { kind: "confirmation", id: ex.e_sorder_id, emails: orderEmails(), sending: false, note: null,
        sentLog: confLogs[ex.e_sorder_id] || [] };
      render();
    }

    function confirmationModalHtml() {
      var m = state.quoteModal, ex = state.existing, s = summary();
      var lines = (ex && ex.lines) || [];
      var freight = (s.freightIn || 0) + (s.freightOut || 0) + (s.handling || 0);
      var hasFreight = Math.abs(freight) > 0.004;
      var row = function (label, v, total) {
        return '<div class="fop-sum__row' + (total ? " fop-sum__row--total" : "") + '"><span class="fop-sum__lbl">' + esc(label) +
          '</span><span class="fop-sum__val">' + (v == null ? "-" : esc(money(v))) + "</span></div>";
      };
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-conf-title">' +
        '<div class="fop-modal__box fop-conf">' +
        '<div class="fop-log__head"><div class="fop-log__title"><h2 class="fop-h2" id="fop-conf-title">Send confirmation · ' + esc(m.id) + "</h2>" +
        '<button type="button" class="fop-icon-btn fop-quote__x fop-log__x" data-action="close-quote" aria-label="Close">×</button></div></div>' +
        '<p class="fop-muted fop-conf__desc">Emails the customer a summary of this order: ' + lines.length + " line" + (lines.length === 1 ? "" : "s") +
        " with prices, tax and the total, from your Outlook mailbox. Sent as Eclipse has the order now.</p>" +
        '<div class="fop-sum fop-conf__sum">' + row("Subtotal", s.subtotal) + row("Tax", s.tax) +
        (hasFreight ? row("Freight", freight) : "") + row(hasFreight ? "Total" : "Total (before freight)", s.total, true) + "</div>" +
        (hasFreight ? "" : '<div class="fop-alert fop-alert--warning">The email says freight has not yet been calculated and is not included in the total.</div>') +
        '<div class="fop-quote__foot">' +
        '<div class="fop-field"><label class="fop-label" for="fop-quote-email">Send to <span class="fop-muted fop-quote__hint">(comma or Enter after each address)</span></label>' +
        '<div class="fop-input fop-emails" data-cell="emails">' + emailChipsHtml() +
        '<input class="fop-emails__in" id="fop-quote-email" type="text" autocomplete="off" autocapitalize="off" inputmode="email"' +
        (m.emails.length ? "" : ' placeholder="name@example.com"') + "></div>" +
        '<span class="fop-warn-text fop-block" data-cell="email-msg"></span></div>' +
        '<div class="fop-quote__note" data-cell="send-note">' + sendNoteHtml() + "</div>" +
        '<div class="fop-quote__sent" data-cell="sent-log">' + sentLogHtml() + "</div>" +
        '<div class="fop-row fop-row--end">' + sendBtnHtml() + "</div></div></div></div>"
      );
    }

    function sendConfirmation() {
      var m = state.quoteModal;
      if (!m || m.kind !== "confirmation" || m.sending) return;
      var input = root.querySelector("#fop-quote-email");
      if (input && input.value.trim() && !addEmail(input.value)) { input.focus(); return; }
      if (input) input.value = "";
      if (!m.emails.length) {
        flashField(root.querySelector('[data-cell="emails"]'));
        if (input) input.focus();
        return;
      }
      if (!user.email) { setSendNote("error", "Sign in again: no email address on this session, so there is no mailbox to send from."); return; }
      var to = m.emails.slice();
      m.sending = true;
      setSendNote(null, null);
      refreshEmails(null);
      postJson(API.sendOrderConfirmation, { e_sorder_id: m.id, to_emails: to, from_email: user.email })
        .then(function (d) {
          if (state.quoteModal !== m) return;
          m.sending = false;
          m.emails = [];
          refreshEmails(null);
          if (Array.isArray(d.sent_log)) { m.sentLog = confLogs[m.id] = d.sent_log; refreshSentLog(); }
          setSendNote(d.sent_log_saved === false ? "warning" : "success", "Confirmation sent from " + (d.from || user.email) + " to " + (d.sent_to || to).join(", ") + "." +
            (d.sent_log_saved === false ? " HubSpot did not save this send to the deal's confirmation sent log." : ""));
        })
        .catch(function (err) {
          if (state.quoteModal !== m) return;
          m.sending = false;
          refreshEmails(null);
          setSendNote("error", "Not sent: " + err.message);
        });
    }

    // Show the quote above the action bar's error, never inside the dialog.
    function showQuoteError(msg) {
      state.quoteError = msg;
      var cell = root.querySelector('[data-cell="quote-error"]');
      if (cell) cell.innerHTML = msg ? '<div class="fop-alert fop-alert--error">' + esc(msg) + "</div>" : "";
    }

    function openQuote() {
      var ex = state.existing;
      if (!ex || hsQuotes[ex.e_sorder_id]) return;
      // Unsaved bid changes: Update Bid first; once it saves, updateBid
      // opens the quote (thenQuote).
      if (quoteNeedsUpdate()) {
        requestPlace("update");
        if (state.confirm) state.confirm.thenQuote = true;
        return;
      }
      var id = ex.e_sorder_id;
      var here = function () { return state.existing && state.existing.e_sorder_id === id; };
      hsQuotes[id] = "making";
      showQuoteError(null);
      refreshQuoteBtn();
      postJson(API.quotePdf, { e_sorder_id: id })
        .then(function (d) {
          delete hsQuotes[id];
          if (!(d.quote && d.quote.link && d.quote.file_id)) throw new Error("HubSpot did not return a link for the PDF.");
          // sent_log: the deal's quote_sent_log, as quote-pdf parsed it.
          var sentLog = Array.isArray(d.sent_log) ? d.sent_log : [];
          sentLogs[id] = sentLog;
          if (here() && !state.quoteModal) {
            state.quoteModal = { id: id, quote: d.quote, emails: [], sending: false, note: null, sentLog: sentLog,
              // The PDF went to HubSpot but writing the deal's quote_attachment failed.
              attachWarn: d.attached === false };
            if (state.quoteModal.attachWarn) state.quoteModal.note = { kind: "warning", text: "The PDF is in HubSpot but could not be saved on the deal (Quote attachment)." };
            render();
            drawQuotePdf(state.quoteModal);
          } else refreshQuoteBtn();
        })
        .catch(function (err) {
          delete hsQuotes[id];
          if (here()) showQuoteError("Could not make the quote: " + err.message);
          refreshQuoteBtn();
        });
    }

    // ── Quote PDF pages (pdf.js, 2026-11-27) ──
    // Drawn onto canvases from the PDF's public HubSpot link (HubSpot's file
    // CDN answers CORS for any origin), as the ProfitPad CRM's file viewer
    // does: the browser's own PDF viewer can't be relied on in an iframe on
    // phones. pdf.js is loaded the first time a quote opens. The canvases
    // live on the dialog's state (m.pages) and are put back into the sheet
    // after every render (fitQuoteFrame), so a render never redraws them.
    var PDFJS_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
    var pdfjsLoading = null;
    function loadPdfJs() {
      if (!pdfjsLoading) {
        pdfjsLoading = import(PDFJS_URL).then(function (lib) {
          lib.GlobalWorkerOptions.workerSrc = PDFJS_URL.replace("pdf.min.mjs", "pdf.worker.min.mjs");
          return lib;
        });
        pdfjsLoading.catch(function () { pdfjsLoading = null; });
      }
      return pdfjsLoading;
    }

    function drawQuotePdf(m) {
      m.pages = null;
      m.pdfError = null;
      loadPdfJs()
        .then(function (lib) { return lib.getDocument({ url: m.quote.link, useWasm: false }).promise; })
        .then(function (doc) {
          // Sharp at the sheet's width, and at 2x zoom on touch screens.
          var dpr = window.devicePixelRatio || 1;
          var px = QUOTE_PAGE_W * Math.min(4, dpr * (quoteTouch() ? 2 : 1.25));
          var draws = [];
          for (var i = 1; i <= doc.numPages; i++) {
            draws.push(doc.getPage(i).then(function (page) {
              var vp1 = page.getViewport({ scale: 1 });
              var vp = page.getViewport({ scale: px / vp1.width });
              var c = document.createElement("canvas");
              c.className = "fop-quote__page";
              c.width = Math.round(vp.width);
              c.height = Math.round(vp.height);
              c.style.aspectRatio = vp1.width + " / " + vp1.height;
              return page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise.then(function () { return c; });
            }));
          }
          return Promise.all(draws);
        })
        .then(function (pages) {
          if (state.quoteModal !== m) return;
          m.pages = pages;
          fitQuoteFrame();
        })
        .catch(function (err) {
          if (state.quoteModal !== m) return;
          m.pdfError = (err && err.message) || "unknown error";
          fitQuoteFrame();
        });
    }

    function closeQuote() {
      state.quoteModal = null;
      render();
    }

    // Email format: letters, digits and . _ + - before the @, a domain with
    // at least one dot after it and a 2+ letter ending. Lowercase only.
    var EMAIL_RE = /^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
    var EMAIL_CHARS = /[^a-z0-9._+@-]/g;

    function quoteModalHtml() {
      if (state.quoteModal.kind === "confirmation") return confirmationModalHtml();
      var m = state.quoteModal, q = m.quote;
      return (
        // Closed by the × (top right), Esc or a backdrop click. Phones
        // (styles.css): near full screen, the quote scaled to the screen's
        // width (fitQuoteFrame), pinch to zoom.
        '<div class="fop-modal fop-modal--quote" role="dialog" aria-modal="true" aria-labelledby="fop-quote-title">' +
        '<div class="fop-modal__box fop-modal__box--wide fop-quote">' +
        '<div class="fop-quote__head"><div class="fop-quote__titles"><h2 class="fop-h2" id="fop-quote-title">Quote · ' + esc(m.id) + "</h2></div>" +
        '<a class="fop-btn fop-btn--ghost fop-btn--sm fop-quote__newtab" href="' + esc(q.link) + '" target="_blank" rel="noopener" aria-label="Open the quote in a new tab">' +
        '<span class="fop-quote__newtab-txt">Open in new tab </span>' + EXT_ICON + "</a>" +
        '<button type="button" class="fop-icon-btn fop-quote__x" data-action="close-quote" aria-label="Close">×</button></div>' +
        '<div class="fop-quote__viewport' + (quoteTouch() ? " fop-quote__viewport--touch" : "") + '">' +
        '<div class="fop-quote__sheet" role="img" aria-label="Quote ' + esc(q.number || m.id) + '"></div>' +
        (quoteTouch() ? '<div class="fop-quote__touch" aria-hidden="true"></div>' : "") + "</div>" +
        '<div class="fop-quote__foot">' +
        '<div class="fop-field"><label class="fop-label" for="fop-quote-email">Send to <span class="fop-muted fop-quote__hint">(comma or Enter after each address)</span></label>' +
        '<div class="fop-input fop-emails" data-cell="emails">' + emailChipsHtml() +
        '<input class="fop-emails__in" id="fop-quote-email" type="text" autocomplete="off" autocapitalize="off" inputmode="email"' +
        (m.emails.length ? "" : ' placeholder="name@example.com"') + "></div>" +
        '<span class="fop-warn-text fop-block" data-cell="email-msg"></span></div>' +
        '<div class="fop-quote__note" data-cell="send-note">' + sendNoteHtml() + "</div>" +
        '<div class="fop-quote__sent" data-cell="sent-log">' + sentLogHtml() + "</div>" +
        '<div class="fop-row fop-row--end">' +
        // aria-disabled, not disabled: a click with no address flashes the box.
        sendBtnHtml() +
        "</div></div></div></div>"
      );
    }

    function sendBtnHtml() {
      var m = state.quoteModal;
      return '<button class="fop-btn" data-action="send-quote"' + (m.sending ? " disabled" : m.emails.length ? "" : ' aria-disabled="true" title="Add an email address."') + ">" +
        (m.sending ? "Sending…" : 'Send<span class="fop-quote__q">' + (m.kind === "confirmation" ? " Confirmation" : " Quote") +
          '</span> <span class="fop-key fop-key--dark">Ctrl+Enter</span>') + "</button>";
    }

    // The quote is an 8.5in (816px) sheet of PDF pages drawn on canvases.
    //
    // Touch screens get pinch-to-zoom (2026-10-19, on request): a transparent
    // layer (.fop-quote__touch) over the sheet handles the gestures here: two
    // fingers zoom (fit width up to 4x), one finger pans, a double tap zooms
    // in at that spot or back out to fit. The sheet is laid out at 816px, as
    // tall as its pages (quoteSheetHeight), and moved with a transform.
    var QUOTE_PAGE_W = 816;
    var QUOTE_MAX_ZOOM = 4;

    function quoteTouch() {
      return !!(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
    }

    // The drawn sheet's height at 816px wide (all pages), or an 11in page
    // while it is still loading.
    function quoteSheetHeight(sheet) {
      return (sheet && sheet.offsetHeight) || 1056;
    }

    // Puts the drawn pages (or the loading / error text) into the sheet and
    // sizes it. Desktop: the pages fill the box's width up to 816px and the
    // box scrolls. Touch screens: the sheet is laid out 816px wide and moved
    // with a transform (pinch, pan, double tap).
    function fitQuoteFrame() {
      var m = state.quoteModal;
      var vp = root.querySelector(".fop-quote__viewport");
      var sheet = vp && vp.querySelector(".fop-quote__sheet");
      if (!m || !sheet) return;
      if (m.pages) {
        if (sheet.firstChild !== m.pages[0]) {
          sheet.textContent = "";
          m.pages.forEach(function (c) { sheet.appendChild(c); });
        }
      } else {
        var msg = m.pdfError
          ? '<div class="fop-alert fop-alert--error">Could not show the PDF here (' + esc(m.pdfError) + '). Use Open in new tab.</div>'
          : '<div class="fop-quote__loading fop-muted">Loading the quote PDF…</div>';
        if (sheet.innerHTML !== msg) sheet.innerHTML = msg;
      }
      var w = vp.clientWidth, h = vp.clientHeight;
      var k = w && w < QUOTE_PAGE_W ? w / QUOTE_PAGE_W : 1;
      if (quoteTouch()) {
        sheet.style.width = QUOTE_PAGE_W + "px";
        var H = quoteSheetHeight(sheet);
        var v = m.view;
        if (!v || v.fit !== k) v = m.view = { fit: k, s: k, x: 0, y: 0 };
        clampQuoteView(v, w, h, H);
        sheet.style.transform = "translate(" + v.x + "px," + v.y + "px) scale(" + v.s + ")";
      } else {
        sheet.style.transform = "";
        sheet.style.width = Math.min(QUOTE_PAGE_W, Math.max(0, w - 24)) + "px";
      }
    }

    // Keep the sheet covering the box: no panning past its edges, centred
    // when it is narrower than the box.
    function clampQuoteView(v, w, h, H) {
      v.s = Math.min(Math.max(v.s, v.fit), v.fit * QUOTE_MAX_ZOOM);
      var cw = QUOTE_PAGE_W * v.s, ch = H * v.s;
      v.x = cw <= w ? (w - cw) / 2 : Math.min(0, Math.max(w - cw, v.x));
      v.y = ch <= h ? 0 : Math.min(0, Math.max(h - ch, v.y));
    }

    // Zoom to scale s keeping the sheet point under (px, py) (box coords) there.
    function zoomQuoteAt(v, s, px, py, from) {
      var f = from || v;
      var cx = (px - f.x) / f.s, cy = (py - f.y) / f.s;
      v.s = s;
      v.x = px - cx * s;
      v.y = py - cy * s;
    }

    var qt = null;   // the gesture in progress on the quote's touch layer
    var lastTap = 0;
    function touchPts(e, box) {
      var r = box.getBoundingClientRect();
      return Array.prototype.map.call(e.touches, function (t) { return { x: t.clientX - r.left, y: t.clientY - r.top }; });
    }
    function quoteTouchStart(e) {
      var m = state.quoteModal, vp = root.querySelector(".fop-quote__viewport");
      if (!m || !m.view || !vp) return;
      e.preventDefault();
      var p = touchPts(e, vp), v = m.view;
      if (p.length >= 2) {
        qt = { pinch: true, d: Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) || 1,
          mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2, v: { s: v.s, x: v.x, y: v.y } };
      } else if (p.length === 1) {
        qt = { pinch: false, sx: p[0].x, sy: p[0].y, v: { s: v.s, x: v.x, y: v.y }, moved: false };
      }
    }
    function quoteTouchMove(e) {
      var m = state.quoteModal, vp = root.querySelector(".fop-quote__viewport");
      if (!m || !m.view || !vp || !qt) return;
      e.preventDefault();
      var p = touchPts(e, vp), v = m.view;
      if (qt.pinch && p.length >= 2) {
        var d = Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) || 1;
        var mx = (p[0].x + p[1].x) / 2, my = (p[0].y + p[1].y) / 2;
        var s = Math.min(Math.max(qt.v.s * d / qt.d, v.fit), v.fit * QUOTE_MAX_ZOOM);
        // The point under the fingers' first midpoint follows the midpoint.
        zoomQuoteAt(v, s, qt.mx, qt.my, qt.v);
        v.x += mx - qt.mx;
        v.y += my - qt.my;
      } else if (!qt.pinch && p.length === 1) {
        var dx = p[0].x - qt.sx, dy = p[0].y - qt.sy;
        if (Math.abs(dx) + Math.abs(dy) > 6) qt.moved = true;
        v.x = qt.v.x + dx;
        v.y = qt.v.y + dy;
      }
      fitQuoteFrame();
    }
    function quoteTouchEnd(e) {
      var m = state.quoteModal, vp = root.querySelector(".fop-quote__viewport");
      if (!m || !m.view || !vp) { qt = null; return; }
      e.preventDefault();
      var g = qt;
      // A finger lifted mid-pinch: carry on panning with the one left.
      if (e.touches.length) { quoteTouchStart(e); return; }
      qt = null;
      if (!g || g.pinch || g.moved) { lastTap = 0; return; }
      // Double tap: zoom in 2.5x at the spot, or back out to fit.
      var now = Date.now();
      if (now - lastTap < 300) {
        var v = m.view;
        if (v.s > v.fit * 1.05) { v.s = v.fit; v.x = 0; v.y = Math.min(0, v.y); }
        else zoomQuoteAt(v, v.fit * 2.5, g.sx, g.sy);
        fitQuoteFrame();
        lastTap = 0;
      } else lastTap = now;
    }
    window.addEventListener("resize", function () {
      if (state.quoteModal) fitQuoteFrame();
      // Phone and desktop qty boxes differ in padding and alignment.
      showAllQty();
      // Orientation change / font reflow can rewrap the action bar's buttons
      // without a render happening on its own.
      syncBarSpace();
    });

    function sendNoteHtml() {
      var n = state.quoteModal.note;
      return n ? '<div class="fop-alert fop-alert--' + n.kind + '">' + esc(n.text) + "</div>" : "";
    }

    // Sent history (2026-10-30, on request): the deal's quote_sent_log,
    // newest first, written by send-quote. Folded to one line ("Sent 2
    // times · last …"); open, each send's time, mailbox, recipients and the
    // quote link it sent. Nothing when the quote was never sent from here.
    function sentLogRowsHtml(log) {
      return log.map(function (x) {
        var by = x.requested_by && x.requested_by !== x.from ? " (for " + esc(x.requested_by) + ")" : "";
        // Quote sends log the subtotal, confirmation sends the order total.
        var amt = x.subtotal != null ? x.subtotal : x.total;
        return '<li class="fop-sentlog__row"><span class="fop-sentlog__at">' + esc(dateTimeText(x.at)) + "</span> " +
          '<span class="fop-muted">from</span> ' + esc(x.from) + by + ' <span class="fop-muted">to</span> ' + esc((x.to || []).join(", ")) +
          (amt != null ? ' <span class="fop-muted">·</span> ' + esc(money(amt)) : "") + "</li>";
      }).join("");
    }

    function sentLogHtml() {
      var log = state.quoteModal.sentLog || [];
      if (!log.length) return "";
      var last = log[0];
      var rows = sentLogRowsHtml(log);
      return '<details class="fop-sentlog"' + (state.quoteModal.sentOpen ? " open" : "") + "><summary>" +
        "Sent " + (log.length === 1 ? "once" : log.length + " times") + ' <span class="fop-muted">· last ' + esc(dateTimeText(last.at)) + " by " + esc(last.from) + "</span>" +
        '</summary><ul class="fop-sentlog__list">' + rows + "</ul></details>";
    }

    // Quote sent log card under the Header (desktop only, hidden on phones in
    // styles.css; 2026-10-30, on request). Comes with the order from
    // order-lookup (sent_log), and is replaced by View Quote and after a send. Nothing shows
    // until the order has a send.
    function pageSentLogHtml() {
      var ex = state.existing, log = ex && sentLogs[ex.e_sorder_id];
      if (!log || !log.length) return "";
      // Laid out like the Change log dialog (2026-10-30, on request): title,
      // entry count, then a table, newest first. Subtotal is the lines' sum
      // the page sent with the quote ("-" on sends logged before it was).
      var rows = log.map(function (x) {
        var by = x.requested_by && x.requested_by !== x.from ? ' <span class="fop-muted">(for ' + esc(x.requested_by) + ")</span>" : "";
        return '<tr><td class="fop-log__at">' + esc(logTimeText(x.at)) + "</td>" +
          '<td class="fop-sentpage__who">' + esc(x.from) + by + "</td>" +
          '<td class="fop-sentpage__who">' + esc((x.to || []).join(", ")) + "</td>" +
          '<td class="fop-sentpage__amt">' + (x.subtotal != null ? esc(money(x.subtotal)) : "-") + "</td></tr>";
      }).join("");
      return '<section class="fop-head fop-sentpage" aria-labelledby="fop-sentpage-title">' +
        '<h2 class="fop-h2" id="fop-sentpage-title">Quote sent log</h2>' +
        '<div class="fop-muted fop-log__count">' + log.length + (log.length === 1 ? " entry" : " entries") + "</div>" +
        '<div class="fop-table-wrap fop-sentpage__wrap"><table class="fop-table"><thead><tr>' +
        "<th>Date &amp; time</th><th>From</th><th>To</th><th class=\"fop-sentpage__amt\">Subtotal</th></tr></thead><tbody>" + rows + "</tbody></table></div></section>";
    }

    function refreshPageSentLog() {
      var cell = root.querySelector('[data-cell="page-sent-log"]');
      if (cell) cell.innerHTML = pageSentLogHtml();
    }

    function refreshSentLog() {
      var cell = root.querySelector('[data-cell="sent-log"]');
      if (!cell || !state.quoteModal) return;
      // Keeps the list open if the rep opened it.
      var open = cell.querySelector("details");
      state.quoteModal.sentOpen = !!(open && open.open);
      cell.innerHTML = sentLogHtml();
    }

    function emailChipsHtml() {
      return state.quoteModal.emails.map(function (em, i) {
        return '<span class="fop-chip">' + esc(em) + '<button type="button" class="fop-chip__x" data-action="remove-email" data-i="' + i + '" aria-label="Remove ' + esc(em) + '">×</button></span>';
      }).join("");
    }

    // Redraw the chips, message and Send button in place (not render(), which
    // would reload the iframe). Keeps the typed text and focus.
    function refreshEmails(msg) {
      var m = state.quoteModal;
      var box = root.querySelector('[data-cell="emails"]');
      var input = root.querySelector("#fop-quote-email");
      if (!m || !box || !input) return;
      Array.prototype.slice.call(box.querySelectorAll(".fop-chip")).forEach(function (c) { c.remove(); });
      input.insertAdjacentHTML("beforebegin", emailChipsHtml());
      if (m.emails.length) input.removeAttribute("placeholder"); else input.placeholder = "name@example.com";
      box.classList.toggle("fop-input--err", !!msg);
      var mc = root.querySelector('[data-cell="email-msg"]');
      if (mc) mc.textContent = msg || "";
      var btn = root.querySelector("[data-action=send-quote]");
      if (btn) btn.outerHTML = sendBtnHtml();
    }

    // Turn the typed text into a chip. Returns false (and says why) when it is
    // not a valid address; an empty box or a repeat is fine.
    function addEmail(text) {
      var em = String(text || "").trim();
      if (!em) return true;
      if (!EMAIL_RE.test(em)) { refreshEmails("\u201c" + em + "\u201d is not a valid email address."); return false; }
      if (state.quoteModal.emails.indexOf(em) < 0) state.quoteModal.emails.push(em);
      refreshEmails(null);
      return true;
    }

    // Typing or pasting: lowercase only, characters an address can't hold are
    // dropped, and a comma (or ; or a space) ends an address.
    // A typed space is left alone: macOS text replacement (pma → address)
    // fires on it and swaps the text right after, by position, so changing
    // the box here mixed the two ("czbecher@gmail.comecher@gmail.com").
    // The next input (the replacement or the next key) ends the address.
    function onEmailInput(input, e) {
      if (e && e.inputType === "insertText" && /^\s+$/.test(e.data || "")) return;
      var raw = input.value;
      var v = raw.toLowerCase();
      var parts = v.split(/[,;\s]+/);
      var rest = parts.pop();
      var dropped = false;
      var clean = function (x) { var c = x.replace(EMAIL_CHARS, ""); if (c !== x) dropped = true; return c; };
      var bad = null;
      parts.forEach(function (x) { x = clean(x); if (x && !bad && !addEmail(x)) bad = x; });
      rest = clean(rest);
      // A part that failed goes back in the box to be fixed.
      var next = bad || rest;
      if (input.value !== next) input.value = next;
      if (bad) return;
      if (dropped) refreshEmails("Only lowercase letters, numbers and . _ + - @ can be used.");
      else if (parts.length || root.querySelector('[data-cell="email-msg"]').textContent) refreshEmails(null);
    }

    function removeEmail(i) {
      state.quoteModal.emails.splice(i, 1);
      refreshEmails(null);
      var input = root.querySelector("#fop-quote-email");
      if (input) input.focus();
    }

    function setSendNote(kind, text) {
      var m = state.quoteModal;
      if (!m) return;
      m.note = text ? { kind: kind, text: text } : null;
      var note = root.querySelector('[data-cell="send-note"]');
      if (note) note.innerHTML = sendNoteHtml();
    }

    // Send Quote: with no address, flash the box. Otherwise the send-quote
    // flow emails the quote (link + PDF) from the signed-in rep's Outlook
    // mailbox; the chips clear once it is sent.
    function sendQuote() {
      var m = state.quoteModal;
      if (m && m.kind === "confirmation") { sendConfirmation(); return; }
      if (!m || m.sending) return;
      var input = root.querySelector("#fop-quote-email");
      if (input && input.value.trim() && !addEmail(input.value)) { input.focus(); return; }
      if (input) input.value = "";
      if (!m.emails.length) {
        flashField(root.querySelector('[data-cell="emails"]'));
        if (input) input.focus();
        return;
      }
      if (!user.email) { setSendNote("error", "Sign in again: no email address on this session, so there is no mailbox to send from."); return; }
      var to = m.emails.slice();
      m.sending = true;
      setSendNote(null, null);
      refreshEmails(null);
      // subtotal: the lines' sum as the page shows it, for the quote sent log
      // (null while a price is still loading).
      var sum = summary();
      var subtotal = sum.unknown ? null : Math.round(sum.subtotal * 100) / 100;
      // file_id: the PDF this dialog shows, attached to the email.
      postJson(API.sendQuote, { e_sorder_id: m.id, file_id: m.quote.file_id, to_emails: to, from_email: user.email, subtotal: subtotal })
        .then(function (d) {
          if (state.quoteModal !== m) return;
          m.sending = false;
          m.emails = [];
          refreshEmails(null);
          if (Array.isArray(d.sent_log)) { m.sentLog = sentLogs[m.id] = d.sent_log; refreshSentLog(); refreshPageSentLog(); }
          setSendNote(d.sent_log_saved === false ? "warning" : "success", "Sent from " + (d.from || user.email) + " to " + (d.sent_to || to).join(", ") + "." +
            (d.sent_log_saved === false ? " HubSpot did not save this send to the deal's quote sent log." : ""));
        })
        .catch(function (err) {
          if (state.quoteModal !== m) return;
          m.sending = false;
          refreshEmails(null);
          setSendNote("error", "Not sent: " + err.message);
        });
    }

    function closeChangeLog() {
      state.logModal = false;
      render();
    }

    // customer-orders for a bill-to. Cached per bill-to for the session
    // (loadCustomer clears the cache).
    function fetchOrders(id) {
      if (state.ordersList && state.ordersList.billTo === id && !state.ordersList.error) return;
      state.ordersList = { billTo: id, loading: true };
      loadOrdersData(id)
        .then(function (d) { if (state.ordersList && state.ordersList.billTo === id) state.ordersList = { billTo: id, data: d }; })
        .catch(function (err) { if (state.ordersList && state.ordersList.billTo === id) state.ordersList = { billTo: id, error: err.message }; })
        .then(function () { if (state.view === "orders") render(); });
    }

    // Leaving the open order (or a new order with lines) asks first.
    function confirmLeave() {
      if (state.existing ? hasUnsavedEdits() : filledLines().length > 0 || customLines().length > 0) {
        return window.confirm("Leave this order? Unsaved changes will be lost.");
      }
      return true;
    }

    function openOtherOrder(orderId) {
      urlProducts = [];
      loadExistingOrder(orderId);
    }

    // ── Clone order (2026-11-06, on request) ──────────────────────────────
    // Opens a brand new order in a new browser tab with the open
    // generation's ship-to (and so its bill-to) and its product lines and
    // quantities, nothing else: no header fields, prices, line comments or
    // line branches. The old order is left as it is. It reuses the
    // ?e_customer_id&e_product_ids&quantities link (new_order=1 when there
    // are no product lines), plus &ship_to so a ship-to that is also a
    // bill-to skips the ship-to picker. Custom lines (unsaved, or saved as
    // product 15680) can't go in the link, so they are left out and the
    // dialog says how many.
    function cloneLines() {
      return state.lines.filter(function (l) { return !l.custom && l.productId && !isItemLine(l) && Number(l.qty) > 0; });
    }
    function cloneSkipped() {
      return state.lines.filter(function (l) { return l.custom || (isItemLine(l) && Number(l.qty) > 0); }).length;
    }
    function cloneUrl() {
      var st = state.shipTo || {};
      var lines = cloneLines();
      var p = new URLSearchParams();
      p.set("e_customer_id", st.e_customer_id);
      p.set("ship_to", st.e_customer_id);
      if (lines.length) {
        p.set("e_product_ids", lines.map(function (l) { return l.productId; }).join(","));
        p.set("quantities", lines.map(function (l) { return Math.max(1, Math.round(Number(l.qty))); }).join(","));
      } else p.set("new_order", "1");
      var actAs = readParams().get("e_user_id");
      if (actAs) p.set("e_user_id", actAs);
      return window.location.pathname + "?" + p.toString().replace(/%2C/gi, ",");
    }
    function askClone() {
      if (!state.existing || !state.shipTo || state.placing) return;
      state.cloneAsk = true;
      state.cloneError = "";
      render();
    }
    function closeClone() {
      state.cloneAsk = false;
      state.cloneError = "";
      render();
    }
    function confirmClone() {
      var w = window.open(cloneUrl(), "_blank");
      if (!w) {
        state.cloneError = "Your browser blocked the new tab. Allow pop-ups for this site and try again.";
        render();
        return;
      }
      try { w.opener = null; } catch (err) { /* cross-origin: nothing to clear */ }
      closeClone();
    }
    function cloneHtml() {
      var ex = state.existing, c = state.customer || {}, st = state.shipTo || {}, bt = c.bill_to || {};
      var n = cloneLines().length, skipped = cloneSkipped();
      var gens = state.order ? (state.order.generations || []).length : 1;
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-clone-title" aria-describedby="fop-clone-desc">' +
        '<div class="fop-modal__box fop-modal__box--sm">' +
        '<h2 class="fop-h2" id="fop-clone-title">Clone order ' + esc(ex.e_sorder_id) + "?</h2>" +
        '<div class="fop-cancel-desc fop-clone-desc" id="fop-clone-desc">' +
        "<p>This opens a completely new order with its own order ID. " + esc(ex.e_sorder_id) +
        " is not cancelled and stays exactly as it is.</p>" +
        "<p>Only these carry over to the new order:</p>" +
        '<ul class="fop-clone-list">' +
        "<li><b>Bill-to:</b> " + esc(bt.name || "") + (bt.e_customer_id ? " (" + esc(bt.e_customer_id) + ")" : "") + "</li>" +
        "<li><b>Ship-to:</b> " + esc(st.name || "") + (st.e_customer_id ? " (" + esc(st.e_customer_id) + ")" : "") + "</li>" +
        "<li><b>Products and quantities:</b> " + n + " line" + (n === 1 ? "" : "s") +
        (gens > 1 ? " from the open generation (" + esc(genLabel(ex)) + ")" : "") + "</li>" +
        "</ul>" +
        "<p>Nothing else is copied: no PO, ship via, dates, shipping instructions, internal notes, prices or line comments.</p>" +
        (skipped ? '<div class="fop-alert fop-alert--info">' + skipped + " custom line" + (skipped === 1 ? " is" : "s are") +
          " not copied. Add " + (skipped === 1 ? "it" : "them") + " on the new order with + Custom line.</div>" : "") +
        "<p>Clicking Clone order closes this window and opens the new order in a new browser tab.</p>" +
        "</div>" +
        (state.cloneError ? '<div class="fop-alert fop-alert--error">' + esc(state.cloneError) + "</div>" : "") +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="close-clone">Exit <span class="fop-key">Esc</span></button>' +
        '<button class="fop-btn" data-action="confirm-clone">Clone order</button>' +
        "</div></div></div>"
      );
    }

    // What is wrong with the Cancel dialog's lost reason and details: { reason, details }, "" when fine.
    function cancelLostErrors() {
      var c = state.cancelLost;
      var n = c.details.trim().length;
      return {
        reason: c.reason ? "" : "Pick a lost reason.",
        details: n >= CANCEL_DETAILS_MIN ? "" : "Add at least " + CANCEL_DETAILS_MIN + " characters" + (n ? " (" + n + " so far)." : "."),
      };
    }

    // The error under a lost reason field: shown once Yes, cancel was tried.
    function cancelErrHtml(key, er) {
      return '<span class="fop-warn-text fop-block" data-cell="cancel-err-' + key + '">' + (state.cancelLost.tried ? esc(er[key]) : "") + "</span>";
    }

    function cancelHtml() {
      var ex = state.existing;
      var what = ex.editable ? "bid" : "order";
      var c = state.cancelLost, er = cancelLostErrors();
      var warn = cancelWarning();
      var bad =function (key) { return c.tried && er[key] ? " fop-input--err" : ""; };
      return (
        '<div class="fop-modal" role="alertdialog" aria-modal="true" aria-labelledby="fop-cancel-title" aria-describedby="fop-cancel-desc">' +
        '<div class="fop-modal__box fop-modal__box--sm">' +
        '<h2 class="fop-h2" id="fop-cancel-title">Cancel ' + what + " " + esc(ex.e_sorder_id) + "?</h2>" +
        '<p class="fop-cancel-desc" id="fop-cancel-desc">Are you sure? This sets the ' + what + "'s status to Cancel in Eclipse " +
        "and saves the lost reason on the HubSpot deal. It can't be undone from this page.</p>" +
        (warn ? '<div class="fop-alert fop-alert--warning fop-cancel-warn" role="alert"><b>Call the ship branch first.</b> ' + esc(warn) + "</div>" : "") +
        '<div class="fop-field"><label class="fop-label" for="fop-cancel-reason">Lost reason</label>' +
        '<select class="fop-input' + bad("reason") + '" id="fop-cancel-reason" data-lost="reason"' + (state.placing ? " disabled" : "") + ">" +
        '<option value="" disabled' + (c.reason ? "" : " selected") + ">Select…</option>" +
        LOST_REASONS.map(function (x) {
          return '<option value="' + esc(x) + '"' + (x === c.reason ? " selected" : "") + ">" + esc(x) + "</option>";
        }).join("") + "</select>" + cancelErrHtml("reason", er) + "</div>" +
        '<div class="fop-field"><label class="fop-label" for="fop-cancel-details">Lost reason details ' +
        '<span class="fop-muted">(at least ' + CANCEL_DETAILS_MIN + " characters)</span></label>" +
        '<textarea class="fop-input fop-notes' + bad("details") + '" id="fop-cancel-details" data-lost="details" rows="3" maxlength="1000"' +
        (state.placing ? " disabled" : "") + ">" + esc(c.details) + "</textarea>" + cancelErrHtml("details", er) + "</div>" +
        placeErrorHtml(state.placeError) +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="keep-order"' + (state.placing ? " disabled" : "") + ">Keep " + what + ' <span class="fop-key">Esc</span></button>' +
        '<button class="fop-btn fop-btn--danger-solid" data-action="confirm-cancel"' + (state.placing ? " disabled" : "") + ">" +
        (state.placing ? "Cancelling…" : "Yes, cancel " + what) + "</button>" +
        "</div></div></div>"
      );
    }

    function viewOrder() {
      stripRow = inlineLayout ? state.focus.r : -1;
      selRow = state.focus.r;
      // A locked order (invoiced, cancelled, non-bid) skips blank lines (the
      // empty entry line) and says so when it has none at all.
      var hideBlank = linesLocked();
      var linesHtml = state.lines.map(function (l, r) {
        if (l.custom) return customRowHtml(l.custom, r);
        return hideBlank && !l.productId ? "" : lineRowHtml(l, r);
      }).join("");
      if (hideBlank && !linesHtml) {
        linesHtml = '<div class="fop-line fop-line--empty" role="row"><div class="fop-cell fop-muted" role="cell">No lines on this order.</div></div>';
      }
      return (
        // Side layout widens the page only while the card is open; closed, it
        // is the same centred width as the regular page.
        '<div class="fop-wrap fop-wrap--wide' + (sideLayout && stockShown() ? " fop-wrap--sideopen" : "") + '">' +
        backLinkHtml() +
        '<div class="fop-top">' +
        // Phones, existing orders: Clone order and Change log above the order number
        // (2026-11-06, on request); the switcher row's pair is hidden there.
        // Exit is gone: the back link above goes to the orders (2026-11-26).
        (state.existing ? '<div class="fop-row fop-top__phone">' +
          topBtnsHtml() + "</div>" : "") +
        '<div data-cell="order-title">' + orderTitleHtml() + "</div>" +
        "</div>" +
        switcherHtml() +
        existingNoteHtml() +
        // Side layout: bill-to/ship-to, lines and header in the left column,
        // the stock / qty breaks card in the right column beside all three.
        (sideLayout ? '<div class="fop-split' + (stockShown() ? "" : " fop-split--closed") + '"><div class="fop-split__main">' : "") +
        customerSummaryHtml() +
        '<div class="fop-grid' + (inlineLayout ? "" : " fop-grid--noall") + (detailsLayout ? " fop-grid--details" : "") + (noStock() ? " fop-grid--nostock" : "") + (linesLocked() ? " fop-grid--locked" : "") + '" role="table" aria-label="Order lines">' +
        // "Lines" title like the Bill to / Ship to cards (phones, locked orders only).
        '<div class="fop-lines-lbl" aria-hidden="true"><span class="fop-party__lbl">Lines</span></div>' +
        '<div class="fop-line fop-line--head" role="row">' +
        '<div class="fop-cell fop-cell--num">#</div><div class="fop-cell fop-cell--product">Product</div>' +
        '<div class="fop-cell fop-cell--desc">Description</div><div class="fop-cell fop-cell--qty">Qty</div>' +
        '<div class="fop-cell fop-cell--price">Unit price</div><div class="fop-cell fop-cell--cost">Unit cost</div>' +
        '<div class="fop-cell fop-cell--ext">Ext</div>' +
        // Invoiced / cancelled: no Br / All columns, so the numbers sit against
        // the right edge (.fop-grid--nostock).
        (noStock() ? "" : '<div class="fop-cell fop-cell--stock">Br: Inv</div>' +
          (inlineLayout ? '<div class="fop-cell fop-cell--stock">All Inv</div>' : "")) + '<div class="fop-cell fop-cell--del"></div>' +
        "</div>" + linesHtml + "</div>" +
        // Under the lines: grid buttons left, the totals summary box right.
        '<div class="fop-gridfoot"><div class="fop-row fop-gridtools">' +
        (linesLocked() ? "" : '<button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="add-line">+ Add line <span class="fop-key">Ins</span></button>') +
        // Custom lines: new orders and bids (they go to Eclipse as product 15680).
        (linesLocked() ? "" : '<button class="fop-btn fop-btn--ghost fop-btn--sm" data-action="add-custom">+ Custom line</button>') +
        // Stock & qty breaks button: side layout only.
        (noStock() || !sideLayout ? "" : '<button class="fop-btn fop-btn--ghost fop-btn--sm' + (stockShown() ? " fop-btn--on" : "") + '" data-action="toggle-stock" aria-pressed="' + stockShown() + '">' +
        (stockShown() ? "Hide" : "Show") + ' stock &amp; qty breaks <span class="fop-key">' + altKey("S") + '</span></button>') +
        "</div>" + '<div class="fop-sum" data-cell="summary" aria-label="Order totals">' + summaryHtml() + "</div></div>" +
        '<div class="fop-credit-tag--sum" data-cell="credit-tag">' + creditTagHtml() + "</div>" +
        // Order header sits below the lines (user request).
        headerHtml() +
        '<div data-cell="page-sent-log">' + pageSentLogHtml() + "</div>" +
        // Error + action bar: in the side layout they stay in the left column
        // (under the header), so the stock card's column runs the full height.
        placeErrorHtml(state.placeError) +
        '<div data-cell="quote-error">' + (state.quoteError ? '<div class="fop-alert fop-alert--error">' + esc(state.quoteError) + "</div>" : "") + "</div>" +
        '<div class="fop-bar">' +
        '<div class="fop-bar__totals" data-cell="totals">' + totalsHtml() + "</div>" +
        '<div class="fop-bar__actions">' + lastModifiedHtml() + actionsHtml() + "</div></div>" +
        // Keyboard legend sits under the action bar (moved out of it on request).
        '<div class="fop-legend"><span class="fop-key">↑↓←→</span> move <span class="fop-key">Enter</span> next ' +
        '<span class="fop-key">Ins</span> add <span class="fop-key">Ctrl+Del</span> remove ' +
        (noStock() || !sideLayout ? "" : '<span class="fop-key">' + altKey("S") + '</span> stock &amp; breaks ') +
        (detailsLayout ? '<span class="fop-key">' + altKey("D") + '</span> line details ' : "") + '<span class="fop-key">' + altKey("H") + '</span> header <span class="fop-key">' + altKey("L") + '</span> lines ' +
        '<span class="fop-key">' + altKey("I") + '</span> shipping instructions <span class="fop-key">' + altKey("N") + '</span> internal notes <span class="fop-key">' + altKey("Q") + '</span> exit</div>' +
        (sideLayout ? "</div>" + (stockShown() ? '<aside class="fop-side" data-cell="side" aria-label="Stock and quantity breaks">' + sideHtml() + "</aside>" : "") + "</div>" : "") +
        (state.confirm ? confirmHtml() : "") +
        (state.customModal ? customModalHtml() : "") +
        (state.detailsModal ? detailsModalHtml() : "") +
        (state.cancelAsk ? cancelHtml() : "") +
        (state.cloneAsk ? cloneHtml() : "") +
        (state.certAsk ? certHtml() : "") +
        (state.logModal ? changeLogHtml() : "") +
        (state.quoteModal ? quoteModalHtml() : "") +
        "</div>"
      );
    }

    // Alt+B → fixed Bid. Alt+O → the rep picks the order status here (it is not
    // in the header); Bid is not one of the choices.
    function confirmIsBid() {
      return state.confirm.mode === "bid";
    }

    // Place Order or Convert to Order (not a bid).
    function confirmIsOrder() {
      return !!state.confirm && (state.confirm.mode === "order" || state.confirm.mode === "convert");
    }

    // The statuses the dialog lists: "1. Pick Up Now" first (any ship via),
    // then the usual five. When Pick Up Now is not available it is still
    // listed but disabled (2026-10-28, on request), with the reason under
    // the box.
    function confirmStatuses() {
      return confirmIsOrder() ? [PICK_UP_NOW].concat(ORDER_STATUSES) : ORDER_STATUSES;
    }

    // Why Pick Up Now is not offered ("" when it is): never over the
    // available credit (the order waits in credit review); every product line of
    // the generation must ship from the header's branch and be in stock
    // there. On a bid, Pick Up Now converts only the open generation; the
    // other Bid generations stay bids (2026-11-02, on request).
    function pickUpReason() {
      if (!confirmIsOrder()) return "";
      var h = state.header;
      var br = branchIdOf(h.shipBranch);
      var no = "Pick Up Now isn't an option: ";
      if (creditLimitReason()) return no + "the order is over the available credit and goes into the credit review queue.";
      var ls = filledLines().filter(function (l) { return !isFreightLine(l); });
      if (customLines().length || ls.some(isItemLine)) return no + "custom lines are never in stock at branch " + br + ".";
      if (ls.some(function (l) { return lineBranch(l) !== h.shipBranch; })) return no + "some lines ship from another branch.";
      if (ls.some(function (l) { return !lineStock(l); })) return no + "the stock at branch " + br + " is still loading.";
      // Lines of the same product add up (branchNeed).
      if (ls.some(function (l) { return lineStock(l).atBranch < branchNeed(l, lineBranch(l)); })) {
        return no + "not everything in this generation is in stock at branch " + br + ".";
      }
      return "";
    }

    function isPickUpNow() {
      return confirmIsOrder() && state.header.orderStatus === PICK_UP_NOW[1];
    }

    // Printers at the order's ship branch (location is ignored): the
    // "hidden" ones only with ?showAllPrinters=true.
    function branchPrinters() {
      return (PRINTERS[branchIdOf(state.header.shipBranch)] || []).filter(function (p) {
        return urlAllPrinters || p[2] !== "hidden";
      });
    }

    // The picked printer, else the branch's default (status "default").
    function confirmPrinterId() {
      if (state.confirm.printerId) return String(state.confirm.printerId);
      var def = branchPrinters().filter(function (p) { return p[2] === "default"; })[0];
      return def ? String(def[0]) : "";
    }

    function statusPickerHtml() {
      var h = state.header;
      var list = confirmStatuses();
      var noPickUp = pickUpReason();
      return '<div class="fop-field fop-confirm-status"><label class="fop-label" for="fop-confirm-status">Order status ' +
        // Keyboard hint: hidden on phones (.fop-hint--keys, 2026-11-05, on request).
        '<span class="fop-muted fop-hint--keys">(↑↓ or ' + (noPickUp ? 2 : 1) + "–" + list.length + ")</span></label>" +
        '<select class="fop-input" id="fop-confirm-status" data-head="orderStatus">' +
        // Starts on "Select…"; placing with it blank flashes the box.
        '<option value="" disabled' + (h.orderStatus ? "" : " selected") + ">Select…</option>" +
        list.map(function (o, i) {
          return '<option value="' + esc(o[1]) + '"' + (o[1] === h.orderStatus ? " selected" : "") + (o === PICK_UP_NOW && noPickUp ? " disabled" : "") + ">" + (i + 1) + ". " + esc(o[0]) + "</option>";
        }).join("") + "</select></div>" +
        (pickUpReason() ? '<div class="fop-muted fop-confirm-gens">' + esc(pickUpReason()) + "</div>" : "") +
        (isPickUpNow() ? printerPickerHtml() : "") +
        (h.orderStatus === "ShipWhenSpecified" ? confirmShipDateHtml() : "");
    }

    // The confirm dialog's branch, ship via and dates: one branch as before;
    // several, one line per branch row.
    function confirmShipHtml() {
      var rows = shipRows();
      if (rows.length < 2) {
        var h = state.header;
        return "<div><span>Branch</span> " + esc(h.shipBranch) + "</div>" +
          "<div><span>Ship via</span> " + esc(h.shipVia || "None") + "</div>" +
          "<div><span>Ship / Req</span> " + esc(h.shipDate) + " / " + esc(h.requiredDate) + "</div>";
      }
      // One full-width line per branch, "Branch 16  SEE INSTRUCTION ·
      // 2026-11-04 / 2026-11-11" (2026-11-04, on request: they wrapped in the
      // two-column grid).
      return rows.map(function (b) {
        var s = shipOf(b);
        return '<div class="fop-confirm-meta__wide"><span>Branch ' + esc(b) + "</span> " + esc(s.shipVia || "None") + " · " +
          esc(s.shipDate) + " / " + esc(s.requiredDate) + "</div>";
      }).join("");
    }

    // Ship When Specified: the header's Ship date box again, in the dialog
    // (2026-10-28, on request), since that status ships on that date. It is
    // a second flatpickr on state.header.shipDate (initDatePickers); the
    // header's box shows the new date once the dialog closes.
    function confirmShipDateHtml() {
      return '<div class="fop-field fop-confirm-status"><label class="fop-label">Ship date</label>' +
        '<input class="fop-input fop-date" data-date="shipDate" data-confirm-date value="' + esc(state.header.shipDate) + '"></div>';
    }

    // Pick Up Now: the printer at the ship branch that prints the order.
    function printerPickerHtml() {
      var pid = confirmPrinterId();
      var list = branchPrinters();
      var br = branchIdOf(state.header.shipBranch);
      return '<div class="fop-field fop-confirm-status"><label class="fop-label" for="fop-confirm-printer">Printer ' +
        '<span class="fop-muted">(' + "branch " + esc(br || "--") + (urlAllPrinters ? ", all printers" : "") + ")</span></label>" +
        '<select class="fop-input" id="fop-confirm-printer">' +
        '<option value="" disabled' + (pid ? "" : " selected") + ">" + (list.length ? "Select…" : "No printers for this branch") + "</option>" +
        list.map(function (p) {
          return '<option value="' + p[0] + '"' + (String(p[0]) === pid ? " selected" : "") + ">" + esc(p[1]) + " (" + p[0] + ")" + (p[2] === "default" ? " · default" : "") + "</option>";
        }).join("") + "</select></div>";
    }

    // Keep the dialog title and button in step with the picked status.
    function refreshConfirmText() {
      var isBid = confirmIsBid();
      var placing = state.confirm.mode === "bid" || state.confirm.mode === "order";
      var title = root.querySelector("#fop-confirm-title");
      var btn = root.querySelector("[data-action=confirm-place]");
      if (title && placing) title.textContent = isBid ? "Place as Bid?" : "Place Order?";
      if (btn && placing && !state.placing) btn.innerHTML = (isBid ? "Place Bid" : isPickUpNow() ? "Print Now" : "Place Order") + ' <span class="fop-key fop-key--dark">Enter</span>';
      if (btn) {
        if (needsStatus()) { btn.setAttribute("aria-disabled", "true"); btn.title = "Pick an order status."; }
        else if (needsPrinter()) { btn.setAttribute("aria-disabled", "true"); btn.title = "Pick a printer."; }
        else { btn.removeAttribute("aria-disabled"); btn.removeAttribute("title"); }
      }
    }

    // An order (not a bid) with no status picked yet: Place Order is grayed
    // out (aria-disabled, so a click still reaches place() and flashes the box).
    function needsStatus() {
      return state.confirm && (state.confirm.mode === "order" || state.confirm.mode === "convert") && !state.header.orderStatus;
    }

    // Pick Up Now with no printer picked yet: Print Now is grayed out the same way.
    function needsPrinter() {
      return isPickUpNow() && !confirmPrinterId();
    }

    // A line's comment under its description in the confirm dialogs.
    function commentNoteHtml(l) {
      var c = lineComment(l);
      return c ? '<span class="fop-muted fop-block fop-confirm-comment">' + (l.orig ? "Add comment: " : "Comment: ") + esc(c) + "</span>" : "";
    }

    // Several ship branches: the Br column in the confirm tables and a note
    // that each branch is its own generation.
    function branchesNoteHtml(what) {
      var bs = orderBranches();
      if (bs.length < 2) return "";
      return '<div class="fop-alert fop-alert--info">The lines ship from ' + bs.length + " branches (" + esc(bs.join(", ")) +
        "), so this " + what + " one generation per branch.</div>";
    }

    // Place Order / Convert to Order over the available credit: Eclipse puts
    // the order into the credit review queue.
    function creditReviewHtml() {
      if (!creditLimitReason()) return "";
      var ca = state.customer.bill_to.credit_available;
      return '<div class="fop-alert fop-alert--warning">This order is over the available credit (' + esc(money(ca.value)) +
        "), so it's going into the credit review queue. That's why Pick Up Now isn't available.</div>";
    }

    // The confirm dialogs' total, plus the CC surcharge when the ship via
    // ends in "CC".
    function confirmTotalHtml(t) {
      var sc = ccSurcharge(t.total);
      return '<div class="fop-confirm-total">Total ' + money(t.total + (sc || 0)) + (t.unknown ? " + Eclipse pricing" : "") +
        (sc != null ? ' <span class="fop-muted">(incl. ' + money(sc) + " CC surcharge)</span>" : "") + "</div>";
    }

    function brCellHtml(l, on) {
      return on ? '<td class="fop-num">' + esc(lineBranch(l)) + "</td>" : "";
    }

    function confirmHtml() {
      if (state.confirm.mode === "update" || state.confirm.mode === "convert") return updateConfirmHtml();
      if (state.confirm.mode === "po") return orderConfirmHtml();
      var h = state.header;
      var isBid = confirmIsBid();
      var t = orderTotal();
      var multi = orderBranches().length > 1;
      // Regular and custom lines in page order.
      var nCustom = customLines().length;
      var rows = sentLines().map(function (l) {
        if (l.custom) {
          var cl = l.custom;
          return '<tr><td><span class="fop-badge">Custom</span> ' + esc(cl.idealSku) + "</td><td>" + esc(cl.name) +
            "</td>" + brCellHtml(l, multi) + '<td class="fop-num">' + cl.qty + '</td><td class="fop-num">' + money(cl.price * cl.qty) + "</td></tr>";
        }
        var p = linePrice(l);
        return "<tr><td>" + pidCellHtml(l.productId) + "</td><td>" + esc(l.description) + commentNoteHtml(l) + "</td>" + brCellHtml(l, multi) + '<td class="fop-num">' + esc(l.qty) +
          '</td><td class="fop-num">' + (p == null ? "Eclipse price" : money(p * Number(l.qty))) + "</td></tr>";
      }).join("");
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-confirm-title">' +
        '<div class="fop-modal__box">' +
        '<h2 class="fop-h2" id="fop-confirm-title">' + (isBid ? "Place as Bid?" : "Place Order?") + "</h2>" +
        (nCustom ? '<div class="fop-alert fop-alert--info">' + nCustom + " custom line" +
          (nCustom > 1 ? "s" : "") + " included, so this can only be placed as a bid.</div>" : "") +
        branchesNoteHtml("places") +
        (isBid ? "" : creditReviewHtml()) +
        '<div class="fop-confirm-meta">' +
        "<div><span>Ship-to</span> " + esc(state.shipTo.name) + " (" + esc(state.shipTo.e_customer_id) + ")</div>" +
        // No Price level row (removed 2026-11-05, on request).
        '<div class="fop-confirm-ship" data-cell="confirm-ship">' + confirmShipHtml() + "</div>" +
        (h.po ? "<div><span>PO</span> " + esc(h.po) + "</div>" : "") +
        "</div>" +
        (state.confirm.mode === "order" ? statusPickerHtml() : "") +
        '<div class="fop-table-wrap"><table class="fop-table"><thead><tr><th>Product</th><th>Description</th>' + (multi ? '<th class="fop-num">Br</th>' : "") +
        '<th class="fop-num">Qty</th><th class="fop-num">Ext</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
        confirmTotalHtml(t) +
        stayForPrintHtml() +
        placeErrorHtml(state.placeError) +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="cancel-place"' + (state.placing ? " disabled" : "") + ">Back <span class=\"fop-key\">Esc</span></button>" +
        '<button class="fop-btn" data-action="confirm-place"' + (state.placing ? " disabled" : "") +
        (needsStatus() ? ' aria-disabled="true" title="Pick an order status."' : needsPrinter() ? ' aria-disabled="true" title="Pick a printer."' : "") + ">" +
        (state.placing ? (isPickUpNow() ? state.pickUpStep || "Placing…" : "Placing…") : (isBid ? "Place Bid" : isPickUpNow() ? "Print Now" : "Place Order") + ' <span class="fop-key fop-key--dark">Enter</span>') +
        "</button></div></div></div>"
      );
    }

    // Update Bid and Convert to Order: the header changes, each line marked
    // New / Changed / Comment / branch, the lines that will be removed and,
    // when the bid moves to another generation, why. Convert to Order adds
    // the status picker and the generations it converts; it saves the same
    // changes first (one update-bid call).
    function updateConfirmHtml() {
      var ex = state.existing;
      var convert = state.confirm.mode === "convert";
      var ch = bidChanges();
      var t = orderTotal();
      var home = branchIdOf(ex.ship_branch);
      var multi = orderBranches().length > 1 || orderBranches()[0] !== home;
      var rows = filledLines().map(function (l) {
        var p = linePrice(l);
        var tags = [];
        if (!l.orig) tags.push("New");
        else if (Number(l.qty) !== l.orig.qty || (p != null && (l.orig.price == null || Math.abs(p - l.orig.price) >= 0.0005))) tags.push("Changed");
        if (l.orig && lineComment(l)) tags.push("Comment added");
        if (lineBranch(l) !== home) tags.push("To branch " + lineBranch(l));
        return "<tr><td>" + pidCellHtml(l.productId) + "</td><td>" + esc(l.description) + commentNoteHtml(l) + "</td>" + brCellHtml(l, multi) + '<td class="fop-num">' + esc(l.qty) +
          '</td><td class="fop-num">' + (p == null ? "Eclipse price" : money(p * Number(l.qty))) + '</td><td class="fop-muted">' + esc(tags.join(" · ")) + "</td></tr>";
      }).join("");
      rows += customLines().map(function (l) {
        var cl = l.custom;
        return '<tr><td><span class="fop-badge">Custom</span> ' + esc(cl.idealSku) + "</td><td>" + esc(cl.name) + "</td>" + brCellHtml(l, multi) +
          '<td class="fop-num">' + cl.qty + '</td><td class="fop-num">' + money(cl.price * cl.qty) + '</td><td class="fop-muted">New</td></tr>';
      }).join("");
      var kept = {};
      filledLines().forEach(function (l) { if (l.orig) kept[l.orig.lineId] = true; });
      rows += (ex.lines || []).filter(function (l) { return !kept[l.line_id]; }).map(function (l) {
        return '<tr class="fop-row--removed"><td>' + pidCellHtml(l.product_id) + "</td><td>" + esc(l.description) + "</td>" + (multi ? "<td></td>" : "") + '<td class="fop-num">' + esc(l.qty) +
          '</td><td class="fop-num">-</td><td class="fop-warn-text">Removed</td></tr>';
      }).join("");
      var summary = [ch.added && ch.added + " added", ch.changed && ch.changed + " changed", ch.commented && ch.commented + " commented",
        ch.moved && ch.moved + " to another branch", ch.removed && ch.removed + " removed", ch.head.length && ch.head.length + " header field" + (ch.head.length > 1 ? "s" : "")]
        .filter(Boolean).join(" · ");
      // A new required date, or no line left on the bid's branch, moves the
      // lines to another generation and cancels this one.
      var h = state.header;
      var leaves = h.requiredDate !== (ex.required_date || "") || !filledLines().concat(customLines()).some(function (l) { return lineBranch(l) === home; });
      var gens = convert ? ((state.order && state.order.generations) || []).filter(function (g) { return g.status === "Bid"; }).map(function (g) { return g.e_sorder_id; }) : [];
      // Pick Up Now converts only this generation; the others stay bids.
      var gensText = !convert ? "" : isPickUpNow()
        ? "Converts only " + ex.e_sorder_id + "." + (gens.length > 1 ? " " + gens.filter(function (id) { return id !== ex.e_sorder_id; }).join(", ") + " stay" + (gens.length > 2 ? "" : "s") + " a bid." : "")
        : "Converts " + (gens.length > 1 ? "every bid generation: " : "") + (gens.join(", ") || ex.e_sorder_id) + ".";
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-confirm-title">' +
        '<div class="fop-modal__box">' +
        '<h2 class="fop-h2" id="fop-confirm-title">' + (convert ? "Convert bid " + esc(ex.e_sorder_id) + " to an order?" : "Update bid " + esc(ex.e_sorder_id) + "?") + "</h2>" +
        (convert ? creditReviewHtml() + statusPickerHtml() +
          '<div class="fop-muted fop-confirm-gens">' + esc(gensText) +
          (ch.any ? " The changes below are saved first." : "") + "</div>" : "") +
        (ch.any ? '<div class="fop-muted">' + esc(summary) + ".</div>" : "") +
        (ch.head.length ? '<ul class="fop-confirm-head">' + ch.head.map(function (x) {
          return "<li><span>" + esc(x.label) + "</span> " + esc(x.from || "--") + " → " + esc(x.to || "--") + "</li>";
        }).join("") + "</ul>" : "") +
        (ch.any && leaves ? '<div class="fop-alert fop-alert--info">Eclipse can\'t change a generation\'s ship branch or required date, so the lines move to ' +
          "a generation that has them (a new one if needed) and " + esc(ex.e_sorder_id) + " is cancelled.</div>" : "") +
        (ch.any && !leaves && ch.moved ? '<div class="fop-alert fop-alert--info">Lines for another branch move to that branch\'s generation (a new one if needed).</div>' : "") +
        (ch.commented ? '<div class="fop-muted">A line that gets a comment is re-created in Eclipse with the same product, qty and price (Eclipse can\'t edit the comments of a line).</div>' : "") +
        '<div class="fop-table-wrap"><table class="fop-table"><thead><tr><th>Product</th><th>Description</th>' + (multi ? '<th class="fop-num">Br</th>' : "") +
        '<th class="fop-num">Qty</th><th class="fop-num">Ext</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
        confirmTotalHtml(t) +
        (convert ? stayForPrintHtml() : "") +
        placeErrorHtml(state.placeError) +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="cancel-place"' + (state.placing ? " disabled" : "") + ">Back <span class=\"fop-key\">Esc</span></button>" +
        '<button class="fop-btn" data-action="confirm-place"' + (state.placing ? " disabled" : "") +
        (needsStatus() ? ' aria-disabled="true" title="Pick an order status."' : needsPrinter() ? ' aria-disabled="true" title="Pick a printer."' : "") + ">" +
        (state.placing ? (isPickUpNow() ? state.pickUpStep || "Converting…" : convert ? "Converting…" : "Updating…") : (convert ? (isPickUpNow() ? "Print Now" : "Convert to Order") : "Update Bid") + ' <span class="fop-key fop-key--dark">Enter</span>') +
        "</button></div></div></div>"
      );
    }

    // Update Order on an order that is not a bid: each changed field, old → new.
    function orderConfirmHtml() {
      var ex = state.existing;
      return (
        '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="fop-confirm-title">' +
        '<div class="fop-modal__box">' +
        '<h2 class="fop-h2" id="fop-confirm-title">Update order ' + esc(ex.e_sorder_id) + "?</h2>" +
        '<ul class="fop-confirm-head">' + orderFieldChanges().map(function (c) {
          return "<li><span>" + esc(c.label) + "</span> " + esc(c.from || "--") + " → " + esc(c.to || "--") + "</li>";
        }).join("") + "</ul>" +
        placeErrorHtml(state.placeError) +
        '<div class="fop-row fop-row--end">' +
        '<button class="fop-btn fop-btn--ghost" data-action="cancel-place"' + (state.placing ? " disabled" : "") + ">Back <span class=\"fop-key\">Esc</span></button>" +
        '<button class="fop-btn" data-action="confirm-place"' + (state.placing ? " disabled" : "") + ">" +
        (state.placing ? "Updating…" : 'Update Order <span class="fop-key fop-key--dark">Enter</span>') +
        "</button></div></div></div>"
      );
    }

    function viewDone() {
      var r = state.result || {};
      var c = state.customer || {};
      var hsId = (c.customer && c.customer.hs_id) || "";
      // Deal id comes back from create-order (via update-hs-deal); empty when
      // the HubSpot sync failed or had not made the deal yet.
      var dealId = r.hs_deal_id || "";
      var soId = esc(r.e_sorder_id || r.order_id || "(no id returned)");
      var title = { bid: "Bid placed", order: "Order placed", update: "Bid updated", po: "Order updated", cancel: r.what === "bid" ? "Bid cancelled" : "Order cancelled" }[r.mode];
      var msg = r.mode === "update"
        ? (r.unchanged ? "Eclipse sales order <b>" + soId + "</b> already matched; nothing was changed."
          : "Eclipse sales order <b>" + soId + "</b> was updated.")
        : r.mode === "cancel" ? "Eclipse sales order <b>" + soId + "</b> was cancelled."
        : r.mode === "po" ? "Eclipse sales order <b>" + soId + "</b> was updated."
        : "Eclipse sales order <b>" + soId + "</b> was created for " + esc(state.shipTo ? state.shipTo.name : "") + ".";
      return (
        '<div class="fop-wrap fop-wrap--narrow">' + backLinkHtml() + titleHtml("Order Placement", title) +
        '<div class="fop-alert fop-alert--success">' + msg + "</div>" +
        (r.hubspot_sync && r.hubspot_sync.ok === false
          ? '<div class="fop-alert fop-alert--warning">HubSpot sync did not start: ' + esc(r.hubspot_sync.error) + ". The deal will appear on the next scheduled sync.</div>"
          : "") +
        '<div class="fop-row">' +
        (r.mode === "update" ? '<button class="fop-btn fop-btn--ghost" data-action="reload-order">Back to bid</button>' : "") +
        (r.mode === "cancel" || r.mode === "po" ? '<button class="fop-btn fop-btn--ghost" data-action="reload-order">Back to order</button>' : "") +
        '<button class="fop-btn" data-action="new-order">New order, same ship-to <span class="fop-key fop-key--dark">' + altKey("O") + '</span></button>' +
        (dealId && hsLinks() ? '<a class="fop-btn fop-btn--ghost" href="' + HS_DEAL + encodeURIComponent(dealId) + '" target="_blank" rel="noopener">HS Deal ' + EXT_ICON + "</a>" : "") +
        (hsId && hsLinks() ? '<a class="fop-btn fop-btn--ghost" href="' + HS_COMPANY + encodeURIComponent(hsId) + '" target="_blank" rel="noopener">HS Customer ' + EXT_ICON + "</a>" : "") +
        "</div></div>"
      );
    }

    // ── Targeted updates (no re-render) ────────────────────────────────────

    function rowEl(r) { return root.querySelector('.fop-line[data-row="' + r + '"]'); }

    function refreshRow(r, opts) {
      var el = rowEl(r);
      var line = state.lines[r];
      if (!el || !line || line.custom) return;
      el.classList.toggle("fop-line--noprod", !linesLocked() && !line.productId);
      if (sideLayout) refreshSide();
      el.querySelector('[data-cell="desc"]').innerHTML = descHtml(line);
      el.querySelector('[data-cell="cost"]').innerHTML = costHtml(line);
      el.querySelector('[data-cell="ext"]').innerHTML = extHtml(line);
      var availCell = el.querySelector('[data-cell="avail"]');
      if (availCell) availCell.innerHTML = availHtml(line);
      // Other lines of the same product share its stock (branchNeed): their
      // Br counts recolour too.
      state.lines.forEach(function (l, i) {
        if (i === r || l.custom || !l.productId || String(l.productId) !== String(line.productId)) return;
        var oc = rowEl(i) && rowEl(i).querySelector('[data-cell="avail"]');
        if (oc) oc.innerHTML = availHtml(l);
      });
      var totalCell = el.querySelector('[data-cell="total"]');
      if (totalCell) totalCell.innerHTML = totalStockHtml(line);
      refreshStrips(r);
      var dBtn = el.querySelector('[data-cell="details-btn"]');
      if (dBtn) dBtn.innerHTML = detailsBtnHtml(line, r);
      // Line details dialog open on this line: redraw its stock and breaks.
      if (state.detailsModal && state.detailsModal.r === r) {
        var ds = root.querySelector('[data-cell="details-stock"]');
        var db = root.querySelector('[data-cell="details-breaks"]');
        if (ds) ds.innerHTML = stockStripHtml(line, true, r);
        if (db) db.innerHTML = breaksStripHtml(line);
        ["cost", "ext", "desc"].forEach(function (k) {
          var c = root.querySelector('[data-cell="details-' + k + '"]');
          if (c) c.innerHTML = k === "cost" ? costHtml(line) : k === "ext" ? extHtml(line) : descHtml(line);
        });
        var dp = root.querySelector('[data-dm="price"]');
        if (dp) {
          dp.classList.toggle("fop-input--override", line.priceOverride && !line.keepPrice);
          if (!(opts && opts.keepPrice) && document.activeElement !== dp) dp.value = priceText(line);
        }
      }
      // A focused qty box keeps what the rep is typing.
      var qtyIn = el.querySelector('[data-c="1"]');
      if (qtyIn && document.activeElement !== qtyIn) showQty(r);
      var priceIn = el.querySelector('[data-c="2"]');
      if (priceIn && !(opts && opts.keepPrice) && document.activeElement !== priceIn) {
        priceIn.value = priceText(line);
      }
      refreshTotals();
    }

    // Inline layout: show or hide line r's strips (stock, qty breaks,
    // comment). Stock and breaks are redrawn; the comment box is never
    // redrawn, only shown / hidden, so it keeps its text and focus.
    function refreshStrips(r) {
      var el = rowEl(r);
      var line = state.lines[r];
      if (!inlineLayout || !el || !line) return;
      var on = stripShown(r);
      var strip = el.querySelector('[data-cell="strip"]');
      var brk = el.querySelector('[data-cell="breaks"]');
      var cm = el.querySelector('[data-cell="comment"]');
      var stockOn = on && !noStockLine(line);
      if (strip) { strip.hidden = !stockOn; if (stockOn) strip.innerHTML = stockStripHtml(line, false, r); }
      if (brk) { brk.hidden = !stockOn; if (stockOn) brk.innerHTML = breaksStripHtml(line); }
      if (cm) {
        var wasHidden = cm.hidden;
        cm.hidden = !on;
        var ta = cm.querySelector("textarea");
        if (on && wasHidden && ta) autosize(ta);
      }
    }

    // Inline layout: move the strips to the newly focused line.
    // Phones (2026-11-05, on request): lines other than the selected one
    // fold into a locked order's compact look, all in one "Lines" card
    // (styles.css, .fop-line--sel). This keeps the class on the selected
    // row and re-lays the qty overlays ("2 ea"), whose box changes shape.
    var selRow = -1;
    function markSelectedRow() {
      var r = lineClosed ? -1 : state.focus.r;
      if (r === selRow) return;
      var old = selRow;
      selRow = r;
      root.querySelectorAll(".fop-line--sel").forEach(function (el) { el.classList.remove("fop-line--sel"); });
      var el = rowEl(r);
      if (el) el.classList.add("fop-line--sel");
      if (old >= 0) showQty(old);
      if (r >= 0) showQty(r);
    }

    // Clicking away from the selected line (anywhere outside its row, both
    // layouts, 2026-11-05, on request) closes it: its stock / qty break
    // strips and comment fold away, and on phones it goes compact.
    // state.focus.r stays, so keyboard shortcuts still know the line; focus
    // coming back into a line (or a tap on it, phones) opens it again.
    var lineClosed = false;
    function closeLine() {
      if (lineClosed) return;
      lineClosed = true;
      if (stripRow >= 0) refreshStrips(stripRow);
      markSelectedRow();
      refreshCustomStrips();
    }
    function openLine() {
      if (!lineClosed) return;
      lineClosed = false;
      markSelectedRow();
      refreshCustomStrips();
      if (stripRow === state.focus.r) refreshStrips(stripRow);
    }
    // A press on another line waits for its click: closing first shrank the
    // open line, the lines below moved up under the pointer, and the click
    // landed elsewhere, so the line pressed never opened (2026-12-01). After
    // the click, the open line closes only if no other line was selected.
    document.addEventListener("mousedown", function (e) {
      if (state.view !== "order" || lineClosed || !document.contains(e.target)) return;
      var row = rowEl(state.focus.r) || root.querySelector('.fop-line[data-custom="' + state.focus.r + '"]');
      if (row && row.contains(e.target)) return;
      var other = e.target.closest && e.target.closest(".fop-line[data-row], .fop-line[data-custom]");
      if (!other) { closeLine(); return; }
      var downR = state.focus.r;
      document.addEventListener("mouseup", function () {
        setTimeout(function () { if (state.focus.r === downR) closeLine(); }, 0);
      }, { once: true });
    });

    function moveStrips() {
      if (!inlineLayout || stripRow === state.focus.r) return;
      var old = stripRow;
      stripRow = state.focus.r;
      if (old >= 0) refreshStrips(old);
      refreshStrips(stripRow);
    }

    // Inline layout: select line r and put the cursor at the end of its line
    // comment; a line with no comment box (no product, or a loaded line)
    // just gets its product cell focused.
    function focusLineComment(r) {
      var line = state.lines[r];
      if (!line || line.custom) return;
      state.focus = { r: r, c: state.focus.c };
      openLine();
      moveStrips();
      var el = rowEl(r);
      var ta = el && el.querySelector("[data-comment]");
      // Phones, comment still folded: just select the line.
      if (ta && !ta.closest("[hidden]") && ta.offsetParent === null) return;
      if (ta && !ta.closest("[hidden]")) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      } else focusCell(r, 0);
    }

    function refreshTotals() {
      var t = root.querySelector('[data-cell="totals"]');
      if (t) t.innerHTML = totalsHtml();
      // The whole box: a new order gains Subtotal and CC surcharge rows
      // when the ship via ends in "CC" (nothing in it takes focus since the
      // Freight in box went, 2026-10-23).
      var sm = root.querySelector('[data-cell="summary"]');
      if (sm) sm.innerHTML = summaryHtml();
      var ct = root.querySelector('[data-cell="credit-tag"]');
      if (ct) ct.innerHTML = creditTagHtml();
      var bid = root.querySelector("[data-action=place-bid]");
      var ord = root.querySelector("[data-action=place-order]");
      var upd = root.querySelector("[data-action=update-bid]");
      var conv = root.querySelector("[data-action=convert-bid]");
      var upo = root.querySelector("[data-action=update-order]");
      if (upo) setSoftDisabled(upo, orderUpdateBlockedReason());
      if (bid) setSoftDisabled(bid, placeBlockedReason("bid"));
      if (ord) setSoftDisabled(ord, placeBlockedReason("order"));
      if (upd) setSoftDisabled(upd, placeBlockedReason("update"));
      if (conv) setSoftDisabled(conv, placeBlockedReason("convert"));
      refreshQuoteBtn();
      // A past ship date turns red once the bid has a change.
      refreshDateError();
      // Lines on several branches: the hint under Ship branch.
      refreshShipRows();
    }

    // Looks disabled but still takes clicks (every place / bid button), so a
    // blocked click can flash the field at fault.
    function setSoftDisabled(btn, reason) {
      if (reason) { btn.setAttribute("aria-disabled", "true"); btn.title = reason; }
      else { btn.removeAttribute("aria-disabled"); btn.removeAttribute("title"); }
    }

    function refreshLinesFor(pid) {
      if (state.view !== "order") return;
      state.lines.forEach(function (l, r) {
        if (String(l.productId) === String(pid)) refreshRow(r);
      });
    }

    function refreshAllRows() {
      state.lines.forEach(function (l, r) { refreshRow(r); });
      var head = root.querySelector(".fop-line--head .fop-cell--stock");
      if (head) head.textContent = noStock() ? "" : "Br: Inv";
      refreshShipRows();
    }

    // ── Grid focus + line ops ──────────────────────────────────────────────

    // Product id tile on an editable line (lineRowHtml): on shows the tile
    // (only while the line has a product), off shows the product box.
    function tileProduct(r, on) {
      var el = rowEl(r);
      var cell = el && el.querySelector(".fop-cell--product");
      var line = state.lines[r];
      var tile = cell && cell.querySelector(".fop-pid");
      if (!tile || !line) return;
      tile.textContent = pidText(line);
      cell.classList.toggle("fop-cell--tiled", !!(on && line.productId));
    }

    function cellInput(r, c) {
      return root.querySelector('.fop-grid-in[data-r="' + r + '"][data-c="' + c + '"]');
    }

    // The nearest line from r in direction dir (1 / -1) that has inputs
    // (custom lines have none), or -1.
    function nextGridRow(r, dir) {
      for (; r >= 0 && r < state.lines.length; r += dir) if (!state.lines[r].custom) return r;
      return -1;
    }

    function focusCell(r, c) {
      r = Math.max(0, Math.min(state.lines.length - 1, r));
      // Step over custom lines in the direction of travel, else the other way.
      var dir = r >= state.focus.r ? 1 : -1;
      var g = nextGridRow(r, dir);
      if (g < 0) g = nextGridRow(r, -dir);
      if (g < 0) return;
      r = g;
      c = Math.max(0, Math.min(COLS.length - 1, c));
      var el = cellInput(r, c);
      if (!el) return;
      state.focus = { r: r, c: c };
      // Phones: a focused field already sits in view (it's a card the rep
      // just tapped near, not an off-screen grid cell), so don't let focus()
      // scroll the page out from under them when the keyboard opens.
      if (window.matchMedia && window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)").matches) el.focus({ preventScroll: true });
      else el.focus();
      if (el.select) el.select();
    }

    function addLine(after) {
      var idx = after == null ? state.lines.length : after + 1;
      state.lines.splice(idx, 0, newLine());
      state.focus = { r: idx, c: 0 };
      render();
    }

    function removeLine(r) {
      if (state.lines.length <= 1) {
        state.lines = [newLine()];
        state.focus = { r: 0, c: 0 };
      } else {
        state.lines.splice(r, 1);
        // Keep at least one regular line to type into (custom lines have none).
        if (nextGridRow(0, 1) < 0) state.lines.push(newLine());
        state.focus = { r: Math.min(r, state.lines.length - 1), c: state.focus.c };
      }
      render();
    }

    function setProduct(r, product) {
      var line = state.lines[r];
      line.productId = String(product.e_product_id);
      line.description = product.description || "";
      line.uom = product.uom || "";
      line.orderUm = "";
      line.lookingUp = false;
      line.notFound = false;
      line.certCodes = certList(product.cert_codes);
      line.priceOverride = false;
      line.keepPrice = false;
      line.price = null;
      // A new product on a loaded bid line is a new line; the old one is removed.
      line.orig = null;
      line.orderCost = null;
      line.eclipseComments = null;
      // Freight: qty is always 1, so the cursor goes straight to the price.
      var freight = isFreightLine(line);
      if (freight) { line.qty = 1; line.branch = ""; }
      fetchQuote(line.productId);
      // Keep a blank line at the bottom so the rep can keep typing.
      if (r === state.lines.length - 1) state.lines.push(newLine());
      state.focus = { r: r, c: freight ? 2 : 1 };
      render();
    }

    function setQty(r, raw) {
      var n = Math.round(Number(raw));
      state.lines[r].qty = isFinite(n) && n > 0 && !isFreightLine(state.lines[r]) ? n : 1;
      refreshRow(r);
    }

    function setPrice(r, raw) {
      var line = state.lines[r];
      var s = String(raw).replace(/[$,\s]/g, "");
      if (line.keepPrice && s !== "" && Math.abs(Number(s) - line.price) < 0.0005) {
        // Unchanged price on a loaded bid line: keep the bid's own price.
      } else if (s === "") {
        line.keepPrice = false;
        line.priceOverride = false;
        line.priceRaised = false;
        line.price = null;
      } else if (isFinite(Number(s)) && Number(s) >= 0) {
        line.keepPrice = false;
        var auto = line.priceOverride ? null : linePrice(line);
        var v = Math.round(Number(s) * 1000) / 1000;
        var m = minPrice(line);
        line.priceRaised = m != null && v < m;
        if (line.priceRaised) v = m;
        // No ceiling (2026-10-23): reps may raise a price as far as they like.
        if (auto == null || Math.abs(v - auto) >= 0.0005) {
          line.priceOverride = true;
          line.price = v;
        }
      }
      var input = cellInput(r, 2);
      if (input) input.classList.toggle("fop-input--override", line.priceOverride && !line.keepPrice);
      refreshRow(r, { keepPrice: true });
    }

    // ── Autocomplete (customer search + product cells) ─────────────────────

    // One open list at a time. ac = { input, list, items, active, kind, r }
    var ac = null;

    function acClose() {
      if (!ac) return;
      ac.list.classList.remove("fop-ac__list--open");
      ac.list.innerHTML = "";
      ac.input.setAttribute("aria-expanded", "false");
      ac = null;
    }

    function acRender(input, kind, r, items, message) {
      var list = input.parentNode.querySelector(".fop-ac__list");
      if (!ac || ac.input !== input) {
        acClose();
        ac = { input: input, list: list, kind: kind, r: r, items: [], active: 0 };
      }
      // The customer box switches between customers and an order lookup.
      ac.kind = kind;
      ac.items = items || [];
      ac.active = 0;
      if (message) {
        list.innerHTML = '<div class="fop-ac__msg">' + esc(message) + "</div>";
      } else {
        list.innerHTML = ac.items.map(function (it, i) {
          if (kind === "order") return '<div class="fop-ac__item' + (i === 0 ? " fop-ac__item--active" : "") + '" data-ac="' + i + '" role="option">' +
            '<span class="fop-badge">' + esc(it.badge || it.e_sorder_id) + "</span> " + esc(orderHitLabel(it)) + "</div>";
          var badge = kind === "customer" ? it.e_customer_id : it.e_product_id;
          var label = kind === "customer" ? it.name : it.description;
          return '<div class="fop-ac__item' + (i === 0 ? " fop-ac__item--active" : "") + '" data-ac="' + i + '" role="option">' +
            '<span class="fop-badge">' + esc(badge) + "</span> " + esc(label || "-") + "</div>";
        }).join("");
      }
      list.classList.add("fop-ac__list--open");
      input.setAttribute("aria-expanded", "true");
    }

    function acMove(delta) {
      if (!ac || !ac.items.length) return;
      ac.active = (ac.active + delta + ac.items.length) % ac.items.length;
      var els = ac.list.querySelectorAll(".fop-ac__item");
      for (var i = 0; i < els.length; i++) els[i].classList.toggle("fop-ac__item--active", i === ac.active);
      if (els[ac.active]) els[ac.active].scrollIntoView({ block: "nearest" });
    }

    // A customer picked on the search screen opens on the Customers page
    // with its panel and the orders panel open (2026-11-26, on request: "if
    // i go from the search screen, and choose a customer, it should open
    // that customer in the customers screen, with both panels open").
    // Only on the full page (index.html): framed in the Customers / Deals
    // orders panel, in the side or details layouts, or with products from
    // the URL waiting for a New order, the pick stays here as before.
    // true: the page is leaving.
    function openInCustomers(id) {
      id = String(id || "").trim();
      if (!/^\d+$/.test(id)) return false;
      if (root.getAttribute("data-layout") || fopEmbedded()) return false;
      if (urlAutoNew || urlProducts.length) return false;
      var p = new URLSearchParams({ open: id });
      var actAs = readParams().get("e_user_id");
      if (actAs) p.set("e_user_id", actAs);
      window.location.assign("customers/?" + p.toString());
      return true;
    }
    function pickCustomer(id) {
      if (!openInCustomers(id)) loadCustomer(id);
    }

    function acPick(i) {
      if (!ac || !ac.items[i]) return;
      var kind = ac.kind, r = ac.r, item = ac.items[i];
      acClose();
      if (kind === "customer") pickCustomer(item.e_customer_id);
      // An order searched by its id has no orders list behind it (any
      // earlier customer's list is dropped), so its back link goes to its
      // ship-to on the Customers page (exitToOrders()).
      else if (kind === "order") { state.listCustomer = null; loadExistingOrder(item.e_sorder_id, item.order); }
      else if (kind === "variation") pickVariation(item);
      else setProduct(r, item);
    }

    // Custom line dialog: the product picked as "Existing product".
    function pickVariation(item) {
      var m = state.customModal;
      if (!m) return;
      m.draft.variationSku = m.draft.pickedSku = String(item.e_product_id);
      m.draft.variationDesc = item.description || "";
      var inp = root.querySelector("#fop-cf-variationSku");
      if (inp) inp.value = m.draft.variationSku;
      tileVariation(true);
      // A blank Name takes the product's; price and COGS fill when its
      // pricing arrives (refreshCustomOrig).
      if (!m.draft.name.trim() && m.draft.variationDesc) {
        m.draft.name = m.draft.variationDesc.slice(0, 120);
        var nm = root.querySelector("#fop-cf-name");
        if (nm) nm.value = m.draft.name;
      }
      fetchQuote(m.draft.variationSku);
      refreshCustomOrig();
      var sn = root.querySelector("#fop-cf-serial");
      if (sn) sn.focus();
    }

    // A product search containing "freight" lists the freight line's product
    // (10508) first when the search returned it (2026-10-23).
    function freightFirst(items, q) {
      if (!/freight/i.test(q)) return items;
      var hit = items.filter(function (p) { return String(p.e_product_id) === FREIGHT_PRODUCT_ID; });
      return hit.concat(items.filter(function (p) { return String(p.e_product_id) !== FREIGHT_PRODUCT_ID; }));
    }

    // Customer search: an S and at least 5 digits (S2741194, S2741194.001,
    // S2729661.0004) looks up an order instead of customers (2026-11-06,
    // on request). A trailing dot is dropped while typing the generation.
    var ORDER_SEARCH = /^S\d{5,}(\.\d*)?$/i;
    function orderSearchId(q) {
      return ORDER_SEARCH.test(q) ? q.toUpperCase().replace(/\.$/, "") : "";
    }

    // One generation in the order lookup's list: status, ship-to, total.
    function orderHitLabel(g) {
      var total = g.order_total != null ? g.order_total : g.sales_total;
      return [statusLabel(g.status), g.ship_to_name, total != null ? money(total) : ""]
        .filter(Boolean).join(" · ");
    }

    // An invoice id is the order number and a 3-digit invoice number
    // (S2745318.001); a generation id has 4 digits (S2745318.0003). Invoice
    // numbers do not follow generation numbers (2026-11-25, on request).
    function isInvoiceSearch(id) { return /\.\d{1,3}$/.test(id); }
    function invoiceId(g) {
      return g.invoice_number == null ? "" :
        String(g.e_sorder_id).split(".")[0] + "." + ("00" + g.invoice_number).slice(-3);
    }

    // The order's generations (e-order-placement/order). An invoice id
    // (S2745318.001) lists only the generation with that invoice number,
    // badged with the invoice id; a generation id (S2745318.0003) lists only
    // that generation; a bare order number lists every generation
    // (2026-11-25, on request). The order is read by its bare number, since
    // an invoice number is not a generation. Each item carries the whole
    // order, so a pick opens it without reading it again.
    function searchOrder(id) {
      var base = id.split(".")[0];
      return getJson(API.order, { e_sorder_id: base }, LOAD_TIMEOUT_MS).then(function (o) {
        var gens = (o.generations || []).map(function (g) { return Object.assign({ order: o }, g); });
        var want = /\.\d+$/.test(id) ? Number(id.split(".")[1]) : 0;
        // No suffix, or only zeros so far (".0", ".00" while typing .0003).
        if (!want) return gens;
        if (isInvoiceSearch(id)) {
          return gens.filter(function (g) { return g.invoice_number != null && Number(g.invoice_number) === want; })
            .map(function (g) { return Object.assign({ badge: invoiceId(g) }, g); });
        }
        return gens.filter(function (g) { return Number(g.generation_id) === want; });
      }).catch(function (err) {
        // The flow answers 404 for an order or generation Eclipse does not have.
        if (err && err.status === 404) return [];
        throw err;
      });
    }

    var acSearch = debounce(function (input, kind, r) {
      var q = input.value.trim();
      // Focus already left (a pick, or a click elsewhere before the delay ran).
      if (document.activeElement !== input) return;
      if (q.length < 2) { acClose(); return; }
      var oid = kind === "customer" && orderSearchId(q);
      if (oid) {
        acRender(input, "order", null, [], "Looking up order " + oid + "…");
        searchOrder(oid).then(function (items) {
          if (document.activeElement !== input || input.value.trim() !== q) return;
          acRender(input, "order", null, items, items.length ? null : "No " + (isInvoiceSearch(oid) ? "invoice " : "order ") + oid + " found");
        }).catch(function (err) {
          if (document.activeElement === input && input.value.trim() === q) acRender(input, "order", null, [], "Order lookup failed: " + err.message);
        });
        return;
      }
      acRender(input, kind, r, [], "Searching…");
      var req = kind === "customer"
        ? getJson(API.inquiry, { e_customer_name: q }).then(function (d) { return d.e_customers || []; })
        : getJson(API.inquiry, { e_customer_id: pricingCustomerId(), e_product_name: q }).then(function (d) { return d.e_products || []; });
      req.then(function (items) {
        if (document.activeElement !== input || input.value.trim() !== q) return;
        if (kind === "product") items = freightFirst(items, q);
        acRender(input, kind, r, items, items.length ? null : "No matches");
      }).catch(function (err) {
        if (document.activeElement === input) acRender(input, kind, r, [], "Search failed: " + err.message);
      });
    }, 250);

    // ── Placing ────────────────────────────────────────────────────────────

    // Every placeBlockedReason() message that points at one header field
    // flashes that field (so Alt+B / Alt+O, or a soft-disabled click on
    // Place Order / Convert to Order, always shows the rep exactly what to
    // fix, not just a tooltip on the button). A reason with no single field
    // to blame (no lines, a product not found, custom lines, no Eclipse
    // user, no changes to save) flashes nothing.
    function flashBlockedField(blocked) {
      // A branch row's ship via or date: flash that row's box.
      var sp = shipProblem();
      var deli = deliCcRow();
      var see = seeInstructionRow();
      var dup = dupGeneration("Bid");
      var at = sp && blocked === sp.msg ? sp : dup && blocked === dup.msg ? dup : deli != null && blocked === deliCcReason() ? { branch: deli, key: "shipVia" } :
        see != null && blocked === seeInstructionReason() ? { branch: see, key: "shippingInstructions" } : null;
      if (at) {
        if (shipRows().length > 1) openShipTab(at.branch);
        var row = root.querySelector('#fop-head [data-ship-row="' + at.branch + '"]');
        (at.keys || [at.key]).forEach(function (key) {
          var box = row && (row.querySelector('[data-head="' + key + '"]') || row.querySelector('[data-date="' + key + '"]'));
          flashField(box && box._flatpickr && box._flatpickr.altInput ? box._flatpickr.altInput : box);
        });
        return;
      }
      var field =
        blocked === "Pick a ship branch." ? "shipBranch" :
        blocked === "Pick a ship via." ? "shipVia" :
        blocked === "Enter a valid email." ? "email" :
        blocked === deliCcReason() ? "shipVia" :
        blocked === "Pick a ship date." ? "shipDate" :
        blocked === "Pick a required date." || blocked === "Required date cannot be before ship date." ? "requiredDate" : null;
      if (!field) return;
      // Dates are flatpickr fields: flash the visible box, not the hidden input.
      var el = root.querySelector('#fop-head [data-head="' + field + '"]') || root.querySelector('#fop-head [data-date="' + field + '"]');
      flashField(el && el._flatpickr && el._flatpickr.altInput ? el._flatpickr.altInput : el);
    }

    function requestPlace(mode) {
      if (state.placing) return;
      var blocked = mode === "po" ? orderUpdateBlockedReason() : placeBlockedReason(mode);
      // A certification mismatch opens a popup instead of flashing a field.
      if (blocked && blocked === certReason()) {
        state.certAsk = true;
        render();
        return;
      }
      if (blocked) {
        flashBlockedField(blocked);
        return;
      }
      // Convert to Order: the status is picked in the dialog (a bid's header
      // holds "Bid" until then).
      if (mode === "convert") state.header.orderStatus = "";
      state.confirm = { mode: mode };
      // Pick Up Now is the default whenever it is offered.
      if (confirmIsOrder()) {
        if (!pickUpReason()) state.header.orderStatus = PICK_UP_NOW[1];
        else if (state.header.orderStatus === PICK_UP_NOW[1]) state.header.orderStatus = "";
      }
      state.placeError = null;
      render();
    }

    // Flash a box yellow twice (restarts if already flashing), and scroll it
    // into view when it is off screen. Used for a blank Ship via (Place
    // Order) and a blank order status (Place Order in the dialog).
    // A header field also flashes its whole row: on phones an empty select
    // is an invisible overlay (only its label shows), so the box itself
    // can't be seen flashing (2026-11-04; the row's pulse is phone-only CSS).
    function flashField(el) {
      if (!el) return;
      var row = el.closest && el.closest(".fop-head .fop-field");
      [el, row].forEach(function (x) {
        if (!x) return;
        x.classList.remove("fop-flash");
        void x.offsetWidth;
        x.classList.add("fop-flash");
      });
      setTimeout(function () { if (row) row.classList.remove("fop-flash"); }, 900);
      el.addEventListener("animationend", function done() {
        el.classList.remove("fop-flash");
        el.removeEventListener("animationend", done);
      });
      var b = el.getBoundingClientRect();
      if (b.top < 0 || b.bottom > (window.innerHeight || document.documentElement.clientHeight)) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }

    // After a bid or order is placed, a bid updated, or an order cancelled
    // (any status): load it from Eclipse
    // and show it like any existing order, with a note saying what happened. The confirm dialog
    // stays up (Placing… / Updating…) until it has loaded. If the reload
    // fails, the done screen is shown instead (the bid was saved either way).
    function reopenAfterSave(id, data) {
      // The saved order takes the place of the new order (or the old
      // generation) in the browser history, so Back skips the stale grid.
      navReplace = true;
      return getJson(API.order, { e_sorder_id: id }, LOAD_TIMEOUT_MS)
        .then(function (o) {
          var placed = data.mode === "bid" || data.mode === "order";
          var what = data.what === "bid" ? "Bid " : "Order ";
          state.notice = {
            // Pick Up Now brings its own text (then updates it while printing).
            text: data.noticeText ? data.noticeText : data.mode === "cancel" ? what + (data.e_sorder_id || id) + " cancelled."
              : placed ? (data.mode === "bid" ? "Bid " : "Order ") + (data.e_sorder_id || id) + " placed." + splitNote(data)
              : data.mode === "po" ? (data.unchanged ? "Nothing to update; the order already matched Eclipse." : "Order updated" + savedAt(o) + ".")
              : data.mode === "convert" ? "Bid converted to an order (" + statusLabel(data.status) + ")" + savedAt(o) + "." + movedNote(data)
              : data.unchanged ? "Nothing to update; the bid already matched Eclipse." : "Bid updated" + savedAt(o) + "." + movedNote(data),
            // create-order: a generation for another branch could not be
            // finished; or a HubSpot write after the save failed.
            warning: [data.warning || "", hubspotWriteWarning(data)].filter(Boolean).join(" "),
            hubspotError: data.hubspot_sync && data.hubspot_sync.ok === false ? String(data.hubspot_sync.error || "") : "",
          };
          state.orderId = String(id).toUpperCase();
          state.order = o;
          state.existing = null;   // so openGen does not save the old edits
          state.genEdits = {};
          state.changeLog = null;
          state.logModal = false;
          state.confirm = null;
          state.cancelAsk = false;
          return openGen(o.generation_id);
        })
        .catch(function () {
          state.notice = null;
          state.confirm = null;
          state.cancelAsk = false;
          state.view = "done";
        });
    }

    // " Oct 20, 2026, 9:14 AM CDT": when Eclipse last changed the reloaded
    // order (order-lookup's last_modified, Eclipse lastUpdateDateTime), for
    // the "Bid updated" note; "" when Eclipse sent none.
    function savedAt(o) {
      return o && o.last_modified ? " " + dateTimeText(o.last_modified) : "";
    }

    // Placed on several branches: the other generations, after "… placed."
    function splitNote(data) {
      var gens = (data.generations || []).slice(1);
      if (!gens.length) return "";
      return " One generation per ship branch: " + gens.map(function (g) { return g.e_sorder_id + " (branch " + g.ship_branch + ")"; }).join(", ") + ".";
    }

    // Update Bid / Convert: generations made or cancelled on the way.
    function movedNote(data) {
      var c = data.changes || {};
      var made = (c.generations || []).map(function (g) { return g.e_sorder_id + " (branch " + g.ship_branch + ")"; });
      var out = made.length ? " New generation" + (made.length > 1 ? "s " : " ") + made.join(", ") + "." : "";
      if ((c.cancelled || []).length) out += " " + c.cancelled.join(", ") + " was cancelled; its lines moved.";
      return out;
    }

    // update-bid's body: the bid's changes, plus order_status to convert.
    function updateBidBody(orderStatus) {
      var ch = bidChanges();
      var body = {
        e_sorder_id: state.existing.e_sorder_id,
        writer: user.e_user_id,
        header: ch.header,
        lines: ch.lines,
        custom_lines: ch.custom_lines,
      };
      if (orderStatus) body.order_status = orderStatus;
      return body;
    }

    // Update Bid, or Convert to Order (orderStatus: the picked status). One
    // update-bid call saves the header and line changes, then converts.
    function updateBid(orderStatus) {
      var ex = state.existing;
      // Started from View Quote: open the quote once the bid is saved.
      var thenQuote = !orderStatus && !!(state.confirm && state.confirm.thenQuote);
      var saved = false;
      state.placing = true;
      state.placeError = null;
      render();
      postJson(API.updateBid, updateBidBody(orderStatus))
        .then(function (data) {
          data.mode = orderStatus ? "convert" : "update";
          data.status = orderStatus;
          state.result = data;
          state.ordersList = null;  // the list shows the old totals
          // Back on the bid itself, reloaded from Eclipse.
          saved = true;
          return reopenAfterSave(data.e_sorder_id || ex.e_sorder_id, data);
        })
        .catch(function (err) {
          state.placeError = placeErrorFrom(err);
        })
        .then(function () {
          state.placing = false;
          render();
          // Only when the bid reloaded (not the done-screen fallback).
          if (thenQuote && saved && state.view === "order" && state.existing && !quoteNeedsUpdate()) openQuote();
        });
    }

    // The HubSpot writes the flows make after the deal sync (2026-10-29):
    // cancel-order's lost reason (lost_reason_saved) and create-order /
    // update-bid's price_change_record (price_records). "" when fine or not sent.
    function hubspotWriteWarning(data) {
      var out = [];
      if (data.lost_reason_saved && data.lost_reason_saved.ok === false) {
        out.push("The lost reason was not saved on the HubSpot deal (" + (data.lost_reason_saved.error || "unknown error") + ").");
      }
      if (data.price_records && data.price_records.ok === false) {
        out.push("The price change record was not saved on the HubSpot line items (" + (data.price_records.error || "unknown error") + ").");
      }
      return out.join(" ");
    }

    function cancelOrder() {
      var ex = state.existing;
      var c = state.cancelLost, er = cancelLostErrors();
      if (er.reason || er.details) {
        // Show what is missing and go to the first field to fix.
        c.tried = true;
        render();
        var bad = root.querySelector(er.reason ? "#fop-cancel-reason" : "#fop-cancel-details");
        if (bad) bad.focus();
        return;
      }
      state.placing = true;
      state.placeError = null;
      render();
      postJson(API.cancelOrder, {
        e_sorder_id: ex.e_sorder_id, writer: user.e_user_id,
        lost_reason: c.reason, closed_lost_reason: c.details.trim(),
      })
        .then(function (data) {
          data.mode = "cancel";
          data.what = ex.editable ? "bid" : "order";
          state.result = data;
          state.ordersList = null;  // the list shows the old status
          // Back on the order, now shown as cancelled (the dialog stays on
          // "Cancelling…" until it has loaded).
          return reopenAfterSave(data.e_sorder_id || ex.e_sorder_id, data);
        })
        .catch(function (err) {
          state.placeError = placeErrorFrom(err);
        })
        .then(function () {
          state.placing = false;
          render();
        });
    }

    // Update Order: why it can't be sent yet, or null. A "SEE INSTRUCTION"
    // ship via still needs shipping instructions.
    function orderUpdateBlockedReason() {
      if (!orderFieldsOnly()) return "Only an order that is not invoiced or cancelled can be changed here.";
      if (!orderFieldChanges().length) return "No changes to save.";
      if (seeInstructionReason()) return seeInstructionReason();
      if (!user.e_user_id) return "Sign in again: no Eclipse user on this session.";
      return null;
    }

    // update-po: the PO, shipping instructions and internal notes of this
    // generation (the flow changes only the ones that differ), then back on
    // the order, reloaded from Eclipse.
    function updateOrderFields() {
      var ex = state.existing, h = state.header;
      var t = function (v) { return String(v == null ? "" : v).trim(); };
      state.placing = true;
      state.placeError = null;
      render();
      postJson(API.updatePo, {
        e_sorder_id: ex.e_sorder_id, writer: user.e_user_id,
        po: t(h.po), shipping_instructions: t(h.shippingInstructions), internal_notes: t(h.internalNotes),
      })
        .then(function (data) {
          data.mode = "po";
          data.what = "order";
          state.result = data;
          state.ordersList = null;  // the list shows the old PO
          return reopenAfterSave(data.e_sorder_id || ex.e_sorder_id, data);
        })
        .catch(function (err) {
          state.placeError = placeErrorFrom(err);
        })
        .then(function () {
          state.placing = false;
          render();
        });
    }

    function askCancel() {
      if (state.placing || !canCancel() || cancelBlockedReason()) return;
      state.cancelAsk = true;
      state.cancelLost = { reason: "", details: "", tried: false };
      state.placeError = null;
      render();
    }

    // Typing in the Cancel dialog: keep the value, and once Yes, cancel was
    // tried, refresh that field's error in place (no re-render, so the caret
    // stays put).
    function onCancelLostField(t) {
      var key = t.getAttribute("data-lost");
      state.cancelLost[key] = t.value;
      if (!state.cancelLost.tried) return;
      var msg = cancelLostErrors()[key];
      t.classList.toggle("fop-input--err", !!msg);
      var span = root.querySelector('[data-cell="cancel-err-' + key + '"]');
      if (span) span.textContent = msg;
    }

    function closeCancel() {
      if (state.placing) return;
      state.cancelAsk = false;
      state.placeError = null;
      render();
    }

    function wait(ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    // Print Now runs place and invoice from this page; since 2026-12-02 the
    // pick-up-now flow prints in the same run as the invoice (printer_id sent
    // with action invoice), so the print no longer waits on the order
    // reopening (S2744894.0002 was invoiced on 2026-11-19 with no print).
    // Leaving before the invoice call is sent still leaves the order
    // unprinted, so the dialog warns whenever Pick Up Now is picked, and the
    // browser asks before the tab is closed or reloaded while `printBusy` is
    // set (2026-12-01, on request): until the flow says the print was sent,
    // or, on the older two-call path, until the print is settled. Shortened
    // on 2026-12-02, on request: with the print in the invoice run, the risk
    // is only the few seconds before the invoice call is sent.
    var STAY_FOR_PRINT = "Keep this page open a few seconds, until it says the ticket was sent to the printer.";
    var printBusy = false;
    function stayForPrintHtml() {
      return isPickUpNow() ? '<div class="fop-alert fop-alert--warning">' + esc(STAY_FOR_PRINT) + "</div>" : "";
    }
    window.addEventListener("beforeunload", function (e) {
      if (printBusy) { e.preventDefault(); e.returnValue = ""; }
    });

    // Print Now (Pick Up Now): place the order (create-order) or convert the
    // bid (update-bid) with status PickUpNow, wait 0.5 s, set it to Invoice
    // (pick-up-now, action invoice), reopen it with "now printing", then
    // print the ticket (printTicket). A failed placement stays in the
    // dialog; once the order exists, a failed step shows on the order.
    function pickUpNow() {
      var mode = state.confirm.mode;
      var printer = branchPrinters().filter(function (p) { return String(p[0]) === confirmPrinterId(); })[0];
      var ex = state.existing;
      var id = "";
      var printing = false;
      printBusy = true;
      state.placing = true;
      state.placeError = null;
      state.pickUpStep = mode === "convert" ? "Converting…" : "Placing…";
      render();
      var saved = mode === "convert"
        ? postJson(API.updateBid, updateBidBody(PICK_UP_NOW[1]))
        : postJson(API.createOrder, createOrderBody(mode));
      saved
        .then(function (data) {
          id = data.e_sorder_id || (ex ? ex.e_sorder_id : "");
          state.result = data;
          state.ordersList = null;
          if (!id) { state.confirm = null; state.view = "done"; return; }
          state.pickUpStep = "Invoicing…";
          render();
          return wait(500)
            .then(function () { return postJson(API.pickUpNow, { e_sorder_id: id, writer: user.e_user_id, action: "invoice", printer_id: Number(printer[0]) }); })
            .then(function (inv) {
              data.hubspot_sync = inv.hubspot_sync;
              // inv.print: the flow printed in this run ({ sent, error });
              // none means an older flow, so the page prints as before.
              var pr = inv.print || null;
              if (pr && pr.sent) {
                printBusy = false;
                data.noticeText = "Order " + id + " invoiced and sent to " + printer[1] + ", waiting for Eclipse to show the print…";
              } else if (pr) {
                printBusy = false;
                data.noticeText = "Order " + id + " invoiced, but the ticket did not print.";
                data.warning = "Printing on " + printer[1] + " failed: " + (pr.error || "no reason given");
              } else {
                data.noticeText = "Order " + id + " updated, now printing on " + printer[1] + "… Stay on this page until it prints.";
              }
              return reopenAfterSave(id, data).then(function () {
                if (pr && !pr.sent) return;
                if (state.view === "order" && state.notice) { printing = true; printTicket(id, printer, state.notice, !!pr); }
              });
            }, function (err) {
              data.noticeText = "Order " + id + " is Pick Up Now, but it could not be invoiced, so nothing was printed.";
              data.warning = err.message;
              return reopenAfterSave(id, data);
            });
        })
        .catch(function (err) {
          state.placeError = placeErrorFrom(err);
        })
        .then(function () {
          // printTicket clears printBusy itself once the print is settled.
          if (!printing) printBusy = false;
          state.placing = false;
          state.pickUpStep = "";
          render();
        });
    }

    // Change log entries saying a ticket printed on this generation, as
    // "at|comment" keys.
    function printedKeys(log, id) {
      var gen = String(Number(String(id).split(".")[1] || 1));
      var out = {};
      ((log && log.entries) || []).forEach(function (e) {
        var c = String(e.comment || "").trim();
        var gens = (e.gens || []).map(String);
        if (PRINTED_RE.test(c) && (gens.indexOf("ALL") >= 0 || gens.indexOf(gen) >= 0)) out[e.at + "|" + c] = c;
      });
      return out;
    }

    // Print the invoiced order's ticket, then read the change log every
    // second (each read starts 1 s after the last one answered) until a new
    // "Printed … Ticket on printer …" entry shows, for up to 60 seconds.
    // The note on the order (`note`) says how it went; leaving the order
    // stops the watch.
    //
    // `sent` (2026-12-02): the pick-up-now flow already printed in the
    // invoice run, so only the watch runs. The print may already be in the
    // log by then, so any "Printed …" entry on this generation counts (a
    // generation that was only just invoiced has none from before).
    function printTicket(id, printer, note, sent) {
      var here = function () { return state.notice === note; };
      var base = {};
      var start = 0;
      // Every outcome below (printed, 60 s without it, print call failed)
      // goes through tell(), which ends the leave warning; so does leaving
      // the order, which ends the watch.
      function tell(text, warning) {
        printBusy = false;
        if (!here()) return;
        note.text = text;
        note.warning = warning || "";
        render();
      }
      function poll() {
        if (!here()) { printBusy = false; return; }
        getJson(API.orderChangelog, { e_sorder_id: id })
          .then(function (log) {
            var now = printedKeys(log, id);
            var fresh = Object.keys(now).filter(function (k) { return !base[k]; })[0];
            if (fresh) {
              state.changeLog = null;   // the Change log dialog refetches
              tell("Order " + id + " invoiced. " + now[fresh]);
              loadChangeLog();          // and the printed ticket tiles show
              return true;
            }
          }, function () { return false; })
          .then(function (done) {
            if (done) return;
            if (!here()) { printBusy = false; return; }
            if (Date.now() - start > 60000) {
              tell("Order " + id + " invoiced and sent to " + printer[1] + ".",
                "Eclipse's change log has not shown the print after 60 seconds. Check the printer and the Change log.");
              return;
            }
            setTimeout(poll, 1000);
          });
      }
      if (sent) {
        start = Date.now();
        poll();
        return;
      }
      getJson(API.orderChangelog, { e_sorder_id: id })
        .then(function (log) { base = printedKeys(log, id); }, function () {})
        .then(function () {
          return postJson(API.pickUpNow, { e_sorder_id: id, writer: user.e_user_id, action: "print", printer_id: Number(printer[0]) });
        })
        .then(function () {
          start = Date.now();
          setTimeout(poll, 1000);
        }, function (err) {
          tell("Order " + id + " invoiced, but the ticket did not print.", "Printing on " + printer[1] + " failed: " + err.message);
        });
    }

    // create-order's body for a new bid or order (mode "bid" or "order").
    function createOrderBody(mode) {
      var h = state.header;
      var c = state.customer;
      return {
        bill_to_id: c.bill_to.e_customer_id,
        ship_to_id: state.shipTo.e_customer_id,
        ship_branch: h.shipBranch,
        // The header's price branch (the writer's home branch unless the rep
        // picked another), never the ship branch, so changing the ship
        // branch never changes pricing.
        price_branch: newPriceBranch(),
        order_status: mode === "bid" ? "Bid" : h.orderStatus,
        ship_via: h.shipVia,
        ship_date: h.shipDate,
        required_date: h.requiredDate,
        // Every other ship branch's ship via and dates (2026-11-04).
        branches: branchShipPayload(),
        po: h.po,
        release: h.release,
        internal_notes: h.internalNotes,
        shipping_instructions: h.shippingInstructions,
        writer: user.e_user_id,
        outside_sales: h.outsideSales || "",
        email: String(h.email || "").trim().toLowerCase(),
        // ship_branch per line: lines on another branch than the header's
        // become their own generation (one per branch) in create-order.
        lines: filledLines().map(function (l) {
          var line = { productId: l.productId, quantity: Number(l.qty), ship_branch: lineBranch(l) };
          if (sendsPrice(l)) line.unitPrice = linePrice(l);
          // The price before the rep changed it (price_change_record).
          if (originalPrice(l) != null) line.original_price = originalPrice(l);
          if (lineComment(l)) line.comments = lineComment(l);
          return line;
        }),
        // Custom lines (bid only), placed in their page order as product 15680.
        custom_lines: customPayload(),
      };
    }

    function place() {
      var mode = state.confirm.mode;
      var h = state.header;
      if (mode === "update") { updateBid(); return; }
      if (mode === "po") { updateOrderFields(); return; }
      // An order needs a status picked in the dialog; blank flashes the box.
      if ((mode === "order" || mode === "convert") && !h.orderStatus) {
        var st = root.querySelector("#fop-confirm-status");
        flashField(st);
        if (st) st.focus();
        return;
      }
      // Convert: the new generation gets the picked status, so check for a
      // duplicate generation once it is known (dupGenerationReason()).
      if (mode === "convert" && dupGenerationReason(h.orderStatus)) {
        state.placeError = dupGenerationReason(h.orderStatus);
        render();
        return;
      }
      // Pick Up Now needs a printer; blank flashes the printer box.
      if (needsPrinter()) {
        var pr = root.querySelector("#fop-confirm-printer");
        flashField(pr);
        if (pr) pr.focus();
        return;
      }
      // Ship When Specified: the ship date can change in the dialog, so check
      // it again (blank, or after the required date) and flash its box.
      if (h.orderStatus === "ShipWhenSpecified" && (mode === "order" || mode === "convert")) {
        var dateWhy = !h.shipDate ? "Pick a ship date." :
          h.requiredDate && h.requiredDate < h.shipDate ? "Required date cannot be before ship date." : "";
        if (dateWhy) {
          state.placeError = dateWhy;
          render();
          var sd = root.querySelector(".fop-modal [data-confirm-date]");
          var sdBox = sd && sd._flatpickr && sd._flatpickr.altInput ? sd._flatpickr.altInput : sd;
          flashField(sdBox);
          if (sdBox) sdBox.focus();
          return;
        }
      }
      if (isPickUpNow()) { pickUpNow(); return; }
      if (mode === "convert") { updateBid(h.orderStatus); return; }
      state.placing = true;
      state.placeError = null;
      render();
      postJson(API.createOrder, createOrderBody(mode))
        .then(function (data) {
          data.mode = mode;
          state.result = data;
          state.ordersList = null;  // the new order belongs in the list
          // The new bid or order opens as the existing order it now is.
          if (data.e_sorder_id) return reopenAfterSave(data.e_sorder_id, data);
          state.confirm = null;
          state.view = "done";
        })
        .catch(function (err) {
          state.placeError = placeErrorFrom(err);
        })
        .then(function () {
          state.placing = false;
          render();
        });
    }

    // ── Events ─────────────────────────────────────────────────────────────

    // Exit on an order (new or existing): back to the orders list it was opened from,
    // with no new requests (the customer and its orders are already loaded;
    // fetchOrders reuses the cache). An order opened straight from
    // ?e_sorder_id has no list yet, so it loads its bill-to's. On the full
    // page it goes to the Customers page instead, with the order's ship-to
    // panel and orders panel open, as if Orders had been clicked on that
    // customer (2026-12-04, on request: "it should go back to the customer
    // like it would if i had clicked orders from that customer. show the
    // shipto"). openInCustomers() keeps the old path when framed.
    function exitToOrders() {
      var lc = state.listCustomer;
      var shipId = !lc && state.view === "order" ? (rawShipId(state.existing) || state.customerId || "") : "";
      newDraft = null;
      if (shipId && openInCustomers(shipId)) return;
      leaveExisting();
      if (!lc) { loadCustomer(state.customerId); return; }
      if (state.customer !== lc.data) quoteCache = {};
      state.customer = lc.data;
      state.customerId = lc.id;
      setUrlParam("e_customer_id", lc.id);
      state.shipTo = pickedShipTo();
      state.view = "orders";
      if (lc.data.bill_to) fetchOrders(String(lc.data.bill_to.e_customer_id));
      render();
    }

    function goToCustomerSearch() {
      newDraft = null;
      leaveExisting();
      state.view = "customer";
      state.customer = null;
      state.shipTo = null;
      setUrlParam("e_customer_id", null);
      render();
    }

    // ── Browser Back / Forward (2026-10-22) ─────────────────────────────────
    // Every screen is one history entry: the customer search, a customer's
    // orders list, the ship-to pick, a new order, and each generation of an
    // existing order. render() pushes an entry when the screen changes
    // (syncHistory); Back and Forward put that screen back (popstate) from
    // what is already loaded where possible. Loading screens, errors and the
    // done fallback get no entry of their own. Leaving an order with unsaved
    // changes asks first, as Exit does; Cancel steps the browser back to the
    // entry on show (history.go, never a new entry: Chrome skips entries a
    // page adds without a click when going Back).
    var popping = false;         // a Back / Forward is being restored: replace, don't push
    var navReplace = false;      // the next screen replaces the current entry (after a save)
    var navUndo = false;         // the next popstate is that step back: ignore it
    var curEntry = null;         // the entry for the screen on show ({ fop, url, i })

    // The screen on show as a history key, or "" for none.
    function navKey() {
      switch (state.view) {
        case "customer": return "customer";
        case "orders": return "orders:" + state.customerId;
        case "shipto": return "shipto:" + state.customerId;
        case "order": return state.existing ? "order:" + state.existing.e_sorder_id : "new:" + state.customerId;
        default: return "";
      }
    }

    function syncHistory() {
      if (state.view === "loading") return;
      var key = navKey();
      if (!key) { popping = navReplace = false; return; }
      var cur = window.history.state;
      var at = cur && cur.fop ? cur.i || 0 : 0;
      var entry = { fop: key, url: window.location.pathname + window.location.search + window.location.hash, i: at };
      if (cur && cur.fop === key) {
        if (cur.url !== entry.url) window.history.replaceState(entry, "", entry.url);
      } else if (popping || navReplace || !cur || !cur.fop) {
        window.history.replaceState(entry, "", entry.url);
      } else {
        entry.i = at + 1;
        window.history.pushState(entry, "", entry.url);
      }
      curEntry = entry;
      popping = navReplace = false;
    }

    function navParts(key) {
      var i = key.indexOf(":");
      return i < 0 ? { kind: key, id: "" } : { kind: key.slice(0, i), id: key.slice(i + 1) };
    }

    // The open order's generation with this e_sorder_id, if any.
    function sameOrderGen(id) {
      if (state.view !== "order" || !state.existing || !state.order) return null;
      return (state.order.generations || []).filter(function (g) { return String(g.e_sorder_id) === id; })[0] || null;
    }

    // May the page leave the screen on show for this one?
    function navLeaveOk(to) {
      var t = navParts(to);
      // Print Now still waiting on the ticket: ask first (2026-12-01).
      if (printBusy && !window.confirm(STAY_FOR_PRINT + "\n\nLeave anyway?")) return false;
      if (sameOrderGen(t.id)) return true;   // another tab of the same order keeps its edits
      if (state.view === "order" && !state.existing && t.kind === "shipto") return true;   // Change ship-to keeps the lines
      if (state.view === "order" || (state.view === "shipto" && state.keepOrder)) return confirmLeave();
      return true;
    }

    function navTo(to) {
      var t = navParts(to);
      state.confirm = null;
      state.cancelAsk = false;
      state.cloneAsk = false;
      state.certAsk = false;
      state.placeError = null;
      state.logModal = false;
      state.quoteModal = null;
      state.customModal = null;
      state.detailsModal = null;
      state.branchMenu = null;
      if (t.kind === "customer") { goToCustomerSearch(); return; }
      if (t.kind === "order") {
        var gen = sameOrderGen(t.id);
        state.notice = null;
        if (gen) openGen(gen.generation_id);
        else { newDraft = null; urlProducts = []; loadExistingOrder(t.id); }
        return;
      }
      // orders / shipto / new: on the customer the orders list was opened for.
      var lc = state.listCustomer;
      if (!lc || lc.id !== t.id) { newDraft = null; leaveExisting(); loadCustomer(t.id); return; }
      if (t.kind === "orders") { exitToOrders(); return; }
      var draft = newDraft && newDraft.customerId === t.id ? newDraft : null;
      leaveExisting();
      if (state.customer !== lc.data) quoteCache = {};
      state.customer = lc.data;
      state.customerId = lc.id;
      setUrlParam("e_customer_id", lc.id);
      if (t.kind === "shipto") {
        state.keepOrder = !!draft;
        state.view = "shipto";
        render();
      } else if (draft) {
        state.shipTo = draft.shipTo;
        state.view = "order";
        render();
      } else {
        newOrderFromList();
      }
    }

    window.addEventListener("popstate", function (e) {
      var to = e.state && e.state.fop;
      if (navUndo) { navUndo = false; return; }
      if (!to) return;   // not an entry this page made
      if (state.placing || !navLeaveOk(to)) {
        var back = curEntry ? curEntry.i - (e.state.i || 0) : 0;
        if (back) { navUndo = true; window.history.go(back); }
        return;
      }
      window.history.replaceState(e.state, "", e.state.url);
      popping = true;
      navTo(to);
    });

    // Desktop: a click on the dimmed backdrop around any dialog closes it,
    // the same as Esc (change log on request, then every dialog 2026-10-19).
    // Press and release must both be on the backdrop, so selecting text and
    // letting go outside the box keeps it open. Nothing closes while placing.
    // Phones keep Close / Esc only.
    var backdropDown = null;
    root.addEventListener("mousedown", function (e) { backdropDown = e.target; });

    // Inventory tiles (pick-branch, branch-menu) with a qty or price box
    // focused: the press keeps focus in the box. Leaving the box saves it
    // (change), which redraws the tiles, so the pressed tile was gone by the
    // click and the click was lost: the rep had to click twice (2026-11-05).
    // The click saves the box first instead (commitFocusedBox()).
    root.addEventListener("mousedown", function (e) {
      var a = document.activeElement;
      if (e.target.closest && e.target.closest('[data-action="pick-branch"], [data-action="branch-menu"]') &&
        a && a !== document.body && root.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) e.preventDefault();
    });
    // Phones and touch screens: the redraw after an inventory tile tap
    // doesn't put focus back in the line's qty box, which brought the
    // keyboard up again (2026-11-05, on request). afterRender() reads it.
    var noRefocus = false;
    var gridFocusBefore = false; // render(): was focus in a line's box?
    var cqtyFocusBefore = false; // render(): was focus in a custom line's qty box?
    function keepKeyboardDown() {
      noRefocus = !!(window.matchMedia && window.matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)").matches);
    }
    function commitFocusedBox() {
      var a = document.activeElement;
      if (a && a !== document.body && root.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) a.blur();
    }
    // Phones: a tap on a compact line (not on a button or box) selects it
    // and unfolds it, without opening the keyboard.
    root.addEventListener("click", function (e) {
      if (state.view !== "order" || linesLocked() || !(window.matchMedia && window.matchMedia("(max-width: 767px)").matches)) return;
      var row = e.target.closest && e.target.closest(".fop-grid .fop-line[data-row]");
      if (!row || e.target.closest("button, input, textarea, select, a")) return;
      var r = Number(row.getAttribute("data-row"));
      if (!state.lines[r]) return;
      if (row.classList.contains("fop-line--sel")) {
        // An open line: a tap on its product name opens the product box,
        // like a tap on the id tile (2026-11-05, on request).
        if (e.target.closest(".fop-cell--desc") && state.lines[r].productId && !state.lines[r].custom) focusCell(r, 0);
        return;
      }
      state.focus = { r: r, c: 1 };
      openLine();
      moveStrips();
    });
    root.addEventListener("click", function (e) {
      var t = e.target;
      if (state.view !== "order" || t !== backdropDown || !t.classList.contains("fop-modal") ||
          (window.matchMedia && window.matchMedia("(max-width: 767px)").matches)) return;
      if (state.quoteModal) closeQuote();
      else if (state.logModal) closeChangeLog();
      else if (state.cancelAsk) closeCancel();
      else if (state.cloneAsk) closeClone();
      else if (state.certAsk) closeCert();
      else if (state.customModal) closeCustomModal();
      else if (state.detailsModal) closeDetails(false);
      else if (state.confirm && !state.placing) { state.confirm = null; state.placeError = null; render(); }
    });

    root.addEventListener("click", function (e) {
      var acItem = e.target.closest("[data-ac]");
      if (acItem && ac) { acPick(Number(acItem.getAttribute("data-ac"))); return; }

      var tab = e.target.closest("[data-gen]");
      if (tab && state.view === "order") {
        if (Number(tab.getAttribute("data-gen")) !== state.existing.generation_id) { state.notice = null; openGen(tab.getAttribute("data-gen")); }
        return;
      }
      var oo = e.target.closest("[data-open-order]");
      if (oo) { openOtherOrder(oo.getAttribute("data-open-order")); return; }

      // Inline layout: clicking a line's description selects that line and
      // puts the cursor in its line comment.
      // A click on a custom line (not on its buttons or qty box) selects it
      // and shows its branch tiles (customStripHtml), every layout.
      var cRow = state.view === "order" && e.target.closest(".fop-line[data-custom]");
      if (cRow && !e.target.closest("button, input, [data-action]")) {
        var cr = Number(cRow.getAttribute("data-custom"));
        if (state.focus.r !== cr || lineClosed) {
          state.focus = { r: cr, c: 0 };
          lineClosed = false;
          markSelectedRow();
          refreshCustomStrips();
        }
        return;
      }

      var descCell = inlineLayout && state.view === "order" && e.target.closest('.fop-line[data-row] [data-cell="desc"]');
      if (descCell) { focusLineComment(Number(descCell.closest(".fop-line").getAttribute("data-row"))); return; }

      var pick = e.target.closest("[data-shipto]");
      if (pick) { startOrder(state.customer.ship_tos[Number(pick.getAttribute("data-shipto"))]); return; }

      // Quote dialog: a click anywhere in the email box (not a chip's ×) types there.
      if (state.quoteModal && e.target.closest('[data-cell="emails"]') && !e.target.closest("[data-action]")) {
        var qe = root.querySelector("#fop-quote-email");
        if (qe && e.target !== qe) qe.focus();
        return;
      }

      var el = e.target.closest("[data-action]");
      if (!el || el.disabled) return;
      if (el.getAttribute("data-action") === "log-gen-only") { state.logGenOnly = el.checked; render(); return; }
      if (el.getAttribute("data-action") === "orders-shipto-only") { state.ordersShipToOnly = !el.checked; render(); return; }
      var r = Number(el.getAttribute("data-r"));
      switch (el.getAttribute("data-action")) {
        case "retry-customer": loadCustomer(state.customerId); break;
        case "retry-order": loadExistingOrder(state.orderId); break;
        case "change-customer": goToCustomerSearch(); break;
        case "exit-order": if (confirmLeave()) exitToOrders(); break;
        case "nav-back":
          // A link (Cmd / Ctrl / Shift / middle click opens its href in a new
          // tab); a plain click goes back in place.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) {
            if (el.getAttribute("href") === "#") e.preventDefault();
            break;
          }
          e.preventDefault();
          navBack();
          break;
        case "add-line": if (!linesLocked()) addLine(); break;
        case "remove-line": if (!linesLocked()) removeLine(r); break;
        case "edit-product": focusCell(r, 0); break;
        case "ship-tab": openShipTab(el.getAttribute("data-branch-tab")); break;
        case "edit-variation": { var vs = root.querySelector("#fop-cf-variationSku"); if (vs) { vs.focus(); vs.select(); } break; }
        case "open-comment": {
          var cs = el.closest('[data-cell="comment"]');
          if (cs) cs.classList.remove("fop-stockstrip--cmt-closed");
          var cta = cs && cs.querySelector("[data-comment]");
          if (cta) { autosize(cta); cta.focus(); }
          break;
        }
        case "update-bid": requestPlace("update"); break;
        case "update-order": requestPlace("po"); break;
        case "convert-bid": requestPlace("convert"); break;
        case "pick-branch": var pb = el.getAttribute("data-branch"); commitFocusedBox(); keepKeyboardDown(); pickBranch(r, pb); noRefocus = false; break;
        case "branch-menu": commitFocusedBox(); keepKeyboardDown(); state.branchMenu = state.branchMenu === r ? null : r; render(); break;
        case "new-from-list": newOrderFromList(); break;
        case "change-log": openChangeLog(); break;
        case "ask-clone": askClone(); break;
        case "close-clone": closeClone(); break;
        case "confirm-clone": confirmClone(); break;
        case "close-cert": closeCert(); break;
        case "close-log": closeChangeLog(); break;
        case "add-log-note": addLogNote(); break;
        case "view-quote": openQuote(); break;
        case "open-confirmation": openConfirmation(); break;
        case "close-quote": closeQuote(); break;
        case "send-quote": sendQuote(); break;
        case "remove-email": removeEmail(Number(el.getAttribute("data-i"))); break;
        case "ask-cancel": askCancel(); break;
        case "keep-order": closeCancel(); break;
        case "confirm-cancel": cancelOrder(); break;
        case "reload-order": loadExistingOrder(state.orderId); break;
        case "qty-dec": setQty(r, (Number(state.lines[r].qty) || 1) - 1); break;
        case "qty-inc": setQty(r, (Number(state.lines[r].qty) || 0) + 1); break;
        case "cqty-dec": setCustomQty(r, (state.lines[r].custom ? state.lines[r].custom.qty : 1) - 1); break;
        case "cqty-inc": setCustomQty(r, (state.lines[r].custom ? state.lines[r].custom.qty : 0) + 1); break;
        case "place-bid": requestPlace("bid"); break;
        case "place-order": requestPlace("order"); break;
        case "cancel-place": state.confirm = null; state.placeError = null; render(); break;
        case "confirm-place": place(); break;
        case "new-order": leaveExisting(); startOrder(state.shipTo); break;
        case "change-shipto": state.keepOrder = true; state.view = "shipto"; render(); break;
        case "toggle-stock": toggleStock(); break;
        case "close-side": state.sidePanel = false; render(); break;
        case "add-custom": openCustomModal(-1); break;
        case "edit-custom": openCustomModal(r); break;
        case "close-custom": closeCustomModal(); break;
        case "save-custom": saveCustomModal(); break;
        case "open-details": openDetails(r); break;
        case "close-details": closeDetails(false); break;
        case "save-details": saveDetails(); break;
      }
    });

    // Custom line dialog: keep the draft in step with the fields (no
    // re-render while typing, so focus stays put).
    function onCustomField(t, isChange) {
      var key = t.getAttribute("data-cf");
      // The product search reacts to typing only: its change event fires when
      // focus leaves after a pick and must not clear the pick or search again.
      if (key === "variationSku" && isChange) return;
      var d = state.customModal.draft;
      if (key === "variation") {
        d.variation = t.checked;
        var box = root.querySelector('[data-cell="custom-var"]');
        if (box) box.hidden = !t.checked;
        if (t.checked && !d.variationDesc) { var sku = root.querySelector("#fop-cf-variationSku"); if (sku) sku.focus(); }
        refreshCustomOrig();
        return;
      }
      d[key] = t.value;
      if (key === "variationSku") {
        // Typing over a picked product clears it until a new one is picked.
        if (d.variationDesc && t.value.trim() !== d.pickedSku) {
          d.variationDesc = "";
          refreshCustomOrig();
        }
        acSearch(t, "variation", null);
        return;
      }
      if (key === "customizations") autosize(t);
      if (key === "qty" || key === "price" || key === "cogs" || key === "name") {
        refreshCustomMargin(d);
      }
      // The original price follows the qty (quantity breaks).
      if (key === "qty") {
        var op = root.querySelector('[data-cell="orig-price"]');
        if (op) op.textContent = customOrigHtml(d, "price");
      }
    }

    root.addEventListener("input", function (e) {
      var t = e.target;
      if (state.quoteModal && t.id === "fop-quote-email") { onEmailInput(t, e); return; }
      if (state.customModal && t.hasAttribute("data-cf")) { onCustomField(t); return; }
      if (state.cancelAsk && t.hasAttribute("data-lost")) { onCancelLostField(t); return; }
      // An existing order's PO: live, so Update Bid / Update Order turn on as
      // the rep types.
      if (state.existing && t.getAttribute("data-head") === "po") { state.header.po = t.value; refreshTotals(); return; }
      if (state.logModal && t.hasAttribute("data-log-note")) {
        state.logNote.text = t.value;
        autosize(t);
        var ab = root.querySelector("[data-action=add-log-note]");
        var blocked = !t.value.trim();
        if (ab) { if (blocked) { ab.setAttribute("aria-disabled", "true"); ab.title = "Type a comment first."; } else { ab.removeAttribute("aria-disabled"); ab.removeAttribute("title"); } }
        return;
      }
      // Line comments: the inline strip writes straight to the line, the
      // details dialog to its draft.
      if (t.hasAttribute("data-comment")) {
        var cl = state.lines[Number(t.getAttribute("data-comment"))];
        if (cl) cl.comment = t.value;
        autosize(t);
        // On a bid a comment is a change Update Bid saves.
        if (state.existing) refreshTotals();
        return;
      }
      if (state.detailsModal && t.hasAttribute("data-details-comment")) { state.detailsModal.comment = t.value; autosize(t); return; }
      // Line details qty: live, like the grid's qty cell.
      if (state.detailsModal && t.getAttribute("data-dm") === "qty") {
        if (t.value.trim() !== "") {
          setQty(state.detailsModal.r, t.value);
        }
        return;
      }
      if (t.id === "fop-customer-search") { acSearch(t, "customer", null); return; }
      if (t.classList.contains("fop-notes")) {
        autosizeNotes(t);
        shipTargetOf(t)[t.getAttribute("data-head")] = t.value;
        // A bid's notes count as a change for Update Bid; shipping
        // instructions also feed the "SEE INSTRUCTION" ship via check on
        // every mode, including a new order, so this always refreshes.
        refreshTotals();
        return;
      }
      if (t.classList.contains("fop-grid-in")) {
        var r = Number(t.getAttribute("data-r"));
        var c = Number(t.getAttribute("data-c"));
        if (c === 0) {
          // Typing over a picked product clears it until a new one is picked.
          var line = state.lines[r];
          if (line.productId && t.value.trim() !== line.productId) {
            line.productId = "";
            line.description = "";
            line.certCodes = null;
            line.priceOverride = false;
            line.keepPrice = false;
            line.orig = null;
            line.orderCost = null;
            line.eclipseComments = null;
            refreshRow(r);
          }
          acSearch(t, "product", r);
        } else if (c === 1) {
          if (t.value.trim() !== "") setQty(r, t.value);
        }
      }
    });

    root.addEventListener("change", function (e) {
      var t = e.target;
      if (state.customModal && t.hasAttribute("data-cf")) { onCustomField(t, true); return; }
      if (t.hasAttribute("data-cqty")) { setCustomQty(Number(t.getAttribute("data-cqty")), t.value); return; }
      if (state.cancelAsk && t.hasAttribute("data-lost")) { onCancelLostField(t); return; }
      if (state.detailsModal && t.hasAttribute("data-dm")) {
        var dr = state.detailsModal.r;
        if (t.getAttribute("data-dm") === "qty") { setQty(dr, t.value); t.value = state.lines[dr].qty; }
        else { setPrice(dr, t.value); t.value = priceText(state.lines[dr]); }
        return;
      }
      var key = t.getAttribute("data-head");
      // The ship branch (one row): the header's lines move (moveShipRow).
      if (key === "shipBranch" && t.closest("[data-ship-row]")) {
        moveShipRow(t.value);
        return;
      }
      if (key) {
        shipTargetOf(t)[key] = t.value;
        if (key === "email") {
          // Lowercase on leaving the box.
          state.header.email = t.value = t.value.trim().toLowerCase();
          var en = root.querySelector('[data-cell="email-note"]');
          if (en) en.textContent = emailNote();
        }
        if (key === "shipVia") { refreshAllRows(); refreshRequiredMarks(); }
        if (key === "orderStatus") {
          // Place Order and Convert to Order redraw: Pick Up Now shows the
          // printer box and turns the button into Print Now.
          if (confirmIsOrder()) render();
          else refreshConfirmText();
        }
        refreshTotals();
        return;
      }
      if (t.id === "fop-confirm-printer") {
        state.confirm.printerId = t.value;
        refreshConfirmText();
        return;
      }
      if (t.classList.contains("fop-grid-in")) {
        var r = Number(t.getAttribute("data-r"));
        var c = Number(t.getAttribute("data-c"));
        if (c === 1) { setQty(r, t.value); showQty(r); }
        if (c === 2) { setPrice(r, t.value); t.value = priceText(state.lines[r]); }
      }
    });

    // Phones: an inline comment box left empty folds back behind its button.
    root.addEventListener("focusout", function (e) {
      var t = e.target;
      if (!t.hasAttribute || !t.hasAttribute("data-comment")) return;
      var line = state.lines[Number(t.getAttribute("data-comment"))];
      var cs = t.closest('[data-cell="comment"]');
      if (line && cs && commentClosed(line)) cs.classList.add("fop-stockstrip--cmt-closed");
    });

    // Phones: an empty notes box switches between label-only (blurred) and
    // a normal box (focused), so its height is measured again each time.
    function resizeHeadNotes(e) {
      var t = e.target;
      if (t.classList && t.classList.contains("fop-notes") && t.closest(".fop-head")) autosizeNotes(t);
    }
    // Quote dialog: pinch / pan / double tap on the quote (touch screens).
    // Non-passive, so preventDefault stops the page scrolling or zooming.
    ["touchstart", "touchmove", "touchend", "touchcancel"].forEach(function (type) {
      root.addEventListener(type, function (e) {
        if (!e.target.classList || !e.target.classList.contains("fop-quote__touch")) return;
        if (type === "touchstart") quoteTouchStart(e);
        else if (type === "touchmove") quoteTouchMove(e);
        else quoteTouchEnd(e);
      }, { passive: false });
    });

    // Quote dialog: leaving the email box turns a valid address left in it
    // into a chip (an invalid one stays, with its message).
    root.addEventListener("focusout", function (e) {
      if (state.quoteModal && e.target.id === "fop-quote-email" && e.target.value.trim() && addEmail(e.target.value)) e.target.value = "";
    });
    root.addEventListener("focusin", resizeHeadNotes);
    root.addEventListener("focusout", function (e) { setTimeout(function () { resizeHeadNotes(e); }, 0); });

    // Leaving a product box that still holds its picked product turns it
    // back into the id tile.
    root.addEventListener("focusout", function (e) {
      var t = e.target;
      if (!t.classList || !t.classList.contains("fop-grid-in") || t.getAttribute("data-c") !== "0") return;
      var r = Number(t.getAttribute("data-r"));
      var line = state.lines[r];
      if (line && line.productId && t.value.trim() === line.productId) tileProduct(r, true);
    });

    // Leaving a qty box shows the unit again ("50" → "50 ft").
    root.addEventListener("focusout", function (e) {
      var t = e.target;
      if (!t.classList || !t.classList.contains("fop-grid-in") || t.getAttribute("data-c") !== "1") return;
      var r = Number(t.getAttribute("data-r"));
      setTimeout(function () { showQty(r); }, 0);
    });

    // Custom line dialog: focus reaching the existing product's search box
    // shows the box; leaving it with the picked product still there tiles it.
    root.addEventListener("focusin", function (e) { if (e.target.id === "fop-cf-variationSku") tileVariation(false); });
    root.addEventListener("focusout", function (e) {
      var m = state.customModal;
      if (e.target.id === "fop-cf-variationSku" && m && e.target.value.trim() === m.draft.pickedSku) tileVariation(true);
    });

    root.addEventListener("focusin", function (e) {
      var t = e.target;
      if (t.classList && t.classList.contains("fop-grid-in")) {
        state.focus = { r: Number(t.getAttribute("data-r")), c: Number(t.getAttribute("data-c")) };
        openLine();
        markSelectedRow();
        refreshCustomStrips();
        if (state.focus.c === 0) tileProduct(state.focus.r, false);
        if (state.focus.c === 1) showQty(state.focus.r);
        if (sideLayout && state.focus.r !== sideRow) refreshSide();
        moveStrips();
      }
      // A custom line's qty box selects that line (its branch tiles show).
      if (t.hasAttribute && t.hasAttribute("data-cqty")) {
        state.focus = { r: Number(t.getAttribute("data-cqty")), c: 1 };
        lineClosed = false;
        markSelectedRow();
        refreshCustomStrips();
      }
      if (ac && t !== ac.input) acClose();
    });

    // Caret at the edge of a text input → arrows leave the cell.
    function atEdge(el, dir) {
      if (typeof el.selectionStart !== "number") return true;
      if (el.selectionStart !== el.selectionEnd) return el.selectionStart === 0 && el.selectionEnd === el.value.length;
      return dir < 0 ? el.selectionStart === 0 : el.selectionEnd === el.value.length;
    }

    function commitCell(el) {
      // Fire the change handler before moving, so qty/price are applied.
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function onGridKey(e, el) {
      var r = Number(el.getAttribute("data-r"));
      var c = Number(el.getAttribute("data-c"));
      var acOpen = ac && ac.input === el && ac.items.length;

      if (acOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        acMove(e.key === "ArrowDown" ? 1 : -1);
        return true;
      }
      if (e.key === "Escape" && ac && ac.input === el) { e.preventDefault(); acClose(); return true; }
      if (e.key === "Escape" && sideLayout && state.sidePanel) {
        e.preventDefault(); state.sidePanel = false; render(); return true;
      }

      switch (e.key) {
        case "ArrowDown":
        case "ArrowUp":
          e.preventDefault();
          commitCell(el);
          focusCell(r + (e.key === "ArrowDown" ? 1 : -1), c);
          return true;
        case "ArrowLeft":
        case "ArrowRight":
          var dir = e.key === "ArrowRight" ? 1 : -1;
          if (!atEdge(el, dir)) return false;
          e.preventDefault();
          commitCell(el);
          focusCell(r, c + dir);
          return true;
        case "Enter":
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) { addLine(r); return true; }
          if (c === 0) {
            if (acOpen) { acPick(ac.active); return true; }
            if (state.lines[r].productId) focusCell(r, 1);
            return true;
          }
          commitCell(el);
          // Only custom lines (or nothing) below: add a line at the end.
          if (nextGridRow(r + 1, 1) < 0) addLine(state.lines.length - 1);
          else focusCell(r + 1, 0);
          return true;
        case "Insert":
          e.preventDefault();
          addLine(r);
          return true;
        case "Delete":
          if (e.ctrlKey || e.metaKey) { e.preventDefault(); removeLine(r); return true; }
          return false;
      }
      return false;
    }

    function onKey(e) {
      var t = e.target;

      // Quote dialog: Esc closes, Ctrl+Enter sends, Tab stays in the dialog.
      // In the email box Enter or a comma ends an address and Backspace on
      // an empty box removes the last one.
      if (state.view === "order" && state.quoteModal) {
        if (e.key === "Escape") { e.preventDefault(); closeQuote(); }
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendQuote(); }
        else if (t.id === "fop-quote-email" && (e.key === "Enter" || e.key === ",")) {
          e.preventDefault();
          if (addEmail(t.value)) t.value = "";
        } else if (t.id === "fop-quote-email" && e.key === "Backspace" && !t.value && state.quoteModal.emails.length) {
          e.preventDefault();
          state.quoteModal.emails.pop();
          refreshEmails(null);
        } else if (e.key === "Tab") {
          var qf = Array.prototype.slice.call(root.querySelectorAll(".fop-modal a, .fop-modal input, .fop-modal button:not([disabled])"));
          if (qf.length) {
            e.preventDefault();
            var qi = qf.indexOf(document.activeElement);
            qf[(qi + (e.shiftKey ? -1 : 1) + qf.length) % qf.length].focus();
          }
        }
        return;
      }

      // Change log dialog: Esc closes, Ctrl+Enter in the comment box adds it,
      // Tab stays in the dialog.
      if (state.view === "order" && state.logModal) {
        var lf = Array.prototype.slice.call(root.querySelectorAll(".fop-modal input, .fop-modal textarea:not(:disabled), .fop-modal button"));
        if (e.key === "Escape") { e.preventDefault(); closeChangeLog(); }
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && t.hasAttribute("data-log-note")) { e.preventDefault(); addLogNote(); }
        else if (e.key === "Tab" && lf.length) {
          e.preventDefault();
          var li = lf.indexOf(document.activeElement);
          lf[(li + (e.shiftKey ? -1 : 1) + lf.length) % lf.length].focus();
        }
        return;
      }

      // Cancel dialog: Esc keeps the order; Enter and Space act on the
      // focused button (focus starts on the lost reason); Tab stays in the
      // dialog.
      if (state.view === "order" && state.cancelAsk) {
        if (e.key === "Escape") { e.preventDefault(); closeCancel(); }
        else if (e.key === "Tab") {
          var cbtns = root.querySelectorAll(".fop-modal select:not([disabled]), .fop-modal textarea:not([disabled]), .fop-modal button:not([disabled])");
          if (cbtns.length) {
            var ci = Array.prototype.indexOf.call(cbtns, document.activeElement);
            e.preventDefault();
            cbtns[(ci + (e.shiftKey ? -1 : 1) + cbtns.length) % cbtns.length].focus();
          }
        }
        return;
      }

      // Certification popup: Esc or Enter closes it; Tab stays on OK.
      if (state.view === "order" && state.certAsk) {
        if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); closeCert(); }
        else if (e.key === "Tab") e.preventDefault();
        return;
      }

      // Clone order dialog: Esc closes; Enter and Space act on the focused
      // button (focus starts on Clone order); Tab stays in the dialog.
      if (state.view === "order" && state.cloneAsk) {
        if (e.key === "Escape") { e.preventDefault(); closeClone(); }
        else if (e.key === "Tab") {
          var kbtns = root.querySelectorAll(".fop-modal button:not([disabled])");
          if (kbtns.length) {
            var ki = Array.prototype.indexOf.call(kbtns, document.activeElement);
            e.preventDefault();
            kbtns[(ki + (e.shiftKey ? -1 : 1) + kbtns.length) % kbtns.length].focus();
          }
        }
        return;
      }

      // Custom line dialog: Esc closes, Enter saves (Ctrl+Enter inside the
      // customizations box, where Enter is a new line), Tab stays in the dialog.
      if (state.view === "order" && state.customModal) {
        var inBox = t.tagName === "TEXTAREA";
        var onBtn = t.tagName === "BUTTON" || t.type === "checkbox";
        // Existing product search list: ↑↓ move, Enter picks, Esc closes the list.
        var cfAc = ac && ac.input === t;
        if (cfAc && ac.items.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); acMove(e.key === "ArrowDown" ? 1 : -1); }
        else if (cfAc && e.key === "Escape") { e.preventDefault(); acClose(); }
        else if (cfAc && ac.items.length && e.key === "Enter" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); acPick(ac.active); }
        else if (e.key === "Escape") { e.preventDefault(); closeCustomModal(); }
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey || (!inBox && !onBtn))) { e.preventDefault(); saveCustomModal(); }
        else if (e.key === "Tab") {
          var cf = Array.prototype.slice.call(root.querySelectorAll(".fop-modal input, .fop-modal select, .fop-modal textarea, .fop-modal button"))
            .filter(function (x) { return !x.closest("[hidden]"); });
          if (cf.length) {
            e.preventDefault();
            var ci2 = cf.indexOf(document.activeElement);
            cf[(ci2 + (e.shiftKey ? -1 : 1) + cf.length) % cf.length].focus();
          }
        }
        return;
      }

      // Line details dialog: Esc cancels, Ctrl+Enter saves (Enter is a new
      // line in the comment, and saves from qty / price), Tab stays in the dialog.
      if (state.view === "order" && state.detailsModal) {
        if (e.key === "Escape") { e.preventDefault(); closeDetails(false); }
        // Ctrl+Enter anywhere, or Enter in the qty / price box, saves.
        else if (e.key === "Enter" && (e.ctrlKey || e.metaKey || (t.hasAttribute("data-dm") && !linesLocked()))) { e.preventDefault(); saveDetails(); }
        else if (e.key === "Tab") {
          var df = Array.prototype.slice.call(root.querySelectorAll(".fop-modal input, .fop-modal textarea, .fop-modal button"));
          if (df.length) {
            e.preventDefault();
            var di = df.indexOf(document.activeElement);
            df[(di + (e.shiftKey ? -1 : 1) + df.length) % df.length].focus();
          }
        }
        return;
      }

      // Confirm dialog owns the keyboard.
      if (state.view === "order" && state.confirm) {
        if (e.key === "Escape" && !state.placing) { e.preventDefault(); state.confirm = null; state.placeError = null; render(); }
        // Enter in the dialog's Ship date box sets the typed date, not place.
        else if (e.key === "Enter" && !state.placing && !(t.getAttribute && t.getAttribute("data-action") === "cancel-place") &&
          !(t.classList && t.classList.contains("fop-date-alt"))) {
          e.preventDefault(); place();
        } else if (t.id === "fop-confirm-status" && (e.key === "ArrowDown" || e.key === "ArrowUp" || /^[1-9]$/.test(e.key))) {
          // Pick the status without opening the native list. Option 0 is the
          // blank "Select…", so status k is option k and ↑ stops at the first
          // enabled status. A disabled Pick Up Now is skipped.
          var n = confirmStatuses().length;
          var step = e.key === "ArrowDown" ? 1 : -1;
          var next = /^[1-9]$/.test(e.key) ? Number(e.key) : t.selectedIndex + step;
          if (!/^[1-9]$/.test(e.key) && t.options[next] && t.options[next].disabled) next += step;
          if (/^[1-9]$/.test(e.key)) e.preventDefault();
          if (next >= 1 && next <= n && !t.options[next].disabled) {
            e.preventDefault();
            t.selectedIndex = next;
            t.dispatchEvent(new Event("change", { bubbles: true }));
          }
        } else if (t.id === "fop-confirm-printer" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          // Same for the printer: option 0 is the blank "Select…".
          var pnext = t.selectedIndex + (e.key === "ArrowDown" ? 1 : -1);
          e.preventDefault();
          if (pnext >= 1 && pnext < t.options.length) {
            t.selectedIndex = pnext;
            t.dispatchEvent(new Event("change", { bubbles: true }));
          }
        } else if (e.key === "Tab") {
          var btns = root.querySelectorAll(".fop-modal select, .fop-modal button:not([disabled])");
          if (btns.length) {
            var idx = Array.prototype.indexOf.call(btns, document.activeElement);
            e.preventDefault();
            btns[(idx + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus();
          }
        }
        return;
      }

      // A custom line's qty box: Enter saves it; ↑↓ step it.
      if (t.hasAttribute && t.hasAttribute("data-cqty") && /^(Enter|ArrowUp|ArrowDown)$/.test(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
        var cr = Number(t.getAttribute("data-cqty"));
        if (e.key === "Enter") { e.preventDefault(); setCustomQty(cr, t.value); }
        else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          var cq = state.lines[cr] && state.lines[cr].custom;
          if (cq) { setCustomQty(cr, cq.qty + (e.key === "ArrowUp" ? 1 : -1)); var nb = root.querySelector('[data-cqty="' + cr + '"]'); if (nb) { nb.focus(); nb.select(); } }
        }
        return;
      }

      if (t.id === "fop-customer-search") {
        if (ac && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); acMove(e.key === "ArrowDown" ? 1 : -1); }
        else if (e.key === "Enter") {
          e.preventDefault();
          if (ac && ac.items.length) acPick(ac.active);
          else if (/^\.?\d+$/.test(t.value.trim())) pickCustomer(t.value.trim().replace(/^\./, ""));
          else if (orderSearchId(t.value.trim())) {
            var oid = orderSearchId(t.value.trim());
            acClose();
            state.listCustomer = null;   // back goes to its ship-to (exitToOrders())
            // An invoice id is not a generation: find its generation first.
            if (!isInvoiceSearch(oid)) loadExistingOrder(oid);
            else searchOrder(oid).then(function (items) {
              if (items.length) loadExistingOrder(items[0].e_sorder_id, items[0].order);
              else if (document.activeElement === t) acRender(t, "order", null, [], "No invoice " + oid + " found");
            }).catch(function (err) {
              if (document.activeElement === t) acRender(t, "order", null, [], "Order lookup failed: " + err.message);
            });
          }
        } else if (e.key === "Escape") acClose();
        return;
      }

      // Orders list: ↑↓ move between "New order" and the orders, Enter opens
      // (native button click), Alt+O (Control+O on a Mac) starts a new order,
      // Alt+S (Control+S) a new ship-to, Esc changes customer.
      if (state.view === "orders") {
        if (t.type === "checkbox" && e.key !== "Escape") return;
        var items = Array.prototype.slice.call(root.querySelectorAll("[data-action=new-from-list], [data-open-order]"));
        var oi = items.indexOf(document.activeElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (items.length) items[oi < 0 ? 0 : (oi + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
        } else if (isShortcutMod(e) && e.code === "KeyO") {
          e.preventDefault();
          newOrderFromList();
        } else if (isShortcutMod(e) && e.code === "KeyS") {
          e.preventDefault();
          goNewShipTo();
        } else if (e.key === "Escape" || (isShortcutMod(e) && e.code === "KeyQ")) {
          e.preventDefault();
          navBack();
        }
        return;
      }

      if (state.view === "shipto") {
        var picks = root.querySelectorAll("[data-shipto]");
        var cur = Array.prototype.indexOf.call(picks, document.activeElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          var next = cur < 0 ? 0 : (cur + (e.key === "ArrowDown" ? 1 : -1) + picks.length) % picks.length;
          if (picks[next]) picks[next].focus();
        } else if (/^[1-9]$/.test(e.key) && picks[Number(e.key) - 1]) {
          e.preventDefault();
          startOrder(state.customer.ship_tos[Number(e.key) - 1]);
        } else if (isShortcutMod(e) && e.code === "KeyS") {
          // New ship-to (the link is not shown while an order is open behind).
          e.preventDefault();
          goNewShipTo();
        } else if (e.key === "Escape" || (isShortcutMod(e) && e.code === "KeyQ")) {
          e.preventDefault();
          leaveShipTo();
        }
        return;
      }

      if (state.view === "done") {
        if (isShortcutMod(e) && e.code === "KeyO") { e.preventDefault(); leaveExisting(); startOrder(state.shipTo); }
        else if (isShortcutMod(e) && e.code === "KeyQ") { e.preventDefault(); navBack(); }
        return;
      }

      if (state.view !== "order") return;

      // Page-level shortcuts: Alt (Control on a Mac) + a letter, matched on
      // e.code.
      // Existing order: Alt+B is Update Bid and Alt+O Convert to Order (bids
      // only; requestPlace refuses anything else).
      if (isShortcutMod(e)) {
        var focusEl = function (sel) { var el = root.querySelector(sel); if (el) el.focus(); };
        switch (e.code) {
          case "KeyQ": e.preventDefault(); if (confirmLeave()) exitToOrders(); return;
          case "KeyB": e.preventDefault(); requestPlace(state.existing ? "update" : "bid"); return;
          case "KeyO": e.preventDefault(); requestPlace(state.existing ? "convert" : "order"); return;
          case "KeyH": e.preventDefault(); focusEl('#fop-head [data-head="shipVia"]'); return;
          case "KeyL": e.preventDefault(); focusCell(state.focus.r, state.focus.c); return;
          case "KeyS": e.preventDefault(); toggleStock(); return;
          // Details layout: the focused line's Line details dialog.
          case "KeyD": if (detailsLayout) { e.preventDefault(); openDetails(state.focus.r); } return;
          case "KeyI": e.preventDefault(); focusEl(root.querySelector('#fop-head-ship .is-active [data-head="shippingInstructions"]') ? '#fop-head-ship .is-active [data-head="shippingInstructions"]' : '[data-head="shippingInstructions"]'); return;
          case "KeyN": e.preventDefault(); focusEl('[data-head="internalNotes"]'); return;
        }
      }

      // Enter on a header select (ship via, ship branch) opens its list
      // (the CRM-style list from dropdown.js; the native one where that
      // file is missing).
      if (e.key === "Enter" && t.tagName === "SELECT" && t.hasAttribute("data-head") && !t.disabled) {
        e.preventDefault();
        if (window.FbDropdown) window.FbDropdown.open(t);
        else try { if (t.showPicker) t.showPicker(); } catch (err) { /* not allowed here */ }
        return;
      }

      // Backspace on Ship via clears it (a native select has no other way
      // to blank a picked value).
      if (e.key === "Backspace" && t.tagName === "SELECT" && t.getAttribute("data-head") === "shipVia" && !t.disabled && shipTargetOf(t).shipVia) {
        e.preventDefault();
        shipTargetOf(t).shipVia = t.value = "";
        refreshAllRows();
        refreshRequiredMarks();
        refreshTotals();
        return;
      }

      if (linesLocked() && (e.key === "Insert" || e.key === "Enter" || (e.key === "Delete" && (e.ctrlKey || e.metaKey)))) {
        // Read-only order: no adding, removing or Enter-adds-a-line.
        if (e.key !== "Enter" || (t.classList && t.classList.contains("fop-grid-in"))) e.preventDefault();
        return;
      }
      if (t.classList && t.classList.contains("fop-grid-in")) {
        onGridKey(e, t);
      } else if (e.key === "Insert") {
        e.preventDefault();
        addLine();
      }
    }

    root.addEventListener("keydown", onKey);
    // A click on a dialog's text (not a button) leaves focus on <body>,
    // outside #app, so its keys never reached the handler (Esc did not
    // close the change log). While a dialog is open, Esc and Tab from outside
    // #app go through the same handler; Enter does not, so stray focus can
    // never confirm a placement.
    // Alt (Control on a Mac) + letter shortcuts also go through from outside
    // #app (focus on <body> or the page header), or Control+Q on a Mac did
    // nothing after a click on blank space.
    document.addEventListener("keydown", function (e) {
      if (root.contains(e.target)) return;
      if (isShortcutMod(e)) { onKey(e); return; }
      if (e.key !== "Escape" && e.key !== "Tab") return;
      if (state.view === "order" && (state.quoteModal || state.logModal || state.cancelAsk || state.cloneAsk || state.confirm || state.customModal || state.detailsModal)) onKey(e);
    });

    // Close an open list when clicking elsewhere.
    document.addEventListener("mousedown", function (e) {
      if (ac && !ac.list.contains(e.target) && e.target !== ac.input) acClose();
    });

    // ── Boot ───────────────────────────────────────────────────────────────
    // ?e_sorder_id wins over ?e_customer_id (the order names its customers),
    // and URL products never seed a later "New order" from it.
    if (state.orderId) { urlProducts = []; urlAutoNew = false; loadExistingOrder(state.orderId); }
    else if (state.customerId) loadCustomer(state.customerId);
    else render();
  }

  // ── Sidebar (2026-11-26, on request) ─────────────────────────────────────
  // Built by the shared rail.js (FbRail.build(), see its header comment):
  // the left rail in the ProfitPad CRM's format, its Settings panel and the
  // phone bottom bar, the same on every order placement page and the
  // Outlook integration page. initHeader() below calls it; the
  // feedback note is the order page's only (feedbackNote()); paintHeader() in initApp fills the rail's HS Deal / HS
  // Customer slot (sideItemHtml()) and the Feedback link. A page one folder
  // down (new-customer/, customers/, users/) sets data-base="../" on #app
  // so the links still resolve. initApp() turns the mark, Search and Order
  // placement into the customer search in place (asking first when an
  // order has unsaved changes); elsewhere they are plain links. It replaces
  // auth.js's sign-in chip on these pages (hidden in styles.css). Product
  // lookup and sales outreach keep their own copy of the old top bar
  // (.fop-header, still styled in styles.css).

  // Lucide icons (lucide.dev, ISC licence), the paths of lucide-react 1.74
  // as the CRM uses them, drawn at 20px with a 1.75 stroke like its sidebar.
  var LUCIDE = {
    search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
    settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>',
    panelLeftOpen: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
    panelLeftClose: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
    clipboardList: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    handshake: '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>',
    building2: '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><path d="M16 3.128a4 4 0 0 1 0 7.744"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    arrowUpDown: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
    shoppingCart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
    userCog: '<path d="M10 15H6a4 4 0 0 0-4 4v2"/><path d="m14.305 16.53.923-.382"/><path d="m15.228 13.852-.923-.383"/><path d="m16.852 12.228-.383-.923"/><path d="m16.852 17.772-.383.924"/><path d="m19.148 12.228.383-.923"/><path d="m19.53 18.696-.382-.924"/><path d="m20.772 13.852.924-.383"/><path d="m20.772 16.148.924.383"/><circle cx="18" cy="15" r="3"/><circle cx="9" cy="7" r="4"/>',
    chartColumn: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    trendingUp: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
    route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
    // Customer panel editing (2026-11-27): edit pencil, make-primary star,
    // remove-phone trash, as in ProfitPad CRM's multi-value editor.
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
    trash2: '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    // Sales Blitz saved routes (2026-12-08): archive to the Old tab, and back.
    archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
    archiveRestore: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/>',
    // Customer panel Emails tab (2026-11-30): received / sent.
    arrowDownLeft: '<path d="M17 7 7 17"/><path d="M17 17H7V7"/>',
    arrowUpRight: '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    // Email thread "to ..." caret (2026-12-07).
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    // Email attachments in the reader (2026-11-30).
    paperclip: '<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    // Users panel "Open user in HubSpot" (2026-12-02).
    externalLink: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    // Customer panel copy and Google Maps buttons (2026-12-02).
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    mapPin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    // Sales Blitz "who is left out" note (2026-12-03).
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    // Sales Blitz map zoom out (2026-12-03).
    minus: '<path d="M5 12h14"/>',
    // Sales Blitz map buttons (2026-12-03): fill the window, my location.
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    // Sales Blitz departure time / traffic button, and the list's drag
    // handle (2026-12-07).
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    gripVertical: '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>',
    locateFixed: '<line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/>',
    // Sales Blitz saved routes (2026-12-08): Save, Routes, Assign.
    save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
  };

  // Admins (Eclipse user ids) who see the Users page (2026-11-26, on
  // request: "for now just becchr"). The list and the check are in rail.js
  // (FbRail.ADMIN_USERS, FbRail.isAdmin): matched against the page's user,
  // so an admin acting as another rep (?e_user_id=) is not an admin there
  // (2026-11-26, on request). The flows check the same list on the session
  // token (ADMINS in n8n-flows/admin-users-list.json and
  // admin-user-update.json).
  var isAdmin = window.FbRail.isAdmin;

  // The order-placement folder relative to this page: #app's data-base
  // ("../" one folder down, "../order-placement/" on the root-level
  // executive/ and harvest/ pages, moved there 2026-12-02 on request).
  // window.FOP_BASE: pages outside order placement with no #app (Outlook
  // Sync mounts the contact sidebar, FbContactSidebar below).
  function opBase() {
    var app = document.getElementById("app");
    return (app && app.getAttribute("data-base")) || window.FOP_BASE || "";
  }

  function lucideIcon(name) {
    return '<svg class="fop-rail__icon" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + LUCIDE[name] + "</svg>";
  }

  // One rail entry: an icon and its label (the label shows only expanded;
  // collapsed, the title is the tooltip). attrs: extra attributes as text.
  function sideItemHtml(tag, icon, label, attrs) {
    return "<" + tag + ' class="fop-rail__item" ' + (attrs || "") + ' title="' + esc(label) + '">' +
      lucideIcon(icon) + '<span class="fop-rail__label">' + esc(label) + "</span></" + tag + ">";
  }

  // The rail, Settings panel and phone bottom bar come from the shared
  // FbRail.build() in rail.js (2026-11-26, on request: the Outlook
  // integration page uses the same one); every page that loads app.js
  // loads rail.js before it. Returns the rail (<nav class="fop-rail">).
  function initHeader(root, user, current) {
    var header = window.FbRail.build({
      user: user,
      current: current || "order-placement",
      base: root.getAttribute("data-base") || "",
      feedbackUrl: feedbackUrl(user),
    }).rail;
    return header;
  }

  // Feedback note under #app (2026-11-05, on request). Since 2026-11-26
  // (on request: "only have the footer on the new/update order page.
  // everywhere else just remove it") only initApp() uses it, and only while
  // an order is open (new or existing, state.view "order"): show(true)
  // puts it right after #app, show(false) takes it out, so the CSS that
  // keys on .fop-app + .fop-feedback applies only then.
  function feedbackNote(root) {
    var footer = document.createElement("footer");
    footer.className = "fop-feedback";
    footer.textContent = "Got feedback? Send an email to chris.becher@profitpad.com and cc darrinc@fairbankequipment.com with the details. Please include a screenshot.";
    return {
      show: function (on) {
        if (on && footer.parentNode !== root.parentNode) root.parentNode.insertBefore(footer, root.nextSibling);
        else if (!on && footer.parentNode) footer.parentNode.removeChild(footer);
      },
    };
  }

  // Feedback form (2026-10-23), the user menu row above Sign out. Carries
  // the rep, plus the open customer and order when there are any; the rep
  // is the one really signed in when acting as someone (acting_for). Same
  // helper in ../product-lookup/app.js and ../outlook-integration/index.js.
  var FEEDBACK_URL = "https://n8n.profitpad.com/form/fairbank-feedback";

  function feedbackUrl(user, customerId, orderId) {
    var p = new URLSearchParams();
    var userId = (user.acting_for && user.acting_for.e_user_id) || user.e_user_id;
    if (userId) p.set("e_user_id", userId);
    if (customerId) p.set("e_customer_id", customerId);
    if (orderId) p.set("e_sorder_id", orderId);
    var q = p.toString();
    return FEEDBACK_URL + (q ? "?" + q : "");
  }


  // ── New customer (2026-10-29) ────────────────────────────────────────────
  // new-customer/index.html (<main data-page="new-customer" data-base="../">).
  // Creates a bill-to, a ship-to or both in Eclipse, then HubSpot, through
  // e-order-placement/new-customer. ?e_bill_to_id=60622 is a new ship-to on
  // that bill-to (bill-to and the Ship To flag locked); &then=order opens a
  // new order on it afterwards (the rep clicked New order on a bill-to with
  // no ship-tos). Before anything is written, Create runs
  // e-order-placement/new-customer/check: Eclipse address validation and a
  // HubSpot duplicate search. State and Industry come from HubSpot's company
  // properties on every open (e-order-placement/new-customer/options).
  function ncAddressLines(p) {
    var zip = String(p.postal_code || p.zip || "");
    if (/^\d{9}$/.test(zip)) zip = zip.slice(0, 5) + "-" + zip.slice(5);
    var city = [p.city, [p.state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    return [p.address_line1 || p.address, p.address_line2 || p.address2, city].filter(function (x) { return x && String(x).trim(); });
  }

  // opts.embedded (2026-11-26, the Customers table's right panel): no
  // sidebar and no page title; the form starts empty (no ?e_bill_to_id),
  // a × in its heading calls opts.onClose instead of Back, and after a
  // create it stays on the done view (with Close) and calls opts.onCreated.
  // Returns { dirty() } so the host can ask before throwing the form away.
  function initNewCustomer(root, user, opts) {
    opts = opts || {};
    var embedded = !!opts.embedded;
    if (!embedded) initHeader(root, user, "new-customer");
    var params = readParams();
    var lockedBillTo = !embedded && /^\d+$/.test(params.get("e_bill_to_id") || "") ? params.get("e_bill_to_id") : "";
    var thenOrder = !embedded && params.get("then") === "order";
    // Acting as another rep (?e_user_id=, auth.js) carries over to the links.
    var actAs = params.get("e_user_id") || "";
    function opUrl(q) {
      var p = new URLSearchParams(q || {});
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return "../" + (s ? "?" + s : "");
    }

    // Outside sales choices, as on an order: the rep's territories (HubSpot
    // e_user_all_territories) plus their default territory, once each;
    // WIHOUSE when they have none.
    var outsideOptions = (user.territories || []).concat([user.default_territory || ""])
      .map(function (v) { return String(v).trim(); })
      .filter(function (v, i, a) { return v && a.indexOf(v) === i; });
    if (!outsideOptions.length) outsideOptions = ["WIHOUSE"];

    // kind (2026-11-27, on request): "prospect" is a HubSpot company only
    // (e-order-placement/new-prospect, never Eclipse; Industry and Outside
    // sales required, Propane / Description / Address optional, no Bill To /
    // Ship To, Bill to or Contact); "customer" is the Eclipse create as
    // before. Picked under Name and Domain; a new ship-to is always a customer.
    var f = {
      kind: lockedBillTo ? "customer" : "",
      name: "", domain: "", flags: lockedBillTo ? ["ship_to"] : [],
      outsideSales: String(user.default_territory || "").trim() || outsideOptions[0],
      address: "", address2: "", city: "", state: "", zip: "",
      propane: "", industry: "", description: "",
      // Phones: the Customers panel's phone rows (cuPhoneRowsHtml(),
      // 2026-11-27, on request): { number, label, custom, region }.
      emails: [""], phones: [cuNewPhoneRow()],
    };
    // Phone rows' messages from the check on blur (cuCheckPhoneRow()).
    var phoneErr = {};
    var st = {
      options: null, optionsError: "",
      billTo: null,          // { loading } | { error } | { e_customer_id, name, lines }
      tried: false,          // Create clicked once: show field errors
      checking: false, check: null, keepAddress: false, skipAddress: false, dupOk: false,
      confirm: false, creating: false, error: "", done: null,
    };
    var bt = { items: [], active: 0, open: false, msg: "" };   // bill-to search list

    function prospect() { return f.kind === "prospect"; }
    function shipOnly() { return !prospect() && f.flags.indexOf("ship_to") >= 0 && f.flags.indexOf("bill_to") < 0; }
    function trim(v) { return String(v == null ? "" : v).trim(); }
    // A prospect's address is optional; the check (Eclipse / Google and the
    // duplicate search) runs only when all of it is there.
    function fullAddress() { return !!(trim(f.address) && trim(f.city) && f.state && trim(f.zip)); }

    function errors() {
      var e = {};
      if (!trim(f.name)) e.name = "Enter a name.";
      if (!f.kind) { e.kind = "Pick Prospect or Customer."; return e; }
      if (prospect()) {
        if (!f.industry) e.industry = "Pick an industry.";
        if (!f.outsideSales) e.outsideSales = "Pick one.";
        if (trim(f.zip) && !/^\d{5}(\d{4})?$/.test(trim(f.zip).replace(/[\s-]/g, ""))) e.zip = "5 or 9 digits.";
        contactErrors(e);
        return e;
      }
      if (!f.flags.length) e.flags = "Pick Bill To, Ship To or both.";
      if (!trim(f.address)) e.address = "Enter the street address.";
      if (!trim(f.city)) e.city = "Enter the city.";
      if (!f.state) e.state = "Pick a state.";
      if (!/^\d{5}(\d{4})?$/.test(trim(f.zip).replace(/[\s-]/g, ""))) e.zip = "5 or 9 digits.";
      if (f.propane !== "yes" && f.propane !== "no") e.propane = "Pick one.";
      if (!f.outsideSales) e.outsideSales = "Pick one.";
      if (shipOnly() && !(st.billTo && st.billTo.e_customer_id)) e.billTo = "Pick the bill-to this ship-to belongs to.";
      contactErrors(e);
      return e;
    }
    // Emails and phones are optional, but checked when typed (both kinds).
    function contactErrors(e) {
      f.emails.forEach(function (m, i) {
        if (trim(m) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trim(m))) e["email" + i] = "Not a valid email.";
      });
      // The same check as the panel (libphonenumber once loaded).
      var ph = cuPhonesToSave(f.phones).errs;
      Object.keys(ph).forEach(function (i) { e["phone" + i] = ph[i]; });
      return e;
    }

    // Create stays greyed out until errors() is empty; the line under it
    // says what is still needed ("Name, State, Zip (5 or 9 digits)").
    var NEED_LABELS = {
      name: "Name", kind: "Prospect or customer", industry: "Industry",
      flags: "Bill To / Ship To", address: "Street address", city: "City", state: "State",
      zip: "Zip", propane: "Propane customer", outsideSales: "Outside sales", billTo: "Bill to",
    };
    function stillNeeded() {
      var er = errors();
      return Object.keys(er).map(function (k) {
        var m = /^(email|phone)(\d+)$/.exec(k);
        if (m) return (m[1] === "email" ? "Email " : "Phone ") + (+m[2] + 1) + " (not valid)";
        if (k === "zip" && trim(f.zip)) return "Zip (5 or 9 digits)";
        return NEED_LABELS[k] || k;
      });
    }
    function createBlocked() { return st.checking || st.creating || !st.options || stillNeeded().length > 0; }
    function needHtml() {
      var need = stillNeeded();
      return need.length ? "Still needed: " + esc(need.join(", ")) : "";
    }
    // Typing does not re-render the form, so the button, its hint and the
    // Google Maps link are updated in place.
    function paintLive() {
      var btn = root.querySelector('[data-action="nc-create"]');
      if (btn) btn.disabled = createBlocked();
      var hint = root.querySelector("#nc-need");
      if (hint) hint.innerHTML = needHtml();
      var map = root.querySelector("#nc-maps");
      if (map) {
        var url = mapsUrl();
        map.hidden = !url;
        if (url) map.href = url;
      }
    }
    // https://www.google.com/maps/place/3237+Park+Ave,+Kansas+City,+MO+64109
    function mapsUrl() {
      var parts = [trim(f.address), trim(f.address2), trim(f.city), [f.state, trim(f.zip)].filter(Boolean).join(" ")].filter(Boolean);
      if (!trim(f.address) && !trim(f.city) && !trim(f.zip)) return "";
      return "https://www.google.com/maps/place/" + encodeURIComponent(parts.join(", ")).replace(/%20/g, "+").replace(/%2C/gi, ",");
    }

    // ── Rendering ──
    function errHtml(er, key) {
      return st.tried && er[key] ? '<div class="fop-nc__err">' + esc(er[key]) + "</div>" : "";
    }
    function bad(er, key) { return st.tried && er[key] ? " fop-input--err" : ""; }
    function req() { return '<span class="fop-req" aria-hidden="true">*</span>'; }
    function field(cls, label, inner) {
      return '<div class="fop-field ' + cls + '"><label class="fop-label">' + label + "</label>" + inner + "</div>";
    }
    function input(key, er, extra) {
      return '<input class="fop-input' + bad(er, key) + '" id="nc-' + key + '" data-f="' + key + '" value="' + esc(f[key]) + '"' +
        ' autocomplete="off"' + (extra || "") + (st.creating ? " disabled" : "") + ">";
    }
    // Selected: the solid primary button (gold in dark, HubSpot green in
    // light); not selected: the outlined ghost button.
    function toggle(group, value, label, on, disabled) {
      return '<button type="button" class="fop-btn fop-btn--sm fop-nc__tog' + (on ? "" : " fop-btn--ghost") + '" data-toggle="' + group + '" data-value="' + value + '"' +
        ' aria-pressed="' + on + '"' + (disabled || st.creating ? " disabled" : "") + ">" + esc(label) + "</button>";
    }
    function selectHtml(key, list, er, placeholder) {
      if (!st.options) return '<select class="fop-input" disabled><option>' + (st.optionsError ? "Not loaded" : "Loading…") + "</option></select>";
      var has = list.some(function (o) { return o.value === f[key]; });
      return '<select class="fop-input' + bad(er, key) + '" id="nc-' + key + '" data-f="' + key + '"' + (st.creating ? " disabled" : "") + ">" +
        '<option value=""' + (f[key] && has ? "" : " selected") + ">" + esc(placeholder) + "</option>" +
        list.map(function (o) {
          return '<option value="' + esc(o.value) + '"' + (o.value === f[key] ? " selected" : "") + ">" + esc(o.label) + "</option>";
        }).join("") + "</select>";
    }

    function billToHtml(er) {
      if (!shipOnly()) return "";
      var b = st.billTo;
      var body;
      if (b && b.e_customer_id) {
        body = '<div class="fop-party">' +
          '<div class="fop-party__top"><span class="fop-party__lbl">Bill to</span><span class="fop-party__topr">' +
          (lockedBillTo || st.creating ? "" : '<button type="button" class="fop-linkbtn" data-action="nc-billto-change">Change</button>') +
          '<span class="fop-badge" title="Eclipse customer id">' + esc(b.e_customer_id) + "</span></span></div>" +
          '<div class="fop-party__name">' + esc(b.name) + "</div>" +
          '<div class="fop-party__body"><div class="fop-party__addr">' +
          (b.lines.length ? b.lines.map(function (l) { return "<div>" + esc(l) + "</div>"; }).join("") : '<span class="fop-muted">No address on file</span>') +
          "</div></div></div>";
      } else if (b && b.loading) {
        body = '<div class="fop-muted">Loading bill-to ' + esc(b.id) + "…</div>";
      } else {
        body = (b && b.error ? '<div class="fop-alert fop-alert--error">' + esc(b.error) + "</div>" : "") +
          (lockedBillTo ? "" :
            '<label class="fop-label" for="nc-billto-search">Bill to' + req() + "</label>" +
            '<div class="fop-ac"><input id="nc-billto-search" class="fop-input' + bad(er, "billTo") + '" autocomplete="off" spellcheck="false"' +
            ' placeholder="Customer name, or .12345 for an Eclipse ID" role="combobox" aria-expanded="false" aria-controls="nc-billto-list">' +
            '<div class="fop-ac__list" id="nc-billto-list" role="listbox"></div></div>' +
            '<div class="fop-hint">A ship-to only customer needs an existing bill-to. Only bill-to customers are listed.</div>') +
          errHtml(er, "billTo");
      }
      return '<div class="fop-card fop-nc__card"><h2 class="fop-nc__h">Bill to</h2>' + body + "</div>";
    }

    function addressCheckHtml() {
      var c = st.check;
      if (!c) return "";
      var a = c.address || {};
      var sug = a.suggestion;
      var fromGoogle = sug && sug.source === "google";
      var out = "";
      if (prospect() && a.unavailable) {
        // A prospect is not created in Eclipse: a failed check blocks nothing.
        out += '<div class="fop-nc__note">' + esc((a.errors || []).join(" ") || "The address check is unavailable.") + "</div>";
      } else if (!a.ok && !a.unavailable) {
        // Eclipse's city choices for the zip; when Google confirmed the
        // address, its full standardized address comes first. A prospect
        // can keep its address (it never reaches Eclipse).
        out += '<div class="fop-alert fop-alert--' + (prospect() && st.keepAddress ? "info" : "error") + '"><div class="fop-alert__title">Eclipse could not validate this address</div>' +
          (a.errors || []).map(function (m) { return "<div>" + esc(m) + "</div>"; }).join("") +
          (sug ? '<div class="fop-row fop-nc__sug">' + (sug.cities && sug.cities.length ? sug.cities : [sug.city]).map(function (city, i) {
            var text = fromGoogle && i === 0 ? ncAddressLines(sug).join(", ")
              : [city, [sug.state, sug.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
            return '<button type="button" class="fop-btn fop-btn--sm" data-action="nc-use-sug" data-i="' + i + '">Use ' + esc(text) + "</button>";
          }).join("") + "</div>" : "") +
          (prospect() && !st.keepAddress ? '<div class="fop-row fop-nc__sug"><button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-keep-address">Keep this address</button></div>' : "") +
          "</div>";
      } else if (a.unavailable) {
        out += '<div class="fop-alert fop-alert--warning">' + (a.errors || []).map(function (m) { return "<div>" + esc(m) + "</div>"; }).join("") +
          '<div class="fop-row fop-nc__sug"><button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-retry-check">Try again</button>' +
          '<button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-skip-address">Create without the address check</button></div></div>';
      } else if (sug && !st.keepAddress) {
        out += '<div class="fop-alert fop-alert--warning"><div class="fop-alert__title">' + (fromGoogle ? "Google has this address as" : "Eclipse has this address as") + "</div>" +
          "<div>" + ncAddressLines(sug).map(esc).join("<br>") + "</div>" +
          '<div class="fop-row fop-nc__sug"><button type="button" class="fop-btn fop-btn--sm" data-action="nc-use-sug" data-i="0">Use this</button>' +
          '<button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-keep-address">Keep mine</button></div></div>';
      } else if (a.unconfirmed && !st.keepAddress) {
        out += '<div class="fop-alert fop-alert--warning"><div class="fop-alert__title">Address not confirmed</div>' +
          "<div>" + esc(a.message) + " Check it on the map, or keep it if it is right (rural routes often are not on Google).</div>" +
          '<div class="fop-row fop-nc__sug"><button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-keep-address">Keep this address</button></div></div>';
      } else {
        out += '<div class="fop-nc__ok">Address validated</div>';
        // Google key missing or Google down: Eclipse's check still counts.
        if (a.google && !a.google.checked && a.message) out += '<div class="fop-nc__note">' + esc(a.message) + "</div>";
      }
      return out;
    }

    function duplicatesHtml() {
      var c = st.check;
      if (!c) return "";
      var out = c.duplicate_check_error ? '<div class="fop-alert fop-alert--info">The duplicate check failed: ' + esc(c.duplicate_check_error) + "</div>" : "";
      var d = c.duplicates || [];
      if (!d.length) return out;
      var kind = prospect() ? "companies" : f.flags.length === 2 ? "bill-tos or ship-tos" : f.flags[0] === "bill_to" ? "bill-tos" : "ship-tos";
      return out + '<div class="fop-alert fop-alert--warning"><div class="fop-alert__title">Possible matching ' + kind + " already in HubSpot</div>" +
        '<ul class="fop-nc__dups">' + d.map(function (x) {
          var name = esc(x.name || "(no name)");
          return "<li>" + (x.e_customer_id ? '<a href="' + esc(opUrl({ e_customer_id: x.e_customer_id })) + '" target="_blank" rel="noopener">' + name + "</a> " +
            '<span class="fop-badge">' + esc(x.e_customer_id) + "</span>" : name + ' <span class="fop-muted">(not in Eclipse)</span>') +
            '<div class="fop-muted">' + esc(x.address || "") + (x.address ? " · " : "") + esc((x.reasons || []).join(", ")) + "</div></li>";
        }).join("") + "</ul>" +
        (st.dupOk ? "" : '<div class="fop-row fop-nc__sug"><button type="button" class="fop-btn fop-btn--sm fop-btn--ghost" data-action="nc-dup-ok">None of these, create anyway</button></div>') +
        "</div>";
    }

    function confirmHtml() {
      var flags = f.flags.map(function (x) { return x === "bill_to" ? "Bill To" : "Ship To"; }).join(" / ");
      var stateLabel = ((st.options && st.options.states) || []).filter(function (o) { return o.value === f.state; })[0];
      var indLabel = ((st.options && st.options.industries) || []).filter(function (o) { return o.value === f.industry; })[0];
      if (prospect()) return confirmProspectHtml(stateLabel, indLabel);
      var rows = [
        ["Name", f.name],
        ["Type", flags],
        shipOnly() ? ["Bill to", st.billTo.name + " (" + st.billTo.e_customer_id + ")"] : null,
        ["Address", ncAddressLines({ address: f.address, address2: f.address2, city: f.city, state: stateLabel ? stateLabel.value : f.state, zip: f.zip.replace(/[\s-]/g, "") }).join(", ")],
        ["Propane", f.propane === "yes" ? "Propane (price class LVL-3)" : "Not Propane (price class LVL-4)"],
        ["Home branch", trim(user.default_branch) || "1"],
        ["Outside sales", f.outsideSales],
        f.domain ? ["Domain", f.domain] : null,
        f.industry ? ["Industry", indLabel ? indLabel.label : f.industry] : null,
        cleanEmails().length ? ["Email", cleanEmails().join(", ")] : null,
        cleanPhones().length ? ["Phone", cleanPhones().map(function (p) { return p.number + (p.description ? " (" + p.description + ")" : ""); }).join(", ")] : null,
        f.description ? ["Description", f.description] : null,
      ].filter(Boolean);
      return '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="nc-confirm-title">' +
        '<div class="fop-modal__box fop-modal__box--sm">' +
        '<h2 class="fop-h2" id="nc-confirm-title">Create ' + esc(lockedBillTo ? "this ship-to" : "this customer") + "?</h2>" +
        '<p class="fop-muted">It is created in Eclipse first, then in HubSpot. Home branch comes from your HubSpot user.</p>' +
        '<dl class="fop-nc__sum">' + rows.map(function (r) { return "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1]) + "</dd>"; }).join("") + "</dl>" +
        (st.error ? '<div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" : "") +
        '<div class="fop-row fop-row--end">' +
        '<button type="button" class="fop-btn fop-btn--ghost" data-action="nc-confirm-no"' + (st.creating ? " disabled" : "") + '>Back <span class="fop-key">Esc</span></button>' +
        '<button type="button" class="fop-btn" data-action="nc-confirm-yes"' + (st.creating ? " disabled" : "") + ">" + (st.creating ? "Creating…" : "Create") + "</button>" +
        "</div></div></div>";
    }

    function confirmProspectHtml(stateLabel, indLabel) {
      var addr = ncAddressLines({ address: f.address, address2: f.address2, city: f.city, state: stateLabel ? stateLabel.value : f.state, zip: f.zip.replace(/[\s-]/g, "") });
      var rows = [
        ["Name", f.name],
        ["Type", "Prospect (HubSpot only)"],
        ["Industry", indLabel ? indLabel.label : f.industry],
        ["Outside sales", f.outsideSales],
        f.propane ? ["Propane", f.propane === "yes" ? "Propane" : "Not Propane"] : null,
        addr.length ? ["Address", addr.join(", ")] : null,
        f.domain ? ["Domain", f.domain] : null,
        cleanEmails().length ? ["Email", cleanEmails().join(", ")] : null,
        cleanPhones().length ? ["Phone", cleanPhones().map(function (p) { return p.number + (p.description ? " (" + p.description + ")" : ""); }).join(", ")] : null,
        f.description ? ["Description", f.description] : null,
      ].filter(Boolean);
      return '<div class="fop-modal" role="dialog" aria-modal="true" aria-labelledby="nc-confirm-title">' +
        '<div class="fop-modal__box fop-modal__box--sm">' +
        '<h2 class="fop-h2" id="nc-confirm-title">Create this prospect?</h2>' +
        '<p class="fop-muted">It is created in HubSpot only. It does not go into Eclipse.</p>' +
        '<dl class="fop-nc__sum">' + rows.map(function (r) { return "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1]) + "</dd>"; }).join("") + "</dl>" +
        (st.error ? '<div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" : "") +
        '<div class="fop-row fop-row--end">' +
        '<button type="button" class="fop-btn fop-btn--ghost" data-action="nc-confirm-no"' + (st.creating ? " disabled" : "") + '>Back <span class="fop-key">Esc</span></button>' +
        '<button type="button" class="fop-btn" data-action="nc-confirm-yes"' + (st.creating ? " disabled" : "") + ">" + (st.creating ? "Creating…" : "Create") + "</button>" +
        "</div></div></div>";
    }

    // A prospect has no Eclipse id: the done view links to its HubSpot record.
    function doneProspectHtml() {
      var d = st.done;
      var body = '<div class="fop-alert fop-alert--success">Prospect created in HubSpot. It is not in Eclipse.</div>' +
        (d.warnings || []).map(function (w) { return '<div class="fop-alert fop-alert--warning">' + esc(w) + "</div>"; }).join("") +
        '<div class="fop-row fop-nc__actions">' +
        (d.hs_id && hsLinks() ? '<a class="fop-btn" href="' + esc(HS_COMPANY + d.hs_id) + '" target="_blank" rel="noopener">Open in HubSpot' + EXT_ICON + "</a>" : "") +
        (embedded ? '<button type="button" class="fop-btn fop-btn--ghost" data-action="nc-close">Close</button>'
          : '<a class="fop-btn fop-btn--ghost" href="' + esc(opUrl({})) + '">Back to search</a>') + "</div>";
      if (embedded) return '<div class="fop-nc fop-nc--embed">' + embedHeadHtml(esc(d.name || "Prospect") + " created") + body + "</div>";
      return '<div class="fop-wrap fop-wrap--narrow"><div class="fop-kicker">Order Placement</div><h1 class="fop-h1">' + esc(d.name || "Prospect") + " created</h1>" + body + "</div>";
    }

    function doneHtml() {
      var d = st.done;
      if (d.prospect) return doneProspectHtml();
      if (embedded) {
        return '<div class="fop-nc fop-nc--embed">' + embedHeadHtml(esc(d.name || "Customer") + " created") +
          '<div class="fop-alert fop-alert--success">Eclipse customer ' + esc(d.e_customer_id) + " is ready.</div>" +
          (d.warnings || []).map(function (w) { return '<div class="fop-alert fop-alert--warning">' + esc(w) + "</div>"; }).join("") +
          '<div class="fop-row fop-nc__actions">' +
          '<a class="fop-btn" href="' + esc(opUrl({ e_customer_id: d.e_customer_id, new_order: "1" })) + '">Place order</a>' +
          '<a class="fop-btn fop-btn--ghost" href="' + esc(opUrl({ e_customer_id: d.e_customer_id })) + '">Open its orders</a>' +
          '<button type="button" class="fop-btn fop-btn--ghost" data-action="nc-close">Close</button></div></div>';
      }
      return '<div class="fop-wrap fop-wrap--narrow">' +
        '<div class="fop-kicker">Order Placement</div><h1 class="fop-h1">' + esc(d.name || "Customer") + " created</h1>" +
        '<div class="fop-alert fop-alert--success">Eclipse customer ' + esc(d.e_customer_id) + " is ready.</div>" +
        (d.warnings || []).map(function (w) { return '<div class="fop-alert fop-alert--warning">' + esc(w) + "</div>"; }).join("") +
        '<div class="fop-row"><a class="fop-btn" href="' + esc(nextUrl(d)) + '">' + (thenOrder && d.is_ship_to ? "Start the order" : "Open its orders") + "</a></div></div>";
    }

    // Embedded heading: the title and a × (the panel's close button).
    function embedHeadHtml(titleHtml) {
      return '<div class="fop-nc__ehead"><h2 class="fop-nc__etitle">' + titleHtml + "</h2>" +
        '<button type="button" class="fcu-panel__x" data-action="nc-close" aria-label="Close">' + lucideIcon("x") + "</button></div>";
    }

    function nextUrl(d) {
      var q = { e_customer_id: d.e_customer_id };
      if (thenOrder && d.is_ship_to) q.new_order = "1";
      return opUrl(q);
    }

    function viewHtml() {
      if (st.done) return doneHtml();
      var er = errors();
      var opts = st.options || { states: [], industries: [] };
      var dis = st.creating ? " disabled" : "";
      var backUrl = opUrl(lockedBillTo ? { e_customer_id: lockedBillTo } : {});
      return (embedded ? '<div class="fop-nc fop-nc--embed">' + embedHeadHtml("New customer") :
        '<div class="fop-wrap fop-nc">' +
        // Back link like order placement's (2026-11-26); Alt+Q (Control+Q
        // on a Mac) follows it.
        '<a class="fop-back" data-action="nc-back" href="' + esc(backUrl) + '"><span class="fop-back__arrow" aria-hidden="true">←</span>' +
        '<span class="fop-back__t">' + (lockedBillTo ? "Orders" : "Search") + '</span><span class="fop-key">' + altKey("Q") + "</span></a>" +
        '<div class="fop-top"><div><div class="fop-kicker">Order Placement</div><h1 class="fop-h1">' + (lockedBillTo ? "New ship-to" : "New customer") + "</h1></div></div>") +
        (thenOrder ? '<div class="fop-alert fop-alert--info">This bill-to has no ship-to yet. Add one, then the order starts on it.</div>' : "") +
        (st.optionsError ? '<div class="fop-alert fop-alert--error">Could not load the state and industry lists from HubSpot: ' + esc(st.optionsError) +
          ' <button type="button" class="fop-linkbtn" data-action="nc-reload-options">Try again</button></div>' : "") +

        '<div class="fop-card fop-nc__card"><h2 class="fop-nc__h">Customer</h2><div class="fop-nc__grid">' +
        field("fop-nc__f4", "Name" + req(), input("name", er, ' maxlength="100"') + errHtml(er, "name")) +
        field("fop-nc__f2", "Domain", input("domain", er, ' placeholder="example.com" inputmode="url"')) +
        // Prospect (HubSpot only) or Customer (Eclipse, then HubSpot);
        // a new ship-to is always a customer, so no choice there.
        (lockedBillTo ? "" : field("fop-nc__f6", "Prospect or customer" + req(),
          '<select class="fop-input' + bad(er, "kind") + '" id="nc-kind" data-f="kind"' + dis + ">" +
          '<option value=""' + (f.kind ? "" : " selected") + ">Select…</option>" +
          '<option value="prospect"' + (f.kind === "prospect" ? " selected" : "") + ">Prospect (HubSpot only, not in Eclipse)</option>" +
          '<option value="customer"' + (f.kind === "customer" ? " selected" : "") + ">Customer (Eclipse and HubSpot)</option>" +
          "</select>" + errHtml(er, "kind"))) +
        (f.kind === "prospect" ? prospectFieldsHtml(er, opts, dis) : f.kind === "customer" ? customerFieldsHtml(er, opts, dis) : "") +
        "</div></div>" +
        (f.kind ? restHtml(er, opts, dis) : "") +
        actionsHtml() +
        "</div>" + (st.confirm ? confirmHtml() : "");
    }

    // Customer card, after the dropdown, for a prospect: Industry and Outside
    // sales required, Propane optional (click the picked one again to clear).
    function prospectFieldsHtml(er, opts, dis) {
      return field("fop-nc__f3", "Industry" + req(), selectHtml("industry", opts.industries, er, "Select…") + errHtml(er, "industry")) +
        outsideSalesHtml(er, dis) +
        field("fop-nc__f6", "Propane customer", '<div class="fop-row">' +
          toggle("propane", "yes", "Propane", f.propane === "yes") + toggle("propane", "no", "Not Propane", f.propane === "no") + "</div>") +
        descriptionHtml(dis);
    }
    function outsideSalesHtml(er, dis) {
      return field("fop-nc__f3", "Outside sales" + req(), '<select class="fop-input' + bad(er, "outsideSales") + '" id="nc-outsideSales" data-f="outsideSales"' + dis + ">" +
        outsideOptions.map(function (v) {
          return '<option value="' + esc(v) + '"' + (v === f.outsideSales ? " selected" : "") + ">" + esc(v) + "</option>";
        }).join("") + "</select>" + errHtml(er, "outsideSales"));
    }
    function descriptionHtml(dis) {
      return field("fop-nc__f6", "Description", '<textarea class="fop-input fop-notes" id="nc-description" data-f="description" rows="2" maxlength="2000"' + dis + ">" + esc(f.description) + "</textarea>");
    }

    function customerFieldsHtml(er, opts, dis) {
      return field("fop-nc__f3", "Bill To / Ship To" + req(), '<div class="fop-row">' +
          toggle("flags", "bill_to", "Bill To", f.flags.indexOf("bill_to") >= 0, !!lockedBillTo) +
          toggle("flags", "ship_to", "Ship To", f.flags.indexOf("ship_to") >= 0, !!lockedBillTo) + "</div>" + errHtml(er, "flags")) +
        field("fop-nc__f3", "Propane customer" + req(), '<div class="fop-row">' +
          toggle("propane", "yes", "Propane", f.propane === "yes") + toggle("propane", "no", "Not Propane", f.propane === "no") + "</div>" + errHtml(er, "propane")) +
        field("fop-nc__f3", "Industry", selectHtml("industry", opts.industries, er, "None")) +
        outsideSalesHtml(er, dis) +
        descriptionHtml(dis);
    }

    // Bill to (customer, ship-to only), Address and Contact. A prospect's
    // address is optional, so no asterisks there.
    function restHtml(er, opts, dis) {
      var star = prospect() ? "" : req();
      return (prospect() ? "" : billToHtml(er)) +

        '<div class="fop-card fop-nc__card"><div class="fop-nc__hrow"><h2 class="fop-nc__h">Address</h2>' +
        '<a class="fop-xlink" id="nc-maps" target="_blank" rel="noopener" href="' + esc(mapsUrl() || "#") + '"' + (mapsUrl() ? "" : " hidden") + ">View on map" + EXT_ICON + "</a></div>" +
        '<div class="fop-nc__grid">' +
        // Google type-ahead under the street (addrSearch()); picking a
        // suggestion fills street, line 2, city, state and zip.
        field("fop-nc__f6", "Street address" + star, '<div class="fop-ac">' +
          input("address", er, ' placeholder="Start typing an address or business name" role="combobox" aria-expanded="false" aria-controls="nc-addr-list"') +
          '<div class="fop-ac__list" id="nc-addr-list" role="listbox"></div></div>' + errHtml(er, "address")) +
        field("fop-nc__f6", "Address line 2", input("address2", er, ' placeholder="Suite, unit, building"')) +
        field("fop-nc__f2", "City" + star, input("city", er) + errHtml(er, "city")) +
        field("fop-nc__f2", "State" + star, selectHtml("state", opts.states, er, "Select…") + errHtml(er, "state")) +
        field("fop-nc__f2", "Zip" + star, input("zip", er, ' inputmode="numeric" maxlength="10"') + errHtml(er, "zip")) +
        "</div>" + addressCheckHtml() + "</div>" +

        // Contact: both kinds (a prospect's goes to HubSpot email / phone /
        // all_phones through new-prospect, 2026-11-27, on request).
        ('<div class="fop-card fop-nc__card"><h2 class="fop-nc__h">Contact</h2>' +
        '<label class="fop-label">Email</label>' +
        f.emails.map(function (m, i) {
          return '<div class="fop-nc__rowin"><input class="fop-input' + bad(er, "email" + i) + '" id="nc-email-' + i + '" data-email="' + i + '" type="text" inputmode="email" autocapitalize="off" value="' + esc(m) + '" placeholder="name@example.com"' + dis + ">" +
            (f.emails.length > 1 ? '<button type="button" class="fop-icon-btn" data-action="nc-del-email" data-i="' + i + '" aria-label="Remove email"' + dis + ">×</button>" : "") + "</div>" + errHtml(er, "email" + i);
        }).join("") +
        '<button type="button" class="fop-linkbtn fop-nc__add" data-action="nc-add-email"' + dis + ">+ Add another email</button>" +
        // Phones: the Customers panel's editor (2026-11-27, on request):
        // country picker, number parsed on blur, label, star (primary),
        // trash. Blur messages show at once; Create's check after a try.
        '<label class="fop-label fop-nc__gap">Phone</label>' +
        '<div class="fcu-ed fop-nc__phones">' +
        cuPhoneRowsHtml(f.phones, phoneRowErrs(er), dis, "nc-ph-") +
        '<button type="button" class="fop-linkbtn fcu-ph__add" data-action="ph-add"' + dis + ">+ Add phone</button>" +
        "</div></div>") +

        duplicatesHtml();
    }

    function actionsHtml() {
      var what = lockedBillTo ? "ship-to" : prospect() ? "prospect" : "customer";
      return (st.error && !st.confirm ? '<div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" : "") +
        '<div class="fop-row fop-row--end fop-nc__actions">' +
        '<span class="fop-nc__need" id="nc-need">' + needHtml() + "</span>" +
        '<button type="button" class="fop-btn" data-action="nc-create"' + (createBlocked() ? " disabled" : "") + ">" +
        (st.checking ? "Checking address…" : "Create " + what) + "</button></div>";
    }

    // Full re-render, keeping the focused box and its caret.
    function render() {
      var a = document.activeElement;
      var id = a && root.contains(a) && a.id;
      var sel = id && typeof a.selectionStart === "number" ? [a.selectionStart, a.selectionEnd] : null;
      root.innerHTML = viewHtml();
      if (id) {
        var el = document.getElementById(id);
        if (el) {
          el.focus();
          if (sel && el.setSelectionRange) try { el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* some input types have no selection */ }
        }
      }
      if (st.confirm) {
        var yes = root.querySelector('[data-action="nc-confirm-yes"]');
        if (yes && !id) yes.focus();
      }
    }

    // ── Data ──
    function loadOptions() {
      st.optionsError = "";
      getJson(API.newCustomerOptions, { e_customer_id: lockedBillTo }).then(function (d) {
        // Eclipse takes 2-letter codes only; HubSpot's list also has
        // "International" (value "international").
        var states = (d.states || []).filter(function (o) { return /^[A-Z]{2}$/.test(o.value); });
        st.options = { states: states, industries: d.industries || [] };
        // A new ship-to starts with its bill-to's domain, industry and
        // propane flag (HubSpot), unless the rep already set them.
        var b = d.bill_to;
        if (b) {
          if (!f.domain && b.domain) f.domain = b.domain;
          if (!f.industry && b.industry) f.industry = b.industry;
          if (!f.propane && (b.e_propane_customer === "yes" || b.e_propane_customer === "no")) f.propane = b.e_propane_customer;
        }
        render();
      }).catch(function (err) {
        st.optionsError = err.message;
        render();
      });
    }

    function loadBillTo(id) {
      st.billTo = { loading: true, id: id };
      render();
      getJson(API.customer, { e_customer_id: id }).then(function (d) {
        var b = d.bill_to;
        if (!b) throw new Error("No bill-to found for customer " + id + ".");
        st.billTo = { e_customer_id: String(b.e_customer_id), name: b.name || "", lines: ncAddressLines(b) };
        resetCheck();
        render();
      }).catch(function (err) {
        st.billTo = { error: "Could not load the bill-to: " + err.message };
        render();
      });
    }

    function cleanEmails() { return f.emails.map(trim).filter(Boolean); }
    // Row messages to show: the blur check's, plus Create's once tried.
    function phoneRowErrs(er) {
      var out = {};
      if (st.tried) Object.keys(er).forEach(function (k) { var m = /^phone(\d+)$/.exec(k); if (m) out[m[1]] = er[k]; });
      Object.keys(phoneErr).forEach(function (i) { out[i] = phoneErr[i]; });
      return out;
    }
    // { number, description } as both create flows take them (description =
    // the label). A prospect's go straight to HubSpot (all_phones, phone),
    // as formatted ("+1 316-213-1089 ext9"). An Eclipse customer's go to
    // Eclipse, which E Customers → HS copies to HubSpot: US / Canada
    // numbers in the form Eclipse already holds ("316-213-1089 ext9"),
    // others with their +code.
    function cleanPhones() {
      return cuPhonesToSave(f.phones).list.map(function (p) {
        var n = p.number;
        if (!prospect()) {
          var m = /^\+1 (\d{3}-\d{3}-\d{4})( ext\d+)?$/.exec(n);
          if (m) n = m[1] + (m[2] || "");
        }
        return { number: n, description: p.label };
      });
    }

    function resetCheck() {
      st.check = null; st.keepAddress = false; st.skipAddress = false; st.dupOk = false; st.error = "";
    }

    // Create: field errors first, then the check, then the confirm dialog.
    function requestCreate() {
      st.tried = true;
      var er = errors();
      var first = Object.keys(er)[0];
      if (first) {
        render();
        var el = root.querySelector(".fop-input--err") || root.querySelector(".fop-nc__err");
        if (el) { el.scrollIntoView({ block: "center" }); if (el.focus) el.focus(); }
        return;
      }
      if (st.check) { nextStep(); return; }
      // A prospect with no full address skips the check (it needs one).
      if (prospect() && !fullAddress()) { st.error = ""; st.confirm = true; render(); return; }
      st.checking = true; st.error = "";
      render();
      getJson(API.newCustomerCheck, {
        name: trim(f.name), domain: trim(f.domain), address: trim(f.address), address2: trim(f.address2),
        city: trim(f.city), state: f.state, zip: trim(f.zip).replace(/[\s-]/g, ""),
        // Duplicates are only bill-tos / ship-tos like the one being made.
        // A prospect sends none, so every kind is listed.
        billto_shipto_flag: prospect() ? "" : f.flags.join(";"),
      }).then(function (d) {
        st.checking = false;
        st.check = d;
        nextStep();
      }).catch(function (err) {
        st.checking = false;
        st.error = "The address and duplicate check failed: " + err.message;
        render();
      });
    }

    // Opens the confirm dialog once nothing from the check is left to answer.
    function nextStep() {
      var a = (st.check && st.check.address) || {};
      // A prospect never reaches Eclipse: an Eclipse refusal can be kept and
      // an unavailable check blocks nothing.
      var stop = prospect()
        ? (!a.ok && !a.unavailable && !st.keepAddress) || (a.ok && (a.suggestion || a.unconfirmed) && !st.keepAddress) || ((st.check.duplicates || []).length && !st.dupOk)
        : (!a.ok && !a.unavailable) || (a.unavailable && !st.skipAddress) ||
        (a.ok && (a.suggestion || a.unconfirmed) && !st.keepAddress) || ((st.check.duplicates || []).length && !st.dupOk);
      st.confirm = !stop;
      render();
      if (stop) {
        var box = root.querySelector(".fop-nc .fop-alert--error, .fop-nc .fop-alert--warning");
        if (box) box.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }

    function create() {
      if (st.creating) return;
      st.creating = true; st.error = "";
      render();
      var loc = st.check && st.check.address && st.check.address.location;
      if (prospect()) { createProspect(loc); return; }
      postJson(API.newCustomer, {
        name: trim(f.name), domain: trim(f.domain), billto_shipto_flag: f.flags.slice(),
        address: trim(f.address), address2: trim(f.address2), city: trim(f.city), state: f.state, zip: trim(f.zip).replace(/[\s-]/g, ""),
        e_propane_customer: f.propane, industry: f.industry, description: trim(f.description), outside_salesperson: f.outsideSales,
        // Google's coordinates for the checked address (HubSpot latitude /
        // longitude); none when Google had no premise-level match.
        latitude: loc ? loc.lat : "", longitude: loc ? loc.lng : "",
        emails: cleanEmails(), phones: cleanPhones(),
        bill_to_id: shipOnly() ? st.billTo.e_customer_id : "",
        hs_owner_id: user.hs_owner_id || "", e_user_id: user.e_user_id || "",
      }).then(function (d) {
        // Embedded: the host opens the new customer's panel (2026-12-01, on
        // request: "rather than showing this screen, just open the
        // customer"); it calls showDone() only when it cannot find the
        // record, and the done view shows as before.
        if (embedded) { handOff(d); return; }
        st.creating = false; st.confirm = false;
        // Nothing to read: go straight on. Warnings: show them first.
        if (!(d.warnings || []).length) { window.location.href = nextUrl(d); return; }
        st.done = d;
        render();
      }).catch(function (err) {
        st.creating = false;
        st.error = err.message;
        render();
      });
    }

    // Embedded create done: the confirm dialog keeps "Creating…" while the
    // host looks the record up and opens its panel (which replaces this
    // form); showDone() is the fallback to the done view.
    function handOff(d) {
      function showDone() {
        st.creating = false; st.confirm = false;
        st.done = d;
        render();
      }
      if (opts.onCreated) opts.onCreated(d, showDone);
      else showDone();
    }

    // Prospect: one HubSpot company (e-order-placement/new-prospect), never
    // Eclipse. Answers { success, hs_id, name, warnings }; the done view
    // links to the HubSpot record (no Eclipse id, so no orders page).
    function createProspect(loc) {
      postJson(API.newProspect, {
        name: trim(f.name), domain: trim(f.domain), industry: f.industry, outside_salesperson: f.outsideSales,
        e_propane_customer: f.propane, description: trim(f.description),
        address: trim(f.address), address2: trim(f.address2), city: trim(f.city), state: f.state, zip: trim(f.zip).replace(/[\s-]/g, ""),
        latitude: loc ? loc.lat : "", longitude: loc ? loc.lng : "",
        emails: cleanEmails(), phones: cleanPhones(),
        hs_owner_id: user.hs_owner_id || "", e_user_id: user.e_user_id || "",
      }).then(function (d) {
        var done = Object.assign({ prospect: true }, d);
        if (embedded) { handOff(done); return; }
        st.creating = false; st.confirm = false;
        st.done = done;
        render();
      }).catch(function (err) {
        st.creating = false;
        st.error = err.message;
        render();
      });
    }

    // ── Bill-to search: bill-tos only (HubSpot billto_shipto_flag contains
    // bill_to; new-customer/bill-tos), same list shape as the order page's
    // customer search ──
    var btSearch = debounce(function (input) {
      var q = input.value.trim();
      if (document.activeElement !== input) return;
      if (q.length < 2) { btClose(); return; }
      btShow(input, [], "Searching…");
      getJson(API.newCustomerBillTos, { q: q }).then(function (d) {
        if (document.activeElement !== input || input.value.trim() !== q) return;
        var items = d.e_customers || [];
        btShow(input, items, items.length ? "" : "No bill-tos match");
      }).catch(function (err) {
        if (document.activeElement === input) btShow(input, [], "Search failed: " + err.message);
      });
    }, 250);

    function btShow(input, items, msg) {
      var list = root.querySelector("#nc-billto-list");
      if (!list) return;
      bt.items = items; bt.active = 0; bt.open = true;
      list.innerHTML = msg ? '<div class="fop-ac__msg">' + esc(msg) + "</div>" : items.map(function (it, i) {
        return '<div class="fop-ac__item' + (i === 0 ? " fop-ac__item--active" : "") + '" data-bt="' + i + '" role="option">' +
          '<span class="fop-badge">' + esc(it.e_customer_id) + "</span> " + esc(it.name || "-") + "</div>";
      }).join("");
      list.classList.add("fop-ac__list--open");
      input.setAttribute("aria-expanded", "true");
    }
    function btClose() {
      var list = root.querySelector("#nc-billto-list");
      bt.open = false; bt.items = [];
      if (list) { list.classList.remove("fop-ac__list--open"); list.innerHTML = ""; }
      var input = root.querySelector("#nc-billto-search");
      if (input) input.setAttribute("aria-expanded", "false");
    }
    function btPick(i) {
      var it = bt.items[i];
      if (!it) return;
      btClose();
      var a = document.activeElement;
      if (a && a.blur) a.blur();
      loadBillTo(String(it.e_customer_id));
    }

    // ── Street address type-ahead (Google Places, new-customer/address) ──
    // One session token from the first keystroke to the pick, so Google
    // bills the suggestions and the pick as one session.
    var addr = { items: [], active: 0, open: false, session: "", seq: 0 };
    function newSession() {
      try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* older browsers */ }
      return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }
    var addrSearch = debounce(function (input) {
      var q = input.value.trim();
      if (document.activeElement !== input) return;
      if (q.length < 3) { addrClose(); return; }
      if (!addr.session) addr.session = newSession();
      var seq = ++addr.seq;
      getJson(API.newCustomerAddress, { q: q, session: addr.session }).then(function (d) {
        if (seq !== addr.seq || document.activeElement !== input) return;
        var items = d.suggestions || [];
        addrShow(input, items, items.length ? "" : "No matching addresses");
      }).catch(function (err) {
        if (seq === addr.seq && document.activeElement === input) addrShow(input, [], "Address search failed: " + err.message);
      });
    }, 300);

    function addrShow(input, items, msg) {
      var list = root.querySelector("#nc-addr-list");
      if (!list) return;
      addr.items = items; addr.active = 0; addr.open = true;
      list.innerHTML = (msg ? '<div class="fop-ac__msg">' + esc(msg) + "</div>" : items.map(function (it, i) {
        return '<div class="fop-ac__item' + (i === 0 ? " fop-ac__item--active" : "") + '" data-addr="' + i + '" role="option">' +
          "<b>" + esc(it.main) + "</b>" + (it.secondary ? ' <span class="fop-muted">' + esc(it.secondary) + "</span>" : "") + "</div>";
      }).join("")) + '<div class="fop-nc__google">Powered by Google</div>';
      list.classList.add("fop-ac__list--open");
      input.setAttribute("aria-expanded", "true");
    }
    function addrClose() {
      var list = root.querySelector("#nc-addr-list");
      addr.open = false; addr.items = [];
      if (list) { list.classList.remove("fop-ac__list--open"); list.innerHTML = ""; }
      var input = root.querySelector("#nc-address");
      if (input) input.setAttribute("aria-expanded", "false");
    }
    function addrPick(i) {
      var it = addr.items[i];
      if (!it) return;
      addrClose();
      addr.seq++;   // drop any search still in flight
      var session = addr.session;
      addr.session = "";
      getJson(API.newCustomerAddress, { place_id: it.place_id, session: session }).then(function (d) {
        // A business with no street number leaves the street as typed.
        f.address = d.address || f.address;
        f.address2 = d.address2 || f.address2;
        f.city = d.city || f.city;
        var states = (st.options && st.options.states) || [];
        if (d.state && states.some(function (o) { return o.value === d.state; })) f.state = d.state;
        if (d.zip) f.zip = d.zip;
        resetCheck();
        render();
        // Next box still empty, else line 2 (suite / unit).
        var next = ["address", "city", "state", "zip"].filter(function (k) { return !trim(f[k]); })[0];
        focusId("nc-" + (next || "address2"));
      }).catch(function (err) {
        st.error = "Could not load that address: " + err.message;
        render();
      });
    }

    // ── Events ──
    root.addEventListener("input", function (e) {
      var t = e.target;
      if (t.id === "nc-billto-search") { btSearch(t); return; }
      var key = t.getAttribute("data-f");
      var redraw = !!st.check || st.tried || !!st.error;
      if (key) {
        f[key] = t.value;
        if (key === "address") addrSearch(t);
      } else if (t.hasAttribute("data-email")) f.emails[+t.getAttribute("data-email")] = t.value;
      else return;
      // Any edit after a check means checking again on Create.
      if (st.check) resetCheck();
      st.error = "";
      if (redraw) render();
      else paintLive();
    });
    // Phone rows (shared with the Customers panel): typing only stores the
    // text, Custom… redraws with its box focused, the number is parsed when
    // focus leaves the number and its country picker.
    function onPhoneRowEvent(e) {
      if (!e.target.closest || !e.target.closest(".fop-nc__phones")) return;
      var res = cuPhoneRowInput(e, f.phones, phoneErr, root);
      if (!res) return;
      if (st.check) resetCheck();
      st.error = "";
      if (res.focus) { render(); var el = root.querySelector(".fop-nc__phones " + res.focus); if (el) el.focus(); }
      else paintLive();
    }
    root.addEventListener("input", onPhoneRowEvent);
    root.addEventListener("change", onPhoneRowEvent);
    root.addEventListener("focusout", function (e) {
      if (!e.target.closest || !e.target.closest(".fop-nc__phones")) return;
      if (cuPhoneLabelBlur(e, f.phones)) return;
      var g = e.target.closest(".fcu-ph__group");
      if (!g || (e.relatedTarget && g.contains(e.relatedTarget))) return;
      cuCheckPhoneRow(root, f.phones, phoneErr, +g.getAttribute("data-i"));
      paintLive();
    });
    root.addEventListener("change", function (e) {
      var key = e.target.getAttribute("data-f");
      if (key && e.target.tagName === "SELECT") {
        f[key] = e.target.value;
        if ((key === "state" || key === "kind") && st.check) resetCheck();
        if (key === "kind") st.error = "";
        render();
      }
    });
    root.addEventListener("keydown", function (e) {
      if (isShortcutMod(e) && e.code === "KeyQ") {
        var back = root.querySelector("[data-action=nc-back]");
        if (back) { e.preventDefault(); window.location.href = back.href; return; }
      }
      // Escape the form uses itself (lists, the confirm dialog) is marked
      // handled, so an embedding page does not also close its panel.
      if (e.key === "Escape" && (addr.open || bt.open || st.confirm)) e.preventDefault();
      if (e.target.id === "nc-address" && addr.open && addr.items.length) {
        var opts = root.querySelectorAll("#nc-addr-list .fop-ac__item");
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          addr.active = (addr.active + (e.key === "ArrowDown" ? 1 : -1) + addr.items.length) % addr.items.length;
          for (var j = 0; j < opts.length; j++) opts[j].classList.toggle("fop-ac__item--active", j === addr.active);
          if (opts[addr.active]) opts[addr.active].scrollIntoView({ block: "nearest" });
          return;
        }
        if (e.key === "Enter") { e.preventDefault(); addrPick(addr.active); return; }
      }
      if (e.key === "Escape" && addr.open) { addrClose(); return; }
      if (e.target.id === "nc-billto-search" && bt.open && bt.items.length) {
        var els = root.querySelectorAll("#nc-billto-list .fop-ac__item");
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          bt.active = (bt.active + (e.key === "ArrowDown" ? 1 : -1) + bt.items.length) % bt.items.length;
          for (var i = 0; i < els.length; i++) els[i].classList.toggle("fop-ac__item--active", i === bt.active);
          if (els[bt.active]) els[bt.active].scrollIntoView({ block: "nearest" });
          return;
        }
        if (e.key === "Enter") { e.preventDefault(); btPick(bt.active); return; }
      }
      if (e.key === "Escape") {
        if (bt.open) { btClose(); return; }
        if (st.confirm && !st.creating) { st.confirm = false; render(); }
      }
    });
    root.addEventListener("mousedown", function (e) {
      var item = e.target.closest("[data-bt]");
      if (item) { e.preventDefault(); btPick(+item.getAttribute("data-bt")); }
      var place = e.target.closest("[data-addr]");
      if (place) { e.preventDefault(); addrPick(+place.getAttribute("data-addr")); }
    });
    root.addEventListener("focusout", function (e) {
      if (e.target.id === "nc-billto-search") setTimeout(btClose, 150);
      if (e.target.id === "nc-address") setTimeout(addrClose, 150);
    });
    root.addEventListener("click", function (e) {
      var tg = e.target.closest("[data-toggle]");
      if (tg && !tg.disabled) {
        var group = tg.getAttribute("data-toggle"), v = tg.getAttribute("data-value");
        if (group === "flags") {
          var at = f.flags.indexOf(v);
          if (at >= 0) f.flags.splice(at, 1); else f.flags.push(v);
          f.flags.sort();   // bill_to before ship_to
          // The duplicate list depends on the kind, so check again on Create.
          if (st.check) resetCheck();
        } else {
          // Optional for a prospect: clicking the picked one clears it.
          f.propane = prospect() && f.propane === v ? "" : v;
        }
        render();
        return;
      }
      var btn = e.target.closest("[data-action]");
      if (!btn || btn.disabled) return;
      var i = +btn.getAttribute("data-i");
      switch (btn.getAttribute("data-action")) {
        case "nc-close": if (opts.onClose) opts.onClose(); break;
        case "nc-create": requestCreate(); break;
        case "nc-confirm-yes": create(); break;
        case "nc-confirm-no": st.confirm = false; st.error = ""; render(); break;
        case "nc-add-email": f.emails.push(""); render(); focusId("nc-email-" + (f.emails.length - 1)); break;
        case "nc-del-email": f.emails.splice(i, 1); render(); break;
        case "ph-add": case "ph-del": case "ph-primary": {
          var focus = cuPhoneRowAction(btn.getAttribute("data-action"), i, f.phones, phoneErr);
          if (st.check) resetCheck();
          render();
          var pf = focus && root.querySelector(".fop-nc__phones " + focus);
          if (pf) pf.focus();
          break;
        }
        case "nc-billto-change": st.billTo = null; resetCheck(); render(); focusId("nc-billto-search"); break;
        case "nc-reload-options": loadOptions(); break;
        case "nc-retry-check": resetCheck(); requestCreate(); break;
        case "nc-skip-address": st.skipAddress = true; nextStep(); break;
        case "nc-keep-address": st.keepAddress = true; nextStep(); break;
        case "nc-dup-ok": st.dupOk = true; nextStep(); break;
        case "nc-use-sug": {
          var s = st.check.address.suggestion;
          var cities = s.cities && s.cities.length ? s.cities : [s.city];
          f.address = s.address || f.address;
          f.address2 = s.address2 != null ? s.address2 : f.address2;
          f.city = cities[i] || s.city || f.city;
          if (s.state) f.state = String(s.state).toUpperCase();
          if (s.zip) f.zip = s.zip;
          resetCheck();
          requestCreate();
          break;
        }
      }
    });
    function focusId(id) {
      var el = document.getElementById(id);
      if (el) el.focus();
    }

    if (!embedded) document.title = "Fairbank | " + (lockedBillTo ? "New Ship-To" : "New Customer");
    render();
    loadOptions();
    if (lockedBillTo) loadBillTo(lockedBillTo);
    if (embedded) focusId("nc-name");
    // The phone parser (libphonenumber) loads in the background; the
    // country pickers show once it is in. Without it the rows still work
    // with the plain 7-digit check.
    cuLoadPhoneLib().then(function (lib) {
      cuPhoneRegions(lib);
      cuSetPhoneRegions(f.phones);
      if (!st.done) render();
    }).catch(function () { /* plain check */ });
    return {
      // Anything typed or picked, and not created yet (or being created).
      dirty: function () {
        if (st.done) return false;
        if (st.creating) return true;
        return !!(trim(f.name) || trim(f.domain) || (f.kind && !lockedBillTo) || f.flags.length || trim(f.address) || trim(f.address2) || trim(f.city) ||
          f.state || trim(f.zip) || f.propane || f.industry || trim(f.description) || st.billTo ||
          f.emails.some(trim) || f.phones.some(function (p) { return trim(p.number) || trim(p.label); }));
      },
    };
  }

  // ── Customers (2026-11-26) ───────────────────────────────────────────────
  // customers/index.html (<main data-page="customers" data-base="../">). A
  // table of HubSpot customers in the format of the ProfitPad CRM's
  // ObjectTable: title row with the count and Create customer, a toolbar
  // with the search box and the All / My customers toggle, then one framed
  // grid. Rows come from e-order-placement/customers (HubSpot search, 100 a
  // page, HubSpot's page size); Load more adds the next 100. Column headers
  // sort on the server (Owner is not sortable: HubSpot would sort by owner
  // id). A row opens a panel on the right with the same properties plus the
  // price class, Place order and the price class change form.
  var CUSTOMERS_API = N8N + "e-order-placement/customers";
  // The customer panel's Emails tab (2026-11-30): ?hs_id= (list) or
  // ?email_id= (one email with its body). n8n-flows/customer-emails.json.
  var CUSTOMER_EMAILS_API = N8N + "e-order-placement/customer-emails";
  // HubSpot contacts (2026-12-07): ?hs_company_id= (the customer panel's
  // Contacts tab) or the admin Contacts table's list. Answered from the
  // warehouse copy (hs_contacts, refreshed every 15 minutes by the
  // hs contacts sync flow). n8n-flows/contacts-list.json.
  var CONTACTS_API = N8N + "e-order-placement/contacts";
  var PRICE_CLASS_FORM = "https://n8n.fairbankequipment.com/form/price-class-change";
  // The E customer id, Bill To / Ship To and AG / LP are pills before the
  // name (2026-11-26, on request), so none has a column of its own.
  var CU_COLUMNS = [
    { key: "name", label: "Customer name", sort: "name" },
    // Address (2026-11-26, on request): HubSpot's address, city, state, zip;
    // not sortable.
    { key: "address", label: "Address" },
    // Home branch (2026-11-26, on request): HubSpot e_home_branch (Eclipse
    // homeBranch, written by E Customers → HS); not sortable.
    { key: "branch", label: "Home branch" },
    { key: "owner", label: "Owner" },
    { key: "deals", label: "# Orders", sort: "deals", num: true },
    { key: "modified", label: "Last modified", sort: "modified" },
    { key: "created", label: "Create date", sort: "created" },
  ];

  // "16 - Salinas" from a branch id (BRANCHES); the bare id when the name is
  // not known; "" when there is none.
  function cuBranch(id) {
    id = String(id == null ? "" : id).trim();
    if (!id) return "";
    var known = BRANCHES.filter(function (b) { return b[0] === id; })[0];
    return known ? id + " - " + known[1] : id;
  }

  // The name up to the first " - " (HubSpot's composite name is
  // "Acme - Bill/Ship - AG - Wichita, KS - 123"). A name that starts with
  // the dash ("- Prospect") keeps the rest.
  function cuShortName(name) {
    var s = String(name || "").trim().replace(/^-\s*/, "");
    return s.split(" - ")[0].trim();
  }

  // "AG" or "LP" from the composite name (E Customers → HS writes LP for
  // Eclipse customer type PROPANE, else AG); "" when it is not there.
  function cuKind(name) {
    var m = String(name || "").match(/\s-\s(AG|LP)\s-\s/);
    return m ? m[1] : "";
  }

  // Pills: Bill To (teal) and Ship To (purple), AG / LP, the E customer id.
  // Short everywhere (2026-12-03, on request: first the Sales Blitz list,
  // then "everywhere actually, except for at the top of the card"): "Bill",
  // "Ship", and "B" / "S" on the split pill; the tooltip keeps the full
  // words. full: the customer card's header, which keeps "Bill To",
  // "Ship To" and "Bill | Ship".
  function cuFlagPills(flag, full) {
    var parts = String(flag || "").split(";");
    var bill = parts.indexOf("bill_to") !== -1, ship = parts.indexOf("ship_to") !== -1;
    if (!full) {
      if (bill && ship) {
        return '<span class="fcu-pill fcu-pill--both" title="Bill To / Ship To">' +
          '<span class="fcu-pill__half fcu-pill--bill">B</span><span class="fcu-pill__half fcu-pill--ship">S</span></span>';
      }
      if (bill) return '<span class="fcu-pill fcu-pill--bill" title="Bill To">Bill</span>';
      if (ship) return '<span class="fcu-pill fcu-pill--ship" title="Ship To">Ship</span>';
      return "";
    }
    // Both: one pill split in two, "Bill" on teal and "Ship" on purple
    // (2026-11-26, on request).
    if (bill && ship) {
      return '<span class="fcu-pill fcu-pill--both" title="Bill To / Ship To">' +
        '<span class="fcu-pill__half fcu-pill--bill">Bill</span><span class="fcu-pill__half fcu-pill--ship">Ship</span></span>';
    }
    if (bill) return '<span class="fcu-pill fcu-pill--bill">Bill To</span>';
    if (ship) return '<span class="fcu-pill fcu-pill--ship">Ship To</span>';
    return "";
  }
  function cuKindPill(kind) {
    return kind ? '<span class="fcu-pill fcu-pill--' + kind.toLowerCase() + '">' + kind + "</span>" : "";
  }
  function cuIdPill(id) {
    return id ? '<span class="fcu-pill fcu-pill--id" title="E customer ID">' + esc(id) + "</span>" : "";
  }

  // HubSpot's billto_shipto_flag ("bill_to;ship_to") as words.
  function cuFlagText(flag) {
    var parts = String(flag || "").split(";");
    var out = [];
    if (parts.indexOf("bill_to") !== -1) out.push("Bill to");
    if (parts.indexOf("ship_to") !== -1) out.push("Ship to");
    return out.join(" / ");
  }

  // "123 Main St, Suite 4, Wichita, KS 67202" from the row's address fields;
  // "" when HubSpot has none.
  function cuAddress(r) {
    var cityLine = [r.city, [r.state, r.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    return [r.address, r.address2, cityLine].filter(Boolean).join(", ");
  }
  // The address for Google Maps links (2026-12-08, user report: customers
  // 52253 and 52254 have "DBA RICE TRUCKING & REPAIR" in address2, and Google
  // Maps could not find "7471 REESE RD, DBA RICE ..., SACRAMENTO, ..."). One
  // street line only, like the sales-blitz/legs flow: address, or address2
  // when address has no house number and address2 starts with one.
  function cuMapAddress(r) {
    var a = String(r.address || "").trim(), a2 = String(r.address2 || "").trim();
    var street = !/\d/.test(a) && /^\d/.test(a2) ? a2 : a;
    var cityLine = [r.city, [r.state, r.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    return [street, cityLine].filter(Boolean).join(", ");
  }
  function cuIsBill(r) { return String(r.billto_shipto_flag || "").split(";").indexOf("bill_to") !== -1; }
  function cuIsShip(r) { return String(r.billto_shipto_flag || "").split(";").indexOf("ship_to") !== -1; }

  function cuDate(iso, withTime) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var o = { month: "short", day: "numeric", year: "numeric" };
    if (withTime) { o.hour = "numeric"; o.minute = "2-digit"; }
    return d.toLocaleString("en-US", o);
  }

  // The Eclipse name inside HubSpot's composite name
  // ("Acme - Bill/Ship - AG - Wichita, KS - 123" → "Acme"), for the price
  // class change form. Names that do not follow the pattern pass through.
  function cuPlainName(name) {
    return String(name || "").replace(/\s+-\s+(Bill\/Ship|Bill|Ship)\s+-\s+(AG|LP)\s+-\s+.*$/, "").trim();
  }

  // ── Phones: cards instead of the table (2026-11-26, on request: "on
  // mobile, handle this the same way it's handled in the profitpad crm") ──
  // Like the CRM's ObjectTable.tsx below 768px: each row is a card (the name
  // as the title, then at most CU_CARD_FIELDS of the other columns as label
  // and value, blanks left out), and the column headers are replaced by a
  // Sort menu button next to the search box. Used by Customers and Users.
  var CU_PHONE_MQ = window.matchMedia ? window.matchMedia("(max-width: 767px)") : null;
  var CU_CARD_FIELDS = 5;
  function cuIsPhone() { return !!(CU_PHONE_MQ && CU_PHONE_MQ.matches); }

  // Keyboard on the Customers and Orders tables (2026-11-26, on request:
  // "when i press enter after being in the searchbar, have it go [to the
  // first row], then i can use the arrow keys to nav up and down").
  // Enter in the search box runs the search at once (no 350ms wait) and
  // focuses the first row's name button (the phone card on phones) once the
  // list is there; ↑ / ↓ move between rows, ↑ on the first goes back to the
  // search box, and Enter opens the row (the button's own click).
  // Returns { enter(pending), loaded() }: the page calls enter() from the
  // box's Enter (pending: a load is still to answer) and loaded() after
  // each load's final render.
  function cuRowKeys(root, qBox) {
    var want = false;
    function rows() {
      return Array.prototype.filter.call(root.querySelectorAll("[data-open]"), function (el) {
        return el.offsetParent !== null;
      });
    }
    function show(el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); }
    function focusFirst() { var r = rows()[0]; if (r) show(r); }
    root.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      var t = e.target;
      if (!t.hasAttribute || !t.hasAttribute("data-open")) return;
      var list = rows();
      var i = list.indexOf(t);
      if (i < 0) return;
      e.preventDefault();
      if (e.key === "ArrowUp" && i === 0) { qBox.focus(); return; }
      show(list[Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]);
    });
    return {
      enter: function (pending) { if (pending) want = true; else { want = false; focusFirst(); } },
      loaded: function () { if (want) { want = false; focusFirst(); } },
    };
  }

  // items: [{ attrs, picked, title, pills, fields: [{ label, text }] }].
  // attrs carries the same data-row / data-user and data-open as the table
  // row, so the page's click, highlight and focus code works on both.
  function cuCardsHtml(items) {
    return '<ul class="fcu-cards">' + items.map(function (it) {
      var fields = it.fields.filter(function (f) { return f.text !== "" && f.text != null; }).slice(0, CU_CARD_FIELDS);
      return "<li><button type=\"button\" class=\"fcu-card" + (it.picked ? " fcu-picked" : "") + "\" " + it.attrs + ">" +
        '<span class="fcu-card__title">' + esc(it.title || "--") + "</span>" +
        (it.pills ? '<span class="fcu-card__pills">' + it.pills + "</span>" : "") +
        fields.map(function (f) {
          return '<span class="fcu-card__field"><span class="fcu-card__lbl">' + esc(f.label) + "</span>" +
            '<span class="fcu-card__val">' + esc(f.text) + "</span></span>";
        }).join("") + "</button></li>";
    }).join("") + "</ul>";
  }

  // The Sort button and its menu, placed right after the search box (shown
  // on phones only, by CSS).
  function cuSortBtnHtml() {
    return '<div class="fcu-sortwrap"><button type="button" class="fcu-sortbtn" data-action="sortmenu" aria-label="Sort" aria-haspopup="menu" aria-expanded="false">' +
      lucideIcon("arrowUpDown") + "</button>" +
      '<div class="fcu-menu" role="menu" data-cell="sortmenu" hidden></div></div>';
  }
  // Owner picker (2026-11-26, on request: "on both the customer and deal
  // tables, enable filtering by a specific owner"): a dropdown right of the
  // My / All switch. Picking an owner sends owner_id (the flows then ignore
  // owner=mine) and leaves My / All unpressed; My or All clears it. "none"
  // is records with no owner. The names come from the flows' owners list.
  // Owners left out of the picker (2026-11-26, on request), by HubSpot owner
  // id; their records still show their name in the Owner column.
  var CU_OWNER_HIDDEN = {
    "76188148": "Chris Becher (second owner record)",
    "574803857": "Darrin Cox", "92225903": "Lon Jennings", "574788460": "Trey Johnson",
    "87320868": "Accounting mailbox", "79027028": "Joshua Koh",
    "61506501": "Vitaly Kan", "2063410762": "Mia Shappee", "592340251": "Scott DePriest",
    "8327737": "Marissa Lambrecht", "84799184": "Leslie Roach", "7941844": "Jaime Brown",
    "97167735": "Holli McCormick", "2957904": "Greg Brown",
    "95186470": "Fairbank's Customer Agent", "735684988": "Digital (agency mailbox)",
    "82005309": "Dharmendra Deval",
  };
  // blankLabel: the "no owner picked" option, "Pick an owner" unless given
  // (the Executive Dash says "All deals").
  function cuOwnerSelectHtml(blankLabel) {
    return '<select class="fop-input fcu-owner" data-cell="owner" aria-label="Owner"><option value="">' + esc(blankLabel || "Pick an owner") + "</option></select>";
  }
  // My / All toggle and owner picker in one wrapper (2026-12-02, on request:
  // "Mine|All|Pick v" on phones). Desktop: .fcu-who is display: contents,
  // so the layout is as before. Phones: one segmented control, the picker
  // its third part, labelled "Pick" until an owner is picked (cuPickLabel()).
  // Customers and Project Harvest.
  var CU_NARROW = window.matchMedia ? window.matchMedia("(max-width: 767px)") : null;
  function cuWhoHtml() {
    return '<div class="fcu-who"><div class="fcu-toggle" role="group" aria-label="Whose customers">' +
      '<button type="button" data-owner="mine"><span class="fcu-who__lg">My customers</span><span class="fcu-who__sm">Mine</span></button>' +
      '<button type="button" data-owner="all"><span class="fcu-who__lg">All owners</span><span class="fcu-who__sm">All</span></button></div>' +
      cuOwnerSelectHtml() + "</div>";
  }
  function cuPickLabel(sel, blankLabel) {
    return !blankLabel && CU_NARROW && CU_NARROW.matches && sel.closest(".fcu-who") ? "Pick" : (blankLabel || "Pick an owner");
  }
  // Crossing the phone width relabels the blank option in place.
  if (CU_NARROW && CU_NARROW.addEventListener) {
    CU_NARROW.addEventListener("change", function () {
      document.querySelectorAll(".fcu-who select").forEach(function (sel) {
        if (sel.options[0]) sel.options[0].textContent = cuPickLabel(sel);
      });
    });
  }
  function cuPaintOwners(root, owners, ownerId, blankLabel) {
    var sel = root.querySelector('[data-cell="owner"]');
    if (!sel) return;
    var list = (owners || []).filter(function (o) { return !CU_OWNER_HIDDEN.hasOwnProperty(o.id); });
    // A ?owner_id= from the URL before the list arrives, or an owner HubSpot
    // no longer lists, still shows as picked.
    if (ownerId && ownerId !== "none" && !list.some(function (o) { return o.id === ownerId; })) {
      list.unshift({ id: ownerId, name: "Owner " + ownerId });
    }
    var html = '<option value="">' + esc(cuPickLabel(sel, blankLabel)) + '</option><option value="none">No owner</option>' +
      list.map(function (o) { return '<option value="' + esc(o.id) + '">' + esc(o.name) + "</option>"; }).join("");
    if (sel.getAttribute("data-html") !== html) { sel.innerHTML = html; sel.setAttribute("data-html", html); }
    sel.value = ownerId || "";
    sel.classList.toggle("fcu-owner--on", !!ownerId);
  }
  function cuDirWords(kind, dir) {
    if (kind === "date") return dir === "asc" ? "Oldest first" : "Newest first";
    if (kind === "num") return dir === "asc" ? "Fewest first" : "Most first";
    return dir === "asc" ? "A to Z" : "Z to A";
  }
  // opts: [{ sort, label, kind }]. Its buttons carry data-sort, so the
  // page's own sort handler runs (same column: flip; new column: its
  // default direction), as a header click does.
  function cuPaintSortMenu(root, opts, sort, dir) {
    var menu = root.querySelector('[data-cell="sortmenu"]');
    if (!menu) return;
    menu.innerHTML = '<div class="fcu-menu__lbl">Sort by</div>' + opts.map(function (o) {
      var on = o.sort === sort;
      return '<button type="button" role="menuitem" data-sort="' + esc(o.sort) + '"' + (on ? ' class="fcu-menu__on"' : "") + ">" +
        '<span class="fcu-menu__t">' + esc(o.label) + "</span>" +
        (on ? '<span class="fcu-menu__dir">' + lucideIcon(dir === "asc" ? "arrowUp" : "arrowDown") + esc(cuDirWords(o.kind, dir)) + "</span>" : "") +
        "</button>";
    }).join("");
  }
  // The menu opens from its button and closes on any other click (after
  // the page's handler has sorted) or Escape. Crossing the 768px line
  // re-renders, so the table and the cards swap live.
  function cuBindPhone(root, rerender) {
    var btn = root.querySelector('[data-action="sortmenu"]');
    var menu = root.querySelector('[data-cell="sortmenu"]');
    function setOpen(open) {
      if (!menu) return;
      menu.hidden = !open;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    }
    document.addEventListener("click", function (e) {
      if (!menu) return;
      if (e.target.closest && e.target.closest('[data-action="sortmenu"]')) setOpen(menu.hidden);
      else if (!menu.hidden) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu && !menu.hidden) { e.preventDefault(); setOpen(false); btn.focus(); }
    });
    // Re-render only when the phone state flips. Window resize is watched
    // too, since the media query's change event was seen to be skipped once
    // in testing (browser pane device emulation).
    var wasPhone = cuIsPhone();
    function check() {
      var p = cuIsPhone();
      if (p === wasPhone) return;
      wasPhone = p;
      setOpen(false);
      rerender();
    }
    if (CU_PHONE_MQ) {
      if (CU_PHONE_MQ.addEventListener) CU_PHONE_MQ.addEventListener("change", check);
      else if (CU_PHONE_MQ.addListener) CU_PHONE_MQ.addListener(check);
    }
    window.addEventListener("resize", check);
  }

  // ── Customer panel (shared, 2026-11-26) ──────────────────────────────────
  // The Customers table's right panel, its Orders / New ship-to panel (order
  // placement in a frame), Bill to / Ship-to links, Back / Forward handling,
  // keys and URL sync, moved out of initCustomers() so the Project Harvest
  // reports open a customer the same way (on request: "when i click on a
  // customer in project harvest, it should behave the same way as the larger
  // customers table"). It adds the two <aside>s to root. r is a row from
  // e-order-placement/customers.
  // hooks (all optional):
  //   indexOf(r)  the row's data-row index in the table now shown, or -1
  //               (marks the picked row; Close focuses its name again)
  //   reset()     the panel is about to show a customer or close: drop
  //               any other content (Customers: the New customer form);
  //               returns true when that content was showing
  //   busy()      true while Escape must not close the panel
  //   leave()     false to stay (Back asks first when a form is half filled)
  //   closed(wasOther, fromForm)  after closing; true when it set focus
  // ── Customer panel edits (2026-11-27, on request: "couple properties that
  // should be editable for customers") ──
  // Description, Industry, Project Harvest customer type and Phones are
  // edited in place in the panel and saved one at a time through
  // e-order-placement/customer-update (n8n-flows/customer-update.json),
  // which any signed-in rep may call.
  var CU_UPDATE_API = N8N + "e-order-placement/customer-update";
  // HubSpot's project_harvest___new_prospect options (read 2026-11-27).
  var CU_PH_TYPES = [
    { value: "Equipment Prospect", label: "Equipment Prospect" },
    { value: "Parts Prospect", label: "Parts Prospect" },
    { value: "Exclude from PH", label: "Exclude from PH" },
    { value: "new_customer", label: "New Customer" },
  ];
  // Phones work like ProfitPad CRM's multi-value phone field: a list, the
  // first is the primary, each with an optional label (Cell, Landline, Work
  // or any text up to 40 characters). In HubSpot they are all_phones, one
  // per line, "<number> (<label>)", primary first (the shape E Customers →
  // HS writes from Eclipse), and phone, the primary as +1XXXXXXXXXX.
  // Numbers show as the CRM shows them: "+1 316-213-1089 ext9". Keep
  // cuPhoneDisplay() in step with phoneDisplay() in customer-update.json.
  var CU_PHONE_LABELS = ["Cell", "Landline", "Work"];
  function cuSplitExt(raw) {
    var t = String(raw || "").trim().replace(/[×✕✖]/g, " x ");
    var m = t.match(/^(.*?)\s*(?:ext\.?|extension|x|#)\s*(\d{1,10})\s*$/i);
    return m ? { main: m[1].trim(), ext: m[2] } : { main: t, ext: "" };
  }
  function cuPhoneDisplay(raw) {
    var p = cuSplitExt(raw);
    var d = p.main.replace(/\D/g, "");
    var plus = p.main.charAt(0) === "+";
    var s;
    if (d.length === 10 && !plus) s = "+1 " + d.slice(0, 3) + "-" + d.slice(3, 6) + "-" + d.slice(6);
    else if (d.length === 11 && d.charAt(0) === "1" && (!plus || !/[\s-]/.test(p.main))) s = "+1 " + d.slice(1, 4) + "-" + d.slice(4, 7) + "-" + d.slice(7);
    // Already formatted with its country code (libphonenumber's
    // INTERNATIONAL, e.g. "+44 20 7946 0958"): kept as is.
    else if (plus) s = p.main.replace(/\s+/g, " ");
    else s = p.main;
    return s + (p.ext ? " ext" + p.ext : "");
  }
  // Same number whatever the punctuation (the CRM's phoneKey).
  function cuPhoneKey(raw) {
    return cuPhoneDisplay(raw).toLowerCase().replace(/ext/, "x").replace(/[^\dx+]/g, "");
  }

  // ── Phone parser (2026-11-27, on request: "install the phone number
  // parser like in the profitpad crm. remember to only parse on blur") ──
  // Google's libphonenumber, the same package and version the CRM's API
  // uses (google-libphonenumber 3.2.47, its browser build copied into
  // vendor/), loaded the first time a phone editor opens. cuPhoneCheck() is
  // the CRM's checkPhone() (api/src/phone.ts): a number typed without + is
  // read in the picked country, then shown as INTERNATIONAL
  // ("+1 613-222-0328 ext9"). The country picker is the CRM's
  // (web/src/public/phone-regions.ts): the closed select shows the flag, its
  // list "🇨🇦 Canada +1". Default country US (the CRM's is CA).
  var CU_PHONE_REGION = "US";
  var CU_PHONE_LIB = "vendor/google-libphonenumber-3.2.47.js";
  var cuPhoneLibWait = null;
  var cuPhoneRegionList = null;
  function cuLoadPhoneLib() {
    if (window.libphonenumber) return Promise.resolve(window.libphonenumber);
    if (!cuPhoneLibWait) {
      cuPhoneLibWait = new Promise(function (resolve, reject) {
        var app = document.getElementById("app");
        var s = document.createElement("script");
        s.src = ((app && app.getAttribute("data-base")) || "") + CU_PHONE_LIB;
        s.onload = function () { window.libphonenumber ? resolve(window.libphonenumber) : reject(new Error("The phone parser did not load.")); };
        s.onerror = function () { reject(new Error("The phone parser did not load.")); };
        document.head.appendChild(s);
      });
      cuPhoneLibWait.catch(function () { cuPhoneLibWait = null; });
    }
    return cuPhoneLibWait;
  }
  // { valid, display, value (E.164 + "ext9"), region, reason }
  function cuPhoneCheck(lib, input, region) {
    var util = lib.PhoneNumberUtil.getInstance();
    var bad = function (reason) { return { valid: false, reason: reason }; };
    var raw = String(input || "").trim().replace(/\s*[×✕✖]\s*/g, " x ");
    if (!raw) return bad("the number is empty");
    if (raw.length > 64) return bad("the number is too long");
    var n;
    try { n = util.parse(raw, region || CU_PHONE_REGION); } catch (e) { return bad("this does not look like a phone number"); }
    if (!util.isValidNumber(n)) {
      var V = lib.PhoneNumberUtil.ValidationResult;
      var why = {};
      why[V.INVALID_COUNTRY_CODE] = "the country code is not valid";
      why[V.TOO_SHORT] = "the number is too short";
      why[V.TOO_LONG] = "the number is too long";
      why[V.INVALID_LENGTH] = "the number has the wrong length";
      return bad(why[util.isPossibleNumberWithReason(n)] || "this is not a valid phone number");
    }
    var ext = n.getExtension() || "";
    var bare = n.clone();
    bare.clearExtension();
    var F = lib.PhoneNumberFormat;
    return {
      valid: true,
      display: util.format(bare, F.INTERNATIONAL) + (ext ? " ext" + ext : ""),
      value: util.format(bare, F.E164) + (ext ? "ext" + ext : ""),
      region: util.getRegionCodeForNumber(n) || null,
      reason: null,
    };
  }
  // Every region the library knows: { region, code, main, name, flag },
  // the default first, then by name (Intl.DisplayNames).
  function cuPhoneRegions(lib) {
    if (cuPhoneRegionList) return cuPhoneRegionList;
    var util = lib.PhoneNumberUtil.getInstance();
    var names = null;
    try { names = new Intl.DisplayNames(undefined, { type: "region" }); } catch (e) { names = null; }
    var flag = function (r) {
      return /^[A-Z]{2}$/.test(r) && String.fromCodePoint ? String.fromCodePoint(0x1f1e6 + r.charCodeAt(0) - 65, 0x1f1e6 + r.charCodeAt(1) - 65) : "";
    };
    var list = util.getSupportedRegions().map(function (region) {
      var code = util.getCountryCodeForRegion(region);
      var name = region;
      try { name = (names && names.of(region)) || region; } catch (e) { name = region; }
      return { region: region, code: code, main: util.getRegionCodeForCountryCode(code) === region, name: name, flag: flag(region) };
    });
    list.sort(function (a, b) {
      return a.region === CU_PHONE_REGION ? -1 : b.region === CU_PHONE_REGION ? 1 : a.name.localeCompare(b.name);
    });
    cuPhoneRegionList = list;
    return list;
  }
  // A number typed without + gets the picked country's code in front.
  function cuComposePhone(text, region) {
    var t = String(text || "").trim();
    if (!t || t.charAt(0) === "+" || !region) return t;
    var r = (cuPhoneRegionList || []).filter(function (x) { return x.region === region; })[0];
    return r ? "+" + r.code + " " + t : t;
  }
  // ── Phone rows editor, shared by the Customers panel's Phones editor and
  // the New customer form's Contact card (2026-11-27, on request: "should be
  // able to add a phone number when creating a customer, both for eclipse
  // and not"). rows: [{ number, label, custom, region, regionTouched }],
  // the first is the primary; rowErr: { <index>: message }, changed in
  // place. Each row: country picker + number (one group; leaving both is
  // the blur that parses), the CRM's compact label picker, star, trash. ──
  function cuNewPhoneRow() {
    return { number: "", label: "", custom: false, region: cuPhoneRegionList ? CU_PHONE_REGION : "" };
  }
  // Each row's country: from its +code, else the default (the CRM's
  // regionForNumber); rows that already have one keep it.
  function cuSetPhoneRegions(rows) {
    if (!cuPhoneRegionList) return;
    rows.forEach(function (p) { if (!p.region) p.region = cuRegionForNumber(p.number, CU_PHONE_REGION) || CU_PHONE_REGION; });
  }
  // idp: an id prefix for the inputs (the New customer form re-renders and
  // puts focus back by id); "" for none.
  function cuPhoneRowsHtml(rows, rowErr, dis, idp) {
    var id = function (what, i) { return idp ? ' id="' + idp + what + "-" + i + '"' : ""; };
    return rows.map(function (p, i) {
      var labelBox = p.custom
        ? '<input class="fop-input fcu-ph__label"' + id("label", i) + ' data-ed="label" data-i="' + i + '" value="' + esc(p.label) + '" placeholder="Label" maxlength="40" aria-label="Custom label"' + dis + ">"
        : '<select class="fop-input fcu-ph__label"' + id("labelpick", i) + ' data-ed="labelpick" data-i="' + i + '" aria-label="Label"' + dis + ">" +
          '<option value="">No label</option>' +
          CU_PHONE_LABELS.map(function (l) { return '<option value="' + l + '"' + (p.label === l ? " selected" : "") + ">" + l + "</option>"; }).join("") +
          '<option value="__custom">Custom…</option></select>';
      var primary = i === 0;
      // Country picker (once the parser has loaded): the flag closed,
      // "🇨🇦 Canada +1" in the list (data-list-label, dropdown.js).
      var country = cuPhoneRegionList
        ? '<select class="fop-input fcu-ph__country"' + id("country", i) + ' data-ed="country" data-i="' + i + '" aria-label="Country"' + dis + ">" +
          cuPhoneRegionList.map(function (r) {
            return '<option value="' + r.region + '"' + (r.region === p.region ? " selected" : "") +
              ' data-list-label="' + esc((r.flag + " " + r.name + " +" + r.code).trim()) + '">' + esc(r.flag || r.region) + "</option>";
          }).join("") + "</select>"
        : "";
      return '<div class="fcu-ph">' +
        '<div class="fcu-ph__group" data-i="' + i + '">' + country +
        '<input class="fop-input fcu-ph__num' + (rowErr[i] ? " fop-input--err" : "") + '"' + id("num", i) + ' data-ed="number" data-i="' + i + '" type="tel" value="' + esc(p.number) + '" placeholder="888-234-5678 ext9" maxlength="64" aria-label="Phone number"' + dis + ">" +
        "</div>" +
        labelBox +
        '<button type="button" class="fcu-ph__btn' + (primary ? " fcu-ph__btn--on" : "") + '" data-action="ph-primary" data-i="' + i + '"' +
          (primary || !p.number.trim() || dis ? " disabled" : "") + ' title="' + (primary ? "Primary" : "Make primary") + '" aria-label="' + (primary ? "Primary" : "Make primary") + '">' + lucideIcon("star") + "</button>" +
        '<button type="button" class="fcu-ph__btn" data-action="ph-del" data-i="' + i + '" title="Remove" aria-label="Remove phone"' + dis + ">" + lucideIcon("trash2") + "</button>" +
        "</div>" + '<div class="fcu-ed__err" data-ph-err="' + i + '" role="alert"' + (rowErr[i] ? "" : " hidden") + ">" + esc(rowErr[i] || "") + "</div>";
    }).join("");
  }
  // The CRM's check on blur: when focus leaves a row's number and country
  // picker (not when it moves between them), the number is parsed; a
  // valid one is shown formatted and its country picked, an invalid one
  // gets a message under the row. Updated in place, not redrawn, so a
  // click on Save / Create that caused the blur still lands.
  function cuCheckPhoneRow(root, rows, rowErr, i) {
    if (!window.libphonenumber || !cuPhoneRegionList) return;
    var p = rows[i];
    if (!p) return;
    var row = root.querySelector('.fcu-ph__group[data-i="' + i + '"]');
    var input = row && row.querySelector('[data-ed="number"]');
    var errEl = root.querySelector('[data-ph-err="' + i + '"]');
    var setErr = function (msg) {
      if (msg) rowErr[i] = msg; else delete rowErr[i];
      if (input) input.classList.toggle("fop-input--err", !!msg);
      if (errEl) { errEl.textContent = msg || ""; errEl.hidden = !msg; }
    };
    var composed = cuComposePhone(p.number, p.region);
    if (!composed) { setErr(""); return; }
    var res = cuPhoneCheck(window.libphonenumber, composed, p.region);
    if (!res.valid) { setErr("Not a valid phone number" + (res.reason ? " (" + res.reason + ")" : "")); return; }
    p.number = res.display;
    if (input) input.value = res.display;
    if (res.region && cuPhoneRegionList.some(function (r) { return r.region === res.region; })) {
      p.region = res.region;
      var sel = row.querySelector('[data-ed="country"]');
      if (sel) sel.value = res.region;
    }
    setErr("");
  }
  // The rows to send, or row errors. With the parser: the CRM's check
  // (valid number, shown formatted) and no number twice; if it could not
  // load: at least 7 digits, as the flows check. list: [{ number, label }].
  function cuPhonesToSave(rows) {
    var errs = {};
    var seen = {};
    var out = [];
    var lib = window.libphonenumber && cuPhoneRegionList ? window.libphonenumber : null;
    rows.forEach(function (p, i) {
      var n = p.number.trim();
      if (!n) return;
      var key;
      if (lib) {
        var res = cuPhoneCheck(lib, cuComposePhone(n, p.region), p.region);
        if (!res.valid) { errs[i] = "Not a valid phone number" + (res.reason ? " (" + res.reason + ")" : ""); return; }
        n = res.display;
        key = res.value;
      } else {
        if (cuSplitExt(n).main.replace(/\D/g, "").length < 7) { errs[i] = "Not a valid phone number."; return; }
        key = cuPhoneKey(n);
      }
      if (seen[key]) { errs[i] = "This number is already listed."; return; }
      seen[key] = true;
      out.push({ number: n, label: cuPhoneLabel(p.label) });
    });
    return { list: out, errs: errs };
  }
  // An input / change event in the rows. Returns null when it is not a
  // phone field, else { focus } when the rows must be redrawn (Custom…
  // picked; focus is the selector to focus), else {}.
  function cuPhoneRowInput(ev, rows, rowErr, root) {
    var t = ev.target;
    var f = t.getAttribute && t.getAttribute("data-ed");
    if (!f || f === "value") return null;
    var i = +t.getAttribute("data-i");
    var p = rows[i];
    if (!p) return null;
    if (f === "number") {
      // Typing only stores the text; it is parsed on blur (cuCheckPhoneRow).
      p.number = t.value;
      if (rowErr[i]) {
        delete rowErr[i];
        t.classList.remove("fop-input--err");
        var errEl = root.querySelector('[data-ph-err="' + i + '"]');
        if (errEl) errEl.hidden = true;
      }
      // The star needs a number.
      var star = t.closest(".fcu-ph").querySelector('[data-action="ph-primary"]');
      if (star && i > 0) star.disabled = !p.number.trim();
    } else if (f === "country") {
      p.region = t.value;
      p.regionTouched = true;
    } else if (f === "label") {
      p.label = t.value;
    } else if (f === "labelpick" && ev.type === "change") {
      if (t.value === "__custom") { p.custom = true; p.label = ""; return { focus: '[data-ed="label"][data-i="' + i + '"]' }; }
      p.label = t.value;
    }
    return {};
  }
  // + Add phone, trash, star. Returns null when act is not one of them,
  // else the selector to focus after redrawing ("" for none).
  function cuPhoneRowAction(act, i, rows, rowErr) {
    var clearErr = function () { Object.keys(rowErr).forEach(function (k) { delete rowErr[k]; }); };
    if (act === "ph-add") {
      rows.push(cuNewPhoneRow());
      return '[data-ed="number"][data-i="' + (rows.length - 1) + '"]';
    }
    if (act === "ph-del") {
      rows.splice(i, 1);
      clearErr();
      if (!rows.length) rows.push(cuNewPhoneRow());
      return "";
    }
    if (act === "ph-primary") {
      if (i > 0) { rows.unshift(rows.splice(i, 1)[0]); clearErr(); }
      return "";
    }
    return null;
  }
  // A custom label that matches a preset becomes the preset (as in the
  // CRM); the box is not redrawn, so a click on Save still lands.
  function cuPhoneLabelBlur(ev, rows) {
    var t = ev.target;
    if (!t.getAttribute || t.getAttribute("data-ed") !== "label") return false;
    var p = rows[+t.getAttribute("data-i")];
    if (!p) return false;
    p.label = cuPhoneLabel(p.label);
    if (t.value !== p.label) t.value = p.label;
    return true;
  }

  // The country to show for a +number: the current one when its code
  // matches, else the main region for that code (GB for +44).
  function cuRegionForNumber(text, current) {
    var m = /^\+(\d{1,3})/.exec(String(text || "").trim().replace(/[\s().-]/g, ""));
    if (!m || !cuPhoneRegionList) return null;
    for (var len = 3; len >= 1; len--) {
      var code = Number(m[1].slice(0, len));
      var hits = cuPhoneRegionList.filter(function (r) { return r.code === code; });
      if (hits.length) {
        return (hits.filter(function (r) { return r.region === current; })[0] ||
          hits.filter(function (r) { return r.main; })[0] || hits[0]).region;
      }
    }
    return null;
  }
  // A typed label that matches a preset becomes the preset; ( ) ; and line
  // breaks would break all_phones, so they become spaces.
  function cuPhoneLabel(raw) {
    var t = String(raw || "").replace(/[()\r\n;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    var hit = CU_PHONE_LABELS.filter(function (l) { return l.toLowerCase() === t.toLowerCase(); })[0];
    return hit || t;
  }
  // all_phones → [{ number, label }]: one per line (";" too, older data),
  // the label in the last "( )".
  function cuParsePhones(s) {
    return String(s || "").split(/\r?\n|;/).map(function (line) {
      line = line.trim();
      if (!line) return null;
      var m = line.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
      return { number: cuPhoneDisplay(m ? m[1] : line), label: m ? cuPhoneLabel(m[2]) : "" };
    }).filter(Boolean);
  }
  // As ProfitPad CRM's MultiValueTable: number left, label right in small
  // muted text, a "Primary" pill on the first when there are several.
  // Copy button (2026-12-02, on request): copies `text`; the customers
  // panel's click handler does the copying (data-action="copy").
  function cuCopyBtn(text, what) {
    return '<button type="button" class="fcu-copy" data-action="copy" data-copy="' + esc(text) + '" title="Copy ' + esc(what) + '" aria-label="Copy ' + esc(what) + '">' + lucideIcon("copy") + "</button>";
  }
  function cuPhonesHtml(list, what) {
    if (!list.length) return '<span class="fcu-empty">--</span>';
    return '<table class="fcu-mv"><tbody>' + list.map(function (p, i) {
      return "<tr><td class=\"fcu-mv__value\"><span>" + esc(p.number) + "</span>" +
        (i === 0 && list.length > 1 ? '<span class="fcu-mv__primary">Primary</span>' : "") + cuCopyBtn(p.number, what || "phone") + "</td>" +
        '<td class="fcu-mv__label">' + esc(p.label) + "</td></tr>";
    }).join("") + "</tbody></table>";
  }

  // ── Emails (2026-12-01, on request: "show the emails (below phones). and
  // can we make the emails have labels? same format as the phones, and the
  // labels need to push to eclipse") ──
  // HubSpot's company email ("Emails", the user's pick): joined with ";" as
  // E Customers → HS has always written it, each "<address> (<label>)" or
  // "<address>", primary first; line breaks are read too (all_phones'
  // shape). For an Eclipse customer the label is the Eclipse email's type
  // (customer-update.json writes Eclipse first). Rows: [{ address, label,
  // custom }], the first is the primary; same row layout as the phones.
  var CU_EMAIL_LABELS = ["Work", "Personal", "Billing"];
  var CU_EMAIL_RE = /^[^\s@;,()]+@[^\s@;,()]+\.[^\s@;,()]+$/;
  function cuEmailLabel(raw) {
    var t = String(raw || "").replace(/[()\r\n;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    var hit = CU_EMAIL_LABELS.filter(function (l) { return l.toLowerCase() === t.toLowerCase(); })[0];
    return hit || t;
  }
  function cuParseEmails(s) {
    return String(s || "").split(/\r?\n|;/).map(function (line) {
      line = line.trim();
      if (!line) return null;
      var m = line.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
      return { address: (m ? m[1] : line).trim().toLowerCase(), label: m ? cuEmailLabel(m[2]) : "" };
    }).filter(function (e) { return e && e.address; });
  }
  function cuEmailsHtml(list) {
    return cuPhonesHtml(list.map(function (e) { return { number: e.address, label: e.label }; }), "email");
  }
  function cuNewEmailRow() { return { address: "", label: "", custom: false }; }
  // Labels are read-only (2026-12-01, on request: "let's just not allow
  // saving the label then"): Eclipse refuses the email type it returns on
  // read (`Invalid Email Type "AP Email"`, execution 418403), so the editor
  // shows each row's label as text and customer-update keeps whatever type
  // Eclipse already has. The picker code (CU_EMAIL_LABELS, em-label /
  // em-labelpick in cuEmailRowInput()) stays for when the codes are known.
  function cuEmailRowsHtml(rows, rowErr, dis) {
    return rows.map(function (e, i) {
      var labelBox = e.label ? '<span class="fcu-em__label">' + esc(e.label) + "</span>" : "";
      var primary = i === 0;
      return '<div class="fcu-ph">' +
        '<div class="fcu-ph__group" data-i="' + i + '">' +
        '<input class="fop-input fcu-ph__num' + (rowErr[i] ? " fop-input--err" : "") + '" data-ed="em-address" data-i="' + i + '" type="email" value="' + esc(e.address) + '" placeholder="name@example.com" maxlength="254" autocapitalize="off" spellcheck="false" aria-label="Email address"' + dis + ">" +
        "</div>" +
        labelBox +
        '<button type="button" class="fcu-ph__btn' + (primary ? " fcu-ph__btn--on" : "") + '" data-action="em-primary" data-i="' + i + '"' +
          (primary || !e.address.trim() || dis ? " disabled" : "") + ' title="' + (primary ? "Primary" : "Make primary") + '" aria-label="' + (primary ? "Primary" : "Make primary") + '">' + lucideIcon("star") + "</button>" +
        '<button type="button" class="fcu-ph__btn" data-action="em-del" data-i="' + i + '" title="Remove" aria-label="Remove email"' + dis + ">" + lucideIcon("trash2") + "</button>" +
        "</div>" + '<div class="fcu-ed__err" data-em-err="' + i + '" role="alert"' + (rowErr[i] ? "" : " hidden") + ">" + esc(rowErr[i] || "") + "</div>";
    }).join("");
  }
  // The rows to send, or row errors: a valid address, none twice.
  function cuEmailsToSave(rows) {
    var errs = {};
    var seen = {};
    var out = [];
    rows.forEach(function (e, i) {
      var a = e.address.trim().toLowerCase();
      if (!a) return;
      if (a.length > 254 || !CU_EMAIL_RE.test(a)) { errs[i] = "Not a valid email address."; return; }
      if (seen[a]) { errs[i] = "This address is already listed."; return; }
      seen[a] = true;
      out.push({ address: a, label: cuEmailLabel(e.label) });
    });
    return { list: out, errs: errs };
  }
  // An input / change event in the rows: null when not an email field, else
  // { focus } when the rows must be redrawn (Custom… picked), else {}.
  function cuEmailRowInput(ev, rows, rowErr, root) {
    var t = ev.target;
    var f = t.getAttribute && t.getAttribute("data-ed");
    if (!f || f.indexOf("em-") !== 0) return null;
    var i = +t.getAttribute("data-i");
    var e = rows[i];
    if (!e) return null;
    if (f === "em-address") {
      e.address = t.value;
      if (rowErr[i]) {
        delete rowErr[i];
        t.classList.remove("fop-input--err");
        var errEl = root.querySelector('[data-em-err="' + i + '"]');
        if (errEl) errEl.hidden = true;
      }
      var star = t.closest(".fcu-ph").querySelector('[data-action="em-primary"]');
      if (star && i > 0) star.disabled = !e.address.trim();
    } else if (f === "em-label") {
      e.label = t.value;
    } else if (f === "em-labelpick" && ev.type === "change") {
      if (t.value === "__custom") { e.custom = true; e.label = ""; return { focus: '[data-ed="em-label"][data-i="' + i + '"]' }; }
      e.label = t.value;
    }
    return {};
  }
  // + Add email, trash, star: the selector to focus after redrawing ("" for
  // none), null when act is not one of them.
  function cuEmailRowAction(act, i, rows, rowErr) {
    var clearErr = function () { Object.keys(rowErr).forEach(function (k) { delete rowErr[k]; }); };
    if (act === "em-add") {
      rows.push(cuNewEmailRow());
      return '[data-ed="em-address"][data-i="' + (rows.length - 1) + '"]';
    }
    if (act === "em-del") {
      rows.splice(i, 1);
      clearErr();
      if (!rows.length) rows.push(cuNewEmailRow());
      return "";
    }
    if (act === "em-primary") {
      if (i > 0) { rows.unshift(rows.splice(i, 1)[0]); clearErr(); }
      return "";
    }
    return null;
  }
  // Industry options (value → label) from new-customer/options, loaded once
  // on the first panel open; until then the value shows as is.
  var cuIndustries = null;
  var cuIndustriesWait = null;
  function cuLoadIndustries() {
    if (!cuIndustriesWait) {
      cuIndustriesWait = getJson(API.newCustomerOptions, {}).then(function (d) {
        cuIndustries = d.industries || [];
        return cuIndustries;
      }).catch(function (err) {
        cuIndustriesWait = null;
        throw err;
      });
    }
    return cuIndustriesWait;
  }
  function cuOptionLabel(opts, v) {
    var o = (opts || []).filter(function (x) { return x.value === v; })[0];
    return o ? o.label : v;
  }

  function cuPanelKit(root, user, withActAs, hooks) {
    hooks = hooks || {};
    root.insertAdjacentHTML("beforeend",
      '<aside class="fcu-panel" data-cell="panel" hidden aria-label="Customer"></aside>' +
      // Orders panel (2026-11-26, on request): order placement's orders list
      // in a frame, right of the customer panel, which slides left.
      // No head bar (2026-11-26, on request): Orders again, Escape or the
      // customer panel's × close it.
      '<aside class="fcu-orders" data-cell="orders" hidden aria-label="Orders">' +
      '<iframe class="fcu-orders__frame" data-cell="orders-frame" title="Orders"></iframe></aside>');
    var panel = root.querySelector('[data-cell="panel"]');
    var kit = { panel: panel, selected: null };
    var pending = null;   // the report row whose customer is being fetched
    function indexOf(r) { return r && hooks.indexOf ? hooks.indexOf(r) : -1; }
    function reset() { return hooks.reset ? !!hooks.reset() : false; }
    function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }
    function markPicked(r) {
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var i = indexOf(r);
      var tr = i >= 0 && root.querySelector('[data-row="' + i + '"]');
      if (tr) tr.classList.add("fcu-picked");
    }

    function propHtml(label, value, html) {
      return '<div class="fcu-prop"><div class="fcu-prop__lbl">' + esc(label) + '</div><div class="fcu-prop__val">' + (html || cell(value)) + "</div></div>";
    }

    // ── Editable properties (2026-11-27, see CU_UPDATE_API) ──
    // A click on the property (or its pencil) turns it into an editor with
    // Save / Cancel; Enter saves (Cmd / Ctrl + Enter in Description), Escape
    // cancels. One property is edited at a time; each save writes only that
    // property, then shows what HubSpot now holds.
    var EDITS = {
      phones: { label: "Phones" },
      emails: { label: "Emails" },
      industry: { label: "Industry" },
      ph_type: { label: "Project Harvest customer type" },
      description: { label: "Description" },
    };
    var edit = null;   // { key, r, draft, saving, error, rowErr }
    function editViewHtml(key, r) {
      if (key === "phones") return cuPhonesHtml(cuParsePhones(r.all_phones));
      if (key === "emails") return cuEmailsHtml(cuParseEmails(r.email));
      if (key === "industry") return cell(r.industry ? cuOptionLabel(cuIndustries, r.industry) : "");
      if (key === "ph_type") return cell(r.ph_type ? cuOptionLabel(CU_PH_TYPES, r.ph_type) : "");
      return r.description ? '<span class="fcu-prop__notes">' + esc(r.description) + "</span>" : cell("");
    }
    function editPropHtml(key, r) {
      return '<div class="fcu-prop fcu-prop--edit" data-edit="' + key + '">' + editInner(key, r) + "</div>";
    }
    // While editing, Cancel and Save sit at the right of the property's
    // label line, as in the CRM (2026-11-27, on request).
    function editInner(key, r) {
      var on = edit && edit.key === key && edit.r === r;
      if (on) {
        var dis = edit.saving ? " disabled" : "";
        // .fcu-ed__ghost: the property as it was, kept in the list behind
        // while the editor card is pinned on top (phones; hidden on wider
        // screens, where the editor sits in place). 2026-11-27, on request.
        return '<div class="fcu-ed__ghost" aria-hidden="true"><div class="fcu-prop__lbl">' + esc(EDITS[key].label) + "</div>" +
          '<div class="fcu-prop__val">' + editViewHtml(key, r) + "</div></div>" +
          '<div class="fcu-ed__card">' +
          '<div class="fcu-prop__lbl fcu-ed__head"><span>' + esc(EDITS[key].label) + "</span>" +
          '<span class="fcu-ed__btns">' +
          '<button type="button" class="fcu-ed__cancel" data-action="ed-cancel"' + dis + ">Cancel</button>" +
          '<button type="button" class="fop-btn fcu-ed__save" data-action="ed-save"' + (saveBlocked() ? " disabled" : "") + ">" + (edit.saving ? "Saving…" : "Save") + "</button>" +
          "</span></div>" + editorHtml() + "</div>";
      }
      return '<div class="fcu-prop__lbl">' + esc(EDITS[key].label) +
        '<button type="button" class="fcu-prop__pen" data-action="edit-prop" aria-label="Edit ' + esc(EDITS[key].label) + '">' + lucideIcon("pencil") + "</button>" +
        "</div>" + '<div class="fcu-prop__val">' + editViewHtml(key, r) + "</div>";
    }
    function selectOpts(opts, v, none) {
      var list = (opts || []).slice();
      if (v && !list.some(function (o) { return o.value === v; })) list.unshift({ value: v, label: v });
      return '<option value="">' + esc(none) + "</option>" + list.map(function (o) {
        return '<option value="' + esc(o.value) + '"' + (o.value === v ? " selected" : "") + ">" + esc(o.label) + "</option>";
      }).join("");
    }
    function editorHtml() {
      var k = edit.key;
      var dis = edit.saving ? " disabled" : "";
      var body;
      if (k === "description") {
        body = '<textarea class="fop-input fcu-ed__text" data-ed="value" rows="4" maxlength="5000"' + dis + ">" + esc(edit.draft) + "</textarea>";
      } else if (k === "industry") {
        body = cuIndustries
          ? '<select class="fop-input" data-ed="value"' + dis + ">" + selectOpts(cuIndustries, edit.draft, "No industry") + "</select>"
          : '<div class="fcu-ed__wait">' + (edit.optsError ? '<span class="fcu-ed__err">' + esc(edit.optsError) + "</span>" : "Loading industries…") + "</div>";
      } else if (k === "ph_type") {
        // "New Customer" is not offered (2026-11-27, on request); a record
        // that already has it still shows it as its current value.
        body = '<select class="fop-input" data-ed="value"' + dis + ">" +
          selectOpts(CU_PH_TYPES.filter(function (o) { return o.value !== "new_customer" || edit.r.ph_type === "new_customer"; }), edit.draft, "None") + "</select>";
      } else if (k === "emails") {
        body = cuEmailRowsHtml(edit.draft, edit.rowErr, dis);
      } else {
        // Shared with the New customer form (cuPhoneRowsHtml()).
        body = cuPhoneRowsHtml(edit.draft, edit.rowErr, dis, "");
      }
      return '<div class="fcu-ed">' + body +
        (k === "phones" ? '<button type="button" class="fop-linkbtn fcu-ph__add" data-action="ph-add"' + dis + ">+ Add phone</button>" : "") +
        (k === "emails" ? '<button type="button" class="fop-linkbtn fcu-ph__add" data-action="em-add"' + dis + ">+ Add email</button>" : "") +
        (edit.error ? '<div class="fop-alert fop-alert--error fcu-ed__alert">' + esc(edit.error) + "</div>" : "") +
        "</div>";
    }
    // ── Unsaved changes (2026-11-27, on request: "the save button should be
    // greyed out until something changes") ──
    // editSnap(): the edit's value in a form that compares, taken when the
    // edit starts (edit.orig) and on every change. Phones: the filled rows
    // in order, number, label, and the country only when the rep picked one
    // for a number typed without +.
    function editSnap(e) {
      if (e.key === "emails") {
        return JSON.stringify(e.draft.filter(function (x) { return x.address.trim(); }).map(function (x) {
          return [x.address.trim().toLowerCase(), cuEmailLabel(x.label)];
        }));
      }
      if (e.key !== "phones") return String(e.draft == null ? "" : e.draft).trim();
      return JSON.stringify(e.draft.filter(function (p) { return p.number.trim(); }).map(function (p) {
        var n = p.number.trim();
        return [n, cuPhoneLabel(p.label), n.charAt(0) === "+" || !p.regionTouched ? "" : p.region];
      }));
    }
    function editDirty() { return !!edit && editSnap(edit) !== edit.orig; }
    function saveBlocked() { return !edit || edit.saving || !editDirty() || (edit.key === "industry" && !cuIndustries); }
    function syncSave() {
      var b = panel.querySelector('[data-action="ed-save"]');
      if (b) b.disabled = saveBlocked();
    }

    // focusSel: what to focus after. Without it, a field that had focus in
    // this property keeps it (and its caret), e.g. when the phone parser
    // finishes loading while the rep types.
    function paintEdit(key, focusSel) {
      var el = panel.querySelector('[data-edit="' + key + '"]');
      if (!el || !kit.selected) return;
      // .fcu-prop--editing: on phones the property is pinned to the top of
      // the screen until Save or Cancel (2026-11-27, on request), over a
      // backdrop (.fcu-ed-scrim, in the panel so it stacks under the card);
      // body.fcu-editing stops the panel behind from scrolling (CSS).
      var editingNow = !!(edit && edit.key === key && edit.r === kit.selected);
      el.classList.toggle("fcu-prop--editing", editingNow);
      document.body.classList.toggle("fcu-editing", editingNow);
      if (editingNow && !panel.querySelector(".fcu-ed-scrim")) panel.insertAdjacentHTML("beforeend", '<div class="fcu-ed-scrim" aria-hidden="true"></div>');
      var a = document.activeElement;
      var keep = !focusSel && a && el.contains(a) && a.getAttribute("data-ed")
        ? { sel: '[data-ed="' + a.getAttribute("data-ed") + '"]' + (a.hasAttribute("data-i") ? '[data-i="' + a.getAttribute("data-i") + '"]' : ""),
            start: a.selectionStart, end: a.selectionEnd }
        : null;
      el.innerHTML = editInner(key, kit.selected);
      var f = (focusSel || keep) && el.querySelector(focusSel || keep.sel);
      if (f) {
        f.focus();
        if (keep && keep.start != null && f.setSelectionRange) { try { f.setSelectionRange(keep.start, keep.end); } catch (e) { /* not a text box */ } }
      }
    }
    function startEdit(key) {
      var r = kit.selected;
      if (!r || !r.hs_id) return;
      if (edit && edit.saving) return;
      if (edit && edit.key !== key) { var was = edit.key; edit = null; paintEdit(was); }
      var draft = key === "phones"
        ? cuParsePhones(r.all_phones).map(function (p) { return { number: p.number, label: p.label, custom: !!p.label && CU_PHONE_LABELS.indexOf(p.label) < 0 }; })
        : key === "emails"
        ? cuParseEmails(r.email).map(function (x) { return { address: x.address, label: x.label, custom: !!x.label && CU_EMAIL_LABELS.indexOf(x.label) < 0 }; })
        : key === "ph_type" ? r.ph_type || "" : key === "industry" ? r.industry || "" : r.description || "";
      if (key === "phones" && !draft.length) draft.push(cuNewPhoneRow());
      if (key === "emails" && !draft.length) draft.push(cuNewEmailRow());
      edit = { key: key, r: r, draft: draft, saving: false, error: "", rowErr: {} };
      edit.orig = editSnap(edit);
      if (key === "phones") setPhoneRegions();
      paintEdit(key, key === "phones" ? '[data-ed="number"]' : key === "emails" ? '[data-ed="em-address"]' : '[data-ed="value"]');
      openEditList(key);
      // The parser loads in the background; the pickers show when it is in.
      if (key === "phones" && !cuPhoneRegionList) {
        cuLoadPhoneLib().then(function (lib) {
          cuPhoneRegions(lib);
          if (edit && edit.key === "phones") { setPhoneRegions(); paintEdit("phones"); }
        }).catch(function () { /* saves fall back to the plain digit check */ });
      }
      if (key === "industry" && !cuIndustries) {
        cuLoadIndustries().then(function () {
          if (edit && edit.key === "industry") { paintEdit("industry", '[data-ed="value"]'); openEditList("industry"); }
        }).catch(function (err) {
          if (edit && edit.key === "industry") { edit.optsError = "Could not load the industry list: " + err.message; paintEdit("industry"); }
        });
      }
    }
    // Industry and Project Harvest customer type: starting the edit (pencil
    // or row click) opens the dropdown's list at once, no second click
    // (2026-11-27, on request). dropdown.js draws it; without that file the
    // select just stays focused.
    function openEditList(key) {
      if (key !== "industry" && key !== "ph_type") return;
      var s = panel.querySelector('[data-edit="' + key + '"] select[data-ed="value"]');
      if (s && !s.disabled && window.FbDropdown) window.FbDropdown.open(s);
    }
    function cancelEdit() {
      if (!edit || edit.saving) return;
      var key = edit.key;
      edit = null;
      paintEdit(key);
      var pen = panel.querySelector('[data-edit="' + key + '"] [data-action="edit-prop"]');
      if (pen) pen.focus({ preventScroll: true });
    }
    function setPhoneRegions() {
      if (edit && edit.key === "phones") cuSetPhoneRegions(edit.draft);
    }
    // The CRM's check on blur (cuCheckPhoneRow(), shared).
    panel.addEventListener("focusout", function (ev) {
      var g = ev.target.closest && ev.target.closest(".fcu-ph__group");
      if (!g || !edit || edit.key !== "phones") return;
      if (ev.relatedTarget && g.contains(ev.relatedTarget)) return;
      cuCheckPhoneRow(panel, edit.draft, edit.rowErr, +g.getAttribute("data-i"));
      syncSave();
    });
    function phonesToSave() { return cuPhonesToSave(edit.draft); }
    function saveEdit() {
      if (!edit || edit.saving || !editDirty()) return;
      var e = edit;
      var props = {};
      if (e.key === "phones") {
        var ph = phonesToSave();
        e.rowErr = ph.errs;
        if (Object.keys(ph.errs).length) { e.error = ""; paintEdit("phones"); return; }
        props.phones = ph.list;
      } else if (e.key === "emails") {
        var em = cuEmailsToSave(e.draft);
        e.rowErr = em.errs;
        if (Object.keys(em.errs).length) { e.error = ""; paintEdit("emails"); return; }
        props.emails = em.list;
      } else {
        props[e.key === "ph_type" ? "project_harvest___new_prospect" : e.key] = typeof e.draft === "string" ? e.draft.trim() : e.draft;
      }
      e.saving = true;
      e.error = "";
      paintEdit(e.key);
      postJson(CU_UPDATE_API, { hs_id: e.r.hs_id, properties: props }).then(function (d) {
        var c = (d && d.customer) || {};
        ["description", "industry", "ph_type", "all_phones", "email"].forEach(function (k) { if (c[k] !== undefined) e.r[k] = c[k]; });
        if (edit === e) edit = null;
        if (kit.selected === e.r) paintEdit(e.key);
        if (hooks.saved) hooks.saved(e.r);
      }).catch(function (err) {
        e.saving = false;
        e.error = (err && err.message) || "Could not save. Nothing was changed.";
        if (edit === e && kit.selected === e.r) paintEdit(e.key);
      });
    }
    panel.addEventListener("input", onEditInput);
    panel.addEventListener("change", onEditInput);
    function onEditInput(ev) {
      var t = ev.target;
      var f = t.getAttribute && t.getAttribute("data-ed");
      if (!edit || !f) return;
      if (f === "value") { edit.draft = t.value; syncSave(); return; }
      if (edit.key === "emails") {
        var er = cuEmailRowInput(ev, edit.draft, edit.rowErr, panel);
        if (er && er.focus) paintEdit("emails", er.focus);
        setTimeout(syncSave, 0);
        return;
      }
      if (edit.key !== "phones") return;
      var res = cuPhoneRowInput(ev, edit.draft, edit.rowErr, panel);
      if (res && res.focus) paintEdit("phones", res.focus);
      setTimeout(syncSave, 0);
    }
    panel.addEventListener("focusout", function (ev) {
      if (edit && edit.key === "phones" && cuPhoneLabelBlur(ev, edit.draft)) syncSave();
      // Emails: a custom label that matches a preset becomes the preset; an
      // address is trimmed and lower-cased on blur (not redrawn, so a click
      // on Save still lands).
      if (edit && edit.key === "emails") {
        var t = ev.target;
        var f = t.getAttribute && t.getAttribute("data-ed");
        var x = edit.draft[+(t.getAttribute && t.getAttribute("data-i"))];
        if (!x) return;
        if (f === "em-label") { x.label = cuEmailLabel(x.label); if (t.value !== x.label) t.value = x.label; syncSave(); }
        if (f === "em-address") { x.address = x.address.trim().toLowerCase(); if (t.value !== x.address) t.value = x.address; syncSave(); }
      }
    });
    panel.addEventListener("keydown", function (ev) {
      if (!edit || !ev.target.closest || !ev.target.closest(".fcu-ed")) return;
      if (ev.key === "Escape") { ev.preventDefault(); cancelEdit(); return; }
      if (ev.key === "Enter" && !ev.shiftKey) {
        var ta = ev.target.tagName === "TEXTAREA";
        if (ta && !(ev.metaKey || ev.ctrlKey)) return;
        if (ev.target.tagName === "BUTTON") return;
        ev.preventDefault();
        saveEdit();
      }
    });
    // Clicks for the editor; true when handled.
    function onEditClick(e) {
      var t = e.target;
      // The backdrop behind the pinned editor (phones): closes it when
      // nothing has changed, otherwise does nothing (2026-11-27, on request).
      if (t.classList && t.classList.contains("fcu-ed-scrim")) {
        if (edit && !editDirty()) cancelEdit();
        return true;
      }
      var a = t.closest("[data-action]");
      var act = a && a.getAttribute("data-action");
      if (act === "ed-save") { saveEdit(); return true; }
      if (act === "ed-cancel") { cancelEdit(); return true; }
      if (edit && edit.key === "phones" && act && act.indexOf("ph-") === 0) {
        var focus = cuPhoneRowAction(act, +a.getAttribute("data-i"), edit.draft, edit.rowErr);
        if (focus != null) paintEdit("phones", focus || undefined);
        return true;
      }
      if (edit && edit.key === "emails" && act && act.indexOf("em-") === 0) {
        var efocus = cuEmailRowAction(act, +a.getAttribute("data-i"), edit.draft, edit.rowErr);
        if (efocus != null) { paintEdit("emails", efocus || undefined); syncSave(); }
        return true;
      }
      var prop = t.closest(".fcu-prop--edit");
      if (prop && (act === "edit-prop" || (!t.closest(".fcu-ed") && !t.closest("a")))) {
        var key = prop.getAttribute("data-edit");
        if (!(edit && edit.key === key)) startEdit(key);
        return true;
      }
      return false;
    }

    function cuCopy(b) {
      var text = b.getAttribute("data-copy") || "";
      function done(ok) {
        b.innerHTML = lucideIcon(ok ? "check" : "x");
        b.classList.add("fcu-copy--done");
        b.setAttribute("title", ok ? "Copied" : "Could not copy");
        clearTimeout(b._t);
        b._t = setTimeout(function () {
          b.innerHTML = lucideIcon("copy");
          b.classList.remove("fcu-copy--done");
          b.setAttribute("title", b.getAttribute("aria-label"));
        }, 1200);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      } else done(false);
    }

    function priceClassUrl(r) {
      var p = new URLSearchParams();
      p.set("hs_customer_id", r.hs_id || "");
      p.set("e_customer_id", r.e_customer_id || "");
      p.set("e_customer_name", cuPlainName(r.name));
      p.set("current_price_class", r.price_class || "");
      return PRICE_CLASS_FORM + "?" + p.toString().replace(/\+/g, "%20");
    }

    function headHtml(r) {
      return '<div class="fcu-panel__head"><div class="fcu-panel__titlewrap">' +
        '<div class="fcu-panel__pills">' + cuIdPill(r.e_customer_id) + cuKindPill(cuKind(r.name)) + cuFlagPills(r.billto_shipto_flag, true) + "</div>" +
        // No copy button on the name (2026-12-03, on request).
        '<h2 class="fcu-panel__title">' + esc(cuShortName(r.name) || "Customer") + "</h2></div>" +
        '<button type="button" class="fcu-panel__x" data-action="close" aria-label="Close">' + lucideIcon("x") + "</button></div>";
    }

    function showPanel() {
      panel.classList.remove("fcu-panel--wide");
      document.body.classList.remove("fcu-panel-wide");
      panel.hidden = false;
      document.body.classList.add("fcu-panel-open");
      navPush("panel");
    }

    // The panel at once with what a report row already has (pills, name)
    // while its HubSpot record is fetched (Project Harvest reports).
    // indexRow: the report row, for the picked mark.
    kit.openPending = function (r, indexRow) {
      cpClose();
      reset();
      pending = r;
      kit.selected = null;
      panel.innerHTML = headHtml(r) +
        '<div class="fcu-panel__body"><div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading customer…</div></div></div>';
      showPanel();
      markPicked(indexRow || r);
      panel.querySelector('[data-action="close"]').focus({ preventScroll: true });
      if (!ordersBox.hidden) closeOrders();
      syncUrl();
    };
    // The fetch for openPending() failed or found nothing.
    kit.failPending = function (r, msg) {
      if (pending !== r || panel.hidden) return;
      var body = panel.querySelector(".fcu-panel__body");
      if (body) body.innerHTML = '<div class="fop-alert fop-alert--error">' + esc(msg) + "</div>";
    };
    kit.isPending = function (r) { return pending === r && !panel.hidden; };

    // ── Emails tab (2026-11-30, on request: "how we should display emails to
    // the users in the webtool. they'll display by association to the
    // customer card") ──
    // Details / Emails tabs under the panel's buttons (records with a
    // HubSpot id only). Emails: the HubSpot emails on contacts associated to
    // this record, plus any on the record itself (no bill-to roll-up), from
    // e-order-placement/customer-emails, newest first, 25 at a time. A row
    // opens the email in the same tab (the reader, "← Emails" goes back).
    // ?tab=emails and ?email=<id> follow what is open (syncUrl()).
    // Every customer opens on Details (2026-11-30, on request: "it should not
    // remember the tab between customers"); only a refresh or shared link
    // with ?tab=emails reopens Emails (kit.restore()).
    var mailTab = "details";
    var mailCache = {};     // hs_id → { emails, next, total, contacts, warnings }
    var mailBodies = {};    // email id → the email with its body
    var mailSeq = 0;        // list requests: an older answer never paints over a newer one
    var mailReadSeq = 0;    // reader requests, the same
    var mailReading = "";   // the email open in the reader
    var mailLoadingFor = "";  // mailKey() whose first page is on its way
    // ── Contacts tab (2026-12-07, on request: tabs "Customer", "Contacts",
    // "Emails") ──
    // The HubSpot contacts linked to this exact record, most emails first:
    // name, title, emails and phones (copy buttons), and # emails, which
    // opens Emails filtered to that contact (mailContact, a chip above the
    // list; x goes back to the whole customer). ?tab=contacts and
    // ?contact=<id> follow what is open. Loads first in preload(), through
    // the 5 minute GET cache.
    var mailContact = null;  // { id, name } while Emails shows one contact's emails
    var ctSeq = 0;
    function mailKey(r) { return mailContact ? "c:" + mailContact.id : String(r.hs_id); }
    // The list is kept 5 minutes, like the orders (2026-11-30).
    function mailFresh(r) {
      var c = mailCache[mailKey(r)];
      return !!(c && Date.now() - c.at < GET_CACHE_MS);
    }
    // ── Pre-load (2026-11-30, on request: "when i open a customer, start
    // pre-loading the orders, and then the emails, in the background, so
    // that opening those tabs feels snappy") ──
    // A quarter second after a customer opens (so clicking down the list
    // does not start a load per row), the orders list's two loads go through
    // the 5 minute GET cache (loadCustomerData, then loadOrdersData on its
    // bill-to), which the orders frame then answers from; once they settle
    // (or fail), the first page of emails loads into the hidden Emails tab.
    var preloadTimer = null;
    function preload(r) {
      clearTimeout(preloadTimer);
      preloadTimer = setTimeout(function () {
        if (kit.selected !== r) return;
        // Contacts first (one fast warehouse query), then the orders.
        if (r.hs_id) ctLoad(r);
        var orders = r.e_customer_id
          ? loadCustomerData(r.e_customer_id).then(function (d) {
              var bt = d && d.bill_to && d.bill_to.e_customer_id;
              if (bt && kit.selected === r) return loadOrdersData(bt);
            }).catch(function () { /* the frame shows its own error */ })
          : Promise.resolve();
        orders.then(function () {
          if (kit.selected !== r || !r.hs_id || mailFresh(r) || mailLoadingFor === mailKey(r)) return;
          mailLoad(r, false);
        });
      }, 250);
    }
    // Fills the Terms row above Price class (2026-12-02, on request): the
    // bill-to's terms_code; with no credit limit (noCreditLimit()) the row
    // gets the dotted label and info icon and a hover / focus popover
    // (.fcu-pc) with the account application form links. The customer load
    // is the same cached call the orders pre-load makes, so it is shared,
    // not repeated. A failed load shows "--" with no popover.
    function loadAcctForms(r) {
      if (!r.e_customer_id) return;
      function paintTerms(bt) {
        var row = panel.querySelector('[data-cell="terms"]');
        if (!row) return;
        var code = String((bt && bt.terms_code) || "").trim();
        var noLimit = !!bt && noCreditLimit(bt);
        row.className = "fcu-prop" + (noLimit ? " fcu-pc fcu-terms" : "");
        if (noLimit) row.setAttribute("tabindex", "0"); else row.removeAttribute("tabindex");
        row.innerHTML = '<div class="fcu-prop__lbl">' + (noLimit ? '<span class="fcu-terms__lbl">Terms' + INFO_ICON + "</span>" : "Terms") + "</div>" +
          '<div class="fcu-prop__val">' + cell(code) + "</div>" +
          (noLimit
            ? '<div class="fcu-pc__pop" role="tooltip">No credit limit. Send the customer a form:' +
              '<div class="fcu-terms__links">' + accountFormLinksHtml("fcu-link") + "</div></div>"
            : "");
      }
      loadCustomerData(r.e_customer_id).then(function (d) {
        if (kit.selected !== r) return;
        var bt = d && d.bill_to;
        paintTerms(bt);
      }).catch(function () {
        // Terms shows "--", no popover
        if (kit.selected === r) paintTerms(null);
      });
    }
    function mailTabsHtml(r) {
      if (!r.hs_id) return "";
      function tab(key, label) {
        var on = mailTab === key;
        return '<button type="button" class="fop-tab' + (on ? " fop-tab--active" : "") + '" role="tab" aria-selected="' + on +
          '" data-action="mail-tab" data-tab="' + key + '">' + label + "</button>";
      }
      return '<div class="fop-switch fcu-tabs" role="tablist" aria-label="Customer">' + tab("details", "Customer") + tab("contacts", "Contacts") + tab("emails", "Emails") + "</div>";
    }
    function mailBox() { return panel.querySelector('[data-pane="emails"]'); }
    function mailReset() { mailReading = ""; mailLoadingFor = ""; mailSeq++; mailReadSeq++; clearTimeout(preloadTimer); }
    function mailSetTab(key) {
      var r = kit.selected;
      if (!r || !r.hs_id) return;
      mailTab = key === "emails" || key === "contacts" ? key : "details";
      panel.querySelectorAll('[data-action="mail-tab"]').forEach(function (b) {
        var on = b.getAttribute("data-tab") === mailTab;
        b.classList.toggle("fop-tab--active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      var det = panel.querySelector('[data-pane="details"]');
      var box = mailBox();
      if (det) det.hidden = mailTab !== "details";
      var cts = ctBox();
      if (box) box.hidden = mailTab !== "emails";
      if (cts) cts.hidden = mailTab !== "contacts";
      if (mailTab === "emails") mailShow(r);
      else mailReading = "";
      if (mailTab === "contacts") ctLoad(r);
      syncUrl();
    }
    function mailShow(r) {
      if (mailReading) mailOpen(r, mailReading);
      // the pre-load's first page is on its way: its spinner is already in the tab
      else if (mailLoadingFor === mailKey(r)) return;
      else if (mailFresh(r)) mailPaintList(r);
      else mailLoad(r, false);
    }
    function mailWho(e) {
      function nm(p) { return p ? (p.name || p.email || "") : ""; }
      var rep = e.owner_name || "";
      if (e.direction === "in") return [nm(e.from), rep].filter(Boolean).join(" → ");
      var to = (e.to || []).map(nm).filter(Boolean);
      var toText = to.length ? to[0] + (to.length > 1 ? " +" + (to.length - 1) : "") : "";
      return [rep || nm(e.from), toText].filter(Boolean).join(" → ");
    }
    // t: one email (as before) or a thread from mailThreads() (2026-12-07):
    // a thread's row is its newest email, with the message count after the
    // subject and everyone who wrote in it (oldest first) as the "who" line.
    function mailRowHtml(t) {
      var list = t && t.emails ? t.emails : [t];
      var e = list[0];
      var n = list.length;
      var inc = e.direction === "in";
      var who = mailWho(e);
      if (n > 1) {
        var seen = {};
        who = list.slice().reverse().map(mailSender).filter(function (s) {
          if (!s || seen[s]) return false;
          seen[s] = true;
          return true;
        }).join(", ") || who;
      }
      return '<li><button type="button" class="fcu-mail__row" data-action="mail-open" data-email="' + esc(e.id) + '">' +
        '<span class="fcu-mail__dir fcu-mail__dir--' + (inc ? "in" : "out") + '" title="' + (inc ? "Received" : "Sent") + '">' +
        lucideIcon(inc ? "arrowDownLeft" : "arrowUpRight") + "</span>" +
        '<span class="fcu-mail__main">' +
        '<span class="fcu-mail__top"><span class="fcu-mail__subj">' + esc(e.subject || "(no subject)") + "</span>" +
        (n > 1 ? '<span class="fcu-mail__count" title="' + n + ' emails in this thread">' + n + "</span>" : "") +
        '<span class="fcu-mail__date" title="' + esc(cuDate(e.at, true)) + '">' + esc(cuDate(e.at)) + "</span></span>" +
        '<span class="fcu-mail__who">' + esc(who) + "</span>" +
        (e.preview ? '<span class="fcu-mail__prev">' + esc(e.preview) + "</span>" : "") +
        "</span></button></li>";
    }
    // ── Threads (2026-12-07, on request: "update the email tab in contacts to
    // look like the ios gmail app ... i really like how google does the
    // threading and the caret to open the list of email addresses") ──
    // HubSpot's logged emails carry no thread or conversation id (the
    // customer-emails flow returns none, and ms_emails keeps none), so a
    // thread is the emails of the loaded list with the same subject once
    // Re: / Fw: and [tags] are taken off. Only loaded pages group: an older
    // reply on a page not yet loaded joins its thread after "Load more".
    function mailThreadKey(e) {
      var s = String(e.subject || "").toLowerCase();
      var prev;
      do {
        prev = s;
        s = s.replace(/^\s*(?:(?:re|fw|fwd|aw|wg|tr|sv|vs)(?:\[\d+\])?\s*:\s*|\[[^\]]*\]\s*)/, "");
      } while (s !== prev);
      s = s.replace(/\s+/g, " ").trim();
      return s ? "s:" + s : "id:" + e.id;
    }
    // Newest thread first; each thread's emails newest first (the list's order).
    function mailThreads(emails) {
      var map = {};
      var out = [];
      (emails || []).forEach(function (e) {
        var k = mailThreadKey(e);
        if (!map[k]) { map[k] = { key: k, emails: [] }; out.push(map[k]); }
        map[k].emails.push(e);
      });
      return out;
    }
    function mailSender(e) {
      var f = e && e.from;
      return (f && (f.name || f.email)) || (e && e.owner_name) || "";
    }
    // Gmail's short form in "to Chris, czbecher+2": the first name, else the
    // address before the @.
    function mailShort(p) {
      if (!p) return "";
      if (p.name) return String(p.name).trim().split(/\s+/)[0];
      return String(p.email || "").split("@")[0];
    }
    function mailAvatarHtml(name) {
      var s = String(name || "?");
      var h = 0;
      for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
      var ch = (s.match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
      return '<span class="fcu-msg__av" style="background:hsl(' + h + ',45%,42%)" aria-hidden="true">' + esc(ch) + "</span>";
    }
    // The email with its body, kept for the page's life, except that
    // attachment links from HubSpot Files work for an hour: after 45 minutes
    // an email with attachments is asked for again.
    var mailInflight = {};
    function mailKept(id) {
      var k = mailBodies[String(id)];
      return k && !((k.attachments || []).length && Date.now() - k._at > 45 * 60 * 1000) ? k : null;
    }
    function mailFetch(id) {
      id = String(id);
      var k = mailKept(id);
      if (k) return Promise.resolve(k);
      if (mailInflight[id]) return mailInflight[id];
      mailInflight[id] = getJson(CUSTOMER_EMAILS_API, { email_id: id }, LOAD_TIMEOUT_MS).then(function (d) {
        delete mailInflight[id];
        var e = d.email || {};
        if (e.id == null) e.id = id;
        e._at = Date.now();
        mailBodies[id] = e;
        return e;
      }, function (err) {
        delete mailInflight[id];
        throw err;
      });
      return mailInflight[id];
    }
    // Opens the thread of email id in box (the customer panel's Emails tab or
    // the contact sidebar's): from the loaded list when the email is in it,
    // else (a shared ?email= link) the email first, then its thread mates.
    // alive(): false once the user has moved on; back: the "← Emails" button.
    function mailReadThread(box, list, id, back, alive) {
      id = String(id);
      var key = null;
      (list || []).some(function (e) {
        if (String(e.id) === id) { key = mailThreadKey(e); return true; }
        return false;
      });
      function mates(k) {
        return (list || []).filter(function (e) { return mailThreadKey(e) === k; }).slice().reverse();
      }
      if (key) { mailPaintThread(box, mates(key), id, back, alive); return; }
      box.removeAttribute("data-mt");
      box.innerHTML = back + '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading email…</div></div>';
      var bb = box.querySelector(".fcu-mail__back");
      if (bb) bb.focus({ preventScroll: true });
      mailFetch(id).then(function (e) {
        if (!alive()) return;
        var k = mailThreadKey(e);
        var msgs = mates(k).filter(function (x) { return String(x.id) !== id; }).concat([e]);
        msgs.sort(function (a, b) { return String(a.at || "") < String(b.at || "") ? -1 : String(a.at || "") > String(b.at || "") ? 1 : 0; });
        mailPaintThread(box, msgs, id, back, alive);
      }).catch(function (err) {
        if (!alive()) return;
        box.innerHTML = back + '<div class="fop-alert fop-alert--error">' + esc((err && err.message) || "Could not load this email.") + "</div>";
      });
    }
    // msgs oldest first, as Gmail: the subject once, then a card per email.
    // The opened email is expanded, the rest collapsed to sender, date and
    // a one-line preview (a click expands them). With more than 4, the
    // middle ones fold into "N older messages".
    function mailPaintThread(box, msgs, openId, back, alive) {
      var st = { msgs: msgs, open: {}, who: {}, quote: {}, err: {}, older: msgs.length <= 4, back: back, alive: alive };
      var has = msgs.some(function (m) { return String(m.id) === String(openId); });
      st.open[has ? String(openId) : String(msgs[msgs.length - 1].id)] = true;
      // an opened email among the folded ones shows them all
      if (!st.older && msgs.slice(1, msgs.length - 2).some(function (m) { return st.open[String(m.id)]; })) st.older = true;
      box._mt = st;
      box.setAttribute("data-mt", "");
      mailPaintThreadCards(box);
      var bb = box.querySelector(".fcu-mail__back");
      if (bb) bb.focus({ preventScroll: true });
    }
    function mailPaintThreadCards(box) {
      var st = box._mt;
      var msgs = st.msgs;
      var n = msgs.length;
      var cards;
      if (st.older) {
        cards = msgs.map(function (m) { return mailCardHtml(m, st); }).join("");
      } else {
        var folded = n - 3;
        cards = mailCardHtml(msgs[0], st) +
          '<button type="button" class="fcu-msg__older" data-action="mail-older"><span>' + folded + " older messages</span></button>" +
          msgs.slice(n - 2).map(function (m) { return mailCardHtml(m, st); }).join("");
      }
      box.innerHTML = st.back +
        '<h3 class="fcu-mail__h">' + esc(msgs[0].subject || "(no subject)") +
        (n > 1 ? ' <span class="fcu-mail__count" title="' + n + ' emails in this thread">' + n + "</span>" : "") + "</h3>" +
        '<div class="fcu-thread">' + cards + "</div>";
      msgs.forEach(function (m) { if (st.open[String(m.id)]) mailFillCard(box, String(m.id)); });
    }
    function mailCardHtml(m, st) {
      var id = String(m.id);
      var full = mailKept(id);
      var x = full || m;
      var name = mailSender(x) || "(unknown sender)";
      var date = '<span class="fcu-msg__date" title="' + esc(cuDate(x.at, true)) + '">' + esc(cuDate(x.at)) + "</span>";
      var line = '<span class="fcu-msg__line"><span class="fcu-msg__from">' + esc(name) + "</span>" + date + "</span>";
      if (!st.open[id]) {
        var snip = m.preview || (full && full.text ? String(full.text).replace(/\s+/g, " ").trim().slice(0, 160) : "");
        return '<div class="fcu-msg" data-msg="' + esc(id) + '"><button type="button" class="fcu-msg__head" data-action="mail-msg" data-email="' + esc(id) + '" aria-expanded="false">' +
          mailAvatarHtml(name) + '<span class="fcu-msg__hd">' + line +
          '<span class="fcu-msg__snip">' + esc(snip) + "</span></span></button></div>";
      }
      // Someone on both To and Cc (or listed twice) shows once (2026-12-07).
      var seenTo = {};
      var people = (x.to || []).concat(x.cc || []).filter(function (p) {
        var k = String((p && (p.email || p.name)) || "").trim().toLowerCase();
        if (!k || seenTo[k]) return false;
        seenTo[k] = true;
        return true;
      }).map(mailShort).filter(Boolean);
      var whoOn = !!st.who[id];
      var head = '<div class="fcu-msg__head fcu-msg__head--open">' + mailAvatarHtml(name) +
        '<button type="button" class="fcu-msg__toggle" data-action="mail-msg" data-email="' + esc(id) + '" aria-expanded="true" title="Collapse">' + line + "</button>" +
        '<button type="button" class="fcu-msg__to' + (whoOn ? " fcu-msg__to--on" : "") + '" data-action="mail-who" data-email="' + esc(id) + '" aria-expanded="' + whoOn + '" title="Show details">' +
        "<span>" + esc(people.length ? "to " + people.join(", ") : "to (no recipients)") + "</span>" + lucideIcon("chevronDown") + "</button></div>";
      var body;
      if (st.err[id]) {
        body = '<div class="fop-alert fop-alert--error">' + esc(st.err[id]) + "</div>";
      } else if (!full) {
        body = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div></div>';
      } else {
        var parts = full.html ? mailBodyParts(full.html) : null;
        var text = full.text || "";
        var cut = parts ? !!parts.trimmed : !!mailTextTrim(text);
        var showAll = !!st.quote[id];
        body = mailMetaHtml(full, whoOn) + mailFilesHtml(full) +
          // Pictures pasted in Outlook (signature logos, screenshots) are the
          // message's inline attachments, which the sync does not copy:
          // HubSpot keeps those <img> tags with no src. They are left out,
          // with a note (2026-11-30, on request).
          (parts && parts.missing
            ? '<div class="fcu-mail__note">' + parts.missing + (parts.missing === 1 ? " picture" : " pictures") +
              " in this email (like a signature logo) " + (parts.missing === 1 ? "isn't" : "aren't") + " synced from Outlook, so " +
              (parts.missing === 1 ? "it's" : "they're") + " left out.</div>"
            : "") +
          (parts
            ? '<iframe class="fcu-mail__frame" title="Email body" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>'
            : '<div class="fcu-mail__text">' + esc((cut && !showAll ? mailTextTrim(text) : text) || "This email has no body.") + "</div>") +
          (cut
            ? '<button type="button" class="fcu-msg__more" data-action="mail-quote" data-email="' + esc(id) + '" aria-expanded="' + showAll + '" title="' +
              (showAll ? "Hide quoted text" : "Show quoted text") + '" aria-label="' + (showAll ? "Hide quoted text" : "Show quoted text") + '">•••</button>'
            : "");
      }
      return '<div class="fcu-msg fcu-msg--open" data-msg="' + esc(id) + '">' + head + '<div class="fcu-msg__body">' + body + "</div></div>";
    }
    // The caret's details: each person's name and address on their own line.
    function mailMetaHtml(e, on) {
      function ppl(list) {
        return (list || []).map(function (p) {
          // A sender with no display name is logged with the address as the
          // name: show it once (2026-12-07, on request).
          var named = p.name && String(p.name).trim().toLowerCase() !== String(p.email || "").trim().toLowerCase();
          return '<div class="fcu-msg__pp">' + (named ? '<span class="fcu-msg__pn">' + esc(p.name) + "</span> " : "") +
            (p.email ? '<span class="fcu-msg__pe">' + esc(p.email) + "</span>" : "") + "</div>";
        }).join("");
      }
      function row(label, html) { return html ? "<dt>" + label + "</dt><dd>" + html + "</dd>" : ""; }
      return '<dl class="fcu-mail__meta fcu-msg__meta"' + (on ? "" : " hidden") + ">" +
        row("From", e.from ? ppl([e.from]) : "") + row("To", ppl(e.to)) + row("Cc", ppl(e.cc)) +
        row("Date", esc(cuDate(e.at, true))) + row("Rep", esc(e.owner_name || "")) + "</dl>";
    }
    // Repaints one card in place; an expanded card without its body asks
    // for it.
    function mailFillCard(box, id) {
      var st = box._mt;
      if (!st || !st.open[id]) return;
      var card = box.querySelector('[data-msg="' + id + '"]');
      if (!card) return;
      var full = mailKept(id);
      if (!full) {
        if (st.err[id]) return;
        mailFetch(id).then(function () {
          if (st.alive() && box._mt === st) mailPaintCard(box, id);
        }).catch(function (err) {
          if (!st.alive() || box._mt !== st) return;
          st.err[id] = (err && err.message) || "Could not load this email.";
          mailPaintCard(box, id);
        });
        return;
      }
      var fr = card.querySelector(".fcu-mail__frame");
      if (fr && full.html) {
        var parts = mailBodyParts(full.html);
        mailFrame(fr, parts.styles, parts.trimmed && !st.quote[id] ? parts.trimmed : parts.body);
      }
    }
    function mailPaintCard(box, id) {
      var st = box._mt;
      var card = st && box.querySelector('[data-msg="' + id + '"]');
      var m = card && st.msgs.filter(function (x) { return String(x.id) === id; })[0];
      if (!m) return;
      card.outerHTML = mailCardHtml(m, st);
      mailFillCard(box, id);
    }
    // Thread clicks (customer panel and contact sidebar); true when handled.
    function mailThreadClick(b) {
      var box = b.closest("[data-mt]");
      var st = box && box._mt;
      var act = b.getAttribute("data-action");
      if (!st) return false;
      if (act === "mail-older") { st.older = true; mailPaintThreadCards(box); return true; }
      var id = String(b.getAttribute("data-email") || "");
      if (act === "mail-msg") {
        st.open[id] = !st.open[id];
        delete st.err[id];
        mailPaintCard(box, id);
        var nb = box.querySelector('[data-msg="' + id + '"] [data-action="mail-msg"]');
        if (nb) nb.focus({ preventScroll: true });
      } else if (act === "mail-who") {
        // no repaint, so the body frame keeps its place
        st.who[id] = !st.who[id];
        b.classList.toggle("fcu-msg__to--on", st.who[id]);
        b.setAttribute("aria-expanded", st.who[id] ? "true" : "false");
        var dl = box.querySelector('[data-msg="' + id + '"] .fcu-msg__meta');
        if (dl) dl.hidden = !st.who[id];
      } else if (act === "mail-quote") {
        st.quote[id] = !st.quote[id];
        mailPaintCard(box, id);
      } else return false;
      return true;
    }
    function mailPaintList(r, focusId) {
      var box = mailBox();
      var c = mailCache[mailKey(r)];
      if (!box || !c) return;
      var html = mailChipHtml() + (c.warnings || []).map(function (w) { return '<div class="fcu-mail__warn">' + esc(w) + "</div>"; }).join("");
      if (!c.emails.length && mailContact) {
        html += '<div class="fcu-mail__empty"><div>No emails with this contact.</div></div>';
      } else if (!c.emails.length) {
        html += '<div class="fcu-mail__empty"><div>No emails yet.</div><div class="fop-muted">Emails show here for contacts linked to this customer' +
          (c.contacts ? " (" + c.contacts + (c.contacts === 1 ? " contact" : " contacts") + ")" : "") + ".</div></div>";
      } else {
        html += '<ul class="fcu-mail__list">' + mailThreads(c.emails).map(mailRowHtml).join("") + "</ul>" +
          '<div class="fcu-mail__foot"><span>' + c.emails.length + " of " + c.total + " shown</span>" +
          (c.next ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="mail-more">Load more</button>' : "") + "</div>";
      }
      box.innerHTML = html;
      var f = focusId && box.querySelector('[data-email="' + focusId + '"]');
      if (f) f.focus({ preventScroll: false });
    }
    function mailLoad(r, more) {
      var box = mailBox();
      var key = mailKey(r);
      var c = mailCache[key];
      if (!box) return;
      var seq = ++mailSeq;
      if (more) {
        var mb = box.querySelector('[data-action="mail-more"]');
        if (mb) { mb.disabled = true; mb.textContent = "Loading…"; }
      } else {
        mailLoadingFor = key;
        box.innerHTML = mailChipHtml() + '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading emails…</div></div>';
      }
      var q = { hs_id: r.hs_id, after: more && c ? c.next : "" };
      if (key.indexOf("c:") === 0) q.contact_id = key.slice(2);
      getJson(CUSTOMER_EMAILS_API, q, LOAD_TIMEOUT_MS).then(function (d) {
        if (seq !== mailSeq || kit.selected !== r) return;
        if (!more) mailLoadingFor = "";
        if (more && c) {
          c.emails = c.emails.concat(d.emails || []);
          c.next = d.next || null;
          c.total = d.total || c.emails.length;
        } else {
          mailCache[key] = { at: Date.now(), emails: d.emails || [], next: d.next || null, total: d.total || 0, contacts: d.contacts || 0, warnings: d.warnings || [] };
        }
        // painted into the hidden tab too (a pre-load), ready when it opens
        if (!mailReading) mailPaintList(r);
      }).catch(function (err) {
        if (seq !== mailSeq || kit.selected !== r) return;
        if (!more) mailLoadingFor = "";
        if (mailReading) return;
        if (more && c) {
          mailPaintList(r);
          var foot = box.querySelector(".fcu-mail__foot");
          if (foot) foot.insertAdjacentHTML("beforebegin", '<div class="fcu-mail__warn">' + esc(err.message || "Could not load more emails.") + "</div>");
          return;
        }
        box.innerHTML = '<div class="fop-alert fop-alert--error">' + esc(err.message || "Could not load the emails.") + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fcu-mail__retry" data-action="mail-retry">Retry</button>';
      });
    }
    function mailOpen(r, id) {
      var box = mailBox();
      if (!box) return;
      mailReading = String(id);
      syncUrl();
      var seq = ++mailReadSeq;
      var back = '<button type="button" class="fop-back fcu-mail__back" data-action="mail-back">← Emails</button>';
      var c = mailCache[mailKey(r)];
      mailReadThread(box, c && c.emails, id, back, function () {
        return seq === mailReadSeq && kit.selected === r && mailReading === String(id);
      });
    }
    // An email body in its frame. No scripts (sandbox without allow-scripts,
    // and a CSP that allows none); allow-same-origin only so the panel can
    // read the height. Links open in a new tab; remote images load (https
    // only). Sized to the content: the <html> box's height (scrollHeight
    // never goes below the frame's own height, which left blank space),
    // again as each picture loads.
    function mailFrame(fr, styles, html) {
      var fit = function () {
        try { fr.style.height = Math.max(60, Math.ceil(fr.contentDocument.documentElement.getBoundingClientRect().height) + 2) + "px"; } catch (err) { /* keeps the CSS height */ }
      };
      fr.addEventListener("load", function () {
        fit();
        try { Array.prototype.forEach.call(fr.contentDocument.images, function (im) { im.addEventListener("load", fit); }); } catch (err) { /* sized once */ }
        setTimeout(fit, 500);
      });
      fr.srcdoc = '<!doctype html><html><head><meta charset="utf-8">' +
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:\">" +
        '<base target="_blank"><style>html,body{margin:0;background:#fff;color:#1f2a37}' +
        "body{padding:12px 14px;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;overflow-wrap:anywhere}" +
        "img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}</style>" + styles + "</head><body>" + html + "</body></html>";
    }
    // A plain-text body without the quoted reply under it (Gmail's "•••"),
    // or "" when there is none to cut.
    function mailTextTrim(text) {
      var s = String(text || "");
      var m = s.match(/\n[ \t>]*(?:-{2,}\s*Original Message\s*-{2,}|From:[^\n]*\n[ \t>]*(?:Sent|Date):|On [^\n]{5,200}wrote:)/i);
      if (!m || !m.index) return "";
      var head = s.slice(0, m.index).replace(/\s+$/, "");
      return head.trim() ? head : "";
    }
    // ── Attachments (2026-11-30, on request: "i don't see the attachments for
    // this email, but they are in HubSpot") ──
    // The email's hs_attachment_ids, as the flow gives them: name, size and a
    // HubSpot Files signed link (the files are private; the link works for an
    // hour), opened in a new tab. Pictures get the image icon; HEIC photos
    // download rather than show in most browsers.
    function mailFileSize(n) {
      if (!n) return "";
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
      return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
    }
    function mailFilesHtml(e) {
      var list = e.attachments || [];
      if (!list.length) return "";
      var pics = /^(png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/;
      var items = list.map(function (f) {
        if (f.error || !f.url) {
          return '<li><span class="fcu-mail__file fcu-mail__file--off" title="' + esc(f.error || "") + '">' + lucideIcon("file") +
            '<span class="fcu-mail__fname">' + esc(f.name || "Attachment") + '</span><span class="fcu-mail__fsize">no link</span></span></li>';
        }
        return '<li><a class="fcu-mail__file" href="' + esc(f.url) + '" target="_blank" rel="noopener noreferrer" title="' + esc(f.name) + '">' +
          lucideIcon(pics.test(f.ext || "") ? "image" : "file") +
          '<span class="fcu-mail__fname">' + esc(f.name) + "</span>" +
          (f.size ? '<span class="fcu-mail__fsize">' + esc(mailFileSize(f.size)) + "</span>" : "") + "</a></li>";
      }).join("");
      var n = list.length + (e.attachments_more || 0);
      return '<div class="fcu-mail__files"><div class="fcu-mail__files-h">' + lucideIcon("paperclip") +
        n + (n === 1 ? " attachment" : " attachments") + "</div><ul>" + items + "</ul>" +
        (e.attachments_more ? '<div class="fcu-mail__note">' + e.attachments_more + " more in HubSpot.</div>" : "") + "</div>";
    }
    // The email's HTML, parsed inert (DOMParser runs no scripts and loads
    // nothing): its <style> blocks and body, with pictures that cannot load
    // (no src, or Outlook's cid: references to attachments) taken out and
    // counted.
    // trimmed (2026-12-07): the body without the quoted reply under it, for
    // the thread view's "•••" (Gmail's "show trimmed content"), or "" when
    // no quote is found or nothing would be left.
    function mailBodyParts(html) {
      var doc = new DOMParser().parseFromString(String(html), "text/html");
      var missing = 0;
      Array.prototype.slice.call(doc.querySelectorAll("img")).forEach(function (img) {
        var src = String(img.getAttribute("src") || "").trim();
        if (!src || /^cid:/i.test(src)) { missing++; img.parentNode.removeChild(img); }
      });
      var styles = Array.prototype.map.call(doc.querySelectorAll("head style"), function (s) { return s.outerHTML; }).join("");
      var body = doc.body ? doc.body.innerHTML : "";
      var trimmed = "";
      if (doc.body && mailCutQuote(doc)) {
        var left = doc.body.textContent.replace(/\s+/g, "");
        if (left || doc.body.querySelector("img")) trimmed = doc.body.innerHTML;
      }
      return { styles: styles, body: body, trimmed: trimmed, missing: missing };
    }
    // Takes the quoted reply off doc: everything from the first quote marker
    // (Outlook web's #appendonsend / #divRplyFwdMsg, new Outlook's reference
    // container, Gmail's .gmail_quote, Apple Mail's cite blockquote, Outlook
    // desktop's border-top "From:" block, a "-----Original Message-----"
    // line) to the end, in document order. True when something was cut.
    function mailCutQuote(doc) {
      var b = doc.body;
      var cands = [];
      var q = b.querySelector('#appendonsend, #divRplyFwdMsg, #mail-editor-reference-message-container, div.gmail_quote, blockquote[type="cite"], .moz-cite-prefix, .yahoo_quoted');
      if (q) cands.push(q);
      Array.prototype.some.call(b.querySelectorAll('div[style*="border-top"]'), function (d) {
        if (/^\s*From:/.test(d.textContent || "")) { cands.push(d); return true; }
        return false;
      });
      Array.prototype.some.call(b.querySelectorAll("p, div, span"), function (d) {
        if (d.children.length < 3 && /^\s*-{2,}\s*Original Message\s*-{2,}/i.test(d.textContent || "")) { cands.push(d); return true; }
        return false;
      });
      if (!cands.length) return false;
      var node = cands.reduce(function (a, c) {
        return a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING ? c : a;
      });
      var prev = node.previousElementSibling;
      if (prev && prev.tagName === "HR") prev.parentNode.removeChild(prev);
      var n = node;
      while (n && n !== b) {
        while (n.nextSibling) n.parentNode.removeChild(n.nextSibling);
        n = n.parentNode;
      }
      node.parentNode.removeChild(node);
      return true;
    }
    function mailBack() {
      var r = kit.selected;
      var was = mailReading;
      mailReading = "";
      mailReadSeq++;
      syncUrl();
      if (!r) return;
      if (mailCache[mailKey(r)]) mailPaintList(r, was);
      else mailLoad(r, false);
    }
    kit.mailOpen = function (r, id) { if (r && r.hs_id && kit.selected === r) { mailSetTab("emails"); mailOpen(r, id); } };
    // Clicks on the tabs and inside the Emails tab; true when handled.
    function onMailClick(b) {
      var r = kit.selected;
      var act = b.getAttribute("data-action");
      if (!r) return true;
      if (act === "mail-tab") mailSetTab(b.getAttribute("data-tab"));
      else if (act === "mail-open") mailOpen(r, b.getAttribute("data-email"));
      else if (mailThreadClick(b)) { /* a thread card, caret, ••• or older */ }
      else if (act === "mail-back") mailBack();
      else if (act === "mail-more") mailLoad(r, true);
      else if (act === "mail-retry") mailLoad(r, false);
      else if (act === "mail-ct-emails") mailForContact(r, b.getAttribute("data-contact"), b.getAttribute("data-name"));
      else if (act === "mail-ct-clear") mailForContact(r, "", "");
      else if (act === "mail-ct-retry") ctLoad(r);
      return true;
    }
    // Emails for one contact (id) or the whole customer (""): the Emails tab
    // reloads (or repaints from its cache) under the chip.
    function mailForContact(r, id, name) {
      mailContact = id && /^\d{1,20}$/.test(String(id)) ? { id: String(id), name: name || "this contact" } : null;
      mailReading = "";
      mailReadSeq++;
      mailLoadingFor = "";
      if (mailTab !== "emails") mailSetTab("emails");
      else { mailShow(r); syncUrl(); }
    }
    function mailChipHtml() {
      if (!mailContact) return "";
      return '<div class="fcu-mail__chip"><span>Emails with <strong>' + esc(mailContact.name) + "</strong></span>" +
        '<button type="button" class="fcu-mail__chip-x" data-action="mail-ct-clear" title="Show every email on this customer" aria-label="Show every email on this customer">' +
        lucideIcon("x") + "</button></div>";
    }
    function ctBox() { return panel.querySelector('[data-pane="contacts"]'); }
    function ctName(c) { return [c.firstname, c.lastname].filter(Boolean).join(" ") || (c.emails && c.emails[0]) || "(no name)"; }
    // Into the Contacts tab, hidden or not; the spinner only until the first
    // answer has painted.
    function ctLoad(r) {
      var box = ctBox();
      if (!box || !r.hs_id) return;
      var seq = ++ctSeq;
      if (!box.getAttribute("data-filled")) box.innerHTML = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading contacts…</div></div>';
      cachedGetJson(CONTACTS_API, { hs_company_id: r.hs_id }, LOAD_TIMEOUT_MS).then(function (d) {
        if (seq !== ctSeq || kit.selected !== r) return;
        ctPaint(d.contacts || [], d.synced_at);
      }).catch(function (err) {
        if (seq !== ctSeq || kit.selected !== r) return;
        box.removeAttribute("data-filled");
        box.innerHTML = '<div class="fop-alert fop-alert--error">' + esc(err.message || "Could not load the contacts.") + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fcu-mail__retry" data-action="mail-ct-retry">Retry</button>';
      });
    }
    function ctPaint(list, syncedAt) {
      var box = ctBox();
      if (!box) return;
      box.setAttribute("data-filled", "1");
      if (!list.length) {
        box.innerHTML = '<div class="fcu-mail__empty"><div>No contacts linked to this customer.</div>' +
          '<div class="fop-muted">Contacts linked to this record in HubSpot show here.</div></div>';
        return;
      }
      function vals(list2, what) {
        if (!list2 || !list2.length) return '<span class="fcu-empty">--</span>';
        return list2.map(function (v) {
          return '<div class="fct-val"><span>' + esc(v) + "</span>" + cuCopyBtn(v, what) + "</div>";
        }).join("");
      }
      function prop(label, html) {
        return '<div class="fcu-prop"><div class="fcu-prop__lbl">' + label + '</div><div class="fcu-prop__val">' + html + "</div></div>";
      }
      // Cards do not open anything; only # emails is a link (2026-12-07, on
      // request: "the contact here should not be clickable, only the #
      // emails. i'm in a customer sidebar"). The contact sidebar opens from
      // Contacts table rows only.
      box.innerHTML = '<ul class="fct-list">' + list.map(function (c) {
        var n = c.email_count || 0;
        return '<li class="fct-card"><div class="fct-card__name">' + esc(ctName(c)) + "</div>" +
          prop("Title", c.title ? esc(c.title) : '<span class="fcu-empty">--</span>') +
          prop("Emails", vals(c.emails, "email")) +
          prop("Phones", vals(c.phones, "phone")) +
          prop("# emails", n
            ? '<button type="button" class="fcu-link fct-count" data-action="mail-ct-emails" data-contact="' + esc(c.id) +
              '" data-name="' + esc(ctName(c)) + '" title="Show the emails with this contact">' + n + "</button>"
            : "0") +
          "</li>";
      }).join("") + "</ul>" +
        '<div class="fcu-mail__foot"><span>' + list.length + (list.length === 1 ? " contact" : " contacts") + "</span>" +
        (syncedAt ? '<span class="fop-muted" title="Contacts and # emails are copied from HubSpot every 15 minutes">Synced ' + esc(cuDate(syncedAt, true)) + "</span>" : "") +
        "</div>";
    }

    // ── Contact sidebar (2026-12-07, on request: "in the contacts tab, when i
    // click on a contact it should show a right sidebar which has [two] tabs:
    // Customers, Emails. open to emails by default. show the contact name,
    // title, emails, phones in the top" / "if i click on the customers tab
    // there should be a link button for associating other customers") ──
    // Lies over the customer panel (Customers, Project Harvest, Sales Blitz)
    // or over the page (Contacts table rows). Emails: customer-emails
    // ?contact_id= alone, the same rows and reader as the Emails tab.
    // Customers: the contact's customers (a click opens that customer in the
    // customer panel), × unlinks after a confirm, "+ Link customer" searches
    // (contacts ?customer_q=) and links, both through CONTACT_LINK_API.
    // hooks.contactChanged(contact) runs after a link or unlink. Escape: the
    // search, then the email reader, then the sidebar. Not kept in the URL.
    root.insertAdjacentHTML("beforeend", '<aside class="fcu-panel fct-cp" data-cell="cpanel" hidden aria-label="Contact"></aside>');
    var cpEl = root.querySelector('[data-cell="cpanel"]');
    var cp = { c: null, tab: "emails", list: null, reading: "", seq: 0, readSeq: 0, busy: false, err: "", pick: null };
    function cpName(c) { return [c.firstname, c.lastname].filter(Boolean).join(" ") || (c.emails && c.emails[0]) || "(no name)"; }
    function cpVals(list, what) {
      if (!list || !list.length) return '<span class="fcu-empty">--</span>';
      return list.map(function (v) { return '<div class="fct-val"><span>' + esc(v) + "</span>" + cuCopyBtn(v, what) + "</div>"; }).join("");
    }
    function cpPane(key) { return cpEl.querySelector('[data-cp-pane="' + key + '"]'); }
    function cpRender() {
      var c = cp.c;
      if (!c) return;
      function tab(key, label) {
        var on = cp.tab === key;
        return '<button type="button" class="fop-tab' + (on ? " fop-tab--active" : "") + '" role="tab" aria-selected="' + on +
          '" data-action="cp-tab" data-tab="' + key + '">' + label + "</button>";
      }
      function prop(label, html) {
        return '<div class="fcu-prop"><div class="fcu-prop__lbl">' + label + '</div><div class="fcu-prop__val">' + html + "</div></div>";
      }
      cpEl.innerHTML = '<div class="fcu-panel__top">' +
        '<div class="fcu-panel__head"><div class="fcu-panel__titlewrap">' +
        '<h2 class="fcu-panel__title">' + esc(cpName(c)) + "</h2>" +
        (c.title ? '<div class="fct-cp__title">' + esc(c.title) + "</div>" : "") +
        (hsContactLinks() ? '<a class="fcu-link fct-cp__hs" target="_blank" rel="noopener" href="' + esc(HS_CONTACT + encodeURIComponent(c.id)) + '">Open in HubSpot' + EXT_ICON + "</a>" : "") +
        "</div>" +
        '<button type="button" class="fcu-panel__x" data-action="cp-close" aria-label="Close contact">' + lucideIcon("x") + "</button></div>" +
        '<div class="fct-cp__info">' + prop("Emails", cpVals(c.emails, "email")) + prop("Phones", cpVals(c.phones, "phone")) + "</div>" +
        '<div class="fop-switch fcu-tabs" role="tablist" aria-label="Contact">' + tab("customers", "Customers") + tab("emails", "Emails") + "</div></div>" +
        '<div class="fcu-pane fct-pane" data-cp-pane="customers"' + (cp.tab === "customers" ? "" : " hidden") + "></div>" +
        '<div class="fcu-pane fcu-mail" data-cp-pane="emails"' + (cp.tab === "emails" ? "" : " hidden") + "></div>";
      cpPaintCustomers();
      if (cp.tab === "emails") cpShowEmails();
    }
    // hooks.contactState({ contact, tab }) when the sidebar opens or changes
    // tab, null when it closes (Outlook Sync keeps it in the URL).
    function cpReport() {
      if (hooks.contactState) hooks.contactState(cp.c && !cpEl.hidden ? { contact: cp.c, tab: cp.tab } : null);
    }
    function cpSetTab(key) {
      cp.tab = key === "customers" ? "customers" : "emails";
      cpReport();
      cpEl.querySelectorAll('[data-action="cp-tab"]').forEach(function (b) {
        var on = b.getAttribute("data-tab") === cp.tab;
        b.classList.toggle("fop-tab--active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      cpPane("customers").hidden = cp.tab !== "customers";
      cpPane("emails").hidden = cp.tab !== "emails";
      if (cp.tab === "emails") cpShowEmails();
    }

    // Emails
    function cpShowEmails() {
      if (cp.reading) cpOpenEmail(cp.reading);
      else if (cp.list) cpPaintEmails();
      else cpLoadEmails(false);
    }
    function cpLoadEmails(more) {
      var box = cpPane("emails");
      var c = cp.c;
      if (!box || !c) return;
      var seq = ++cp.seq;
      if (more) {
        var mb = box.querySelector('[data-action="cp-more"]');
        if (mb) { mb.disabled = true; mb.textContent = "Loading…"; }
      } else {
        box.innerHTML = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading emails…</div></div>';
      }
      getJson(CUSTOMER_EMAILS_API, { contact_id: c.id, after: more && cp.list ? cp.list.next : "" }, LOAD_TIMEOUT_MS).then(function (d) {
        if (seq !== cp.seq || cp.c !== c) return;
        if (more && cp.list) {
          cp.list.emails = cp.list.emails.concat(d.emails || []);
          cp.list.next = d.next || null;
          cp.list.total = d.total || cp.list.emails.length;
        } else {
          cp.list = { emails: d.emails || [], next: d.next || null, total: d.total || 0, warnings: d.warnings || [] };
        }
        if (!more && cp.focus && !cp.reading) { var f = cp.focus; cp.focus = ""; if (cpFocusThread(f)) return; }
        if (!cp.reading) cpPaintEmails();
      }).catch(function (err) {
        if (seq !== cp.seq || cp.c !== c || cp.reading) return;
        box.innerHTML = '<div class="fop-alert fop-alert--error">' + esc((err && err.message) || "Could not load the emails.") + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fcu-mail__retry" data-action="cp-retry">Retry</button>';
      });
    }
    function cpPaintEmails(focusId) {
      var box = cpPane("emails");
      var l = cp.list;
      if (!box || !l) return;
      var html = (l.warnings || []).map(function (w) { return '<div class="fcu-mail__warn">' + esc(w) + "</div>"; }).join("");
      if (!l.emails.length) {
        html += '<div class="fcu-mail__empty"><div>No emails with this contact yet.</div></div>';
      } else {
        html += '<ul class="fcu-mail__list">' + mailThreads(l.emails).map(mailRowHtml).join("").replace(/data-action="mail-open"/g, 'data-action="cp-open"') + "</ul>" +
          '<div class="fcu-mail__foot"><span>' + l.emails.length + " of " + l.total + " shown</span>" +
          (l.next ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="cp-more">Load more</button>' : "") + "</div>";
      }
      box.innerHTML = html;
      var f = focusId && box.querySelector('[data-email="' + focusId + '"]');
      if (f) f.focus({ preventScroll: false });
    }
    function cpOpenEmail(id) {
      var box = cpPane("emails");
      var c = cp.c;
      if (!box || !c) return;
      cp.reading = String(id);
      var seq = ++cp.readSeq;
      var back = '<button type="button" class="fop-back fcu-mail__back" data-action="cp-back">← Emails</button>';
      mailReadThread(box, cp.list && cp.list.emails, id, back, function () {
        return seq === cp.readSeq && cp.c === c && cp.reading === String(id);
      });
    }
    // The newest loaded email in the thread with key k, opened; false when
    // none is loaded (HubSpot may not have that email yet).
    function cpFocusThread(k) {
      var hit = ((cp.list && cp.list.emails) || []).filter(function (e) { return mailThreadKey(e) === k; })[0];
      if (!hit) return false;
      cpOpenEmail(hit.id);
      return true;
    }
    function cpBack() {
      var was = cp.reading;
      cp.reading = "";
      cp.readSeq++;
      if (cp.list) cpPaintEmails(was); else cpLoadEmails(false);
    }

    // Customers, link and unlink
    function cpPaintCustomers() {
      var box = cpPane("customers");
      var c = cp.c;
      if (!box || !c) return;
      var list = c.customers || [];
      var dis = cp.busy ? " disabled" : "";
      var html = (cp.err ? '<div class="fop-alert fop-alert--error">' + esc(cp.err) + "</div>" : "");
      html += list.length
        // Each customer (2026-12-07, on request: "the customer id, billship,
        // name, address, and ag/lp pill, the owner, and number of orders
        // (which should be a link)"). The name opens the customer; the
        // orders count opens the customer with its orders panel (Cmd / Ctrl
        // click: order placement in a new tab).
        ? '<ul class="fct-cp__custs">' + list.map(function (x) {
            var n = Number(x.orders);
            var orders = x.orders == null ? ""
              : n > 0 && x.e_customer_id
                ? '<a class="fcu-link" data-action="cp-orders" data-hs="' + esc(x.hs_id) + '" href="' + esc(withActAs(opBase() + "", { e_customer_id: x.e_customer_id })) + '">' +
                  n.toLocaleString("en-US") + (n === 1 ? " order" : " orders") + "</a>"
                : "<span>0 orders</span>";
            var meta = [x.owner_name ? "<span>" + esc(x.owner_name) + "</span>" : "", orders].filter(Boolean).join('<span aria-hidden="true">·</span>');
            return '<li class="fct-cp__cust"><div class="fct-cp__main">' +
              '<span class="fct-cp__pills">' + cuIdPill(x.e_customer_id) + cuKindPill(cuKind(x.name)) + cuFlagPills(x.flag) + "</span>" +
              '<button type="button" class="fct-cp__open" data-action="cp-cust" data-hs="' + esc(x.hs_id) + '" title="Open ' + esc(x.name) + '">' +
              '<span class="fct-cp__cname">' + esc(cuShortName(x.name) || x.name || "(no name)") + "</span></button>" +
              (x.address ? '<span class="fct-cp__addr">' + esc(x.address) + "</span>" : "") +
              (meta ? '<span class="fct-cp__meta">' + meta + "</span>" : "") + "</div>" +
              // An explicit button rather than an × (2026-12-07, on request).
              '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fct-cp__unlink" data-action="cp-unlink" data-hs="' + esc(x.hs_id) + '"' + dis +
              ' aria-label="Unlink ' + esc(x.name) + '">Unlink customer</button></li>';
          }).join("") + "</ul>"
        : '<div class="fcu-mail__empty"><div>No customers linked to this contact.</div></div>';
      // Suggested matches (from the contacts list, contacts with no customer):
      // the table's "N suggested matches" opens the sidebar here.
      var sugg = list.length ? [] : (cp.c.suggest || []);
      if (sugg.length) {
        html += '<div class="fct-cp__sugghd">Suggested matches</div><ul class="fct-cp__custs fct-cp__custs--sugg">' + sugg.map(function (x) {
          return '<li class="fct-cp__cust"><div class="fct-cp__main">' +
            '<span class="fct-cp__pills">' + cuIdPill(x.e_customer_id) + cuKindPill(cuKind(x.name)) + cuFlagPills(x.flag) + "</span>" +
            '<span class="fct-cp__cname">' + esc(cuShortName(x.name) || x.name || "(no name)") + "</span>" +
            (x.place ? '<span class="fct-cp__addr">' + esc(x.place) + "</span>" : "") + "</div>" +
            '<button type="button" class="fop-btn fop-btn--sm" data-action="cp-link-sugg" data-hs="' + esc(x.hs_id) + '"' + dis +
            ' aria-label="Link ' + esc(x.name) + '">' + lucideIcon("plus") + "Link</button></li>";
        }).join("") + "</ul>";
      }
      if (cp.pick) {
        html += '<div class="fct-cp__pick"><div class="fct-cp__pickrow"><label class="fcu-search">' + lucideIcon("search") +
          '<input type="search" data-cp-q placeholder="Customer name, id or city" aria-label="Search customers" autocomplete="off"></label>' +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="cp-pick-x">Cancel</button></div>' +
          '<div class="fct-pick__list" data-cp-list></div></div>';
      } else {
        html += '<div class="fct-cp__actions"><button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="cp-pick"' + dis + ">" +
          lucideIcon("plus") + "Link customer</button>" + (cp.busy ? '<span class="fop-spinner fct-spin"></span>' : "") + "</div>";
      }
      box.innerHTML = html;
      if (cp.pick) {
        var q = box.querySelector("[data-cp-q]");
        q.value = cp.pick.q;
        cpPaintPick();
      }
    }
    function cpPaintPick() {
      var el = cpEl.querySelector("[data-cp-list]");
      var p = cp.pick;
      if (!el || !p) return;
      var html;
      // Searching shows from the first key (p.typing, before the debounce)
      // until the answer, also over the last results, which stay dimmed
      // (2026-12-07, on request: "when it's already showing customers, and
      // i change something in the searchbox, it doesn't show the loading
      // symbol while it's evaluating the new search").
      var busy = p.loading || p.typing;
      var spin = '<div class="fct-pick__msg"><span class="fop-spinner fct-spin"></span> Searching…</div>';
      if (p.error && !busy) html = '<div class="fct-pick__msg fop-alert fop-alert--error">' + esc(p.error) + "</div>";
      else if (!p.q && !busy) html = '<div class="fct-pick__msg fop-muted">Type part of a customer name, an Eclipse id or a city.</div>';
      else if (busy && !p.list.length) html = spin;
      else if (!p.list.length) html = '<div class="fct-pick__msg fop-muted">No customers match “' + esc(p.q) + "”.</div>";
      else {
        var have = {};
        (cp.c.customers || []).forEach(function (x) { have[x.hs_id] = 1; });
        html = p.list.map(function (x) {
          var on = have[x.hs_id];
          return '<button type="button" class="fct-pick__item" data-action="cp-pick-cust" data-hs="' + esc(x.hs_id) + '"' + (on ? " disabled" : "") + ">" +
            '<span class="fct-pick__name">' + esc(x.name || "(no name)") + (on ? ' <span class="fop-muted">(linked)</span>' : "") + "</span>" +
            '<span class="fct-pick__meta">' + cuFlagPills(x.flag) + esc([x.e_customer_id, x.place, x.owner_name].filter(Boolean).join(" · ")) + "</span></button>";
        }).join("");
        if (busy) html = spin + '<div class="fct-pick__stale">' + html + "</div>";
      }
      el.innerHTML = html;
    }
    // Every key: Searching at once (cpPickSoon then asks after 250 ms).
    function cpPickTyped() {
      var p = cp.pick;
      var input = cpEl.querySelector("[data-cp-q]");
      if (!p || !input) return;
      var typing = input.value.trim().toLowerCase() !== p.q;
      if (typing !== p.typing) { p.typing = typing; cpPaintPick(); }
      cpPickSoon();
    }
    var cpPickSoon = debounce(function () {
      var p = cp.pick;
      var input = cpEl.querySelector("[data-cp-q]");
      if (!p || !input) return;
      var q = input.value.trim().toLowerCase();
      p.typing = false;
      if (q === p.q) { cpPaintPick(); return; }
      p.q = q;
      p.error = "";
      var id = ++p.req;
      if (!q) { p.list = []; p.loading = false; cpPaintPick(); return; }
      p.loading = true;
      cpPaintPick();
      getJson(CONTACTS_API, { customer_q: q }, LOAD_TIMEOUT_MS).then(function (d) {
        if (cp.pick !== p || id !== p.req) return;
        p.list = d.customers || [];
      }).catch(function (err) {
        if (cp.pick !== p || id !== p.req) return;
        p.error = (err && err.message) || "Could not search customers.";
      }).then(function () {
        if (cp.pick !== p || id !== p.req) return;
        p.loading = false;
        cpPaintPick();
      });
    }, 250);
    function cpSave(x, action) {
      var c = cp.c;
      if (!c || !x || cp.busy) return;
      cp.busy = true;
      cp.err = "";
      cp.pick = null;
      cpPaintCustomers();
      postJson(CONTACT_LINK_API, { contact_id: String(c.id), company_id: String(x.hs_id), action: action }).then(function (d) {
        if (Array.isArray(d.customers)) c.customers = d.customers;
        else if (action === "link") c.customers = (c.customers || []).concat([x]);
        else c.customers = (c.customers || []).filter(function (y) { return String(y.hs_id) !== String(x.hs_id); });
        c.suggest = (c.suggest || []).filter(function (y) { return String(y.hs_id) !== String(x.hs_id); });
        if (d.warning) cp.err = d.warning;
        if (hooks.contactChanged) hooks.contactChanged(c);
        // The customer panel's Contacts tab (postJson cleared the GET cache).
        if (kit.selected && kit.selected.hs_id) ctLoad(kit.selected);
      }).catch(function (err) {
        cp.err = (action === "link" ? "Could not link: " : "Could not unlink: ") + ((err && err.message) || "server error");
      }).then(function () {
        cp.busy = false;
        if (cp.c === c) cpPaintCustomers();
      });
    }
    function cpCust(hs) { return ((cp.c && cp.c.customers) || []).filter(function (x) { return String(x.hs_id) === String(hs); })[0] || null; }

    // A customer by HubSpot id in the customer panel (openPending, then the
    // record), as Sales Blitz does. x: { hs_id, name, e_customer_id, flag }.
    // withOrders: then its orders panel (the contact sidebar's "N orders").
    kit.openByHsId = function (x, withOrders) {
      var r = { hs_id: x.hs_id, name: x.name, e_customer_id: x.e_customer_id, billto_shipto_flag: x.flag || x.billto_shipto_flag || "" };
      if (kit.selected && String(kit.selected.hs_id) === String(r.hs_id)) {
        if (withOrders && kit.selected.e_customer_id) openOrders(kit.selected);
        return;
      }
      kit.openPending(r);
      getJson(CUSTOMERS_API, { hs_id: r.hs_id, owner: "all", e_user_id: user.e_user_id || "" }, LOAD_TIMEOUT_MS).then(function (d) {
        if (!kit.isPending(r)) return;
        var hit = (d.customers || []).filter(function (y) { return String(y.hs_id) === String(r.hs_id); })[0];
        if (hit) { openPanel(hit); if (withOrders && hit.e_customer_id) openOrders(hit); }
        else kit.failPending(r, "This customer was not found in HubSpot.");
      }).catch(function (err) {
        kit.failPending(r, (err && err.message) || "Could not load the customer.");
      });
    };
    // opts.tab: "customers" (the table's "N suggested matches") or emails.
    // opts.subject (Outlook Sync's Emails tab): on Emails, open the thread
    // with that subject once the list is in (mailThreadKey()), else the list.
    function cpOpen(c, opts) {
      if (!c || !c.id) return;
      var tab = opts && opts.tab === "customers" ? "customers" : "emails";
      var focus = opts && opts.subject ? mailThreadKey({ subject: opts.subject, id: "" }) : "";
      if (focus === "id:") focus = "";
      if (!cpEl.hidden && cp.c && String(cp.c.id) === String(c.id)) {
        if (cp.tab !== tab) cpSetTab(tab);
        if (focus && tab === "emails") {
          if (cp.list) cpFocusThread(focus); else cp.focus = focus;
        }
        return;
      }
      if (!ordersBox.hidden) closeOrders();
      cp = { c: c, tab: tab, focus: focus, list: null, reading: "", seq: cp.seq + 1, readSeq: cp.readSeq + 1, busy: false, err: "", pick: null };
      cpEl.hidden = false;
      cpEl.scrollTop = 0;
      // The page moves over for it, as for the customer panel (2026-12-07, on
      // request: "the contacts table and emails table in outlook should both
      // move over when the sidebar is opened, same as the customers and
      // orders tables"): body.fcu-panel-open pads the page at 1280px+.
      document.body.classList.add("fcu-panel-open");
      cpRender();
      cpReport();
      var xb = cpEl.querySelector('[data-action="cp-close"]');
      if (xb) xb.focus({ preventScroll: true });
    }
    function cpClose() {
      if (cpEl.hidden) return;
      cp.seq++;
      cp.readSeq++;
      cp.c = null;
      cp.pick = null;
      cpEl.hidden = true;
      cpEl.innerHTML = "";
      if (panel.hidden) document.body.classList.remove("fcu-panel-open", "fcu-panel-wide");
      cpReport();
    }
    kit.openContact = cpOpen;
    kit.closeContact = cpClose;

    // Its own clicks; they do not reach the page's or the panel's handlers.
    cpEl.addEventListener("click", function (e) {
      e.stopPropagation();
      var b = e.target.closest("[data-action]");
      if (!b || !cpEl.contains(b)) return;
      var a = b.getAttribute("data-action");
      if (a === "copy") cuCopy(b);
      else if (a === "cp-close") cpClose();
      else if (a === "cp-tab") cpSetTab(b.getAttribute("data-tab"));
      else if (a === "cp-open") cpOpenEmail(b.getAttribute("data-email"));
      else if (a === "cp-back") cpBack();
      else if (/^mail-(msg|who|quote|older)$/.test(a)) mailThreadClick(b);
      else if (a === "cp-more") cpLoadEmails(true);
      else if (a === "cp-retry") cpLoadEmails(false);
      else if (a === "cp-cust" || a === "cp-orders") {
        if (a === "cp-orders" && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button)) return;
        e.preventDefault();
        var x = cpCust(b.getAttribute("data-hs"));
        if (!x) return;
        cpClose();
        kit.openByHsId(x, a === "cp-orders");
      } else if (a === "cp-unlink") {
        var u = cpCust(b.getAttribute("data-hs"));
        if (!u) return;
        if (!window.confirm("Unlink " + cpName(cp.c) + " from " + (u.name || "this customer") + "?\n\nThis removes the association in HubSpot.")) return;
        cpSave(u, "unlink");
      } else if (a === "cp-link-sugg") {
        var sg = (cp.c.suggest || []).filter(function (z) { return String(z.hs_id) === b.getAttribute("data-hs"); })[0];
        if (sg) cpSave(sg, "link");
      } else if (a === "cp-pick") {
        cp.pick = { q: "", list: [], loading: false, error: "", req: 0 };
        cpPaintCustomers();
        var qi = cpEl.querySelector("[data-cp-q]");
        if (qi) qi.focus();
      } else if (a === "cp-pick-x") {
        cp.pick = null;
        cpPaintCustomers();
      } else if (a === "cp-pick-cust") {
        var y = cp.pick && cp.pick.list.filter(function (z) { return String(z.hs_id) === b.getAttribute("data-hs"); })[0];
        if (y) cpSave(y, "link");
      }
    });
    cpEl.addEventListener("input", function (e) { if (e.target.matches("[data-cp-q]")) cpPickTyped(); });
    // Escape (capture, before the customer panel's own handler): the search,
    // then the email, then the sidebar. Keys typed in another field on the
    // page are left alone.
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || cpEl.hidden || e.defaultPrevented) return;
      var t = e.target;
      if (t && t.closest && !cpEl.contains(t) && t.closest("input, select, textarea, [data-cell=\"pick\"]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (cp.pick) { cp.pick = null; cpPaintCustomers(); var pb = cpEl.querySelector('[data-action="cp-pick"]'); if (pb) pb.focus(); }
      else if (cp.reading) cpBack();
      else cpClose();
    }, true);

    function openPanel(r) {
      if (!r) return;
      cpClose();
      reset();
      pending = null;
      kit.selected = r;
      edit = null;
      document.body.classList.remove("fcu-editing");
      mailTab = "details";
      mailContact = null;
      var hasId = !!r.e_customer_id;
      // The Raw JSON link of a record with no Eclipse id shows this row.
      if (!hasId) rawJsonRows[r.hs_id || ""] = r;
      // Header and buttons pinned while the rest scrolls (2026-12-03, on
      // request: "everything above the details/email tabs, be fixed").
      panel.innerHTML = '<div class="fcu-panel__top">' + headHtml(r) +
        '<div class="fcu-panel__actions">' +
        // Orders (2026-11-26, on request, was Place order): order placement's
        // orders list for this customer (Bill to / Ship to cards, New order,
        // New ship-to, its orders).
        // A plain click opens it in the orders panel (openOrders()); a Cmd /
        // Ctrl / middle click still opens the full page in a new tab.
        (hasId
          ? '<a class="fop-btn" data-action="orders" title="Orders (' + altKey("O") + ')" href="' + esc(withActAs(opBase() + "", { e_customer_id: r.e_customer_id })) + '">' + lucideIcon("clipboardList") + "Orders</a>"
          : '<button type="button" class="fop-btn" disabled title="This customer has no Eclipse id yet">' + lucideIcon("clipboardList") + "Orders</button>") +
        // New ship-to (2026-11-26, on request: "move the new shipto button to
        // below the orders button. only on billtos"; it left the framed
        // orders list). Opens the New ship-to form in the orders panel; a
        // Cmd / Ctrl / middle click opens the full page in a new tab.
        (hasId && cuIsBill(r)
          ? '<a class="fop-btn fop-btn--ghost" data-action="new-ship-to" title="New ship-to (' + altKey("N") + ')" href="' + esc(withActAs(opBase() + "new-customer/", { e_bill_to_id: r.e_customer_id })) + '">+ New ship-to</a>'
          : "") +
        "</div>" +
        // Details / Emails tabs (2026-11-30, on request): Details is the
        // panel as before; Emails lists this record's emails (mailTabHtml()).
        // Pinned with the header (2026-12-03, on request).
        mailTabsHtml(r) + "</div>" +
        '<div class="fcu-pane" data-pane="details"' + (r.hs_id && mailTab !== "details" ? " hidden" : "") + ">" +
        '<div class="fcu-panel__body">' +
        // Order (2026-11-26, on request): the name is only in the header;
        // Bill to / Ship-tos sit last, above the links.
        propHtml("Owner", r.owner_name || (r.owner_id ? "Owner " + r.owner_id : "")) +
        // Copy and Open in Google Maps (2026-12-02, on request): Maps top
        // right of the label line like the editable properties' pencil,
        // copy right after the address like the phones and emails.
        (cuAddress(r)
          ? '<div class="fcu-prop fcu-prop--btns"><div class="fcu-prop__lbl">Address<span class="fcu-prop__btns">' +
            '<a class="fcu-copy" target="_blank" rel="noopener" title="Open in Google Maps" aria-label="Open in Google Maps" href="' +
            esc(GMAPS_SEARCH + encodeURIComponent(cuMapAddress(r))) + '">' + lucideIcon("mapPin") + "</a>" +
            '</span></div><div class="fcu-prop__val">' + esc(cuAddress(r)) + cuCopyBtn(cuAddress(r), "address") + "</div></div>"
          : propHtml("Address", "")) +
        // Editable (2026-11-27, on request): Phones, Industry, Description
        // here and Project Harvest customer type below Price class; see
        // editPropHtml(). A record with no HubSpot id shows them read-only.
        // Home branch above Phones (2026-11-27, on request).
        propHtml("Home branch", cuBranch(r.home_branch)) +
        (r.hs_id ? editPropHtml("phones", r) : propHtml("Phones", "", cuPhonesHtml(cuParsePhones(r.all_phones)))) +
        // Emails below Phones (2026-12-01, on request), HubSpot's email.
        (r.hs_id ? editPropHtml("emails", r) : propHtml("Emails", "", cuEmailsHtml(cuParseEmails(r.email)))) +
        (r.hs_id ? editPropHtml("industry", r) : propHtml("Industry", r.industry)) +
        (r.hs_id ? editPropHtml("description", r) : propHtml("Description", "", editViewHtml("description", r))) +
        // Terms right above Price class (2026-12-02, on request): the
        // bill-to's Eclipse terms code, filled by loadAcctForms() once the
        // customer data loads. No credit limit: hover / focus also opens a
        // popover with the account form links. Needs an Eclipse id.
        (hasId
          ? '<div class="fcu-prop" data-cell="terms"><div class="fcu-prop__lbl">Terms</div>' +
            '<div class="fcu-prop__val"><span class="fop-muted">…</span></div></div>'
          : "") +
        // Price class: hover / focus shows a popover pointing at the Price
        // class change form (2026-11-26, on request: "when i hover over price
        // class, show a tooltip saying that i can submit this form to change
        // it"); same link as the one under the panel. Needs an Eclipse id.
        (hasId
          // Dotted label + info icon like Terms (2026-12-02, on request).
          ? '<div class="fcu-prop fcu-pc fcu-terms" tabindex="0"><div class="fcu-prop__lbl"><span class="fcu-terms__lbl">Price class' + INFO_ICON + "</span></div>" +
            '<div class="fcu-prop__val">' + cell(r.price_class) + "</div>" +
            '<div class="fcu-pc__pop" role="tooltip">To change this customer\'s price class, submit the ' +
            '<a class="fcu-link" target="_blank" rel="noopener" href="' + esc(priceClassUrl(r)) + '">Price class change form' + EXT_ICON + "</a>.</div></div>"
          : propHtml("Price class", r.price_class)) +
        // Project Harvest customer type (2026-11-27, on request): HubSpot's
        // project_harvest___new_prospect, sent as ph_type by the customers
        // list flow. Editable since 2026-11-27.
        (r.hs_id ? editPropHtml("ph_type", r) : propHtml("Project Harvest customer type", r.ph_type)) +
        // PH company notes (2026-11-26, on request: HubSpot's ph_notes, from
        // the customers list flow); line breaks kept.
        propHtml("PH company notes", r.ph_notes, r.ph_notes ? '<span class="fcu-prop__notes">' + esc(r.ph_notes) + "</span>" : "") +
        // PH prospect notes, equipment and parts (2026-11-26, on request:
        // "only show those if they're populated").
        (r.ph_notes_equipment ? propHtml("PH prospect notes - equipment", "", '<span class="fcu-prop__notes">' + esc(r.ph_notes_equipment) + "</span>") : "") +
        (r.ph_notes_parts ? propHtml("PH prospect notes - parts", "", '<span class="fcu-prop__notes">' + esc(r.ph_notes_parts) + "</span>") : "") +
        // # Orders right above Ship-tos / Bill to (2026-11-27, on request).
        // It opens the orders panel like the Orders button (2026-11-26, on
        // request: "make clicking #orders open the orders thing"); same
        // data-action, so the panel's click handler covers it.
        propHtml("# Orders", String(r.deals || 0), hasId
          ? '<a class="fcu-link" data-action="orders" title="Orders (' + altKey("O") + ')" href="' + esc(withActAs(opBase() + "", { e_customer_id: r.e_customer_id })) + '">' + esc(String(r.deals || 0)) + "</a>"
          : "") +
        '<div data-cell="family"></div>' +
        "</div>" +
        // Links (2026-12-02, on request): only Open in HubSpot. The Price
        // class change form and the account form links left; they are in the
        // Price class and Terms popovers.
        // Raw JSON under it (2026-12-03, on request, rawJsonOn(): BECCHR
        // only): the customer-lookup answer, or the list row when the record
        // has no Eclipse id.
        ((r.hs_id && hsLinks()) || rawJsonOn()
          ? '<div class="fcu-panel__links">' +
            (r.hs_id && hsLinks() ? '<a class="fcu-link" target="_blank" rel="noopener" href="' + esc(HS_COMPANY + r.hs_id) + '">Open in HubSpot' + EXT_ICON + "</a>" : "") +
            (rawJsonOn()
              ? '<a class="fcu-link" ' + (hasId ? rawJsonAttrs("customer", r.e_customer_id) : rawJsonAttrs("customer-row", r.hs_id || "")) + ">Raw JSON" + EXT_ICON + "</a>"
              : "") +
            "</div>"
          : "") +
        // Created / Last updated footer (2026-11-27, on request: "show
        // created at and last modified at as gray at the bottom of the
        // panel", then "like this" with a ProfitPad CRM record card): a
        // shaded bar across the bottom, Created left, Last updated right.
        ((r.created || r.modified)
          ? '<div class="fcu-panel__meta">' +
            (r.created ? "<span>Created " + esc(cuDate(r.created, true)) + "</span>" : "<span></span>") +
            (r.modified ? "<span>Modified " + esc(cuDate(r.modified, true)) + "</span>" : "") +
            "</div>"
          : "") +
        "</div>" +
        (r.hs_id ? '<div class="fcu-pane fct-pane" data-pane="contacts"' + (mailTab === "contacts" ? "" : " hidden") + "></div>" : "") +
        (r.hs_id ? '<div class="fcu-pane fcu-mail" data-pane="emails"' + (mailTab === "emails" ? "" : " hidden") + "></div>" : "");
      mailReset();
      showPanel();
      markPicked(r);
      if (r.hs_id && mailTab === "emails") mailShow(r);
      else if (r.hs_id && mailFresh(r)) mailPaintList(r);
      // Orders, then emails, in the background (2026-11-30).
      preload(r);
      loadAcctForms(r);
      panel.querySelector('[data-action="close"]').focus({ preventScroll: true });
      // Industry labels (most HubSpot values are codes like FARMING).
      if (r.industry && !cuIndustries) {
        cuLoadIndustries().then(function () {
          if (kit.selected === r && !(edit && edit.key === "industry")) paintEdit("industry");
        }).catch(function () {});
      }
      loadFamily(r);
      // Another customer while the orders panel is open: show its orders
      // instead (or close the panel when it has no Eclipse id).
      if (!ordersBox.hidden) { if (hasId) openOrders(r); else closeOrders(); }
      syncUrl();
    }
    kit.openPanel = openPanel;

    // ── The URL follows what is open (2026-11-26, on request: "when
    // something is selected, it should go into the url query params so a
    // refresh goes to the same spot") ──
    // hs_customer_id: the customer in the panel; orders=1 (its orders list)
    // or orders=shipto (the New ship-to form) while the orders panel is
    // open; e_sorder_id: the order open inside that panel. Written on every
    // open / close and after each Back / Forward (the entry it lands on keeps
    // the URL it had when it was left). kit.restore() reopens them.
    function frameOrderId() {
      try {
        var w = ordersFrame.contentWindow;
        return (w && new URLSearchParams(w.location.search.replace(/\?/g, "&")).get("e_sorder_id")) || "";
      } catch (err) { return ""; }
    }
    function syncUrl() {
      var r = kit.selected || pending;
      var on = !ordersBox.hidden;
      setUrlParam("hs_customer_id", r && r.hs_id ? String(r.hs_id) : null);
      setUrlParam("orders", on ? (ordersFor.indexOf("shipto:") === 0 ? "shipto" : "1") : null);
      setUrlParam("e_sorder_id", (on && frameOrderId()) || null);
      // Emails tab and the email open in it (2026-11-30).
      var tabOn = !!(kit.selected && kit.selected.hs_id && mailTab !== "details");
      var mailOn = tabOn && mailTab === "emails";
      setUrlParam("tab", tabOn ? mailTab : null);
      setUrlParam("email", mailOn && mailReading ? mailReading : null);
      // ?contact= (2026-12-07): Emails filtered to one contact.
      setUrlParam("contact", mailOn && mailContact ? mailContact.id : null);
    }
    kit.syncUrl = syncUrl;

    // ── Orders panel (2026-11-26, on request: "when you click orders, the
    // customer sidebar slides to the left, and then you get the [orders]
    // page as another sidebar to its right") ──
    // Order placement's orders list (../?e_customer_id=) in a frame. Framed
    // inside this page, order placement drops its own sidebar, phone bar
    // and feedback note (fopEmbedded()). Clicking an order, New order and
    // so on stay inside the frame.
    var ordersBox = root.querySelector('[data-cell="orders"]');
    var ordersFrame = root.querySelector('[data-cell="orders-frame"]');
    var ordersFor = "";
    function openOrders(r, what, orderId) {
      if (!r || !r.e_customer_id) return;
      // what "shipto": the New ship-to form for this bill-to (its ← Orders
      // link then shows the orders list in the same frame).
      var shipto = what === "shipto";
      // orderId: an order to show in the frame instead of the list (a
      // refresh with ?e_sorder_id=); its back link still walks to the list.
      var url = shipto ? withActAs(opBase() + "new-customer/", { e_bill_to_id: r.e_customer_id })
        : orderId ? withActAs(opBase() + "", { e_sorder_id: orderId })
        : withActAs(opBase() + "", { e_customer_id: r.e_customer_id });
      var key = (shipto ? "shipto:" : "") + r.e_customer_id;
      ordersFrame.title = (shipto ? "New ship-to: " : "Orders: ") + (cuShortName(r.name) || r.e_customer_id);
      if (ordersFor !== key) {
        ordersFor = key;
        document.body.classList.remove("fcu-orders-full");
        ordersFrame.src = url;
      }
      ordersBox.hidden = false;
      navPush("orders");
      syncUrl();
      // Next frame, so the slide-in transition runs from off screen.
      requestAnimationFrame(function () { document.body.classList.add("fcu-orders-open"); });
    }
    kit.openOrders = openOrders;
    // The frame posts { fopView } on every render (order placement's
    // paintHeader()); an order (new or existing) and its done page widen
    // the panel to the whole screen right of the sidebar (2026-11-26, on
    // request: "once they get to the new order page, it should take up the
    // whole screen, but still have the sidebar"); the orders list, ship-to
    // picker and customer search shrink it back.
    window.addEventListener("message", function (e) {
      if (e.origin !== window.location.origin || e.source !== ordersFrame.contentWindow) return;
      if (!e.data || ordersBox.hidden) return;
      // The orders list's "← <customer>" back link (2026-11-26): close the
      // panel, back to the customer.
      if (e.data.fopClose) { closeOrders(); return; }
      if (typeof e.data.fopView !== "string") return;
      document.body.classList.toggle("fop-frame-modal", !!e.data.fopModal);
      document.body.classList.toggle("fcu-orders-full", e.data.fopView === "order" || e.data.fopView === "done");
      // the frame's own URL settles after its render: then mirror its order
      setTimeout(syncUrl, 0);
    });
    // noTrim: closePanel() is closing both and trims history once itself.
    function closeOrders(noTrim) {
      if (ordersBox.hidden) return;
      document.body.classList.remove("fcu-orders-open", "fcu-orders-full", "fop-frame-modal");
      ordersBox.hidden = true;
      // A fresh, empty frame in place of the old one: removing a frame also
      // drops its history entries (order placement pushes one per screen),
      // so a later Back is not spent on a hidden frame.
      var fresh = ordersFrame.cloneNode(false);
      fresh.removeAttribute("src");
      ordersFrame.parentNode.replaceChild(fresh, ordersFrame);
      ordersFrame = fresh;
      ordersFor = "";
      syncUrl();
      // After the frame is gone, so the step back lands on our own entry.
      if (!noTrim) navTrim(1);
      var ob = panel.querySelector('[data-action="orders"]');
      if (ob) ob.focus({ preventScroll: true });
    }
    kit.closeOrders = closeOrders;

    // ── Back / Forward and the phone back gesture (2026-11-26, on request:
    // "it's possible to actually get stuck in some places on mobile") ──
    // Opening the customer panel pushes one history entry ({ fcu: "panel" }),
    // the orders panel a second ({ fcu: "orders" }). Order placement in the
    // frame pushes its own entries above those, so Back walks an order →
    // the orders list → closes the orders panel → closes the customer
    // panel → leaves the page. Closing with ×, Escape or a back link steps
    // history back to match (navTrim), so buttons and Back agree.
    var NAV_DEPTH = { panel: 1, orders: 2 };
    var navAt = 0;     // how many of our entries sit at and below the current one
    var navSkip = 0;   // popstates caused by navTrim itself: ignore them
    function navLevel() {
      var s = window.history.state;
      return (s && NAV_DEPTH[s.fcu]) || 0;
    }
    function navPush(kind) {
      if (navAt >= NAV_DEPTH[kind]) return;
      window.history.pushState({ fcu: kind }, "", window.location.href);
      navAt = NAV_DEPTH[kind];
    }
    kit.navPush = navPush;
    function navTrim(level) {
      if (navAt <= level) return;
      navSkip++;
      window.history.go(level - navAt);
      navAt = level;
    }
    // A reload starts with both panels closed: forget any entry of ours.
    if (navLevel()) window.history.replaceState(null, "", window.location.href);
    window.addEventListener("popstate", function () {
      onPop();
      // the entry Back / Forward landed on (or the one pushed back) shows
      // what is open now
      syncUrl();
    });
    function onPop() {
      if (navSkip) { navSkip--; return; }
      navAt = navLevel();
      if (navAt < 2 && !ordersBox.hidden) {
        // An unsaved order in the frame asks first (order placement's
        // confirmLeave, exposed as fopCanLeave when framed).
        var ok = true;
        try { var w = ordersFrame.contentWindow; if (w && w.fopCanLeave) ok = w.fopCanLeave(); } catch (err) { /* not ready */ }
        if (!ok) { window.history.pushState({ fcu: "orders" }, "", window.location.href); navAt = 2; return; }
        closeOrders();
      }
      if (navAt < 1 && !panel.hidden) {
        if (hooks.leave && !hooks.leave()) { window.history.pushState({ fcu: "panel" }, "", window.location.href); navAt = 1; return; }
        closePanel();
      }
    }

    // ── Bill to / Ship-tos in the panel (2026-11-26, on request) ──
    // A ship-to links to its bill-to; a bill-to lists its other ship-tos.
    // One call per bill-to (bill_to=<id>&ids=<e_ship_to_ids>) returns the
    // bill-to and every ship-to; answers are cached per bill-to id.
    // familyRows: the rows behind the links now shown, by E customer id.
    var familyCache = {};
    var familyRows = {};
    // More than FAMILY_SHOWN links: the rest start hidden behind a
    // "Show N more" button that toggles them (2026-11-30, on request).
    var FAMILY_SHOWN = 5;
    function familyHtml(label, rows) {
      familyRows = {};
      var extra = rows.length - FAMILY_SHOWN;
      return propHtml(label, "", '<ul class="fcu-family">' + rows.map(function (f, i) {
        var key = String(f.e_customer_id);
        familyRows[key] = f;
        var place = [f.city, f.state].filter(Boolean).join(", ");
        return '<li' + (extra > 0 && i >= FAMILY_SHOWN ? " hidden" : "") + '><a class="fcu-family__a" data-family="' + esc(key) + '" href="' + esc(withActAs(opBase() + "customers/", { q: "." + key })) + '">' +
          cuIdPill(f.e_customer_id) + '<span class="fcu-family__name">' + esc(cuShortName(f.name) || "Customer") + "</span>" +
          (place ? '<span class="fcu-family__place">' + esc(place) + "</span>" : "") + "</a></li>";
      }).join("") + "</ul>" +
        (extra > 0 ? '<button type="button" class="fcu-family__more" data-action="family-more" data-more="' + extra + '" aria-expanded="false">Show ' + extra + " more</button>" : ""));
    }
    function loadFamily(r) {
      var box = panel.querySelector('[data-cell="family"]');
      if (!box) return;
      var bill = cuIsBill(r), ship = cuIsShip(r);
      var billTo = bill ? String(r.e_customer_id || "") : String(r.bill_to_id || "");
      var label = bill ? "Ship-tos" : "Bill to";
      if (!billTo || (!bill && !ship)) return;
      function paint(rows) {
        if (kit.selected !== r) return;
        // An answer without ship_to_ids is from the flow before bill_to
        // existed (a plain page of customers): show nothing rather than
        // strangers.
        if (rows.length && !rows.some(function (f) { return Array.isArray(f.ship_to_ids); })) { box.innerHTML = ""; return; }
        var shipIds = (r.ship_to_ids || []).map(String);
        var list = rows.filter(function (f) {
          var id = String(f.e_customer_id);
          if (!bill) return id === billTo;
          return id !== billTo && (String(f.bill_to_id) === billTo || shipIds.indexOf(id) !== -1);
        });
        if (list.length) box.innerHTML = familyHtml(label, list);
        // A bill-to with no other ship-tos; a bill-to id HubSpot has no
        // record for shows just the id.
        else if (bill) box.innerHTML = propHtml(label, ship ? "Only itself" : "None");
        else box.innerHTML = propHtml(label, "", cuIdPill(billTo));
      }
      if (familyCache[billTo]) { paint(familyCache[billTo]); return; }
      box.innerHTML = propHtml(label, "", '<span class="fop-muted">Loading…</span>');
      var q = { bill_to: billTo, e_user_id: user.e_user_id || "" };
      if (bill && r.ship_to_ids && r.ship_to_ids.length) q.ids = r.ship_to_ids.join(",");
      getJson(CUSTOMERS_API, q, LOAD_TIMEOUT_MS).then(function (d) {
        familyCache[billTo] = d.customers || [];
        paint(familyCache[billTo]);
      }).catch(function () {
        if (kit.selected !== r) return;
        box.innerHTML = propHtml(label, "", '<span class="fop-muted">Could not load the ' + (bill ? "ship-tos" : "bill-to") + ".</span>");
      });
    }

    // fromForm: the form's own × or Close (it already asked about unsaved
    // input); hooks.closed() may move focus (Customers: Create customer).
    function closePanel(fromForm) {
      cpClose();
      if (panel.hidden) return;
      closeOrders(true);
      navTrim(0);
      var i = indexOf(kit.selected || pending);
      kit.selected = null;
      pending = null;
      edit = null;
      mailReset();
      document.body.classList.remove("fcu-editing");
      syncUrl();
      var wasOther = reset();
      panel.hidden = true;
      panel.innerHTML = "";
      panel.classList.remove("fcu-panel--wide");
      document.body.classList.remove("fcu-panel-wide");
      if (cpEl.hidden) document.body.classList.remove("fcu-panel-open");   // the contact sidebar keeps the page moved over
      if (hooks.closed && hooks.closed(wasOther, fromForm)) return;
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var btn = i >= 0 && root.querySelector('[data-open="' + i + '"]');
      if (btn) btn.focus({ preventScroll: true });
    }
    kit.closePanel = closePanel;

    // Clicks inside the panel: Orders, New ship-to, ×, Bill to / Ship-to.
    panel.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      // Copy buttons (2026-12-02): before onEditClick, so a copy on Phones
      // or Emails does not open the editor.
      if ((b = t.closest('[data-action="copy"]'))) { cuCopy(b); return; }
      // Terms / Price class popovers (2026-12-02, on request): a click
      // toggles them. Open (from hover or an earlier click) → shut; shut →
      // open. Links inside the popover work as before.
      if ((b = t.closest(".fcu-pc")) && !t.closest(".fcu-pc__pop")) {
        if (b._wasOpen) {
          b.classList.add("fcu-pc--shut");
          if (b.contains(document.activeElement)) document.activeElement.blur();
        } else {
          b.classList.remove("fcu-pc--shut");
          b.focus({ preventScroll: true });
        }
        b._wasOpen = null;
        return;
      }
      if (onEditClick(e)) return;
      if ((b = t.closest('[data-action^="mail-"]'))) { onMailClick(b); return; }
      if (t.closest('[data-action="orders"]')) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        // Orders again while this customer's orders are open: close them.
        if (!ordersBox.hidden && kit.selected && ordersFor === String(kit.selected.e_customer_id)) closeOrders();
        else openOrders(kit.selected);
      } else if (t.closest('[data-action="new-ship-to"]')) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        // Again while this bill-to's New ship-to form is open: close it.
        if (!ordersBox.hidden && kit.selected && ordersFor === "shipto:" + kit.selected.e_customer_id) closeOrders();
        else openOrders(kit.selected, "shipto");
      } else if (t.closest('.fcu-panel__x[data-action="close"]')) {
        closePanel();
      } else if ((b = t.closest('[data-action="family-more"]'))) {
        // Ship-tos past the first five: show or hide them.
        var open = b.getAttribute("aria-expanded") !== "true";
        var ul = b.parentNode.querySelector(".fcu-family");
        if (ul) Array.prototype.forEach.call(ul.children, function (li, i) { if (i >= FAMILY_SHOWN) li.hidden = !open; });
        b.setAttribute("aria-expanded", open ? "true" : "false");
        b.textContent = open ? "Show less" : "Show " + b.getAttribute("data-more") + " more";
      } else if ((b = t.closest("[data-family]"))) {
        // Bill to / Ship-to link in the panel: opens that customer here; a
        // Cmd / Ctrl / Shift / middle click follows the href (a search for
        // its id on Customers) in a new tab.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        openPanel(familyRows[b.getAttribute("data-family")]);
      }
    });

    // Whether a Terms / Price class popover was open before this press (the
    // press itself focuses the row, which would open it): a mouse reads
    // what shows now (hover); touch reads focus, since a tap sets both.
    panel.addEventListener("pointerdown", function (e) {
      var pc = e.target.closest(".fcu-pc");
      if (!pc || e.target.closest(".fcu-pc__pop")) return;
      var pop = pc.querySelector(".fcu-pc__pop");
      pc._wasOpen = e.pointerType === "mouse"
        ? !!pop && getComputedStyle(pop).display !== "none"
        : pc.contains(document.activeElement) && !pc.classList.contains("fcu-pc--shut");
    });
    // A popover shut by a click opens on hover again once the mouse leaves.
    panel.addEventListener("mouseout", function (e) {
      var pc = e.target.closest(".fcu-pc");
      if (pc && !pc.contains(e.relatedTarget)) pc.classList.remove("fcu-pc--shut");
    });

    document.addEventListener("keydown", function (e) {
      // With the orders panel open, Escape closes that first; hooks.busy()
      // keeps a half-filled form open. (Keys typed inside the frame stay in
      // the frame.)
      if (e.key === "Escape" && !ordersBox.hidden && !e.defaultPrevented) { closeOrders(); return; }
      // An email open in the Emails tab: Escape goes back to the list first.
      if (e.key === "Escape" && !panel.hidden && mailReading && !e.defaultPrevented) { mailBack(); return; }
      if (e.key === "Escape" && !panel.hidden && !e.defaultPrevented && !(hooks.busy && hooks.busy())) closePanel();
      // Customer panel open: Alt+O (Control+O on a Mac) is its Orders button
      // and Alt+N its New ship-to (2026-11-26, on request), each a toggle
      // like a click. A panel without the button (no Eclipse id, not a
      // bill-to, the New customer form) leaves the key to rail.js (Alt+O:
      // the Orders page).
      if (isShortcutMod(e) && !e.shiftKey && !panel.hidden && !e.defaultPrevented && (e.code === "KeyO" || e.code === "KeyN")) {
        var sb = panel.querySelector(e.code === "KeyO" ? 'a[data-action="orders"]' : 'a[data-action="new-ship-to"]');
        if (sb) { e.preventDefault(); sb.click(); }
      }
    });

    // ?hs_customer_id= (+ orders, e_sorder_id), written by syncUrl(): a
    // refresh or a shared link reopens that customer's panel, and its orders
    // panel (or New ship-to form, or the order) when those were open. The
    // params come off this entry first, so Back from the reopened panel lands
    // on the plain list; syncUrl() puts them on the panel's own entry.
    kit.restore = function (params) {
      var keepHs = String(params.get("hs_customer_id") || "").trim();
      if (!/^\d+$/.test(keepHs)) return;
      var keepOrders = params.get("orders") || "";
      var keepOrder = String(params.get("e_sorder_id") || "").trim();
      // ?email= (2026-11-30): the email open in the Emails tab.
      var keepEmail = String(params.get("email") || "").trim();
      var keepTab = params.get("tab") === "emails";
      var keepContacts = params.get("tab") === "contacts";
      var keepContact = String(params.get("contact") || "").trim();
      setUrlParam("hs_customer_id", null);
      setUrlParam("orders", null);
      setUrlParam("e_sorder_id", null);
      setUrlParam("tab", null);
      setUrlParam("email", null);
      setUrlParam("contact", null);
      getJson(CUSTOMERS_API, { hs_id: keepHs, owner: "all", e_user_id: user.e_user_id || "" }, LOAD_TIMEOUT_MS).then(function (d) {
        var r = (d.customers || []).filter(function (c) { return String(c.hs_id) === keepHs; })[0];
        if (!r || !panel.hidden) return;
        openPanel(r);
        // ?contact=: the chip's name comes from the Contacts tab's answer.
        if (keepTab && /^\d{1,20}$/.test(keepContact)) {
          mailContact = { id: keepContact, name: "this contact" };
          cachedGetJson(CONTACTS_API, { hs_company_id: r.hs_id }, LOAD_TIMEOUT_MS).then(function (d) {
            var hit = (d.contacts || []).filter(function (c) { return String(c.id) === keepContact; })[0];
            if (!hit || !mailContact || mailContact.id !== keepContact || kit.selected !== r) return;
            mailContact.name = ctName(hit);
            var nm = panel.querySelector(".fcu-mail__chip strong");
            if (nm) nm.textContent = mailContact.name;
          }).catch(function () { /* the chip keeps "this contact" */ });
        }
        if (keepTab && keepEmail && /^\d{1,20}$/.test(keepEmail)) kit.mailOpen(r, keepEmail);
        else if (keepTab) mailSetTab("emails");
        else if (keepContacts) mailSetTab("contacts");
        if (keepOrders && r.e_customer_id) openOrders(r, keepOrders === "shipto" ? "shipto" : "", keepOrders === "shipto" ? "" : keepOrder);
      }).catch(function () { /* the plain list stays */ });
    };

    return kit;
  }

  function initCustomers(root, user) {
    initHeader(root, user, "customers");
    var params = readParams();
    var actAs = params.get("e_user_id") || "";
    function withActAs(path, q) {
      var p = new URLSearchParams(q || {});
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return path + (s ? "?" + s : "");
    }
    // Always opens on My customers (2026-11-26, on request); the switch is
    // not remembered.
    var st = {
      q: params.get("q") || "",
      owner: params.get("owner") === "mine" || params.get("owner") === "all" ? params.get("owner") : "mine",
      // One owner from the picker (an owner id, or "none"); kept in the URL.
      ownerId: params.get("owner_id") || "", owners: [],
      sort: "modified", dir: "desc",
      rows: [], total: null, next: null, capped: false, warnings: [],
      loading: false, error: "", req: 0,
    };

    root.innerHTML =
      '<div class="fcu fcu--full">' +
      '<header class="fcu-head">' +
      '<div class="fcu-title">' + lucideIcon("building2") + '<h1>Customers</h1><span class="fcu-count" data-cell="count"></span></div>' +
      // Opens the New customer form in the right panel (2026-11-26, on
      // request); still a link, so a Cmd / Ctrl / middle click opens the
      // full page in a new tab.
      '<a class="fop-btn fcu-create" data-action="create" href="' + esc(withActAs(opBase() + "new-customer/")) + '" title="Create customer" aria-label="Create customer">' + lucideIcon("plus") + '<span class="fcu-create__lbl">Create customer</span></a>' +
      "</header>" +
      '<div class="fcu-toolbar">' +
      '<label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="fcu-q" placeholder="Search customers" aria-label="Search customers" autocomplete="off"' +
      ' title="Searches name, domain and phone; .12345 finds an Eclipse customer id">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear search" hidden>' + lucideIcon("x") + "</button></label>" +
      cuSortBtnHtml() +
      // My customers first (2026-11-26, on request); see cuWhoHtml().
      cuWhoHtml() +
      "</div>" +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div class="fcu-frame" data-cell="frame"></div>' +
      "</div>";

    var qBox = root.querySelector("#fcu-q");
    var clearBtn = root.querySelector('[data-action="clear"]');
    var frame = root.querySelector('[data-cell="frame"]');
    // The right panel and the orders panel (cuPanelKit()); the New customer
    // form also shows in that panel (openCreate()).
    var kit = cuPanelKit(root, user, withActAs, {
      indexOf: function (r) { return st.rows.indexOf(r); },
      reset: function () { var was = !!ncForm; ncForm = null; return was; },
      busy: function () { return !!(ncForm && ncForm.dirty()); },
      leave: function () { return leaveCreate(); },
      closed: function (wasCreate, fromForm) {
        if (!wasCreate && !fromForm) return false;
        var cb = root.querySelector('[data-action="create"]');
        if (cb) cb.focus({ preventScroll: true });
        return true;
      },
    });
    var panel = kit.panel;
    qBox.value = st.q;
    clearBtn.hidden = !st.q;

    // My / All are both unpressed while one owner is picked.
    function paintToggle() {
      root.querySelectorAll("[data-owner]").forEach(function (b) {
        b.setAttribute("aria-pressed", !st.ownerId && b.getAttribute("data-owner") === st.owner ? "true" : "false");
      });
      cuPaintOwners(root, st.owners, st.ownerId);
    }
    // Picking "Pick an owner" again goes back to the My / All choice.
    root.querySelector('[data-cell="owner"]').addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === st.ownerId) return;
      st.ownerId = v;
      setUrlParam("owner_id", v || null);
      load(false);
    });

    function headHtml() {
      return "<tr>" + CU_COLUMNS.map(function (c) {
        var cls = (c.num ? "fop-num " : "") + (c.key === "name" ? "fcu-lead" : "");
        if (!c.sort) return '<th class="' + cls + '">' + esc(c.label) + "</th>";
        var on = st.sort === c.sort;
        var icon = on ? lucideIcon(st.dir === "asc" ? "arrowUp" : "arrowDown") : lucideIcon("arrowUpDown").replace('class="fop-rail__icon"', 'class="fop-rail__icon fcu-sort-idle"');
        return '<th class="' + cls + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
          '<button type="button" class="fcu-sort" data-sort="' + c.sort + '">' + esc(c.label) + icon + "</button></th>";
      }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    }

    function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }

    function rowHtml(r, i) {
      var sel = kit.selected && kit.selected.hs_id === r.hs_id;
      return '<tr data-row="' + i + '"' + (sel ? ' class="fcu-picked"' : "") + ">" +
        // Three fixed slots so the pills line up down the table (2026-11-26,
        // on request): E customer id, AG / LP, Bill / Ship; a slot stays
        // empty when the customer has no value for it.
        '<td class="fcu-lead"><div class="fcu-namecell">' +
        '<span class="fcu-slot fcu-slot--id">' + cuIdPill(r.e_customer_id) + "</span>" +
        '<span class="fcu-slot fcu-slot--kind">' + cuKindPill(cuKind(r.name)) + "</span>" +
        '<span class="fcu-slot fcu-slot--flag">' + cuFlagPills(r.billto_shipto_flag) + "</span>" +
        '<button type="button" class="fcu-name" data-open="' + i + '" title="' + esc(r.name) + '"><span class="fcu-name__t">' + cell(cuShortName(r.name)) + "</span></button></div></td>" +
        '<td title="' + esc(cuAddress(r)) + '">' + cell(cuAddress(r)) + "</td>" +
        "<td>" + cell(cuBranch(r.home_branch)) + "</td>" +
        "<td>" + cell(r.owner_name || (r.owner_id ? "Owner " + r.owner_id : "")) + "</td>" +
        '<td class="fop-num">' + esc(String(r.deals || 0)) + "</td>" +
        '<td title="' + esc(cuDate(r.modified, true)) + '">' + cell(cuDate(r.modified)) + "</td>" +
        '<td title="' + esc(cuDate(r.created, true)) + '">' + cell(cuDate(r.created)) + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }

    // Phones: the row as a card. The pills (id, AG / LP, Bill / Ship) sit
    // under the name; the fields are the table's other columns.
    function cardItem(r, i) {
      return {
        attrs: 'data-row="' + i + '" data-open="' + i + '" title="' + esc(r.name) + '"',
        picked: !!(kit.selected && kit.selected.hs_id === r.hs_id),
        title: cuShortName(r.name),
        pills: cuIdPill(r.e_customer_id) + cuKindPill(cuKind(r.name)) + cuFlagPills(r.billto_shipto_flag),
        fields: [
          { label: "Address", text: cuAddress(r) },
          { label: "Home branch", text: cuBranch(r.home_branch) },
          { label: "Owner", text: r.owner_name || (r.owner_id ? "Owner " + r.owner_id : "") },
          // Only these four on phones (2026-12-01, on request): no Last
          // modified or Create date; the Sort menu keeps both.
          { label: "# Orders", text: String(r.deals || 0) },
        ],
      };
    }
    var SORT_OPTS = [
      { sort: "name", label: "Customer name", kind: "text" },
      { sort: "deals", label: "# Orders", kind: "num" },
      { sort: "modified", label: "Last modified", kind: "date" },
      { sort: "created", label: "Create date", kind: "date" },
    ];

    function render() {
      cuPaintSortMenu(root, SORT_OPTS, st.sort, st.dir);
      var count = root.querySelector('[data-cell="count"]');
      count.textContent = st.total == null ? "" : st.total.toLocaleString("en-US") + (st.total === 1 ? " customer" : " customers");
      var warn = root.querySelector('[data-cell="warn"]');
      warn.hidden = !st.warnings.length;
      warn.textContent = st.warnings.join(" ");
      paintToggle();
      var html = "";
      if (st.rows.length) {
        html = cuIsPhone() ? cuCardsHtml(st.rows.map(cardItem))
          : '<table class="fcu-grid"><thead>' + headHtml() + "</thead><tbody>" + st.rows.map(rowHtml).join("") + "</tbody></table>";
      }
      if (st.error) {
        html += '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Retry</button></div>';
      } else if (st.loading && !st.rows.length) {
        html += '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading customers…</div></div>';
      } else if (!st.rows.length) {
        html += '<div class="fcu-empty-state"><strong>' +
          (st.q ? "No customers match “" + esc(st.q) + "”" : st.ownerId ? "No customers for this owner" : st.owner === "mine" ? "You have no customers yet" : "No customers") +
          "</strong>" + (st.q ? '<span class="fop-muted">The search looks at name, domain and phone. Type .12345 for an Eclipse customer id.</span>' +
            '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="clear">Clear search</button>' : "") + "</div>";
      }
      if (st.rows.length && (st.next || st.loading || st.capped)) {
        html += '<div class="fcu-foot"><span>' + st.rows.length.toLocaleString("en-US") + " of " + (st.total || st.rows.length).toLocaleString("en-US") + " shown</span>" +
          (st.loading ? '<div class="fop-spinner fcu-foot-spin"></div>'
            : st.next ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="more">Load more</button>'
            : '<span>HubSpot search stops at 10,000. Narrow it with the search box.</span>') + "</div>";
      }
      frame.innerHTML = html;
    }

    // One page from n8n. more: add the next 100 to the list; otherwise start
    // over (new search, toggle or sort). Answers to an older request are
    // dropped, so fast typing never shows a stale list.
    function load(more) {
      var id = ++st.req;
      st.loading = true;
      st.error = "";
      if (!more) { st.rows = []; st.next = null; st.capped = false; st.total = null; frame.scrollTop = 0; }
      render();
      getJson(CUSTOMERS_API, {
        q: st.q, owner: st.ownerId ? "all" : st.owner, owner_id: st.ownerId, e_user_id: user.e_user_id || "",
        sort: st.sort, dir: st.dir, after: more ? st.next : "",
      }, LOAD_TIMEOUT_MS).then(function (d) {
        if (id !== st.req) return;
        if (d.owners && d.owners.length) st.owners = d.owners;
        st.rows = st.rows.concat(d.customers || []);
        st.total = typeof d.total === "number" ? d.total : st.rows.length;
        st.next = d.next || null;
        st.capped = !!d.capped;
        st.warnings = d.warnings || [];
      }).catch(function (err) {
        if (id !== st.req) return;
        st.error = (err && err.message) || "Could not load customers.";
      }).then(function () {
        if (id !== st.req) return;
        st.loading = false;
        render();
        rowKeys.loaded();
      });
    }

    var searchSoon = debounce(function () {
      var q = qBox.value.trim();
      if (q === st.q) return;
      st.q = q;
      setUrlParam("q", q || null);
      load(false);
    }, 350);
    qBox.addEventListener("input", function () { clearBtn.hidden = !qBox.value; searchSoon(); });
    var rowKeys = cuRowKeys(root, qBox);
    qBox.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && qBox.value) { e.stopPropagation(); clearSearch(); }
      // Enter: search now and go to the first row (cuRowKeys()).
      if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        var q = qBox.value.trim();
        if (q !== st.q) { st.q = q; setUrlParam("q", q || null); load(false); }
        rowKeys.enter(st.loading);
      }
    });
    function clearSearch() {
      qBox.value = "";
      clearBtn.hidden = true;
      if (st.q) { st.q = ""; setUrlParam("q", null); load(false); }
      qBox.focus();
    }

    root.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      if ((b = t.closest("[data-owner]"))) {
        var o = b.getAttribute("data-owner");
        if (o === st.owner && !st.ownerId) return;
        st.owner = o;
        st.ownerId = "";
        setUrlParam("owner", null);
        setUrlParam("owner_id", null);
        load(false);
      } else if ((b = t.closest("[data-sort]"))) {
        var s = b.getAttribute("data-sort");
        // Same column: flip. New column: names and the flag A to Z, numbers
        // and dates biggest / newest first.
        if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
        else { st.sort = s; st.dir = s === "name" || s === "flag" ? "asc" : "desc"; }
        load(false);
      } else if (t.closest('[data-action="create"]')) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        openCreate();
      } else if (t.closest('[data-action="more"]')) {
        if (st.next && !st.loading) load(true);
      } else if (t.closest('[data-action="retry"]')) {
        load(!!st.rows.length && !!st.next);
      } else if (t.closest('[data-action="clear"]')) {
        clearSearch();
      } else if (t.closest("[data-cell=\"panel\"], [data-cell=\"orders\"]")) {
        // The panels handle their own clicks (cuPanelKit()).
      } else if ((b = t.closest("[data-row]"))) {
        if (!leaveCreate()) return;
        kit.openPanel(st.rows[Number(b.getAttribute("data-row"))]);
      }
    });

    // ── New customer in the panel ──
    // ncForm: the open form (initNewCustomer's { dirty }), null otherwise.
    var ncForm = null;
    // Throwing away a half-filled form asks first. true: go ahead.
    function leaveCreate() {
      if (!ncForm || !ncForm.dirty()) return true;
      return window.confirm("Discard this new customer? What you typed is not saved.");
    }
    function openCreate() {
      if (ncForm) { var f0 = panel.querySelector("#nc-name"); if (f0) f0.focus(); return; }
      kit.closeOrders();
      kit.selected = null;
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      panel.innerHTML = '<div class="fcu-nc"></div>';
      panel.classList.add("fcu-panel--wide");
      panel.hidden = false;
      document.body.classList.add("fcu-panel-open", "fcu-panel-wide");
      kit.navPush("panel");
      kit.syncUrl();
      var form = ncForm = initNewCustomer(panel.firstChild, user, {
        embedded: true,
        onClose: function () { if (leaveCreate()) kit.closePanel(true); },
        // The list is reloaded once now (the new record may not show yet),
        // and the new customer's panel opens in place of the done view
        // (2026-12-01, on request). It is looked up by the HubSpot id both
        // create flows answer with (hs_id), else by the Eclipse id; if it
        // cannot be found, or the user moved on meanwhile, showDone() keeps
        // the old done view (Place order / Open its orders / Close).
        onCreated: function (d, showDone) {
          load(false);
          var hsId = d.hs_id ? String(d.hs_id) : "";
          var eId = d.e_customer_id ? String(d.e_customer_id) : "";
          if (!hsId && !eId) { showDone(); return; }
          var q = hsId ? { hs_id: hsId } : { q: "." + eId };
          // HubSpot search finds a new company only a few seconds after it
          // is created, so the lookup is tried up to 6 times, 2 s apart
          // (2026-12-01, the done view still showed after every create).
          var tries = 0;
          (function lookUp() {
            tries++;
            getJson(CUSTOMERS_API, Object.assign({ owner: "all", e_user_id: user.e_user_id || "" }, q), LOAD_TIMEOUT_MS).then(function (res) {
              if (ncForm !== form) return;
              var r = (res.customers || []).filter(function (c) {
                return hsId ? String(c.hs_id) === hsId : String(c.e_customer_id) === eId;
              })[0];
              if (r) { load(false); kit.openPanel(r); return; }
              if (tries < 6) { setTimeout(lookUp, 2000); return; }
              showDone();
            }).catch(function () { if (ncForm === form) showDone(); });
          })();
        },
      });
    }

    cuBindPhone(root, render);
    load(false);
    // ?create=1 (order placement's New customer link) opens the New customer
    // panel. The param is dropped from the URL first so a reload or Back
    // does not reopen it.
    if (params.get("create")) {
      var cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("create");
      window.history.replaceState(null, "", cleanUrl.toString());
      openCreate();
    }
    // ?open=<E customer id> (order placement's customer search, 2026-11-26):
    // that customer's panel and its orders panel, both open. The customer is
    // fetched on its own (.<id> over all customers), so it opens even when it
    // is not in the My customers list. The param is dropped from the URL
    // first, so a reload shows the plain list.
    var openId = String(params.get("open") || "").trim();
    if (/^\d+$/.test(openId)) {
      var openUrl = new URL(window.location.href);
      openUrl.searchParams.delete("open");
      window.history.replaceState(null, "", openUrl.toString());
      getJson(CUSTOMERS_API, { q: "." + openId, owner: "all", e_user_id: user.e_user_id || "" }, LOAD_TIMEOUT_MS).then(function (d) {
        var r = (d.customers || []).filter(function (c) { return String(c.e_customer_id) === openId; })[0];
        // Not in HubSpot yet (or the user opened something else meanwhile):
        // straight to its orders list, the old behaviour, in this tab.
        if (!r) { if (panel.hidden) window.location.replace(withActAs(opBase() + "", { e_customer_id: openId, direct: "1" })); return; }
        if (!panel.hidden) return;
        kit.openPanel(r);
        kit.openOrders(r);
      }).catch(function () {
        if (panel.hidden) window.location.replace(withActAs(opBase() + "", { e_customer_id: openId, direct: "1" }));
      });
    }
    // ?hs_customer_id= (+ orders, e_sorder_id): reopen what was open
    // (cuPanelKit's restore()).
    if (!/^\d+$/.test(openId) && !params.get("create")) kit.restore(params);
  }

  // ── Contacts (2026-12-07) ────────────────────────────────────────────────
  // contacts/index.html (<main data-page="contacts" data-base="../">), linked
  // from the Settings panel, admins only (user's pick). On request: "a
  // contacts table, which will look the same as the customers and orders
  // table": search, My / All, owner picker, and All / Matched / Unmatched
  // (unmatched: no customer). Columns First name, Last name, Title,
  // Customers (one: its name; more: "N customers", hover or focus lists
  // them; replaced by chips, see below), Emails, Phones, # emails. Rows do
  // not open anything; a customer name opens the customer panel. Answered by
  // e-order-placement/contacts from the warehouse copy, sorted on the server
  // (Emails and Phones are not sortable), 100 at a time. The owner of a
  // contact is its customers' owner when it has customers, else its own
  // (user's pick); My contacts uses that rule too. Filters, search and sort
  // are kept in the URL.
  // Reps (2026-12-07, on request: "i want an easy way for the reps to review
  // their contacts and associate them to customers" / "build it for every
  // rep, own only. for the admins (lon, darrin, etc.), they should be able to
  // see everyone, default for them opening to all, and for them it should
  // only show the pick an owner filter (defaulted to all, same as sales
  // blitz) however for now i only want it showing for me, and if i sign in as
  // dave it should show as he would see it"):
  //   Shown only while FbRail.contactsOn() (the real login is in ADMIN_USERS,
  //   acting as anyone included). Execs (FbRail.isExec(), on the page's user)
  //   get only the owner picker, blank = All owners; everyone else sees only
  //   their own contacts, with no owner controls (the flow enforces the same).
  //   A customer's name opens the customer panel (cuPanelKit(), as on Sales
  //   Blitz); Cmd / Ctrl-click still opens it on Customers.
  //   Linking: each contact shows up to 3 suggested customers (by email
  //   domain, from e-order-placement/contacts) as one-click "+ name" chips,
  //   and "+ Link" opens a customer search (?customer_q=). Both go to
  //   CONTACT_LINK_API. Suggestions show on the Unmatched tab only; All and
  //   Matched show the customers as before (later the same day, on request).
  //   The unlink handler ([data-unlink]) stays, but nothing draws it now.
  var CONTACT_LINK_API = N8N + "e-order-placement/contact-link";
  var CT_COLUMNS = [
    { key: "firstname", label: "First name", sort: "firstname" },
    { key: "lastname", label: "Last name", sort: "lastname" },
    { key: "title", label: "Title", sort: "title" },
    { key: "customers", label: "Customers", sort: "customers" },
    { key: "emails", label: "Emails" },
    { key: "phones", label: "Phones" },
    { key: "email_count", label: "# emails", sort: "email_count", num: true },
  ];
  function initContacts(root, user) {
    initHeader(root, user, "contacts");
    if (!(window.FbRail && FbRail.contactsOn && FbRail.contactsOn(user))) {
      root.innerHTML = '<div class="fcu"><div class="fcu-empty-state"><strong>This page is not available yet.</strong>' +
        '<a class="fop-btn fop-btn--ghost fop-btn--sm" href="../">Back to order placement</a></div></div>';
      return;
    }
    var exec = !!(FbRail.isExec && FbRail.isExec(user));
    var params = readParams();
    var actAs = params.get("e_user_id") || "";
    function withActAs(path, q) {
      var p = new URLSearchParams(q || {});
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return path + (s ? "?" + s : "");
    }
    var SORTS = ["firstname", "lastname", "title", "customers", "email_count"];
    var st = {
      q: params.get("q") || "",
      // Execs: every owner unless one is picked. Reps: their own.
      owner: exec ? "all" : "mine",
      ownerId: exec ? (params.get("owner_id") || "") : "", owners: [],
      match: ["matched", "unmatched"].indexOf(params.get("match")) !== -1 ? params.get("match") : "all",
      sort: SORTS.indexOf(params.get("sort")) !== -1 ? params.get("sort") : "email_count",
      dir: params.get("dir") === "asc" ? "asc" : params.get("dir") === "desc" ? "desc" : "",
      rows: [], total: null, warnings: [], syncedAt: "",
      loading: false, error: "", req: 0,
      busy: {}, linkErr: {},   // by contact id, while a link / unlink is saving
    };
    if (!st.dir) st.dir = st.sort === "email_count" ? "desc" : "asc";

    root.innerHTML =
      '<div class="fcu fcu--full">' +
      '<header class="fcu-head">' +
      '<div class="fcu-title">' + lucideIcon("users") + '<h1>Contacts</h1><span class="fcu-count" data-cell="count"></span></div>' +
      '<span class="fop-muted fct-synced" data-cell="synced"></span>' +
      "</header>" +
      '<div class="fcu-toolbar">' +
      '<label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="fct-q" placeholder="Search contacts" aria-label="Search contacts" autocomplete="off"' +
      ' title="Searches name, title, emails, phones and customer names">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear search" hidden>' + lucideIcon("x") + "</button></label>" +
      cuSortBtnHtml() +
      (exec ? cuOwnerSelectHtml("All owners") : "") +
      '<div class="fcu-toggle" role="group" aria-label="Customer match">' +
      '<button type="button" data-match="all">All contacts</button>' +
      '<button type="button" data-match="matched">Matched</button>' +
      '<button type="button" data-match="unmatched" title="Contacts with no customer">Unmatched</button></div>' +
      "</div>" +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div class="fcu-frame" data-cell="frame"></div>' +
      "</div>";

    var qBox = root.querySelector("#fct-q");
    var clearBtn = root.querySelector('[data-action="clear"]');
    var frame = root.querySelector('[data-cell="frame"]');
    qBox.value = st.q;
    clearBtn.hidden = !st.q;

    function paintToggles() {
      root.querySelectorAll("[data-match]").forEach(function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-match") === st.match ? "true" : "false");
      });
      if (exec) cuPaintOwners(root, st.owners, st.ownerId, "All owners");
    }
    var ownerSel = root.querySelector('[data-cell="owner"]');
    if (ownerSel) ownerSel.addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === st.ownerId) return;
      st.ownerId = v;
      setUrlParam("owner_id", v || null);
      load(false);
    });

    function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }
    function custHref(c) { return withActAs(opBase() + "customers/", { hs_customer_id: c.hs_id, tab: "contacts" }); }
    function custName(c) { return cuShortName(c.name) || c.name || "(no name)"; }
    function custLink(c) {
      return '<a class="fcu-link fct-cust" href="' + esc(custHref(c)) + '" data-open-cust="' + esc(c.hs_id) + '" title="' + esc(c.name) + '">' + esc(custName(c)) + "</a>";
    }
    // Linked customers as before: one shows its name, more show
    // "N customers" with a hover / focus popover listing every one (the
    // panel's .fcu-pc popover). A name opens the customer panel.
    function custListHtml(list) {
      if (!list || !list.length) return '<span class="fcu-empty">--</span>';
      if (list.length === 1) return custLink(list[0]);
      return '<span class="fcu-pc fct-multi" tabindex="0"><span class="fct-multi__lbl">' + list.length + " customers</span>" +
        '<span class="fcu-pc__pop fct-multi__pop" role="tooltip">' + list.map(function (c) { return "<span>" + custLink(c) + "</span>"; }).join("") + "</span></span>";
    }
    // Customers cell (2026-12-07, on request: "remove the link button from
    // the table ... they can click into the customer if they need to do
    // that. in unmatched, show "x suggested matches"", then "we can show the
    // suggested matches in the all customers table too (only for the ones
    // that have zero matches)"): the linked customers; with none, "N
    // suggested matches", which opens the contact sidebar on Customers.
    function custHtml(r) {
      if (r.customers && r.customers.length) return custListHtml(r.customers);
      var n = (r.suggest || []).length;
      if (!n) return '<span class="fcu-empty">--</span>';
      return '<button type="button" class="fcu-link fct-suggested" data-suggested="' + esc(r.id) + '">' +
        n + (n === 1 ? " suggested match" : " suggested matches") + "</button>";
    }
    function listHtml(vals, what) {
      if (!vals || !vals.length) return '<span class="fcu-empty">--</span>';
      return vals.map(function (v) {
        // No copy button in the table (2026-12-07, on request); the contact
        // sidebar keeps its own.
        return '<div class="fct-val"><span title="' + esc(v) + '">' + esc(v) + "</span></div>";
      }).join("");
    }
    function headHtml() {
      return "<tr>" + CT_COLUMNS.map(function (c) {
        var cls = (c.num ? "fop-num " : "") + (c.key === "firstname" ? "fcu-lead" : "");
        if (!c.sort) return '<th class="' + cls + '">' + esc(c.label) + "</th>";
        var on = st.sort === c.sort;
        var icon = on ? lucideIcon(st.dir === "asc" ? "arrowUp" : "arrowDown") : lucideIcon("arrowUpDown").replace('class="fop-rail__icon"', 'class="fop-rail__icon fcu-sort-idle"');
        return '<th class="' + cls + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
          '<button type="button" class="fcu-sort" data-sort="' + c.sort + '">' + esc(c.label) + icon + "</button></th>";
      }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    }
    function rowHtml(r) {
      return '<tr class="fct-row" data-contact-row="' + esc(r.id) + '">' +
        '<td class="fcu-lead">' + cell(r.firstname) + "</td>" +
        "<td>" + cell(r.lastname) + "</td>" +
        '<td title="' + esc(r.title) + '">' + cell(r.title) + "</td>" +
        "<td>" + custHtml(r) + "</td>" +
        '<td class="fct-multi-val">' + listHtml(r.emails, "email") + "</td>" +
        '<td class="fct-multi-val">' + listHtml(r.phones, "phone") + "</td>" +
        '<td class="fop-num">' + esc(String(r.email_count || 0)) + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }
    // Phones: cards, not clickable (a <div>, not the shared button cards).
    function cardHtml(r) {
      var name = [r.firstname, r.lastname].filter(Boolean).join(" ") || (r.emails && r.emails[0]) || "(no name)";
      function f(label, html) { return '<div class="fcu-card__field"><span class="fcu-card__lbl">' + label + '</span><span class="fcu-card__val">' + html + "</span></div>"; }
      return '<li><div class="fcu-card fct-card-row" data-contact-row="' + esc(r.id) + '"><span class="fcu-card__title">' + esc(name) + "</span>" +
        (r.title ? f("Title", esc(r.title)) : "") +
        f("Customers", custHtml(r)) +
        (r.emails && r.emails.length ? f("Emails", listHtml(r.emails, "email")) : "") +
        (r.phones && r.phones.length ? f("Phones", listHtml(r.phones, "phone")) : "") +
        f("# emails", esc(String(r.email_count || 0))) + "</div></li>";
    }
    var SORT_OPTS = [
      { sort: "email_count", label: "# emails", kind: "num" },
      { sort: "firstname", label: "First name", kind: "text" },
      { sort: "lastname", label: "Last name", kind: "text" },
      { sort: "title", label: "Title", kind: "text" },
      { sort: "customers", label: "Customers", kind: "text" },
    ];

    function render() {
      cuPaintSortMenu(root, SORT_OPTS, st.sort, st.dir);
      root.querySelector('[data-cell="count"]').textContent = st.total == null ? "" : st.total.toLocaleString("en-US") + (st.total === 1 ? " contact" : " contacts");
      root.querySelector('[data-cell="synced"]').textContent = st.syncedAt ? "Synced from HubSpot " + cuDate(st.syncedAt, true) : "";
      var warn = root.querySelector('[data-cell="warn"]');
      warn.hidden = !st.warnings.length;
      warn.textContent = st.warnings.join(" ");
      paintToggles();
      var html = "";
      if (st.rows.length) {
        html = cuIsPhone() ? '<ul class="fcu-cards">' + st.rows.map(cardHtml).join("") + "</ul>"
          : '<table class="fcu-grid fct-grid"><thead>' + headHtml() + "</thead><tbody>" + st.rows.map(rowHtml).join("") + "</tbody></table>";
      }
      if (st.error) {
        html += '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Retry</button></div>';
      } else if (st.loading && !st.rows.length) {
        html += '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading contacts…</div></div>';
      } else if (!st.rows.length) {
        html += '<div class="fcu-empty-state"><strong>' +
          (st.q ? "No contacts match “" + esc(st.q) + "”" : st.ownerId ? "No contacts for this owner" : !exec ? "You have no contacts yet" : "No contacts") +
          "</strong>" + (st.q ? '<span class="fop-muted">The search looks at name, title, emails, phones and customer names.</span>' +
            '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="clear">Clear search</button>' : "") + "</div>";
      }
      var more = st.total != null && st.rows.length < st.total;
      if (st.rows.length && (more || st.loading)) {
        html += '<div class="fcu-foot"><span>' + st.rows.length.toLocaleString("en-US") + " of " + (st.total || st.rows.length).toLocaleString("en-US") + " shown</span>" +
          (st.loading ? '<div class="fop-spinner fcu-foot-spin"></div>'
            : '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="more">Load more</button>') + "</div>";
      }
      frame.innerHTML = html;
    }

    function load(more) {
      var id = ++st.req;
      st.loading = true;
      st.error = "";
      if (!more) { st.rows = []; st.total = null; frame.scrollTop = 0; }
      render();
      getJson(CONTACTS_API, {
        q: st.q.toLowerCase(), owner: exec ? "all" : "mine", owner_id: exec ? st.ownerId : "", e_user_id: user.e_user_id || "",
        match: st.match, sort: st.sort, dir: st.dir, offset: more ? st.rows.length : 0, limit: 100,
      }, LOAD_TIMEOUT_MS).then(function (d) {
        if (id !== st.req) return;
        if (d.owners && d.owners.length) st.owners = d.owners;
        st.rows = st.rows.concat(d.contacts || []);
        st.total = typeof d.total === "number" ? d.total : Number(d.total) || st.rows.length;
        st.warnings = d.warnings || [];
        st.syncedAt = d.synced_at || "";
      }).catch(function (err) {
        if (id !== st.req) return;
        st.error = (err && err.message) || "Could not load contacts.";
      }).then(function () {
        if (id !== st.req) return;
        st.loading = false;
        render();
        if (!more && pendingContact) {
          var pc = pendingContact;
          pendingContact = null;
          var hit = rowById(pc.id);
          if (hit) kit.openContact(hit, { tab: pc.tab });
          else { setUrlParam("hs_contact_id", null); setUrlParam("contact_tab", null); }
        }
      });
    }
    function keepSort() {
      var def = st.sort === "email_count" && st.dir === "desc";
      setUrlParam("sort", def ? null : st.sort);
      setUrlParam("dir", def ? null : st.dir);
    }

    var searchSoon = debounce(function () {
      var q = qBox.value.trim();
      if (q === st.q) return;
      st.q = q;
      setUrlParam("q", q || null);
      load(false);
    }, 350);
    qBox.addEventListener("input", function () { clearBtn.hidden = !qBox.value; searchSoon(); });
    qBox.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && qBox.value) { e.stopPropagation(); clearSearch(); }
    });
    function clearSearch() {
      qBox.value = "";
      clearBtn.hidden = true;
      if (st.q) { st.q = ""; setUrlParam("q", null); load(false); }
      qBox.focus();
    }
    function copy(b) {
      var text = b.getAttribute("data-copy") || "";
      function done(ok) {
        b.innerHTML = lucideIcon(ok ? "check" : "x");
        b.classList.add("fcu-copy--done");
        clearTimeout(b._t);
        b._t = setTimeout(function () { b.innerHTML = lucideIcon("copy"); b.classList.remove("fcu-copy--done"); }, 1200);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      else done(false);
    }

    // ── The customer panel (cuPanelKit(), as on Sales Blitz) ──
    // A row opens the contact sidebar (kit.openContact(), 2026-12-07); a
    // link or unlink there repaints the row.
    // The open contact and its tab in the URL (2026-12-07, on request: "put
    // the selected contact and tab in the url on contacts too"):
    // ?hs_contact_id= and ?contact_tab=customers (Emails, the default, is not
    // written; ?contact= is the customer panel's own email filter). A refresh
    // reopens it once the first page is in, if the contact is on it.
    var pendingContact = params.get("hs_contact_id")
      ? { id: params.get("hs_contact_id"), tab: params.get("contact_tab") === "customers" ? "customers" : "emails" } : null;
    var kit = cuPanelKit(root, user, withActAs, {
      contactChanged: function () { render(); },
      contactState: function (s) {
        setUrlParam("hs_contact_id", s ? String(s.contact.id) : null);
        setUrlParam("contact_tab", s && s.tab === "customers" ? "customers" : null);
      },
    });
    function openCustomer(c) {
      kit.openByHsId(c);
    }
    function findCust(id, cid) {
      var row = rowById(cid);
      var all = row ? (row.customers || []).concat(row.suggest || []) : [];
      return all.filter(function (c) { return String(c.hs_id) === String(id); })[0] || null;
    }
    function rowById(cid) {
      return st.rows.filter(function (r) { return String(r.id) === String(cid); })[0] || null;
    }
    root.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      // The panels and the customer search handle their own clicks.
      if (t.closest('[data-cell="panel"], [data-cell="orders"]')) return;
      if ((b = t.closest('[data-action="copy"]'))) {
        copy(b);
      } else if ((b = t.closest("[data-open-cust]"))) {
        // Cmd / Ctrl / Shift-click: the link (Customers, new tab).
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        var row0 = b.closest("[data-contact-row]");
        var c0 = findCust(b.getAttribute("data-open-cust"), row0 && row0.getAttribute("data-contact-row"));
        if (c0) openCustomer(c0);
      } else if ((b = t.closest("[data-suggested]"))) {
        var rs = rowById(b.getAttribute("data-suggested"));
        if (rs) kit.openContact(rs, { tab: "customers" });
      } else if ((b = t.closest("[data-match]"))) {
        var m = b.getAttribute("data-match");
        if (m === st.match) return;
        st.match = m;
        setUrlParam("match", m === "all" ? null : m);
        load(false);
      } else if ((b = t.closest("[data-sort]"))) {
        var s = b.getAttribute("data-sort");
        if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
        else { st.sort = s; st.dir = s === "email_count" ? "desc" : "asc"; }
        keepSort();
        load(false);
      } else if (t.closest('[data-action="more"]')) {
        if (!st.loading) load(true);
      } else if (t.closest('[data-action="retry"]')) {
        load(!!st.rows.length);
      } else if (t.closest('[data-action="clear"]')) {
        clearSearch();
      } else if ((b = t.closest("[data-contact-row]")) && !t.closest("a, button, .fct-multi")) {
        var rc = rowById(b.getAttribute("data-contact-row"));
        if (rc) kit.openContact(rc);
      }
    });

    cuBindPhone(root, function () { render(); });
    load(false);
    // ?hs_customer_id= reopens the panel (cuPanelKit's restore()).
    kit.restore(params);
  }

  // ── Deals (2026-11-26) ───────────────────────────────────────────────────
  // orders/index.html (<main data-page="deals" data-base="../">), shown as
  // "Orders" (renamed from "Deals" on request, 2026-11-26). On request:
  // "a table for deals, basically the same as the customers table, but for
  // deals". The Customers table's format and helpers (.fcu-* styles,
  // cuCardsHtml, the phone Sort menu, cuDate, cuIdPill): title row with the
  // count and New order (order placement's customer search), a toolbar with
  // the search box, the My / All deals switch and a Stage filter, then the
  // framed grid. Rows come from e-order-placement/deals (HubSpot deal search,
  // 100 a page). A row opens the right panel; Open order shows the order in
  // the same slide-in frame Customers uses for Orders (order placement in an
  // iframe, full screen once it shows an order).
  var DEALS_API = N8N + "e-order-placement/deals";
  var DL_COLUMNS = [
    { key: "name", label: "Order", sort: "name" },
    // Stage is not sortable: HubSpot would sort by the stage's internal id.
    { key: "stage", label: "Stage" },
    // Ship status, Outside sales, Writer, the three dates, Price branch,
    // Ship branch and Ship via (2026-11-26, on request).
    { key: "status", label: "Ship status" },
    { key: "amount", label: "Amount", sort: "amount", num: true },
    { key: "owner", label: "Owner" },
    { key: "outside", label: "Outside sales" },
    { key: "writer", label: "Writer" },
    { key: "order_date", label: "Order date", sort: "order_date" },
    { key: "ship_date", label: "Ship date", sort: "ship_date" },
    { key: "required_date", label: "Req date", sort: "required_date" },
    { key: "price_branch", label: "Price branch" },
    { key: "branch", label: "Ship branch" },
    { key: "ship_via", label: "Ship via" },
    { key: "modified", label: "Last modified", sort: "modified" },
    { key: "created", label: "Create date", sort: "created" },
  ];
  var DL_SORT_OPTS = [
    { sort: "name", label: "Order name", kind: "text" },
    { sort: "amount", label: "Amount", kind: "num" },
    { sort: "order_date", label: "Order date", kind: "date" },
    { sort: "ship_date", label: "Ship date", kind: "date" },
    { sort: "required_date", label: "Req date", kind: "date" },
    { sort: "modified", label: "Last modified", kind: "date" },
    { sort: "created", label: "Create date", kind: "date" },
  ];

  // HubSpot's deal name without the trailing " - S1234567.0001" (the order id
  // has its own pill).
  function dlShortName(name) {
    return String(name || "").replace(/\s+-\s+S\d+(\.\d+)?\s*$/, "").trim();
  }
  // Eclipse dates are plain YYYY-MM-DD: read them as local dates (new Date()
  // would take them as UTC midnight, the day before in the US). Close dates
  // past 2100 are the deal sync's "no close date" stand-in (2241-10-15).
  function dlDate(v, withTime) {
    var s = String(v || "");
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
    if (!s || isNaN(d.getTime()) || d.getFullYear() > 2100) return "";
    var o = { month: "short", day: "numeric", year: "numeric" };
    if (withTime && !m) { o.hour = "numeric"; o.minute = "2-digit"; }
    return d.toLocaleString("en-US", o);
  }
  function dlOrderPill(id) {
    return id ? '<span class="fcu-pill fcu-pill--id" title="Eclipse order">' + esc(id) + "</span>" : "";
  }
  // Open stages blue, Lost red, other closed stages (Open, Invoiced,
  // Delivered, Won) green.
  function dlStagePill(r) {
    if (!r.stage_label) return "";
    var tone = /lost/i.test(r.stage_label) ? "lost" : r.stage_closed ? "won" : "open";
    return '<span class="fcu-pill fdl-stage fdl-stage--' + tone + '">' + esc(r.stage_label) + "</span>";
  }
  // The Stage switch: the Eclipse - New pipeline's stage ids (HubSpot
  // pipeline 887429784, read in n8n execution 389242). "" is All.
  var DL_STAGES = [
    { value: "", label: "All" },
    { value: "1334929255", label: "Bid" },
    { value: "1334929256", label: "Open" },
    { value: "1334929259", label: "Invoiced" },
    { value: "1334929260", label: "Delivered" },
    { value: "1334929261", label: "Lost" },
  ];
  // Eclipse's generation status (HubSpot e_status) as words:
  // "ShipWhenComplete" → "Ship When Complete"; "Cancel", "Invoice", "Direct"
  // pass through.
  function dlShipStatus(v) {
    return String(v || "").replace(/([a-z])([A-Z])/g, "$1 $2");
  }
  function dlPayment(v) {
    return { fully_paid: "Fully paid", partially_paid: "Partially paid", not_paid: "Not paid" }[v] || v || "";
  }

  function initDeals(root, user) {
    initHeader(root, user, "deals");
    var params = readParams();
    var actAs = params.get("e_user_id") || "";
    function withActAs(path, q) {
      var p = new URLSearchParams(q || {});
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return path + (s ? "?" + s : "");
    }
    // Opens on My deals, like Customers; not remembered.
    var st = {
      q: params.get("q") || "",
      owner: params.get("owner") === "all" ? "all" : "mine",
      // One owner from the picker (an owner id, or "none"); kept in the URL.
      ownerId: params.get("owner_id") || "", owners: [],
      stage: params.get("stage") || "",
      stages: [],
      sort: "modified", dir: "desc",
      rows: [], total: null, next: null, capped: false, warnings: [],
      loading: false, error: "", selected: null, req: 0,
    };

    root.innerHTML =
      '<div class="fcu fcu--full">' +
      '<header class="fcu-head">' +
      // Shown as "Orders" (2026-11-26, on request: "rename deals to
      // orders"); the code, flow and data stay "deals" (HubSpot deals).
      '<div class="fcu-title">' + lucideIcon("handshake") + '<h1>Orders</h1><span class="fcu-count" data-cell="count"></span></div>' +
      // New order: order placement's customer search (deals are made by
      // placing an order).
      '<a class="fop-btn fcu-create" href="' + esc(withActAs(opBase() + "")) + '">' + lucideIcon("plus") + "New order</a>" +
      "</header>" +
      '<div class="fcu-toolbar">' +
      '<label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="fdl-q" placeholder="Search orders" aria-label="Search orders" autocomplete="off"' +
      ' title="Searches the order name; S1234567 or S1234567.0001 finds an Eclipse order">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear search" hidden>' + lucideIcon("x") + "</button></label>" +
      cuSortBtnHtml() +
      '<div class="fcu-toggle" role="group" aria-label="Whose orders">' +
      '<button type="button" data-owner="mine">My orders</button>' +
      '<button type="button" data-owner="all">All orders</button></div>' +
      cuOwnerSelectHtml() +
      // Stage switch (2026-11-26, on request: "rather than a dropdown, just
      // show these options with a slider: all, bid, open, invoiced,
      // delivered, lost"); DL_STAGES has the Eclipse - New stage ids.
      '<div class="fcu-toggle fdl-stages" role="group" aria-label="Stage">' +
      DL_STAGES.map(function (s) { return '<button type="button" data-stage="' + s.value + '">' + esc(s.label) + "</button>"; }).join("") +
      "</div>" +
      "</div>" +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div class="fcu-frame" data-cell="frame"></div>' +
      "</div>" +
      // The order drawer (no details panel since 2026-11-26, on request):
      // a dimmed backdrop over the table, then order placement in a frame.
      '<div class="fdl-scrim" data-action="drawer-close" aria-hidden="true"></div>' +
      '<aside class="fcu-orders fdl-drawer" data-cell="orders" hidden aria-label="Order">' +
      '<button type="button" class="fdl-drawer__x" data-action="drawer-close" aria-label="Close order">' + lucideIcon("x") + "</button>" +
      '<iframe class="fcu-orders__frame" data-cell="orders-frame" title="Order"></iframe></aside>';

    var qBox = root.querySelector("#fdl-q");
    var clearBtn = root.querySelector('[data-action="clear"]');
    var frame = root.querySelector('[data-cell="frame"]');
    qBox.value = st.q;
    clearBtn.hidden = !st.q;

    // My / All are both unpressed while one owner is picked.
    function paintToggle() {
      root.querySelectorAll("[data-owner]").forEach(function (b) {
        b.setAttribute("aria-pressed", !st.ownerId && b.getAttribute("data-owner") === st.owner ? "true" : "false");
      });
      cuPaintOwners(root, st.owners, st.ownerId);
    }
    // Picking "Pick an owner" again goes back to the My / All choice.
    root.querySelector('[data-cell="owner"]').addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === st.ownerId) return;
      st.ownerId = v;
      setUrlParam("owner_id", v || null);
      load(false);
    });
    // The pressed stage button (All when the stage is "").
    function paintStages() {
      root.querySelectorAll("[data-stage]").forEach(function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-stage") === st.stage ? "true" : "false");
      });
    }

    function headHtml() {
      return "<tr>" + DL_COLUMNS.map(function (c) {
        var cls = (c.num ? "fop-num " : "") + (c.key === "name" ? "fcu-lead" : "");
        if (!c.sort) return '<th class="' + cls + '">' + esc(c.label) + "</th>";
        var on = st.sort === c.sort;
        var icon = on ? lucideIcon(st.dir === "asc" ? "arrowUp" : "arrowDown") : lucideIcon("arrowUpDown").replace('class="fop-rail__icon"', 'class="fop-rail__icon fcu-sort-idle"');
        return '<th class="' + cls + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
          '<button type="button" class="fcu-sort" data-sort="' + c.sort + '">' + esc(c.label) + icon + "</button></th>";
      }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    }

    function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }
    function ownerText(r) { return r.owner_name || (r.owner_id ? "Owner " + r.owner_id : ""); }
    function amountText(r) { return r.amount == null ? "" : money(r.amount); }

    function rowHtml(r, i) {
      var sel = st.selected && st.selected.hs_id === r.hs_id;
      return '<tr data-row="' + i + '"' + (sel ? ' class="fcu-picked"' : "") + ">" +
        '<td class="fcu-lead"><div class="fcu-namecell fdl-namecell">' +
        '<span class="fcu-slot fdl-slot--id">' + dlOrderPill(r.e_sorder_id) + "</span>" +
        '<button type="button" class="fcu-name" data-open="' + i + '" title="' + esc(r.name) + '"><span class="fcu-name__t">' + cell(dlShortName(r.name)) + "</span></button></div></td>" +
        "<td>" + (dlStagePill(r) || cell("")) + "</td>" +
        "<td>" + cell(dlShipStatus(r.status)) + "</td>" +
        '<td class="fop-num">' + cell(amountText(r)) + "</td>" +
        "<td>" + cell(ownerText(r)) + "</td>" +
        "<td>" + cell(r.outside_sales) + "</td>" +
        "<td>" + cell(r.writer) + "</td>" +
        "<td>" + cell(dlDate(r.order_date)) + "</td>" +
        "<td>" + cell(dlDate(r.ship_date)) + "</td>" +
        "<td>" + cell(dlDate(r.required_date)) + "</td>" +
        "<td>" + cell(r.price_branch) + "</td>" +
        "<td>" + cell(r.ship_branch) + "</td>" +
        "<td>" + cell(r.ship_via) + "</td>" +
        '<td title="' + esc(cuDate(r.modified, true)) + '">' + cell(cuDate(r.modified)) + "</td>" +
        '<td title="' + esc(cuDate(r.created, true)) + '">' + cell(cuDate(r.created)) + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }

    function cardItem(r, i) {
      return {
        attrs: 'data-row="' + i + '" data-open="' + i + '" title="' + esc(r.name) + '"',
        picked: st.selected && st.selected.hs_id === r.hs_id,
        title: dlShortName(r.name),
        pills: dlOrderPill(r.e_sorder_id) + dlStagePill(r),
        fields: [
          { label: "Ship status", text: dlShipStatus(r.status) },
          { label: "Amount", text: amountText(r) },
          { label: "Order date", text: dlDate(r.order_date) },
          { label: "Req date", text: dlDate(r.required_date) },
          { label: "Ship via", text: r.ship_via },
        ],
      };
    }

    function render() {
      cuPaintSortMenu(root, DL_SORT_OPTS, st.sort, st.dir);
      var count = root.querySelector('[data-cell="count"]');
      count.textContent = st.total == null ? "" : st.total.toLocaleString("en-US") + (st.total === 1 ? " order" : " orders");
      var warn = root.querySelector('[data-cell="warn"]');
      warn.hidden = !st.warnings.length;
      warn.textContent = st.warnings.join(" ");
      paintToggle();
      var html = "";
      if (st.rows.length) {
        html = cuIsPhone() ? cuCardsHtml(st.rows.map(cardItem))
          : '<table class="fcu-grid"><thead>' + headHtml() + "</thead><tbody>" + st.rows.map(rowHtml).join("") + "</tbody></table>";
      }
      if (st.error) {
        html += '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Retry</button></div>';
      } else if (st.loading && !st.rows.length) {
        html += '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading orders…</div></div>';
      } else if (!st.rows.length) {
        var filtered = st.q || st.stage || st.ownerId;
        html += '<div class="fcu-empty-state"><strong>' +
          (st.q ? "No orders match “" + esc(st.q) + "”" : st.stage ? "No orders in this stage" : st.ownerId ? "No orders for this owner" : st.owner === "mine" ? "You have no orders yet" : "No orders") +
          "</strong>" + (st.q ? '<span class="fop-muted">The search looks at the order name. Type S1234567 for an Eclipse order.</span>' : "") +
          (filtered ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="reset">Clear filters</button>' : "") + "</div>";
      }
      if (st.rows.length && (st.next || st.loading || st.capped)) {
        html += '<div class="fcu-foot"><span>' + st.rows.length.toLocaleString("en-US") + " of " + (st.total || st.rows.length).toLocaleString("en-US") + " shown</span>" +
          (st.loading ? '<div class="fop-spinner fcu-foot-spin"></div>'
            : st.next ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="more">Load more</button>'
            : '<span>HubSpot search stops at 10,000. Narrow it with the search box or a stage.</span>') + "</div>";
      }
      frame.innerHTML = html;
    }

    // One page from n8n; more: add the next 100. Older answers are dropped.
    function load(more) {
      var id = ++st.req;
      st.loading = true;
      st.error = "";
      if (!more) { st.rows = []; st.next = null; st.capped = false; st.total = null; frame.scrollTop = 0; }
      render();
      getJson(DEALS_API, {
        q: st.q, owner: st.ownerId ? "all" : st.owner, owner_id: st.ownerId, e_user_id: user.e_user_id || "", stage: st.stage,
        sort: st.sort, dir: st.dir, after: more ? st.next : "",
      }, LOAD_TIMEOUT_MS).then(function (d) {
        if (id !== st.req) return;
        if (d.owners && d.owners.length) st.owners = d.owners;
        st.rows = st.rows.concat(d.deals || []);
        st.total = typeof d.total === "number" ? d.total : st.rows.length;
        st.next = d.next || null;
        st.capped = !!d.capped;
        st.warnings = d.warnings || [];
      }).catch(function (err) {
        if (id !== st.req) return;
        st.error = (err && err.message) || "Could not load orders.";
      }).then(function () {
        if (id !== st.req) return;
        st.loading = false;
        render();
        rowKeys.loaded();
      });
    }

    var searchSoon = debounce(function () {
      var q = qBox.value.trim();
      if (q === st.q) return;
      st.q = q;
      setUrlParam("q", q || null);
      load(false);
    }, 350);
    qBox.addEventListener("input", function () { clearBtn.hidden = !qBox.value; searchSoon(); });
    var rowKeys = cuRowKeys(root, qBox);
    qBox.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && qBox.value) { e.stopPropagation(); clearSearch(); }
      // Enter: search now and go to the first row (cuRowKeys()).
      if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        var q = qBox.value.trim();
        if (q !== st.q) { st.q = q; setUrlParam("q", q || null); load(false); }
        rowKeys.enter(st.loading);
      }
    });
    function clearSearch() {
      qBox.value = "";
      clearBtn.hidden = true;
      if (st.q) { st.q = ""; setUrlParam("q", null); load(false); }
      qBox.focus();
    }

    root.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      if ((b = t.closest("[data-owner]"))) {
        var o = b.getAttribute("data-owner");
        if (o === st.owner && !st.ownerId) return;
        st.owner = o;
        st.ownerId = "";
        setUrlParam("owner", null);
        setUrlParam("owner_id", null);
        load(false);
      } else if ((b = t.closest("[data-stage]"))) {
        var sg = b.getAttribute("data-stage");
        if (sg === st.stage) return;
        st.stage = sg;
        setUrlParam("stage", sg || null);
        paintStages();
        load(false);
      } else if ((b = t.closest("[data-sort]"))) {
        var s = b.getAttribute("data-sort");
        if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
        else { st.sort = s; st.dir = s === "name" ? "asc" : "desc"; }
        load(false);
      } else if (t.closest('[data-action="more"]')) {
        if (st.next && !st.loading) load(true);
      } else if (t.closest('[data-action="retry"]')) {
        load(!!st.rows.length && !!st.next);
      } else if (t.closest('[data-action="clear"]')) {
        clearSearch();
      } else if (t.closest('[data-action="reset"]')) {
        qBox.value = "";
        clearBtn.hidden = true;
        st.q = ""; st.stage = ""; st.ownerId = "";
        setUrlParam("q", null); setUrlParam("stage", null); setUrlParam("owner_id", null);
        paintStages();
        load(false);
      } else if (t.closest('[data-action="drawer-close"]')) {
        closeOrders();
      } else if ((b = t.closest("[data-row]"))) {
        // A row opens its order straight in the drawer (2026-11-26, on
        // request: "let's actually not do the current sidebar at all. just
        // open this page as a drawer"). Cmd / Ctrl / Shift / middle click
        // opens the order page in a new tab instead.
        var r = st.rows[Number(b.getAttribute("data-row"))];
        if (!r || !r.e_sorder_id) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) {
          window.open(withActAs(opBase() + "", { e_sorder_id: r.e_sorder_id }), "_blank", "noopener");
          return;
        }
        openOrders(r);
      }
    });

    // ── Order drawer ──
    // Order placement on the clicked generation (../?e_sorder_id=) in an
    // iframe, sliding in from the right over a dimmed table (.fdl-drawer,
    // the Customers orders panel's .fcu-orders box at a wider, fixed size;
    // it does not go full screen). Framed here, order placement drops its own
    // sidebar (fopEmbedded() matches data-page="deals"). Its back link walks
    // order → that customer's orders list → closes the drawer ({ fopClose }).
    // Escape (focus outside the frame), a click on the dimmed table, the ×
    // or Back close it; another row loads that order instead.
    var ordersBox = root.querySelector('[data-cell="orders"]');
    var ordersFrame = root.querySelector('[data-cell="orders-frame"]');
    var ordersFor = "";
    // r: a row, or (a refresh, see the boot code) just { e_sorder_id } or
    // { e_customer_id } for a customer's orders list the drawer had walked to.
    function openOrders(r) {
      if (!r || !(r.e_sorder_id || r.e_customer_id)) return;
      st.selected = r;
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var tr = root.querySelector('[data-row="' + st.rows.indexOf(r) + '"]');
      if (tr) tr.classList.add("fcu-picked");
      var key = r.e_sorder_id || "cu:" + r.e_customer_id;
      ordersFrame.title = r.e_sorder_id ? "Order " + r.e_sorder_id : "Orders: " + r.e_customer_id;
      if (ordersFor !== key) {
        ordersFor = key;
        ordersFrame.src = withActAs(opBase() + "", r.e_sorder_id ? { e_sorder_id: r.e_sorder_id } : { e_customer_id: r.e_customer_id });
      }
      ordersBox.hidden = false;
      navPush("orders");
      syncUrl();
      requestAnimationFrame(function () { document.body.classList.add("fcu-orders-open"); });
    }
    window.addEventListener("message", function (e) {
      if (e.origin !== window.location.origin || e.source !== ordersFrame.contentWindow) return;
      if (!e.data || ordersBox.hidden) return;
      if (e.data.fopClose) closeOrders();
      // the frame moved (another generation, the customer's orders list):
      // once its own URL settles, mirror it. fopModal: a dialog is open in
      // the frame, so the × is dimmed behind its grey (styles.css).
      else if (typeof e.data.fopView === "string") {
        document.body.classList.toggle("fop-frame-modal", !!e.data.fopModal);
        setTimeout(syncUrl, 0);
      }
    });

    // ── The URL follows the drawer (2026-11-26, on request: "a refresh goes
    // to the same spot"): e_sorder_id is the order on show in it, or
    // e_customer_id when its back link walked to that customer's orders
    // list. Written on open / close, on each move inside the frame and after
    // Back / Forward; the boot code at the end reopens the drawer from them.
    function syncUrl() {
      var on = !ordersBox.hidden, fp = null;
      if (on) {
        try {
          var w = ordersFrame.contentWindow;
          if (w && w.location.search) fp = new URLSearchParams(w.location.search.replace(/\?/g, "&"));
        } catch (err) { /* not loaded yet */ }
      }
      // not loaded yet: what was asked for
      var so = !on ? "" : fp ? fp.get("e_sorder_id") || "" : (ordersFor.indexOf("cu:") === 0 ? "" : ordersFor);
      var cu = !on || so ? "" : fp ? fp.get("e_customer_id") || "" : (ordersFor.indexOf("cu:") === 0 ? ordersFor.slice(3) : "");
      setUrlParam("e_sorder_id", so || null);
      setUrlParam("e_customer_id", cu || null);
    }
    function closeOrders(noTrim) {
      if (ordersBox.hidden) return;
      // An unsaved order in the frame asks first (order placement's
      // confirmLeave, exposed as fopCanLeave when framed).
      if (!noTrim) {
        var ok = true;
        try { var w = ordersFrame.contentWindow; if (w && w.fopCanLeave) ok = w.fopCanLeave(); } catch (err) { /* not ready */ }
        if (!ok) return;
      }
      document.body.classList.remove("fcu-orders-open", "fop-frame-modal");
      ordersBox.hidden = true;
      // A fresh frame drops the old one's history entries.
      var fresh = ordersFrame.cloneNode(false);
      fresh.removeAttribute("src");
      ordersFrame.parentNode.replaceChild(fresh, ordersFrame);
      ordersFrame = fresh;
      ordersFor = "";
      syncUrl();
      if (!noTrim) navTrim(0);
      var i = st.rows.indexOf(st.selected);
      st.selected = null;
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var btn = root.querySelector('[data-open="' + i + '"]');
      if (btn) btn.focus({ preventScroll: true });
    }

    // ── Back / Forward: the drawer pushes one history entry; Back closes it.
    var NAV_DEPTH = { orders: 1 };
    var navAt = 0;
    var navSkip = 0;
    function navLevel() {
      var s = window.history.state;
      return (s && NAV_DEPTH[s.fcu]) || 0;
    }
    function navPush(kind) {
      if (navAt >= NAV_DEPTH[kind]) return;
      window.history.pushState({ fcu: kind }, "", window.location.href);
      navAt = NAV_DEPTH[kind];
    }
    function navTrim(level) {
      if (navAt <= level) return;
      navSkip++;
      window.history.go(level - navAt);
      navAt = level;
    }
    if (navLevel()) window.history.replaceState(null, "", window.location.href);
    window.addEventListener("popstate", function () {
      onPop();
      // the entry Back / Forward landed on shows what is open now
      syncUrl();
    });
    function onPop() {
      if (navSkip) { navSkip--; return; }
      navAt = navLevel();
      if (navAt < 1 && !ordersBox.hidden) {
        var ok = true;
        try { var w = ordersFrame.contentWindow; if (w && w.fopCanLeave) ok = w.fopCanLeave(); } catch (err) { /* not ready */ }
        if (!ok) { window.history.pushState({ fcu: "orders" }, "", window.location.href); navAt = 1; return; }
        closeOrders(true);
      }
    }

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !ordersBox.hidden && !e.defaultPrevented) closeOrders();
    });

    paintStages();
    cuBindPhone(root, render);
    load(false);
    // ?e_sorder_id= / ?e_customer_id= (syncUrl()): a refresh or a shared
    // link reopens the drawer there. They come off this entry first, so
    // Back from the drawer lands on the plain table.
    var keepSo = String(params.get("e_sorder_id") || "").trim();
    var keepCu = String(params.get("e_customer_id") || "").trim();
    if (keepSo || /^\d+$/.test(keepCu)) {
      setUrlParam("e_sorder_id", null);
      setUrlParam("e_customer_id", null);
      openOrders(keepSo ? { e_sorder_id: keepSo } : { e_customer_id: keepCu });
    }
  }

  // ── Reports: Project Harvest (2026-11-26) ───────────────────────────────
  // reports/index.html (<main data-page="reports" data-base="../">). The
  // HubSpot "Project Harvest" dashboard rebuilt on the fairbank warehouse
  // (e-order-placement/reports, flow n8n-flows/reports.json): five reports,
  // all rows of one report at once (at most 25 / 200 / 500), so the search
  // box and the column sorting work on the page. Revenue follows HubSpot's
  // Project Harvest dataset (see HANDOFF, "Project Harvest dataset formulas"):
  // invoiced orders by order date, rolled up to the bill-to; target = last
  // year x 1.1. A row opens the customer on the Customers page.
  var REPORTS_API = N8N + "e-order-placement/reports";
  // Button order (2026-11-26, on request): New Customers, Leaky Bucket,
  // Equipment Prospects, Parts Prospects, Top Customers. The page opens on
  // Leaky Bucket (RP_START, on request) unless ?report= names another; the
  // URL drops ?report= when the start report is picked.
  var RP_START = "leaky";
  var RP_REPORTS = [
    { key: "new", label: "New Customers", short: "New", desc: "Customers created this year with $0 revenue so far. Only customers with an Eclipse ID." },
    { key: "leaky", label: "Leaky Bucket", short: "Leaky", desc: "Customers who have spent less with us this year to date than at the same point last year, biggest drop first. The 25 largest." },
    { key: "equipment", label: "Equipment Prospects", short: "Equipment", desc: "Project Harvest type \"Equipment Prospect\" (set in HubSpot), by last year's revenue to date." },
    { key: "parts", label: "Parts Prospects", short: "Parts", desc: "Project Harvest type \"Parts Prospect\" (set in HubSpot), by last year's revenue to date." },
    { key: "top", label: "Top Customers", short: "Top", desc: "Customers by this year's revenue." },
    // All Customers (2026-12-02, on request: "add a tab for all customers,
    // to the right of top customers"): every account, with or without
    // revenue, Top Customers' columns, biggest this year first.
    { key: "all", label: "All Customers", short: "All", desc: "Every customer, sorted by this year's revenue." },
  ];
  // short: the button's label on phones (2026-11-27, on request: "on mobile
  // it should be New, Leaky, Equipment, Parts, Top"), so all five fit
  // without scrolling sideways (.frp-reports__full / __short in styles.css).
  // Columns, in the order of the HubSpot Project Harvest reports (2026-11-26,
  // on request: "the ph reports are missing some columns, and some are in the
  // wrong order"), except: City and State are one column, and Owner shows on
  // All customers only (shownCols()). kind: money (right-aligned $), var
  // (money, green / red), num (right-aligned count), bool (Yes / No), date,
  // text, notes.
  // tip: the header tooltip (2026-11-27, on request: "on all reports, when i
  // hover over a column header, show a description tooltip of what the col
  // is"); wording follows the Project Harvest dataset formulas in HANDOFF.
  var RP_REV = " Invoiced orders, by order date.";
  var RP_LEAD = [
    { key: "name", label: "Customer", kind: "text", tip: "Customer name from HubSpot, with its Eclipse ID, AG / LP and Bill-to / Ship-to pills. Click a name to open the customer." },
    { key: "owner_name", label: "Owner", kind: "text", tip: "The customer's HubSpot owner." },
    { key: "place", label: "City", kind: "text", tip: "City and state from HubSpot." },
  ];
  function rpProspectCols(seg, label) {
    var what = seg === "parts" ? "parts revenue (GL types FTPT, LPPT, OTPT)" : "equipment revenue (GL types FTHE, LPHE, OTHE, FTTK, TRLR)";
    var lc = label.toLowerCase();
    return RP_LEAD.concat([
      { key: "scale_" + seg, label: "Scale of customer - " + label, kind: "money", tip: "Scale of customer for " + (seg === "parts" ? "parts" : "equipment") + ", as entered in HubSpot." },
      { key: "ty_ytd_" + seg, label: label + " TY YTD", kind: "money", tip: "This year's " + what + ", Jan 1 to today." + RP_REV },
      { key: "ly_full_" + seg, label: label + " LY full", kind: "money", tip: "All of last year's " + what + "." + RP_REV },
      { key: "ly_ytd_" + seg, label: label + " LY YTD", kind: "money", tip: "Last year's " + what + ", Jan 1 to today's date last year." + RP_REV },
      { key: "variance_ly_" + seg, label: label + " variance YTD vs LY YTD", kind: "var", tip: label + " TY YTD minus " + label + " LY YTD. Red means behind last year." },
      { key: "target_" + seg, label: "Target TY " + lc, kind: "money", tip: "This year's " + lc + " target: " + label + " LY full x 1.1." },
      { key: "target_ytd_" + seg, label: "Target YTD " + lc, kind: "money", tip: "The " + lc + " target to date: Target TY " + lc + " x days since Jan 1 / 365." },
      { key: "variance_target_" + seg, label: label + " variance YTD vs target YTD", kind: "var", tip: label + " TY YTD minus Target YTD " + lc + ". Red means behind target." },
      { key: "ph_notes_" + seg, label: "PH prospect notes - " + lc, kind: "notes", tip: "Project Harvest " + lc + " prospect notes on the HubSpot company." },
    ]);
  }
  var RP_COLUMNS = {
    new: RP_LEAD.slice(0, 2).concat([
      { key: "deals_count", label: "# Deals", kind: "num", tip: "Number of Eclipse order generations, any status, billed or shipped to this customer." },
      RP_LEAD[2],
      { key: "open_to_team_selling", label: "Open to team selling", kind: "bool", tip: "Whether the customer is open to team selling, as set in HubSpot." },
      { key: "ty_ytd", label: "Rev TY YTD", kind: "money", tip: "Revenue this year, Jan 1 to today." + RP_REV },
      { key: "ph_notes", label: "PH company notes", kind: "notes", tip: "Project Harvest notes on the HubSpot company." },
      { key: "hs_created_at", label: "Create date", kind: "date", tip: "The date the company was created in HubSpot." },
    ]),
    leaky: RP_LEAD.concat([
      { key: "scale_total", label: "Scale of customer", kind: "money", tip: "Scale of customer (total), as entered in HubSpot." },
      { key: "ly_full", label: "Last year full", kind: "money", tip: "Revenue for all of last year." + RP_REV },
      { key: "ly_ytd", label: "Last year YTD", kind: "money", tip: "Last year's revenue, Jan 1 to today's date last year." + RP_REV },
      { key: "ty_ytd", label: "Rev TY YTD", kind: "money", tip: "Revenue this year, Jan 1 to today." + RP_REV },
      { key: "variance_ly", label: "Variance YTD vs LY YTD", kind: "var", tip: "Rev TY YTD minus Last year YTD. Red means behind last year." },
      { key: "target_total", label: "Target TY total", kind: "money", tip: "This year's target: Last year full x 1.1." },
      { key: "target_ytd", label: "Target YTD total", kind: "money", tip: "The target to date: Target TY total x days since Jan 1 / 365." },
      { key: "variance_target", label: "Variance YTD vs target YTD", kind: "var", tip: "Rev TY YTD minus Target YTD total. Red means behind target." },
      { key: "ph_notes", label: "PH company notes - general", kind: "notes", tip: "Project Harvest general notes on the HubSpot company." },
    ]),
    equipment: rpProspectCols("equipment", "Equip"),
    parts: rpProspectCols("parts", "Parts"),
    top: RP_LEAD.concat([
      { key: "open_to_team_selling", label: "Open to team selling", kind: "bool", tip: "Whether the customer is open to team selling, as set in HubSpot." },
      { key: "scale_total", label: "Scale of customer - total", kind: "money", tip: "Scale of customer (total), as entered in HubSpot." },
      { key: "ly_full", label: "Last year full", kind: "money", tip: "Revenue for all of last year." + RP_REV },
      { key: "ly_full_cogs", label: "COGS LY full", kind: "money", tip: "Cost of goods sold (Eclipse COGS x quantity) for all of last year." + RP_REV },
      { key: "gm_ly_full", label: "Gross margin LY full", kind: "pct", tip: "Gross margin for all of last year: (revenue minus COGS) / revenue." },
      { key: "ly_ytd", label: "Last year YTD", kind: "money", tip: "Last year's revenue, Jan 1 to today's date last year." + RP_REV },
      { key: "ly_ytd_cogs", label: "COGS LY YTD", kind: "money", tip: "Cost of goods sold (Eclipse COGS x quantity) for last year, Jan 1 to today's date last year." + RP_REV },
      { key: "gm_ly_ytd", label: "Gross margin LY YTD", kind: "pct", tip: "Gross margin for last year, Jan 1 to today's date last year: (revenue minus COGS) / revenue." },
      { key: "ty_ytd", label: "Rev TY YTD", kind: "money", tip: "Revenue this year, Jan 1 to today." + RP_REV },
      { key: "ty_ytd_cogs", label: "COGS TY YTD", kind: "money", tip: "Cost of goods sold (Eclipse COGS x quantity) for this year, Jan 1 to today." + RP_REV },
      { key: "gm_ty_ytd", label: "Gross margin TY YTD", kind: "pct", tip: "Gross margin for this year, Jan 1 to today: (revenue minus COGS) / revenue." },
      { key: "variance_ly", label: "Variance YTD vs LY YTD", kind: "var", tip: "Rev TY YTD minus Last year YTD. Red means behind last year." },
      { key: "target_total", label: "Target TY total", kind: "money", tip: "This year's target: Last year full x 1.1." },
      { key: "target_ytd", label: "Target YTD total", kind: "money", tip: "The target to date: Target TY total x days since Jan 1 / 365." },
      { key: "variance_target", label: "Variance YTD vs target YTD", kind: "var", tip: "Rev TY YTD minus Target YTD total. Red means behind target." },
      { key: "ph_notes", label: "PH company notes - general", kind: "notes", tip: "Project Harvest general notes on the HubSpot company." },
    ]),
  };
  // HubSpot's sorts: the prospects sort on the segment's last year YTD.
  RP_COLUMNS.all = RP_COLUMNS.top;
  var RP_DEFAULT_SORT = { top: ["ty_ytd", "desc"], all: ["ty_ytd", "desc"], leaky: ["variance_ly", "asc"], new: ["hs_created_at", "desc"], equipment: ["ly_ytd_equipment", "desc"], parts: ["ly_ytd_parts", "desc"] };

  function rpColumns(report) { return RP_COLUMNS[report] || RP_COLUMNS.top; }
  function rpIsNum(kind) { return kind === "money" || kind === "var" || kind === "num" || kind === "pct"; }
  // a - b, or null when either is missing (an older flow without the field).
  function rpDiff(a, b) { var x = rpNum(a), y = rpNum(b); return x == null || y == null ? null : Math.round((x - y) * 100) / 100; }
  // The value a column shows and sorts on. Segment variances, segment targets
  // and gross margins (revenue - COGS) are worked out here from the row.
  function rpValue(r, key) {
    if (key === "name") return cuShortName(r.name);
    if (key === "place") return [r.city, r.state].filter(Boolean).join(", ");
    if (key === "flag") return cuFlagText(r.billto_shipto_flag);
    if (key === "open_to_team_selling") return r[key] == null || r[key] === "" ? "" : (r[key] === true || r[key] === "true" ? "Yes" : "No");
    var m;
    if ((m = /^variance_ly_(parts|equipment)$/.exec(key))) return rpDiff(r["ty_ytd_" + m[1]], r["ly_ytd_" + m[1]]);
    if ((m = /^variance_target_(parts|equipment)$/.exec(key))) return rpDiff(r["ty_ytd_" + m[1]], r["target_ytd_" + m[1]]);
    if ((m = /^target_(parts|equipment)$/.exec(key)) && r[key] == null) {
      var lf = rpNum(r["ly_full_" + m[1]]);
      return lf == null ? null : Math.round(lf * 110) / 100;
    }
    // Gross margin is a percent, as in HubSpot (user, 2026-11-26): (revenue -
    // COGS) / revenue x 100; none when there is no revenue.
    if ((m = /^gm_(ly_full|ly_ytd|ty_ytd)$/.exec(key))) {
      var rev = rpNum(r[m[1]]), gm = rpDiff(r[m[1]], r[m[1] + "_cogs"]);
      return gm == null || !rev ? null : Math.round(gm / rev * 1000) / 10;
    }
    return r[key];
  }
  // Column header tooltips (Reports and Executive Dash): any <th data-tip>
  // inside el. One fixed box on <body>, so a scrolling frame does not clip
  // it; shows at once (no title delay), just above the hovered header.
  function headerTips(el) {
    var tip = document.createElement("div");
    tip.className = "frp-tip";
    tip.setAttribute("role", "tooltip");
    tip.hidden = true;
    document.body.appendChild(tip);
    function hideTip() { tip.hidden = true; }
    function showTip(th) {
      tip.textContent = th.getAttribute("data-tip");
      tip.hidden = false;
      var r = th.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      var left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
      tip.style.left = left + "px";
      tip.style.top = Math.max(4, r.top - h - 6) + "px";
    }
    function thOf(e) { return e.target.closest && e.target.closest("th[data-tip]"); }
    el.addEventListener("mouseover", function (e) { var th = thOf(e); if (th) showTip(th); else hideTip(); });
    el.addEventListener("mouseleave", hideTip);
    // Capture, so a scroll in any frame inside el hides it (scroll does not bubble).
    el.addEventListener("scroll", hideTip, { passive: true, capture: true });
    window.addEventListener("scroll", hideTip, { passive: true });
    el.addEventListener("focusin", function (e) { var th = thOf(e); if (th) showTip(th); });
    el.addEventListener("focusout", hideTip);
    el.addEventListener("click", hideTip);
  }
  function rpNum(v) { var n = Number(v); return v == null || v === "" || !isFinite(n) ? null : n; }
  // Whole dollars in the table (the reports are about thousands).
  function rpMoney(v) {
    var n = rpNum(v);
    if (n == null) return "";
    var s = Math.round(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (n < 0 ? "-$" : "$") + s;
  }
  function rpCellHtml(r, c) {
    var v = rpValue(r, c.key);
    if (c.kind === "money" || c.kind === "var") {
      var t = rpMoney(v);
      if (!t) return '<td class="fop-num"><span class="fcu-empty">--</span></td>';
      var n = rpNum(v);
      var cls = c.kind === "var" && n ? (n < 0 ? " frp-neg" : " frp-pos") : "";
      return '<td class="fop-num' + cls + '">' + esc(t) + "</td>";
    }
    if (c.kind === "num" || c.kind === "pct") {
      var k = rpNum(v);
      var kt = k == null ? "" : c.kind === "pct" ? k.toFixed(1) + "%" : k.toLocaleString("en-US");
      return '<td class="fop-num">' + (k == null ? '<span class="fcu-empty">--</span>' : esc(kt)) + "</td>";
    }
    if (c.kind === "date") return "<td>" + (v ? esc(cuDate(v)) : '<span class="fcu-empty">--</span>') + "</td>";
    if (c.kind === "notes") return '<td class="frp-notes" title="' + esc(v || "") + '">' + (v ? esc(v) : '<span class="fcu-empty">--</span>') + "</td>";
    return "<td>" + (v ? esc(v) : '<span class="fcu-empty">--</span>') + "</td>";
  }

  function initReports(root, user) {
    initHeader(root, user, "reports");
    var params = readParams();
    var actAs = params.get("e_user_id") || "";
    function withActAs(path, q) {
      var p = new URLSearchParams(q || {});
      if (actAs) p.set("e_user_id", actAs);
      var s = p.toString();
      return path + (s ? "?" + s : "");
    }
    var startReport = params.get("report");
    if (!RP_REPORTS.some(function (x) { return x.key === startReport; })) startReport = RP_START;
    // Opens on My customers, like Customers and Orders; not remembered.
    var st = {
      report: startReport,
      owner: params.get("owner") === "all" ? "all" : "mine",
      ownerId: params.get("owner_id") || "", owners: [],
      // ?q= keeps the filter box (2026-11-30, on request), like Customers.
      q: String(params.get("q") || "").trim(), sort: RP_DEFAULT_SORT[startReport][0], dir: RP_DEFAULT_SORT[startReport][1],
      rows: [], totals: {}, rowLimit: null, refreshedAt: null, warnings: [],
      loading: false, error: "", req: 0,
    };

    root.innerHTML =
      '<div class="fcu fcu--full">' +
      '<header class="fcu-head">' +
      // "Project " drops when the title would wrap (2026-12-02, on request):
      // fitTitle() below hides it once "Harvest" falls to a second line.
      '<div class="fcu-title">' + lucideIcon("chartColumn") + '<h1 class="frp-title"><span class="frp-title__pre">Project </span><span class="frp-title__main">Harvest</span></h1><span class="fcu-count" data-cell="count"></span></div>' +
      // Add customer, top right (2026-12-02, on request): the Customers
      // page's New customer form in the right panel (openCreate()); still a
      // link, so a Cmd / Ctrl / middle click opens the full page in a new tab.
      '<div class="frp-head-end"><span class="fcu-count" data-cell="fresh"></span>' +
      '<a class="fop-btn fcu-create" data-action="create" href="' + esc(withActAs(opBase() + "new-customer/")) + '" title="Add customer" aria-label="Add customer">' + lucideIcon("plus") + '<span class="fcu-create__lbl">Add customer</span></a></div>' +
      "</header>" +
      '<div class="fcu-toolbar frp-bar">' +
      '<div class="fcu-toggle frp-reports" role="group" aria-label="Report">' +
      RP_REPORTS.map(function (x) { return '<button type="button" data-report="' + x.key + '" aria-label="' + esc(x.label) + '">' +
        '<span class="frp-reports__full">' + esc(x.label) + '</span><span class="frp-reports__short">' + esc(x.short) + "</span></button>"; }).join("") +
      "</div></div>" +
      '<div class="fcu-toolbar">' +
      '<label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="frp-q" placeholder="Filter customers" aria-label="Filter customers" autocomplete="off">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear filter" hidden>' + lucideIcon("x") + "</button></label>" +
      cuSortBtnHtml() +
      cuWhoHtml() +
      "</div>" +
      '<p class="frp-desc" data-cell="desc"></p>' +
      '<div class="frp-totals" data-cell="totals"></div>' +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div class="fcu-frame" data-cell="frame"></div>' +
      "</div>";

    // Hide "Project " when "Harvest" would sit on a second line; checked
    // with the full title each time the header is resized.
    var titleEl = root.querySelector(".frp-title");
    function fitTitle() {
      titleEl.classList.remove("frp-title--short");
      var pre = titleEl.querySelector(".frp-title__pre");
      var main = titleEl.querySelector(".frp-title__main");
      if (main.offsetTop > pre.offsetTop + 2) titleEl.classList.add("frp-title--short");
    }
    fitTitle();
    if (window.ResizeObserver) new ResizeObserver(fitTitle).observe(root.querySelector(".fcu-head"));
    else window.addEventListener("resize", fitTitle);

    var qBox = root.querySelector("#frp-q");
    var clearBtn = root.querySelector('[data-action="clear"]');
    var frame = root.querySelector('[data-cell="frame"]');
    qBox.value = st.q;
    clearBtn.hidden = !st.q;
    // The Customers page's right panel and orders panel (cuPanelKit(),
    // 2026-11-26, on request: "when i click on a customer in project
    // harvest, it should behave the same way as the larger customers
    // table"). A report row is matched to the panel's customer by hs_id.
    var kit = cuPanelKit(root, user, withActAs, {
      indexOf: function (r) {
        for (var i = 0; i < shown.length; i++) {
          if (shown[i] === r || (r.hs_id && String(shown[i].hs_id) === String(r.hs_id))) return i;
        }
        return -1;
      },
      // The Add customer form, same hooks as the Customers page.
      reset: function () { var was = !!ncForm; ncForm = null; return was; },
      busy: function () { return !!(ncForm && ncForm.dirty()); },
      leave: function () { return leaveCreate(); },
      closed: function (wasCreate, fromForm) {
        if (!wasCreate && !fromForm) return false;
        var cb = root.querySelector('[data-action="create"]');
        if (cb) cb.focus({ preventScroll: true });
        return true;
      },
    });
    var panel = kit.panel;

    // ── Add customer in the panel (the Customers page's openCreate()) ──
    // ncForm: the open form (initNewCustomer's { dirty }), null otherwise.
    var ncForm = null;
    function leaveCreate() {
      if (!ncForm || !ncForm.dirty()) return true;
      return window.confirm("Discard this new customer? What you typed is not saved.");
    }
    function openCreate() {
      if (ncForm) { var f0 = panel.querySelector("#nc-name"); if (f0) f0.focus(); return; }
      kit.closeOrders();
      kit.selected = null;
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      panel.innerHTML = '<div class="fcu-nc"></div>';
      panel.classList.add("fcu-panel--wide");
      panel.hidden = false;
      document.body.classList.add("fcu-panel-open", "fcu-panel-wide");
      kit.navPush("panel");
      kit.syncUrl();
      var form = ncForm = initNewCustomer(panel.firstChild, user, {
        embedded: true,
        onClose: function () { if (leaveCreate()) kit.closePanel(true); },
        // The new customer's panel opens in place of the done view, looked
        // up by hs_id, else the Eclipse id, up to 6 tries 2 s apart (HubSpot
        // search lags a new company). The reports come from the warehouse,
        // so the table is not reloaded: a new customer shows there only
        // after the warehouse refresh.
        onCreated: function (d, showDone) {
          var hsId = d.hs_id ? String(d.hs_id) : "";
          var eId = d.e_customer_id ? String(d.e_customer_id) : "";
          if (!hsId && !eId) { showDone(); return; }
          var q = hsId ? { hs_id: hsId } : { q: "." + eId };
          var tries = 0;
          (function lookUp() {
            tries++;
            getJson(CUSTOMERS_API, Object.assign({ owner: "all", e_user_id: user.e_user_id || "" }, q), LOAD_TIMEOUT_MS).then(function (res) {
              if (ncForm !== form) return;
              var c = (res.customers || []).filter(function (x) {
                return hsId ? String(x.hs_id) === hsId : String(x.e_customer_id) === eId;
              })[0];
              if (c) { kit.openPanel(c); return; }
              if (tries < 6) { setTimeout(lookUp, 2000); return; }
              showDone();
            }).catch(function () { if (ncForm === form) showDone(); });
          })();
        },
      });
    }
    // A report row's customer: the panel opens at once with the row's pills
    // and name, then fills in from e-order-placement/customers (by hs_id,
    // else by Eclipse id), the same record the Customers table has.
    function openCustomer(r) {
      kit.openPending(r);
      var q = r.hs_id ? { hs_id: r.hs_id, owner: "all", e_user_id: user.e_user_id || "" }
        : { q: "." + r.e_customer_id, owner: "all", e_user_id: user.e_user_id || "" };
      getJson(CUSTOMERS_API, q, LOAD_TIMEOUT_MS).then(function (d) {
        if (!kit.isPending(r)) return;
        var c = (d.customers || []).filter(function (x) {
          return r.hs_id ? String(x.hs_id) === String(r.hs_id) : String(x.e_customer_id) === String(r.e_customer_id);
        })[0];
        if (c) kit.openPanel(c);
        else kit.failPending(r, "This customer was not found in HubSpot.");
      }).catch(function (err) {
        kit.failPending(r, (err && err.message) || "Could not load the customer.");
      });
    }

    // The Owner column shows only on All customers (2026-11-26, on request:
    // "only show the owner column if we're on all customers"); on My
    // customers or one picked owner every row has the same owner. A sort on
    // Owner falls back to the report's default once the column is hidden.
    function showOwner() { return st.owner === "all" && !st.ownerId; }
    // All Customers searches on the server, the same fields as the Customers
    // page (2026-12-02, on request: "it should be doing the search the same
    // way the regular customers tab does it"): name, domain and phone, and
    // .12345 for an Eclipse customer id, over every account, not only the
    // 2,000 rows loaded. The reports flow does it in SQL (Build).
    function serverSearch() { return st.report === "all"; }
    function shownCols() {
      var list = rpColumns(st.report);
      return showOwner() ? list : list.filter(function (c) { return c.key !== "owner_name"; });
    }
    function fixSort() {
      if (shownCols().some(function (c) { return c.key === st.sort; })) return;
      st.sort = RP_DEFAULT_SORT[st.report][0];
      st.dir = RP_DEFAULT_SORT[st.report][1];
    }

    function paintToggles() {
      root.querySelectorAll("[data-report]").forEach(function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-report") === st.report ? "true" : "false");
      });
      root.querySelectorAll("[data-owner]").forEach(function (b) {
        b.setAttribute("aria-pressed", !st.ownerId && b.getAttribute("data-owner") === st.owner ? "true" : "false");
      });
      cuPaintOwners(root, st.owners, st.ownerId);
    }
    root.querySelector('[data-cell="owner"]').addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === st.ownerId) return;
      st.ownerId = v;
      setUrlParam("owner_id", v || null);
      load();
    });

    // The rows the filter box leaves, sorted by the picked column.
    function visibleRows() {
      var q = st.q.toLowerCase();
      var list = !q || serverSearch() ? st.rows.slice() : st.rows.filter(function (r) {
        return [r.name, r.e_customer_id, r.city, r.state, r.owner_name, r.ph_notes, r.ph_notes_parts, r.ph_notes_equipment].some(function (v) {
          return String(v || "").toLowerCase().indexOf(q) !== -1;
        });
      });
      // All Customers comes sorted from the server, page by page.
      if (serverSearch()) return list;
      var col = shownCols().filter(function (c) { return c.key === st.sort; })[0] || { kind: "text" };
      var dir = st.dir === "asc" ? 1 : -1;
      list.sort(function (a, b) {
        var va = rpValue(a, st.sort), vb = rpValue(b, st.sort);
        if (rpIsNum(col.kind)) {
          var na = rpNum(va), nb = rpNum(vb);
          if (na == null && nb == null) return 0;
          if (na == null) return 1;
          if (nb == null) return -1;
          return (na - nb) * dir;
        }
        va = String(va || ""); vb = String(vb || "");
        if (!va && vb) return 1;
        if (va && !vb) return -1;
        return va.localeCompare(vb) * dir;
      });
      return list;
    }

    function headHtml(cols) {
      return "<tr>" + cols.map(function (c) {
        var cls = (rpIsNum(c.kind) ? "fop-num " : "") + (c.key === "name" ? "fcu-lead" : "");
        var on = st.sort === c.key;
        var icon = on ? lucideIcon(st.dir === "asc" ? "arrowUp" : "arrowDown") : lucideIcon("arrowUpDown").replace('class="fop-rail__icon"', 'class="fop-rail__icon fcu-sort-idle"');
        return '<th class="' + cls + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '"' + (c.tip ? ' data-tip="' + esc(c.tip) + '"' : "") + ">" +
          '<button type="button" class="fcu-sort" data-sort="' + c.key + '"' + (c.tip ? ' aria-description="' + esc(c.tip) + '"' : "") + ">" + esc(c.label) + icon + "</button></th>";
      }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    }
    headerTips(frame);
    function isPicked(r) { return !!(kit.selected && r.hs_id && String(kit.selected.hs_id) === String(r.hs_id)); }
    // The Customers table's pills in its three fixed slots (2026-11-26, on
    // request: "add the pills to the project harvest tables"): E customer
    // id, AG / LP (from the composite name), Bill / Ship (billto_shipto_flag;
    // a slot stays empty when the row has no value for it).
    function pillsHtml(r) {
      return cuIdPill(r.e_customer_id) + cuKindPill(cuKind(r.name)) + cuFlagPills(r.billto_shipto_flag);
    }
    function rowHtml(cols, r, i) {
      return '<tr data-row="' + i + '"' + (isPicked(r) ? ' class="fcu-picked"' : "") + ">" +
        '<td class="fcu-lead"><div class="fcu-namecell">' +
        '<span class="fcu-slot fcu-slot--id">' + cuIdPill(r.e_customer_id) + "</span>" +
        '<span class="fcu-slot fcu-slot--kind">' + cuKindPill(cuKind(r.name)) + "</span>" +
        '<span class="fcu-slot fcu-slot--flag">' + cuFlagPills(r.billto_shipto_flag) + "</span>" +
        '<button type="button" class="fcu-name" data-open="' + i + '" title="' + esc(r.name) + '"><span class="fcu-name__t">' + esc(cuShortName(r.name) || "--") + "</span></button></div></td>" +
        cols.slice(1).map(function (c) { return rpCellHtml(r, c); }).join("") +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }
    function cardItem(r, i) {
      var seg = st.report === "equipment" || st.report === "parts" ? "_" + st.report : "";
      var fields = st.report === "new"
        ? [{ label: "Owner", text: r.owner_name }, { label: "City", text: rpValue(r, "place") }, { label: "Created", text: cuDate(r.hs_created_at) },
           { label: "# Deals", text: rpNum(r.deals_count) == null ? "" : String(r.deals_count) }]
        : [{ label: "TY YTD", text: rpMoney(r["ty_ytd" + seg]) }, { label: "LY YTD", text: rpMoney(r["ly_ytd" + seg]) },
           // Mobile cards show TY, LY, Target and vs Target YTD (user, 2026-12-01).
           { label: "Target YTD", text: rpMoney(r[seg ? "target_ytd" + seg : "target_ytd"]) },
           { label: "TY vs Target YTD", text: rpMoney(rpValue(r, seg ? "variance_target" + seg : "variance_target")) }, { label: "Owner", text: r.owner_name }];
      if (!showOwner()) fields = fields.filter(function (f) { return f.label !== "Owner"; });
      return { attrs: 'data-row="' + i + '" data-open="' + i + '" title="' + esc(r.name) + '"', picked: isPicked(r), title: cuShortName(r.name), pills: pillsHtml(r), fields: fields };
    }

    var shown = [];
    // 100 rows at a time (2026-12-02, on request): render() draws the first
    // st.limit of shown, then a spinner row (.frp-more); when it scrolls
    // into view (the frame on desktop, the page on phones) 100 more are
    // drawn. A new report, owner, filter or sort starts again at 100. The
    // other reports have all their rows loaded already; All Customers pages
    // on the server instead (later on 2026-12-02, on request): the flow
    // sends 100 rows sorted by the picked column (sort, dir) from an offset,
    // and loadMore() fetches the next 100 when the spinner comes near, until
    // every customer (totals.count) is loaded. Its search asks the server too.
    var RP_PAGE = 100;
    st.limit = RP_PAGE;
    st.moreLoading = false;
    st.moreError = false;
    var pageSig = "";
    var moreObs = window.IntersectionObserver ? new IntersectionObserver(function (entries) {
      if (!entries.some(function (en) { return en.isIntersecting; })) return;
      if (serverSearch()) { loadMore(); return; }
      st.limit += RP_PAGE;
      render();
    }, { rootMargin: "600px 0px" }) : null;
    // All Customers: more rows on the server than loaded.
    function hasMore() {
      var total = rpNum(st.totals.count);
      return serverSearch() && !st.error && total != null && st.rows.length < total;
    }
    function loadMore() {
      if (st.loading || st.moreLoading || !hasMore()) return;
      var id = st.req;
      st.moreLoading = true;
      st.moreError = false;
      getJson(REPORTS_API, reportQuery(st.rows.length), 30000).then(function (d) {
        if (id !== st.req) return;
        var seen = {};
        st.rows.forEach(function (r) { if (r.hs_id) seen[r.hs_id] = true; });
        var add = (d.rows || []).filter(function (r) { return !r.hs_id || !seen[r.hs_id]; });
        st.rows = st.rows.concat(add);
        // A page with nothing new (the data changed under us): stop here.
        if (!add.length) st.totals.count = st.rows.length;
      }).catch(function () {
        if (id !== st.req) return;
        st.moreError = true;
      }).then(function () {
        if (id !== st.req) return;
        st.moreLoading = false;
        render();
      });
    }
    function render() {
      var meta = RP_REPORTS.filter(function (x) { return x.key === st.report; })[0];
      fixSort();
      var sig = [st.report, st.owner, st.ownerId, st.q, st.sort, st.dir, st.rows.length].join("|");
      if (sig !== pageSig) { pageSig = sig; st.limit = RP_PAGE; }
      var cols = shownCols();
      cuPaintSortMenu(root, cols.map(function (c) { return { sort: c.key, label: c.label, kind: rpIsNum(c.kind) ? "num" : c.kind === "date" ? "date" : "text" }; }), st.sort, st.dir);
      paintToggles();
      root.querySelector('[data-cell="desc"]').textContent = meta.desc;
      qBox.placeholder = serverSearch() ? "Search customers" : "Filter customers";
      qBox.setAttribute("aria-label", qBox.placeholder);
      qBox.title = serverSearch() ? "Searches name, domain and phone; .12345 finds an Eclipse customer id" : "";
      var total = rpNum(st.totals.count);
      root.querySelector('[data-cell="count"]').textContent = total == null ? "" : total.toLocaleString("en-US") + (total === 1 ? " customer" : " customers");
      root.querySelector('[data-cell="fresh"]').textContent = st.refreshedAt ? "Revenue as of " + cuDate(st.refreshedAt, true) : "";
      var tiles = st.report === "new" || total == null ? [] : [
        ["This year YTD", st.totals.ty_ytd], ["Last year YTD", st.totals.ly_ytd], ["vs last year", st.totals.variance_ly, true],
        ["Target YTD", st.totals.target_ytd], ["vs target", st.totals.variance_target, true],
      ];
      root.querySelector('[data-cell="totals"]').innerHTML = tiles.map(function (t) {
        var n = rpNum(t[1]);
        var cls = t[2] && n ? (n < 0 ? " frp-neg" : " frp-pos") : "";
        return '<div class="frp-tile"><span class="frp-tile__l">' + esc(t[0]) + '</span><span class="frp-tile__v' + cls + '">' + esc(rpMoney(t[1]) || "$0") + "</span></div>";
      }).join("");
      var warn = root.querySelector('[data-cell="warn"]');
      var warnings = st.warnings.slice();
      // No "Showing the first N of M" note (removed 2026-11-27, on request:
      // "its unecessary").
      warn.hidden = !warnings.length;
      warn.textContent = warnings.join(" ");
      shown = visibleRows();
      var page = moreObs && !serverSearch() ? shown.slice(0, st.limit) : shown;
      var html = "";
      if (page.length) {
        html = cuIsPhone() ? cuCardsHtml(page.map(cardItem))
          : '<table class="fcu-grid"><thead>' + headHtml(cols) + "</thead><tbody>" + page.map(function (r, i) { return rowHtml(cols, r, i); }).join("") + "</tbody></table>";
      }
      if (serverSearch() ? hasMore() && page.length : page.length < shown.length) {
        html += st.moreError
          ? '<div class="frp-more"><button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="more">Could not load more. Retry</button></div>'
          : '<div class="frp-more" data-cell="more"><div class="fop-spinner"></div></div>';
      }
      if (st.error) {
        html += '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Retry</button></div>';
      } else if (st.loading && !st.rows.length) {
        html += '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading ' + esc(meta.label) + "…</div></div>";
      } else if (!shown.length) {
        html += '<div class="fcu-empty-state"><strong>' +
          (st.q ? "No customers match “" + esc(st.q) + "”" : st.ownerId ? "No customers for this owner" : st.owner === "mine" ? "None of your customers are in this report" : "No customers in this report") +
          "</strong>" + (st.q && serverSearch() ? '<span class="fop-muted">The search looks at name, domain and phone. Type .12345 for an Eclipse customer id.</span>' : "") +
          (st.q || st.ownerId ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="reset">Clear filters</button>' : "") + "</div>";
      }
      frame.innerHTML = html;
      if (moreObs) {
        moreObs.disconnect();
        var more = frame.querySelector('[data-cell="more"]');
        if (more) moreObs.observe(more);
      }
    }

    function apply(d) {
      if (d.owners && d.owners.length) st.owners = d.owners;
      st.rows = d.rows || [];
      st.totals = d.totals || {};
      st.rowLimit = d.row_limit || null;
      st.refreshedAt = d.refreshed_at || null;
      st.warnings = d.warnings || [];
    }

    // The last answer for these filters shows at once (viewCacheGet), then the
    // fresh one replaces it; a failed refresh keeps the cached rows on screen.
    // The flow's query; All Customers adds its search, sort and page offset.
    function reportQuery(offset) {
      var q = { report: st.report, owner: st.ownerId ? "all" : st.owner, owner_id: st.ownerId, e_user_id: user.e_user_id || "" };
      if (serverSearch()) {
        if (st.q) q.q = st.q;
        q.sort = st.sort;
        q.dir = st.dir;
        if (offset) q.offset = offset;
      }
      return q;
    }
    function load() {
      var id = ++st.req;
      fixSort();
      var q = reportQuery(0);
      var key = viewCacheKey("reports", q);
      var cached = viewCacheGet(key);
      st.loading = true;
      st.error = "";
      st.moreLoading = false;
      st.moreError = false;
      if (cached) apply(cached);
      else { st.rows = []; st.totals = {}; st.rowLimit = null; }
      frame.scrollTop = 0;
      render();
      getJson(REPORTS_API, q, 30000).then(function (d) {
        if (id !== st.req) return;
        viewCacheSet(key, d);
        apply(d);
      }).catch(function (err) {
        if (id !== st.req) return;
        if (!cached) st.error = (err && err.message) || "Could not load the report.";
      }).then(function () {
        if (id !== st.req) return;
        st.loading = false;
        render();
        rowKeys.loaded();
      });
    }

    // The other reports filter their loaded rows on the page; All Customers
    // asks the server (refilter()), so 350 ms like the Customers search.
    function refilter() { if (serverSearch()) load(); else render(); }
    function typed() {
      var q = qBox.value.trim();
      if (q === st.q) return;
      st.q = q;
      setUrlParam("q", q || null);
      refilter();
    }
    var filterSoon = debounce(typed, 150);
    var searchSoon = debounce(typed, 350);
    qBox.addEventListener("input", function () { clearBtn.hidden = !qBox.value; (serverSearch() ? searchSoon : filterSoon)(); });
    var rowKeys = cuRowKeys(root, qBox);
    qBox.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && qBox.value) { e.stopPropagation(); clearFilter(); }
      if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        var q = qBox.value.trim();
        if (q !== st.q) { st.q = q; setUrlParam("q", q || null); refilter(); }
        rowKeys.enter(st.loading);
      }
    });
    function clearFilter() {
      qBox.value = "";
      clearBtn.hidden = true;
      if (st.q) { st.q = ""; setUrlParam("q", null); refilter(); }
      qBox.focus();
    }

    root.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      // The panels handle their own clicks (cuPanelKit()).
      if (t.closest('[data-cell="panel"], [data-cell="orders"]')) return;
      if ((b = t.closest("[data-report]"))) {
        var rp = b.getAttribute("data-report");
        if (rp === st.report) return;
        st.report = rp;
        st.sort = RP_DEFAULT_SORT[rp][0];
        st.dir = RP_DEFAULT_SORT[rp][1];
        setUrlParam("report", rp === RP_START ? null : rp);
        load();
      } else if ((b = t.closest("[data-owner]"))) {
        var o = b.getAttribute("data-owner");
        if (o === st.owner && !st.ownerId) return;
        st.owner = o;
        st.ownerId = "";
        setUrlParam("owner", o === "all" ? "all" : null);
        setUrlParam("owner_id", null);
        load();
      } else if ((b = t.closest("[data-sort]"))) {
        var s = b.getAttribute("data-sort");
        var col = rpColumns(st.report).filter(function (c) { return c.key === s; })[0] || {};
        if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
        else { st.sort = s; st.dir = col.kind === "text" || col.kind === "notes" ? "asc" : "desc"; }
        // All Customers sorts on the server, from the first page again.
        if (serverSearch()) load(); else render();
      } else if (t.closest('[data-action="more"]')) {
        st.moreError = false;
        loadMore();
      } else if (t.closest('[data-action="create"]')) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        openCreate();
      } else if (t.closest('[data-action="retry"]')) {
        load();
      } else if (t.closest('[data-action="clear"]')) {
        clearFilter();
      } else if (t.closest('[data-action="reset"]')) {
        qBox.value = "";
        clearBtn.hidden = true;
        st.q = "";
        setUrlParam("q", null);
        if (st.ownerId) { st.ownerId = ""; setUrlParam("owner_id", null); load(); } else refilter();
      } else if ((b = t.closest("[data-row]"))) {
        // A click anywhere on the row opens the customer in the right panel
        // here, like the Customers table (was: off to the Customers page).
        // Cmd / Ctrl / Shift: that panel on the Customers page in a new tab.
        var r = shown[Number(b.getAttribute("data-row"))];
        if (!r || (!r.hs_id && !r.e_customer_id)) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) {
          window.open(r.hs_id ? withActAs(opBase() + "customers/", { hs_customer_id: r.hs_id }) : withActAs(opBase() + "customers/", { open: r.e_customer_id }), "_blank", "noopener");
          return;
        }
        if (!leaveCreate()) return;
        openCustomer(r);
      }
    });

    cuBindPhone(root, render);
    load();
    // ?hs_customer_id= (+ orders, e_sorder_id): a refresh reopens the panel.
    kit.restore(params);
  }

  // ── Users (2026-11-26) ───────────────────────────────────────────────────
  // users/index.html (<main data-page="users" data-base="../">). Admins only
  // (ADMIN_USERS): every HubSpot user with the Fairbank user settings, in
  // the Customers table's format. All users load at once
  // (e-order-placement/admin/users), so the search box and the branch region
  // filter work on the page. A row opens the right panel with the settings
  // as a form; Save sends only the changed properties to
  // e-order-placement/admin/user-update. Both flows refuse a session whose
  // login is not an admin.
  var ADMIN_USERS_API = N8N + "e-order-placement/admin/users";
  var ADMIN_USER_UPDATE_API = N8N + "e-order-placement/admin/user-update";
  var US_COLUMNS = [
    { key: "name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "e_user_id", label: "Eclipse ID" },
    { key: "e_user_default_sales_source_id", label: "Default sales source ID" },
    { key: "e_user_default_territory", label: "Default territory" },
    { key: "e_user_all_territories", label: "All territories" },
    { key: "e_user_default_branch", label: "Default branch" },
    { key: "maximum_price_decrease", label: "Maximum price decrease" },
    { key: "hs_owner_id", label: "HS owner ID" },
    { key: "outlook_sync", label: "Outlook sync" },
    // Last login (2026-12-01, on request): the user's newest session renewal,
    // from the fairbank_sales_logins table (admin users flow).
    { key: "last_login", label: "Last login" },
  ];
  // Outlook sync (2026-11-27, on request): whether the user is in the Outlook
  // integration's users_to_sync list. That list is ours, not HubSpot's: the
  // users_to_sync row of the fairbank_sales_settings Postgres table, read and
  // saved by the Outlook Sync page through this webhook (admins only, JWT;
  // was the public outlook-dash until 2026-12-07).
  // A user is in it when their email (or Eclipse ID) is on the list.
  var OUTLOOK_SETTINGS_API = "https://n8n.fairbankequipment.com/webhook/e-order-placement/outlook?request=settings";
  // The settings the panel can change, in form order. multi: a list
  // (HubSpot keeps it semicolon-separated). The Eclipse ID is read-only
  // (2026-11-26, on request: "the eclipse id should not be modifiable"); the
  // update flow refuses it too.
  var US_FIELDS = [
    { key: "branch_region", label: "Branch region" },
    { key: "e_user_default_sales_source_id", label: "Default sales source ID" },
    { key: "e_user_default_territory", label: "Default territory" },
    { key: "e_user_all_territories", label: "All territories", multi: true },
    { key: "e_user_default_branch", label: "Default branch" },
    { key: "maximum_price_decrease", label: "Maximum price decrease" },
    // Mobile phone and email signature (2026-12-02, on request): HubSpot
    // user properties mobile_phone (send-quote puts it on the quote email
    // as "M:") and email_signature_html (HTML, so the panel shows a
    // preview under the box). type: a text box kind.
    { key: "mobile_phone", label: "Mobile phone", type: "tel" },
    { key: "email_signature_html", label: "Email signature (HTML)", textarea: true },
  ];
  // The user's page in HubSpot's Users & Teams settings, by the user's
  // internal user id (hs_internal_user_id), opened from the panel's foot on
  // the Preferences tab's custom user properties (2026-12-02, URL from the
  // user: .../users/user/105248741?tab=preferencesTab&subtab=customUserProperties).
  var HS_USER_SETTINGS = "https://app.hubspot.com/settings/43793456/users/user/";
  var HS_USER_TAB = "?tab=preferencesTab&subtab=customUserProperties";
  // Used only when HubSpot's definition of maximum_price_decrease could not
  // be read: the values order placement knows (MARKUP_FLOORS).
  var US_PRICE_FALLBACK = [
    { value: "15pct_over_cost", label: "15% over cost" },
    { value: "12pct_over_cost", label: "12% over cost" },
    { value: "1cent_over_cost", label: "1 cent over cost" },
  ];
  var US_NO_REGION = "__none__";

  function initUsers(root, user) {
    initHeader(root, user, "users");
    if (!isAdmin(user)) {
      root.innerHTML = '<div class="fcu"><div class="fcu-empty-state"><strong>Only admins can open this page.</strong>' +
        '<a class="fop-btn fop-btn--ghost fop-btn--sm" href="../">Back to order placement</a></div></div>';
      return;
    }
    var params = readParams();
    var st = {
      q: params.get("q") || "",
      region: params.get("region") || "",
      // "Eclipse ID" quick filter (2026-11-26, on request): only users who
      // have an Eclipse ID (?eclipse=1), i.e. those who can sign in here.
      eclipse: params.get("eclipse") === "1",
      sort: "name", dir: "asc",
      users: [], props: {}, warnings: [],
      loading: true, error: "",
      selected: null, draft: null, saving: false, saveError: "", saved: false,
    };

    root.innerHTML =
      '<div class="fcu">' +
      '<header class="fcu-head">' +
      '<div class="fcu-title">' + lucideIcon("userCog") + '<h1>Users</h1><span class="fcu-count" data-cell="count"></span></div>' +
      "</header>" +
      '<div class="fcu-toolbar">' +
      '<label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="fus-q" placeholder="Search users" aria-label="Search users" autocomplete="off"' +
      ' title="Searches name, email, Eclipse ID, territories, branch and owner id">' +
      '<button type="button" class="fcu-clear" data-action="clear" aria-label="Clear search" hidden>' + lucideIcon("x") + "</button></label>" +
      cuSortBtnHtml() +
      '<div class="fcu-toggle fus-regions" role="group" aria-label="Branch region" data-cell="regions"></div>' +
      '<div class="fcu-toggle" role="group" aria-label="Eclipse ID">' +
      '<button type="button" data-eclipse="0">All users</button>' +
      '<button type="button" data-eclipse="1">Has Eclipse ID</button></div>' +
      "</div>" +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div class="fcu-frame" data-cell="frame"></div>' +
      "</div>" +
      '<aside class="fcu-panel fus-panel" data-cell="panel" hidden aria-label="User"></aside>';

    var qBox = root.querySelector("#fus-q");
    var clearBtn = root.querySelector('[data-action="clear"]');
    var frame = root.querySelector('[data-cell="frame"]');
    var panel = root.querySelector('[data-cell="panel"]');
    qBox.value = st.q;
    clearBtn.hidden = !st.q;

    // HubSpot's option list for a property ([] when it has none or its
    // definition could not be read).
    function optionsFor(key) {
      var d = st.props[key];
      var opts = d && d.options && d.options.length ? d.options : [];
      if (!opts.length && key === "maximum_price_decrease") opts = US_PRICE_FALLBACK;
      return opts;
    }
    function optLabel(key, value) {
      if (value === "" || value == null) return "";
      var o = optionsFor(key).filter(function (x) { return x.value === value; })[0];
      return o ? o.label : value;
    }
    function display(r, key) {
      var v = r[key];
      if (key === "last_login") return cuDate(v, true);
      if (Array.isArray(v)) return v.map(function (x) { return optLabel(key, x); }).join(", ");
      return optLabel(key, v);
    }

    // Branch regions: HubSpot's options, plus any value a user has that is
    // not among them, plus "Not set" when someone has none.
    function regionList() {
      var seen = {}, out = [];
      optionsFor("branch_region").forEach(function (o) { seen[o.value] = 1; out.push(o); });
      st.users.forEach(function (u) {
        if (u.branch_region && !seen[u.branch_region]) { seen[u.branch_region] = 1; out.push({ value: u.branch_region, label: u.branch_region }); }
      });
      if (st.users.some(function (u) { return !u.branch_region; })) out.push({ value: US_NO_REGION, label: "Not set" });
      return out;
    }

    function visibleRows() {
      var words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
      var rows = st.users.filter(function (u) {
        if (st.region === US_NO_REGION ? u.branch_region : st.region && u.branch_region !== st.region) return false;
        if (st.eclipse && !u.e_user_id) return false;
        if (!words.length) return true;
        var hay = [u.name, u.email, u.e_user_id, u.e_user_default_sales_source_id, u.e_user_default_territory,
          u.e_user_all_territories.join(" "), u.e_user_default_branch, display(u, "maximum_price_decrease"),
          u.branch_region, u.hs_owner_id, u.outlook_sync ? "outlook" : ""].join(" ").toLowerCase();
        return words.every(function (w) { return hay.indexOf(w) !== -1; });
      });
      var k = st.sort, sign = st.dir === "asc" ? 1 : -1;
      rows.sort(function (a, b) {
        // Last login sorts on the ISO time, not the formatted text.
        var x = k === "last_login" ? a.last_login || "" : display(a, k), y = k === "last_login" ? b.last_login || "" : display(b, k);
        // Blanks last either way.
        if (!x !== !y) return x ? -1 : 1;
        return sign * String(x).localeCompare(String(y), "en", { numeric: true, sensitivity: "base" });
      });
      return rows;
    }

    function paintRegions() {
      var box = root.querySelector('[data-cell="regions"]');
      var list = regionList();
      box.hidden = !list.length;
      box.innerHTML = '<button type="button" data-region="">All</button>' + list.map(function (o) {
        return '<button type="button" data-region="' + esc(o.value) + '">' + esc(o.label) + "</button>";
      }).join("");
      box.querySelectorAll("[data-region]").forEach(function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-region") === st.region ? "true" : "false");
      });
      root.querySelectorAll("[data-eclipse]").forEach(function (b) {
        b.setAttribute("aria-pressed", (b.getAttribute("data-eclipse") === "1") === st.eclipse ? "true" : "false");
      });
    }

    function cell(v) { return v === "" || v == null ? '<span class="fcu-empty">--</span>' : esc(v); }

    function headHtml() {
      return "<tr>" + US_COLUMNS.map(function (c) {
        var on = st.sort === c.key;
        var icon = on ? lucideIcon(st.dir === "asc" ? "arrowUp" : "arrowDown") : lucideIcon("arrowUpDown").replace('class="fop-rail__icon"', 'class="fop-rail__icon fcu-sort-idle"');
        return '<th class="' + (c.key === "name" ? "fcu-lead" : "") + (on ? " fcu-sorted" : "") + '" aria-sort="' + (on ? (st.dir === "asc" ? "ascending" : "descending") : "none") + '">' +
          '<button type="button" class="fcu-sort" data-sort="' + c.key + '">' + esc(c.label) + icon + "</button></th>";
      }).join("") + '<th class="fcu-fill" aria-hidden="true"></th></tr>';
    }

    function rowHtml(r) {
      var sel = st.selected && st.selected.hs_user_id === r.hs_user_id;
      return '<tr data-user="' + esc(r.hs_user_id) + '"' + (sel ? ' class="fcu-picked"' : "") + ">" +
        '<td class="fcu-lead fus-lead"><button type="button" class="fcu-name" data-open="' + esc(r.hs_user_id) + '">' +
        '<span class="fcu-name__t">' + cell(r.name || r.email) + "</span></button></td>" +
        "<td>" + cell(r.email) + "</td>" +
        '<td class="fus-mono">' + cell(r.e_user_id) + "</td>" +
        '<td class="fus-mono">' + cell(display(r, "e_user_default_sales_source_id")) + "</td>" +
        "<td>" + cell(display(r, "e_user_default_territory")) + "</td>" +
        '<td title="' + esc(display(r, "e_user_all_territories")) + '">' + cell(display(r, "e_user_all_territories")) + "</td>" +
        "<td>" + cell(display(r, "e_user_default_branch")) + "</td>" +
        "<td>" + cell(display(r, "maximum_price_decrease")) + "</td>" +
        '<td class="fus-mono">' + cell(r.hs_owner_id) + "</td>" +
        "<td>" + cell(r.outlook_sync) + "</td>" +
        '<td title="' + esc(r.logins_30d ? r.logins_30d + " in the last 30 days" : "") + '">' + cell(display(r, "last_login")) + "</td>" +
        '<td class="fcu-fill" aria-hidden="true"></td></tr>';
    }

    // Phones: the row as a card, the name as its title and the first five
    // of the table's other columns (blanks left out), as in the CRM.
    function cardItem(r) {
      var id = esc(r.hs_user_id);
      return {
        attrs: 'data-user="' + id + '" data-open="' + id + '"',
        picked: st.selected && st.selected.hs_user_id === r.hs_user_id,
        title: r.name || r.email,
        pills: "",
        fields: US_COLUMNS.slice(1).map(function (c) {
          // "Default sales source ID" is cut off at phone width.
          return { label: c.key === "e_user_default_sales_source_id" ? "Sales source ID" : c.label, text: c.key === "email" || c.key === "e_user_id" || c.key === "hs_owner_id" ? r[c.key] : display(r, c.key) };
        }),
      };
    }

    function render() {
      cuPaintSortMenu(root, US_COLUMNS.map(function (c) { return { sort: c.key, label: c.label, kind: c.key === "last_login" ? "date" : "text" }; }), st.sort, st.dir);
      var rows = visibleRows();
      var count = root.querySelector('[data-cell="count"]');
      count.textContent = st.loading || st.error ? "" :
        (rows.length === st.users.length ? "" : rows.length.toLocaleString("en-US") + " of ") +
        st.users.length.toLocaleString("en-US") + (st.users.length === 1 ? " user" : " users");
      var warn = root.querySelector('[data-cell="warn"]');
      warn.hidden = !st.warnings.length;
      warn.textContent = st.warnings.join(" ");
      paintRegions();
      var html;
      if (st.error) {
        html = '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Retry</button></div>';
      } else if (st.loading) {
        html = '<div class="fop-center fop-center--sm"><div class="fop-spinner"></div><div>Loading users…</div></div>';
      } else if (!rows.length) {
        html = '<div class="fcu-empty-state"><strong>' + (st.q ? "No users match “" + esc(st.q) + "”" : "No users") + "</strong>" +
          (st.q || st.region || st.eclipse ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="reset">Show all users</button>' : "") + "</div>";
      } else {
        html = cuIsPhone() ? cuCardsHtml(rows.map(cardItem))
          : '<table class="fcu-grid fus-grid"><thead>' + headHtml() + "</thead><tbody>" + rows.map(rowHtml).join("") + "</tbody></table>";
      }
      frame.innerHTML = html;
    }

    function load() {
      st.loading = true;
      st.error = "";
      render();
      // The Outlook list is read alongside; if it fails the users still load,
      // with a warning and blank Outlook cells.
      var outlook = fetch(OUTLOOK_SETTINGS_API).then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (d) {
        var row = (d && d.results || []).filter(function (r) { return r.setting_id === "users_to_sync"; })[0];
        if (!row) throw new Error("no users_to_sync row");
        return (row.data && row.data.users) || [];
      }).catch(function () { return null; });
      Promise.all([getJson(ADMIN_USERS_API, {}, LOAD_TIMEOUT_MS), outlook]).then(function (both) {
        var d = both[0], synced = both[1];
        st.users = d.users || [];
        st.props = d.properties || {};
        st.warnings = (d.warnings || []).slice();
        if (synced) {
          var emails = {}, ids = {};
          synced.forEach(function (s) {
            if (s.email) emails[String(s.email).toLowerCase()] = 1;
            if (s.e_user_id) ids[String(s.e_user_id).toUpperCase()] = 1;
          });
          st.users.forEach(function (u) {
            var on = (u.email && emails[String(u.email).toLowerCase()]) || (u.e_user_id && ids[String(u.e_user_id).toUpperCase()]);
            u.outlook_sync = on ? "Yes" : "";
          });
        } else {
          st.warnings.push("Could not read the Outlook sync list, so the Outlook sync column is blank.");
        }
        // A region in the URL that no longer exists shows everyone.
        if (st.region && !regionList().some(function (o) { return o.value === st.region; })) { st.region = ""; setUrlParam("region", null); }
      }).catch(function (err) {
        st.error = (err && err.message) || "Could not load users.";
      }).then(function () {
        st.loading = false;
        render();
        // ?hs_user_id= (2026-11-26, on request: a refresh keeps the open
        // user): reopen that user's panel once the list is in.
        var keep = readParams().get("hs_user_id");
        if (keep && panel.hidden) {
          var ku = st.users.filter(function (x) { return String(x.hs_user_id) === keep; })[0];
          if (ku) openPanel(ku); else setUrlParam("hs_user_id", null);
        }
      });
    }

    var searchSoon = debounce(function () {
      var q = qBox.value.trim();
      if (q === st.q) return;
      st.q = q;
      setUrlParam("q", q || null);
      render();
    }, 150);
    qBox.addEventListener("input", function () { clearBtn.hidden = !qBox.value; searchSoon(); });
    qBox.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && qBox.value) { e.stopPropagation(); clearSearch(); }
    });
    function clearSearch() {
      qBox.value = "";
      clearBtn.hidden = true;
      if (st.q) { st.q = ""; setUrlParam("q", null); render(); }
      qBox.focus();
    }

    root.addEventListener("click", function (e) {
      var t = e.target;
      var b;
      if ((b = t.closest("[data-region]"))) {
        st.region = b.getAttribute("data-region");
        setUrlParam("region", st.region || null);
        render();
      } else if ((b = t.closest("[data-eclipse]"))) {
        st.eclipse = b.getAttribute("data-eclipse") === "1";
        setUrlParam("eclipse", st.eclipse ? "1" : null);
        render();
      } else if ((b = t.closest("[data-sort]"))) {
        var s = b.getAttribute("data-sort");
        if (st.sort === s) st.dir = st.dir === "asc" ? "desc" : "asc";
        // Last login starts newest first.
        else { st.sort = s; st.dir = s === "last_login" ? "desc" : "asc"; }
        render();
      } else if (t.closest('[data-action="retry"]')) {
        load();
      } else if (t.closest('[data-action="clear"]')) {
        clearSearch();
      } else if (t.closest('[data-action="reset"]')) {
        st.region = "";
        st.eclipse = false;
        setUrlParam("region", null);
        setUrlParam("eclipse", null);
        clearSearch();
        render();
      } else if (t.closest('[data-action="close"]')) {
        if (leaveEdit()) closePanel();
      } else if (t.closest('[data-action="save"]')) {
        save();
      } else if (t.closest('[data-action="revert"]')) {
        st.draft = draftOf(st.selected);
        st.saveError = "";
        paintPanel();
      } else if ((b = t.closest("[data-user]"))) {
        var id = b.getAttribute("data-user");
        if (st.selected && st.selected.hs_user_id === id) return;
        if (!leaveEdit()) return;
        openPanel(st.users.filter(function (u) { return u.hs_user_id === id; })[0]);
      }
    });

    // ── Right panel: the user's settings as a form ──
    function draftOf(u) {
      var d = {};
      US_FIELDS.forEach(function (f) { d[f.key] = f.multi ? (u[f.key] || []).slice() : String(u[f.key] || ""); });
      return d;
    }
    function norm(f, v) {
      if (f.multi) return (v || []).map(function (x) { return String(x).trim(); }).filter(Boolean).join(";");
      return String(v || "").trim();
    }
    // { key: value } for every field that differs from what HubSpot has.
    function changes() {
      var out = {};
      if (!st.selected || !st.draft) return out;
      US_FIELDS.forEach(function (f) {
        var now = norm(f, st.draft[f.key]);
        if (now !== norm(f, st.selected[f.key])) out[f.key] = f.multi ? now.split(";").filter(Boolean) : now;
      });
      return out;
    }
    function dirty() { return Object.keys(changes()).length > 0; }
    function leaveEdit() {
      if (!dirty() || st.saving) return !st.saving;
      return window.confirm("Discard your changes to " + (st.selected.name || "this user") + "?");
    }

    function fieldHtml(f) {
      var id = "fus-f-" + f.key;
      var v = st.draft[f.key];
      var opts = optionsFor(f.key);
      var changed = norm(f, v) !== norm(f, st.selected[f.key]);
      var inner;
      if (f.multi && opts.length) {
        // A value the user has that HubSpot no longer lists stays visible.
        var all = opts.slice();
        v.forEach(function (x) {
          if (!all.some(function (o) { return o.value === x; })) all.push({ value: x, label: x + " (not in HubSpot's list)" });
        });
        inner = '<div class="fus-checks" role="group" aria-labelledby="' + id + '-l">' + all.map(function (o) {
          return '<label class="fus-check"><input type="checkbox" data-multi="' + f.key + '" value="' + esc(o.value) + '"' +
            (v.indexOf(o.value) !== -1 ? " checked" : "") + "><span>" + esc(o.label) + "</span></label>";
        }).join("") + "</div>";
      } else if (f.multi) {
        inner = '<input class="fop-input" id="' + id + '" data-field="' + f.key + '" value="' + esc(v.join("; ")) + '" placeholder="Separate with ;">';
      } else if (opts.length) {
        var known = !v || opts.some(function (o) { return o.value === v; });
        inner = '<select class="fop-input" id="' + id + '" data-field="' + f.key + '"><option value="">None</option>' +
          (known ? "" : '<option value="' + esc(v) + '" selected>' + esc(v) + " (not in HubSpot's list)</option>") +
          opts.map(function (o) {
            return '<option value="' + esc(o.value) + '"' + (o.value === v ? " selected" : "") + ">" + esc(o.label) + "</option>";
          }).join("") + "</select>";
      } else if (f.textarea) {
        inner = '<textarea class="fop-input fus-code" id="' + id + '" data-field="' + f.key + '" rows="6" spellcheck="false">' + esc(v) + "</textarea>" +
          '<div class="fus-preview"><div class="fus-preview__lbl">Preview</div>' +
          '<iframe class="fus-preview__frame" data-preview="' + f.key + '" sandbox="" title="' + esc(f.label) + ' preview" srcdoc="' + esc(previewDoc(v)) + '"></iframe></div>';
      } else {
        inner = '<input class="fop-input" id="' + id + '" data-field="' + f.key + '"' + (f.type ? ' type="' + f.type + '"' : "") + ' value="' + esc(v) + '">';
      }
      return '<div class="fus-field' + (changed ? " fus-field--changed" : "") + '">' +
        '<label class="fcu-prop__lbl" id="' + id + '-l" for="' + id + '">' + esc(f.label) +
        (changed ? '<span class="fus-dot" title="Changed, not saved"></span>' : "") + "</label>" + inner + "</div>";
    }
    // The signature preview: a sandboxed iframe (no scripts, no same
    // origin), so the HTML renders as an email would without touching the page.
    function previewDoc(html) {
      var body = String(html || "").trim() || '<span style="color:#8a94a6">No signature.</span>';
      return '<!doctype html><meta charset="utf-8"><body style="margin:8px;font:14px Arial,sans-serif;color:#222">' + body + "</body>";
    }

    function paintPanel() {
      var u = st.selected;
      if (!u) return;
      var n = Object.keys(changes()).length;
      panel.innerHTML =
        '<div class="fcu-panel__head"><div class="fcu-panel__titlewrap">' +
        (u.e_user_id ? '<div class="fcu-panel__pills"><span class="fcu-pill fcu-pill--id" title="Eclipse ID">' + esc(u.e_user_id) + "</span>" +
          (u.branch_region ? '<span class="fcu-pill fus-pill-region">' + esc(optLabel("branch_region", u.branch_region)) + "</span>" : "") + "</div>" : "") +
        '<h2 class="fcu-panel__title">' + esc(u.name || u.email || "User") + "</h2></div>" +
        '<button type="button" class="fcu-panel__x" data-action="close" aria-label="Close">' + lucideIcon("x") + "</button></div>" +
        '<div class="fcu-panel__body fus-ro">' +
        propRo("Eclipse ID", u.e_user_id) + propRo("Email", u.email) + // HS user ID is HubSpot's user id (hs_internal_user_id, the id in the
        // user's settings URL), not hs_user_id, the users-object record id the
        // update flow writes to (2026-12-02, on request: it showed the record id).
        propRo("HS owner ID", u.hs_owner_id) + propRo("HS user ID", u.hs_internal_user_id) +
        propRo("Outlook sync", u.outlook_sync == null ? "" : u.outlook_sync ? "Yes" : "No") +
        propRo("Last login", display(u, "last_login")) +
        propRo("Logins, last 30 days", u.last_login == null ? "" : String(u.logins_30d || 0)) +
        "</div>" +
        '<form class="fus-form" data-cell="form" novalidate>' + US_FIELDS.map(fieldHtml).join("") + "</form>" +
        // Link to the user in HubSpot (2026-12-02, on request), under the
        // form and above the sticky Save bar.
        (u.hs_internal_user_id && hsLinks()
          ? '<div class="fus-foot"><a class="fus-hs" href="' + HS_USER_SETTINGS + encodeURIComponent(u.hs_internal_user_id) + HS_USER_TAB +
            '" target="_blank" rel="noopener">Open user in HubSpot' + lucideIcon("externalLink") + "</a></div>"
          : "") +
        // Save, Undo and the renewal note show only while there are unsaved
        // changes, or while a save is running (2026-11-27, on request); the
        // bar itself hides when it has nothing to show.
        '<div class="fus-bar"' + (n || st.saving || st.saveError || st.saved ? "" : " hidden") + ">" +
        (st.saveError ? '<div class="fop-alert fop-alert--error">' + esc(st.saveError) + "</div>" : "") +
        (st.saved && !n ? '<div class="fus-saved">Saved to HubSpot.</div>' : "") +
        '<div class="fus-bar__btns"' + (n || st.saving ? "" : " hidden") + ">" +
        '<button type="button" class="fop-btn" data-action="save"' + (n && !st.saving ? "" : " disabled") + ">" +
        (st.saving ? "Saving…" : n ? "Save " + n + (n === 1 ? " change" : " changes") : "Save") + "</button>" +
        (n && !st.saving ? '<button type="button" class="fop-btn fop-btn--ghost" data-action="revert">Undo changes</button>' : "") +
        "</div>" +
        '<div class="fus-note"' + (n || st.saving ? "" : " hidden") + '>The rep gets new settings at their next session renewal (opening a page after 5 minutes).</div>' +
        "</div>";
    }
    function propRo(label, value) {
      return '<div class="fcu-prop"><div class="fcu-prop__lbl">' + esc(label) + '</div><div class="fcu-prop__val">' + cell(value) + "</div></div>";
    }

    // Typing updates the draft and repaints only the Save bar and the
    // changed markers, so focus and the caret stay put.
    function refreshMarks() {
      US_FIELDS.forEach(function (f) {
        var box = panel.querySelector('[data-field="' + f.key + '"], [data-multi="' + f.key + '"]');
        var wrap = box && box.closest(".fus-field");
        if (!wrap) return;
        var changed = norm(f, st.draft[f.key]) !== norm(f, st.selected[f.key]);
        wrap.classList.toggle("fus-field--changed", changed);
        var lbl = wrap.querySelector(".fcu-prop__lbl");
        var dot = lbl.querySelector(".fus-dot");
        if (changed && !dot) lbl.insertAdjacentHTML("beforeend", '<span class="fus-dot" title="Changed, not saved"></span>');
        if (!changed && dot) dot.remove();
      });
      var n = Object.keys(changes()).length;
      var save = panel.querySelector('[data-action="save"]');
      save.disabled = !n || st.saving;
      save.textContent = st.saving ? "Saving…" : n ? "Save " + n + (n === 1 ? " change" : " changes") : "Save";
      var btns = panel.querySelector(".fus-bar__btns");
      btns.hidden = !n && !st.saving;
      panel.querySelector(".fus-note").hidden = btns.hidden;
      var rev = btns.querySelector('[data-action="revert"]');
      if (n && !rev) btns.insertAdjacentHTML("beforeend", '<button type="button" class="fop-btn fop-btn--ghost" data-action="revert">Undo changes</button>');
      if (!n && rev) rev.remove();
      var ok = panel.querySelector(".fus-saved");
      if (ok && n) ok.remove();
      panel.querySelector(".fus-bar").hidden = btns.hidden && !panel.querySelector(".fus-saved, .fus-bar .fop-alert");
    }
    panel.addEventListener("input", onEdit);
    panel.addEventListener("change", onEdit);
    function onEdit(e) {
      var t = e.target;
      if (!st.draft) return;
      var f;
      if (t.hasAttribute("data-field")) {
        f = US_FIELDS.filter(function (x) { return x.key === t.getAttribute("data-field"); })[0];
        st.draft[f.key] = f.multi ? t.value.split(";").map(function (x) { return x.trim(); }).filter(Boolean) : t.value;
        var pv = f.textarea && panel.querySelector('[data-preview="' + f.key + '"]');
        if (pv) pv.srcdoc = previewDoc(t.value);
      } else if (t.hasAttribute("data-multi")) {
        var key = t.getAttribute("data-multi");
        st.draft[key] = Array.prototype.map.call(panel.querySelectorAll('[data-multi="' + key + '"]:checked'), function (c) { return c.value; });
      } else return;
      st.saved = false;
      refreshMarks();
    }
    panel.addEventListener("submit", function (e) { e.preventDefault(); save(); });

    function save() {
      var ch = changes();
      if (!Object.keys(ch).length || st.saving) return;
      var u = st.selected;
      st.saving = true;
      st.saveError = "";
      paintPanel();
      // hs_internal_user_id is what the update matches on (HubSpot userId);
      // the record id alone got "could not be found" (2026-12-02).
      postJson(ADMIN_USER_UPDATE_API, { hs_user_id: u.hs_user_id, hs_internal_user_id: u.hs_internal_user_id, properties: ch }).then(function (d) {
        var back = (d && d.user) || {};
        Object.keys(ch).forEach(function (k) {
          var v = back[k] !== undefined ? back[k] : ch[k];
          u[k] = Array.isArray(v) ? v : String(v == null ? "" : v);
        });
        st.saved = true;
      }).catch(function (err) {
        st.saveError = (err && err.message) || "Could not save. Nothing was changed.";
      }).then(function () {
        st.saving = false;
        if (st.selected === u) {
          if (st.saved) st.draft = draftOf(u);
          paintPanel();
        }
        render();
      });
    }

    function openPanel(u) {
      if (!u) return;
      st.selected = u;
      setUrlParam("hs_user_id", u.hs_user_id);
      st.draft = draftOf(u);
      st.saveError = "";
      st.saved = false;
      paintPanel();
      panel.hidden = false;
      document.body.classList.add("fcu-panel-open");
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var tr = root.querySelector('[data-user="' + cssEsc(u.hs_user_id) + '"]');
      if (tr) tr.classList.add("fcu-picked");
      // No field is focused on open (2026-11-26, on request: "don't
      // automatically highlight a box"). The panel itself takes focus
      // (tabindex -1, no ring) so Tab goes straight into it.
      panel.setAttribute("tabindex", "-1");
      panel.focus({ preventScroll: true });
    }
    function cssEsc(s) { return String(s).replace(/["\\]/g, "\\$&"); }

    function closePanel() {
      if (panel.hidden) return;
      var id = st.selected && st.selected.hs_user_id;
      st.selected = null;
      setUrlParam("hs_user_id", null);
      st.draft = null;
      panel.hidden = true;
      panel.innerHTML = "";
      document.body.classList.remove("fcu-panel-open");
      root.querySelectorAll(".fcu-picked").forEach(function (el) { el.classList.remove("fcu-picked"); });
      var btn = id && root.querySelector('[data-open="' + cssEsc(id) + '"]');
      if (btn) btn.focus({ preventScroll: true });
    }

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !panel.hidden && !e.defaultPrevented && leaveEdit()) closePanel();
    });
    window.addEventListener("beforeunload", function (e) {
      if (dirty()) { e.preventDefault(); e.returnValue = ""; }
    });

    cuBindPhone(root, render);
    load();
  }

  // True when this page is framed inside the Customers page's orders panel
  // (2026-11-26): the parent is the same site and is customers/. Checked on
  // every load, so it holds as the frame moves between order placement
  // pages; a cross-site parent throws and counts as not embedded.
  function fopEmbedded() {
    try {
      if (window.parent === window) return false;
      // The orders panel's own frame (data-cell="orders-frame", the customer
      // panel kit's and the Orders drawer's), on whatever page hosts it
      // (2026-12-07): the Outlook Sync and Contacts pages' contact sidebar
      // "N orders" link opened a whole Customers page (rail and all) inside
      // the panel, because neither page was in the list below.
      var fe = window.frameElement;
      if (fe && fe.getAttribute("data-cell") === "orders-frame") return true;
      // blitz: Sales Blitz opens the same customer panel (2026-12-03);
      // without it the frame redirected to a whole Customers page.
      return !!window.parent.document.querySelector('main[data-page="customers"], main[data-page="deals"], main[data-page="reports"], main[data-page="blitz"]');
    } catch (e) { return false; }
  }

  // ── Executive Dash (2026-11-26) ─────────────────────────────────────────
  // HubSpot dashboard 21234379 "Executive Dash" rebuilt on exec_deals in the
  // fairbank warehouse, through e-order-placement/executive (see HANDOFF
  // "Executive Dash"). One generation = one HubSpot deal. Windows are the
  // HubSpot reports': the last 365 days (US/Eastern) by order date, billed
  // by ship date. Charts are plain SVG drawn here (no chart library).
  var EXECUTIVE_API = N8N + "e-order-placement/executive";
  var EX_GLS = [
    { key: "ALL", label: "All" }, { key: "FTHE", label: "FTHE" }, { key: "FTPT", label: "FTPT" },
    { key: "LPHE", label: "LPHE" }, { key: "LPPT", label: "LPPT" }, { key: "TRLR", label: "TRLR" },
  ];
  // Bid Yield Rate owner lists, copied from the four HubSpot reports
  // ("Owners are based on a list from Darrin"). "All" is everyone except
  // the listed owners.
  var EX_YIELD_GROUPS = [
    { key: "all", label: "All", not: ["574788460", "79027028", "92225903", "62490421", "90056618", "61506501", "574803857"] },
    { key: "plains", label: "AG Plains", ids: ["659399692", "88554644", "659390341", "92166176", "659399691", "91550170", "659390334", "574803858", "213147942", "665415024", "97779785"] },
    { key: "west", label: "AG West", ids: ["1050338705", "76385511", "485740941", "95565794", "659399702", "1934926046", "145992500", "78074005", "2084205625", "1343118045"] },
    { key: "lp", label: "LP", ids: ["659399690", "659587497", "75834157", "87802389", "602086198", "91217120"] },
  ];
  var EX_REGIONS = [{ key: "all", label: "All regions" }, { key: "plains", label: "Plains" }, { key: "west", label: "West" }];
  var EX_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function exNum(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function exMonthKey(v) { return String(v || "").slice(0, 7); }
  function exMonthLabel(key, withYear) {
    var y = key.slice(0, 4), m = Number(key.slice(5, 7)) - 1;
    return EX_MON[m] + (withYear ? " " + y : " '" + y.slice(2));
  }
  // The 13 calendar months the last-365-days window touches, oldest first.
  function exMonths(today) {
    var t = String(today || new Date().toISOString()).slice(0, 10);
    var y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7)) - 1;
    var out = [];
    for (var i = 12; i >= 0; i--) {
      var d = new Date(Date.UTC(y, m - i, 1));
      out.push(d.toISOString().slice(0, 7));
    }
    return out;
  }
  function exMoney(v) {
    var n = exNum(v);
    return "$" + Math.round(n).toLocaleString("en-US");
  }
  function exShortMoney(v) {
    var n = exNum(v), a = Math.abs(n);
    if (a >= 1e6) return "$" + (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + "M";
    if (a >= 1e3) return "$" + Math.round(n / 1e3) + "K";
    return "$" + Math.round(n);
  }
  function exShortNum(v) {
    var n = exNum(v);
    return Math.abs(n) >= 1000 ? (n / 1000).toFixed(Math.abs(n) >= 10000 ? 0 : 1) + "K" : String(Math.round(n));
  }
  function exPct(v) { return v == null ? "--" : (v * 100).toFixed(1) + "%"; }
  // A rounded-up axis maximum and 4 steps.
  function exNiceMax(v) {
    if (!(v > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= v) return steps[i] * p;
    return 10 * p;
  }

  // Combination chart like HubSpot's: stacked count bars (left axis) and
  // an amount line (right axis). opts: { months, stacks: [{ label, cls,
  // values: {month: n} }], line: { label, values: {month: $} } | null,
  // money: true when the bars are dollars (no line), grouped: true to put
  // the series side by side instead of stacked, width: viewBox width (a
  // full-width card passes a wider one so it isn't drawn too tall) }.
  function exChartSvg(opts) {
    var W = opts.width || 640, H = 240, L = 44, R = opts.line ? 52 : 12, T = 12, B = 28;
    var pw = W - L - R, ph = H - T - B;
    var k = opts.stacks.length;
    var months = opts.months, n = months.length, slot = pw / n;
    // Grouped: each series gets its own bar, with a 2px gap between them.
    var bw = opts.grouped ? Math.min(30, (slot * 0.7 - 2 * (k - 1)) / k) : Math.min(30, slot * 0.62);
    var gw = opts.grouped ? bw * k + 2 * (k - 1) : bw;
    var tot = months.map(function (m) {
      return opts.grouped ? Math.max.apply(null, opts.stacks.map(function (st) { return exNum(st.values[m]); }))
        : opts.stacks.reduce(function (s, st) { return s + exNum(st.values[m]); }, 0);
    });
    var yMax = exNiceMax(Math.max.apply(null, tot.concat([0])));
    var lineVals = opts.line ? months.map(function (m) { return exNum(opts.line.values[m]); }) : [];
    var lMax = opts.line ? exNiceMax(Math.max.apply(null, lineVals.concat([0]))) : 1;
    var fmtL = opts.money ? exShortMoney : exShortNum;
    var s = '<svg class="fex-svg" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(opts.title || "") + '">';
    for (var g = 0; g <= 4; g++) {
      var gy = T + ph - (ph * g) / 4;
      s += '<line class="fex-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + gy + '" y2="' + gy + '"/>' +
        '<text class="fex-axis" x="' + (L - 6) + '" y="' + (gy + 4) + '" text-anchor="end">' + esc(fmtL((yMax * g) / 4)) + "</text>";
      if (opts.line) s += '<text class="fex-axis" x="' + (W - R + 6) + '" y="' + (gy + 4) + '">' + esc(exShortMoney((lMax * g) / 4)) + "</text>";
    }
    months.forEach(function (m, i) {
      var x = L + slot * i + (slot - gw) / 2, y = T + ph;
      opts.stacks.forEach(function (st, j) {
        var v = exNum(st.values[m]);
        var h = (v / yMax) * ph;
        var bx = opts.grouped ? x + j * (bw + 2) : x;
        if (h > 0) s += '<rect class="' + st.cls + '" x="' + bx.toFixed(1) + '" y="' + (y - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>';
        if (!opts.grouped) y -= h;
      });
      // Every month's label when there's room, else every other one.
      if (slot >= 60 || i % 2 === 0 || i === n - 1) {
        s += '<text class="fex-axis" x="' + (L + slot * i + slot / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(exMonthLabel(m)) + "</text>";
      }
    });
    if (opts.line) {
      var pts = lineVals.map(function (v, i) { return [L + slot * i + slot / 2, T + ph - (v / lMax) * ph]; });
      s += '<polyline class="fex-line" points="' + pts.map(function (p) { return p[0].toFixed(1) + "," + p[1].toFixed(1); }).join(" ") + '"/>';
      pts.forEach(function (p) {
        s += '<circle class="fex-dot" cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3"/>';
      });
    }
    // One invisible full-height column per month, on top, that opens the
    // hover popup (2026-11-26, on request: "when i hover over a column i
    // want the actual numbers in a popup", like HubSpot's).
    months.forEach(function (m, i) {
      s += '<rect class="fex-hit" data-i="' + i + '" x="' + (L + slot * i).toFixed(1) + '" y="' + T + '" width="' + slot.toFixed(1) + '" height="' + ph + '"/>';
    });
    var id = "c" + (++exChartSeq);
    EX_CHARTS[id] = opts;
    return '<div class="fex-chart" data-chart="' + id + '">' + s + '</svg><div class="fex-tip" hidden></div></div>';
  }

  // Charts drawn on the current render, by id, for the hover popup.
  var EX_CHARTS = {}, exChartSeq = 0;

  // Popup for one month of a chart: each bar series with its share of
  // the total, the total, then the line's amount.
  function exTipHtml(opts, i) {
    var m = opts.months[i];
    var fmt = function (v) { return opts.money ? exMoney(v) : exNum(v).toLocaleString("en-US"); };
    var vals = opts.stacks.map(function (st) { return exNum(st.values[m]); });
    var total = vals.reduce(function (a, b) { return a + b; }, 0);
    // Side-by-side series aren't parts of a whole: no share or total.
    var many = opts.stacks.length > 1 && !opts.grouped;
    var h = '<div class="fex-tip__head">' + esc(exMonthLabel(m, true)) + "</div><div class=\"fex-tip__body\">" +
      (opts.seriesTitle ? '<div class="fex-tip__sub">' + esc(opts.seriesTitle) + "</div>" : "");
    opts.stacks.forEach(function (st, k) {
      h += '<div class="fex-tip__row"><i class="fex-key ' + st.cls + '"></i><span>' + esc(st.label) + "</span><b>" + esc(fmt(vals[k])) + "</b>" +
        (many ? '<em>' + esc(total ? "(" + ((vals[k] / total) * 100).toFixed(2) + "%)" : "") + "</em>" : "") + "</div>";
    });
    if (many) h += '<div class="fex-tip__row fex-tip__total"><i></i><span>Total</span><b>' + esc(fmt(total)) + "</b><em></em></div>";
    if (opts.line) h += '<div class="fex-tip__row fex-tip__line"><i class="fex-key fex-l"></i><span>' + esc(opts.line.label) + "</span><b>" +
      esc(exMoney(opts.line.values[m])) + "</b>" + (many ? "<em></em>" : "") + "</div>";
    // Frozen month (2026-12-01, on request): when its numbers were frozen,
    // to the hour ("Frozen Dec 1, 2026, 4 PM"; no minutes, on request).
    var fz = opts.frozen && opts.frozen[m] ? new Date(opts.frozen[m]) : null;
    if (fz && !isNaN(fz.getTime())) h += '<div class="fex-tip__note">Frozen ' +
      esc(fz.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric" })) + "</div>";
    return h + "</div>";
  }

  // Hover (or tap) a month column: highlight it and show its popup beside
  // it, flipped to the left near the right edge. One set of listeners on
  // the page root covers every chart.
  function exBindTips(root) {
    function hide(chart) {
      var tip = chart.querySelector(".fex-tip");
      tip.hidden = true;
      chart.querySelectorAll(".fex-hit--on").forEach(function (r) { r.classList.remove("fex-hit--on"); });
    }
    function show(hit) {
      var chart = hit.closest(".fex-chart");
      var opts = chart && EX_CHARTS[chart.getAttribute("data-chart")];
      if (!opts) return;
      var i = Number(hit.getAttribute("data-i"));
      var tip = chart.querySelector(".fex-tip");
      if (!tip.hidden && tip.getAttribute("data-i") === String(i)) return;
      hide(chart);
      hit.classList.add("fex-hit--on");
      tip.innerHTML = exTipHtml(opts, i);
      tip.setAttribute("data-i", String(i));
      tip.hidden = false;
      var box = chart.getBoundingClientRect(), col = hit.getBoundingClientRect();
      var left = col.right - box.left + 6;
      if (left + tip.offsetWidth > box.width) left = col.left - box.left - tip.offsetWidth - 6;
      tip.style.left = Math.max(0, left) + "px";
      tip.style.top = "4px";
    }
    root.addEventListener("mouseover", function (e) {
      var hit = e.target.closest && e.target.closest(".fex-hit");
      if (hit) show(hit);
    });
    root.addEventListener("mouseout", function (e) {
      var chart = e.target.closest && e.target.closest(".fex-chart");
      if (chart && !(e.relatedTarget && chart.contains(e.relatedTarget) && e.relatedTarget.closest(".fex-hit"))) hide(chart);
    });
    root.addEventListener("click", function (e) {
      var hit = e.target.closest && e.target.closest(".fex-hit");
      root.querySelectorAll(".fex-chart").forEach(function (c) { if (!hit || !c.contains(hit)) hide(c); });
      if (hit) show(hit);
    });
  }
  function exLegendHtml(items) {
    return '<div class="fex-legend">' + items.map(function (it) {
      return '<span><i class="fex-key ' + it.cls + '"></i>' + esc(it.label) + "</span>";
    }).join("") + "</div>";
  }
  function exCardHtml(title, desc, body) {
    return '<section class="fex-card"><h2>' + esc(title) + "</h2>" + (desc ? '<p class="fex-desc">' + esc(desc) + "</p>" : "") + body + "</section>";
  }

  function initExecutive(root, user) {
    initHeader(root, user, "executive");
    // Only FbRail.EXEC_EMAILS (2026-11-27, on request); the webhook checks
    // the same list on the session token and answers 403 to anyone else.
    if (!window.FbRail.isExec(user)) {
      root.innerHTML = '<div class="fcu"><div class="fcu-empty-state"><strong>The Executive Dash is not available to you.</strong>' +
        '<a class="fop-btn fop-btn--ghost fop-btn--sm" href="' + esc(opBase()) + '">Back to order placement</a></div></div>';
      return;
    }
    var params = readParams();
    var st = {
      ownerId: params.get("owner_id") || "",
      region: EX_REGIONS.some(function (r) { return r.key === params.get("region"); }) ? params.get("region") : "all",
      gl: EX_GLS.some(function (g) { return g.key === params.get("gl"); }) ? params.get("gl") : "ALL",
      group: EX_YIELD_GROUPS.some(function (g) { return g.key === params.get("yield"); }) ? params.get("yield") : "all",
      // Frozen (default) or Current numbers for closed months (?view=current).
      view: params.get("view") === "current" ? "current" : "frozen",
      owners: [], data: null, loading: false, error: "", req: 0,
    };

    root.innerHTML =
      '<div class="fcu fcu--full fex">' +
      '<header class="fcu-head">' +
      '<div class="fcu-title">' + lucideIcon("trendingUp") + "<h1>Executive Dash</h1></div>" +
      '<span class="fcu-count" data-cell="fresh"></span>' +
      "</header>" +
      '<div class="fcu-toolbar">' +
      cuOwnerSelectHtml("All deals") +
      '<div class="fcu-toggle" role="group" aria-label="Branch region">' +
      EX_REGIONS.map(function (r) { return '<button type="button" data-region="' + r.key + '">' + esc(r.label) + "</button>"; }).join("") +
      "</div></div>" +
      '<p class="frp-desc">Each generation of an order counts as its own order. A "Booked" order is one that is at least in the process of shipping. Amounts exclude non-revenue GL types.</p>' +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      '<div data-cell="body"></div>' +
      "</div>";

    var body = root.querySelector('[data-cell="body"]');

    function paintToggles() {
      root.querySelectorAll("[data-region]").forEach(function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-region") === st.region ? "true" : "false");
      });
      cuPaintOwners(root, st.owners, st.ownerId, "All deals");
    }

    // Months whose Booked and Billed are frozen: { "2026-11": frozen_at }.
    // current: true (the ordered and billed chart's Current view) gives an
    // empty map, so its popups don't say "Frozen".
    function frozenMap(d, current) {
      var out = {};
      if (current) return out;
      ((d && d.frozen_months) || []).forEach(function (f) { if (f && f.month) out[exMonthKey(f.month)] = f.frozen_at; });
      return out;
    }

    // Frozen / Current toggle on the "$ ordered and billed by month" card
    // (2026-12-01, on request; moved there from the top toolbar): that chart's
    // Ordered and Billed and the Booked to bill tiles come from the frozen
    // numbers (d.booked, d.billed, d.b2b) or today's (d.booked_current,
    // d.billed_current, d.b2b_current). "Booked orders by month" stays frozen.
    // An older cached answer without the _current lists falls back to the frozen ones.
    function pick(d, k) {
      return st.view === "current" && d[k + "_current"] ? d[k + "_current"] : d[k] || [];
    }

    function byMonth(rows, gl, field) {
      var out = {};
      rows.forEach(function (r) { if (!gl || r.gl === gl) out[exMonthKey(r.month)] = exNum(r[field]); });
      return out;
    }

    function b2bHtml(d) {
      // Last month on the left, this month on the right (2026-12-07, on request).
      var list = [["last", "Last month"], ["this", "This month"]];
      return '<div class="fex-b2b">' + list.map(function (p) {
        // Follows the ordered and billed card's Frozen / Current toggle (2026-12-01, on request).
        var r = pick(d, "b2b").filter(function (x) { return x.period === p[0]; })[0] || {};
        var booked = exNum(r.booked), billed = exNum(r.billed);
        var ratio = billed ? booked / billed : null;
        return '<div class="fex-b2b__col"><h3>' + esc(p[1]) + (r.month ? ' <span class="fex-muted">' + esc(exMonthLabel(exMonthKey(r.month), true)) + "</span>" : "") + "</h3>" +
          '<div class="frp-totals">' +
          '<div class="frp-tile"><span class="frp-tile__l">Booked</span><span class="frp-tile__v">' + esc(exMoney(booked)) + "</span></div>" +
          '<div class="frp-tile"><span class="frp-tile__l">Billed</span><span class="frp-tile__v">' + esc(exMoney(billed)) + "</span></div>" +
          '<div class="frp-tile"><span class="frp-tile__l">Booked to bill</span><span class="frp-tile__v">' + esc(ratio == null ? "--" : ratio.toFixed(3)) + "</span></div>" +
          "</div></div>";
      }).join("") + "</div>";
    }

    function bidsBookedHtml(d, months) {
      var gl = st.gl;
      var label = gl === "ALL" ? "" : gl + " ";
      var bids = exChartSvg({
        title: label + "Bids by order month", seriesTitle: "# Bids", months: months,
        stacks: [
          { label: "Converted to an order", cls: "fex-navy", values: byMonth(d.bids || [], gl, "converted") },
          { label: "Never converted", cls: "fex-grey", values: byMonth(d.bids || [], gl, "never") },
        ],
        line: { label: "Amount", values: byMonth(d.bids || [], gl, "amount") },
      });
      var booked = exChartSvg({
        title: "Booked " + label + "orders by month", seriesTitle: "# Booked orders", months: months,
        stacks: [
          { label: "Converted from a bid", cls: "fex-navy", values: byMonth(d.booked || [], gl, "from_bid") },
          { label: "Was never a bid", cls: "fex-gold", values: byMonth(d.booked || [], gl, "never_bid") },
        ],
        line: { label: "Amount", values: byMonth(d.booked || [], gl, "amount") },
        frozen: frozenMap(d),
      });
      var glNote = gl === "ALL" ? "" : " Orders with at least one " + gl + " line; the amount is the whole order.";
      return '<div class="fcu-toolbar"><div class="fcu-toggle frp-reports" role="group" aria-label="GL type">' +
        EX_GLS.map(function (g) { return '<button type="button" data-gl="' + g.key + '" aria-pressed="' + (g.key === gl ? "true" : "false") + '">' + esc(g.label) + "</button>"; }).join("") +
        "</div></div>" +
        '<div class="fex-pair">' +
        exCardHtml((gl === "ALL" ? "All bids" : gl + " bids") + " by order month",
          "Bids (quotes) by order date: count of bids that converted to an order or never did, and their amount." + glNote,
          bids + exLegendHtml([{ cls: "fex-navy", label: "Converted to an order" }, { cls: "fex-grey", label: "Never converted" }, { cls: "fex-l", label: "Amount" }])) +
        exCardHtml("Booked " + (gl === "ALL" ? "" : gl + " ") + "orders by month",
          "Orders placed each month (anything past bid that isn't cancelled). \"Converted from a bid\" matches \"Converted to an order\" on the left." + glNote,
          booked + exLegendHtml([{ cls: "fex-navy", label: "Converted from a bid" }, { cls: "fex-gold", label: "Was never a bid" }, { cls: "fex-l", label: "Amount" }])) +
        "</div>";
    }

    function ownerName(id) {
      if (!id) return "No owner";
      var o = st.owners.filter(function (x) { return x.id === id; })[0];
      return o ? o.name : "Owner " + id;
    }
    function yieldHtml(d, months) {
      var grp = EX_YIELD_GROUPS.filter(function (g) { return g.key === st.group; })[0];
      var rows = (d.yield || []).filter(function (r) {
        var id = String(r.owner_id || "");
        // HubSpot's "is none of" leaves out deals with no owner too (checked
        // 2026-11-27: with them out, All's Ordered $ matches HubSpot's).
        if (!(grp.ids ? grp.ids.indexOf(id) !== -1 : !!id && grp.not.indexOf(id) === -1)) return false;
        // Deactivated owners (not in HubSpot's owner list) are left out of
        // the rows and the Total (2026-11-26, on request). Skipped when the
        // owner list could not be read, so the table never empties.
        return !st.owners.length || st.owners.some(function (o) { return o.id === id; });
      });
      var cols = months.slice().reverse();
      var owners = {};
      rows.forEach(function (r) {
        var o = owners[r.owner_id] || (owners[r.owner_id] = { id: r.owner_id, m: {}, quote: 0, ordered: 0, base: 0 });
        var k = exMonthKey(r.month);
        o.m[k] = { quote: exNum(r.quote), ordered: exNum(r.ordered), base: exNum(r.base) };
        o.quote += exNum(r.quote); o.ordered += exNum(r.ordered); o.base += exNum(r.base);
      });
      var list = Object.keys(owners).map(function (k) { return owners[k]; });
      list.sort(function (a, b) { return ownerName(a.id).localeCompare(ownerName(b.id)); });
      var tot = { m: {}, quote: 0, ordered: 0, base: 0 };
      list.forEach(function (o) {
        Object.keys(o.m).forEach(function (k) {
          var t = tot.m[k] || (tot.m[k] = { quote: 0, ordered: 0, base: 0 });
          t.quote += o.m[k].quote; t.ordered += o.m[k].ordered; t.base += o.m[k].base;
        });
        tot.quote += o.quote; tot.ordered += o.ordered; tot.base += o.base;
      });
      function cell(c) {
        if (!c) return '<td class="fop-num fex-muted">--</td>';
        var y = c.base ? c.ordered / c.base : null;
        return '<td class="fop-num" title="' + esc("Quote " + exMoney(c.quote) + " · Ordered " + exMoney(c.ordered)) + '">' + esc(exPct(y)) + "</td>";
      }
      function rowHtml(name, o, cls) {
        return "<tr" + (cls ? ' class="' + cls + '"' : "") + '><td class="fcu-lead">' + esc(name) + "</td>" +
          cols.map(function (m) { return cell(o.m[m]); }).join("") +
          '<td class="fop-num fex-r3">' + esc(exMoney(o.quote)) + '</td><td class="fop-num fex-r2">' + esc(exMoney(o.ordered)) + '</td><td class="fop-num fex-strong fex-r1">' + esc(exPct(o.base ? o.ordered / o.base : null)) + "</td></tr>";
      }
      // One owner picked for the dash: the frame fits its few rows instead
      // of the fixed group-switch height (2026-11-27, on request).
      // Header tooltips (2026-11-27, on request: "exec dash should also have
      // the tooltips"), worded from the card's description.
      function th(cls, label, tip) { return '<th class="' + cls + '" data-tip="' + esc(tip) + '">' + esc(label) + "</th>"; }
      var table = '<div class="fcu-frame fex-scroll' + (st.ownerId ? " fex-fit" : "") + '"><table class="fcu-grid fex-table"><thead><tr>' +
        th("fcu-lead", "Owner", "The deal's HubSpot owner, in the picked owner group. Deactivated owners are left out. Total sums the rows shown.") +
        cols.map(function (m) {
          return th("fop-num", exMonthLabel(m), "Yield for bids with an order date in " + exMonthLabel(m, true) + ": ordered amount / bid amount, both excluding non-revenue GL types. Hover a cell for its quote and ordered amounts.");
        }).join("") +
        th("fop-num fex-r3", "Quote $", "Full bid total for all the months shown.") +
        th("fop-num fex-r2", "Ordered $", "Amount of these bids that was ordered, excluding non-revenue GL types, for all the months shown.") +
        th("fop-num fex-r1", "Yield", "Ordered amount / bid amount (both excluding non-revenue GL types) for all the months shown.") +
        "</tr></thead><tbody>" +
        (list.length ? list.map(function (o) { return rowHtml(ownerName(o.id), o); }).join("") + rowHtml("Total", tot, "fex-total")
          : '<tr><td class="fcu-lead fex-muted" colspan="' + (cols.length + 4) + '">No bids.</td></tr>') +
        "</tbody></table></div>";
      return exCardHtml("Bid yield rate",
        "Only orders that are or were bids, by order date, up to yesterday. Yield = ordered amount / bid amount (both excluding non-revenue GLs); Quote $ is the full bid total. Owner groups are the HubSpot reports' lists (from Darrin).",
        '<div class="fcu-toolbar"><div class="fcu-toggle" role="group" aria-label="Owner group">' +
        EX_YIELD_GROUPS.map(function (g) { return '<button type="button" data-group="' + g.key + '" aria-pressed="' + (g.key === st.group ? "true" : "false") + '">' + esc(g.label) + "</button>"; }).join("") +
        "</div></div>" + table);
    }

    function orderedBilledHtml(d, months) {
      // One full-width chart, ordered and billed side by side per month
      // (2026-11-26, on request; was two half-width charts).
      var chart = exChartSvg({ title: "$ ordered and billed by month", months: months, money: true, grouped: true, width: 1280,
        stacks: [
          { label: "Ordered", cls: "fex-navy", values: byMonth(pick(d, "booked"), "ALL", "amount") },
          { label: "Billed", cls: "fex-blue", values: byMonth(pick(d, "billed"), null, "amount") },
        ], line: null, frozen: frozenMap(d, st.view === "current") });
      var views = [["frozen", "Frozen"], ["current", "Current"]];
      // One popup for the whole toggle (2026-12-04, on request), styled like
      // the bar popups (.fex-tip) and shown by CSS on hover or focus: why
      // Current can differ from Frozen for a closed month.
      var tips = [
        "The \"Billed\" orders are based on ship-date, but they don't count until they're paid. " +
          "So an order could ship on Nov 28, but not be invoiced until Dec 3, at which time its value would be added to \"Billed\" for November.",
        "A \"Booked\" order could be placed on Nov 28, but cancelled on Dec 3, at which time its value would be removed from \"Booked\" for November.",
      ];
      var tip = '<div class="fex-tip fex-viewtip" role="tooltip" id="fex-viewtip"><div class="fex-tip__head">Frozen vs Current</div>' +
        '<ul class="fex-tip__body fex-viewtip__list">' + tips.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul></div>";
      var toggle = '<div class="fcu-toolbar"><div class="fex-viewwrap"><div class="fcu-toggle" role="group" aria-label="Closed months" aria-describedby="fex-viewtip">' +
        views.map(function (v) {
          return '<button type="button" data-view="' + v[0] + '" aria-pressed="' + (v[0] === st.view ? "true" : "false") + '">' + esc(v[1]) + "</button>";
        }).join("") + "</div>" + tip + "</div></div>";
      return exCardHtml("$ ordered and billed by month",
        "Ordered: booked orders (open, invoiced or delivered) by order date. Billed: invoiced and delivered orders by ship date.",
        toggle + chart + exLegendHtml([{ cls: "fex-navy", label: "Ordered" }, { cls: "fex-blue", label: "Billed" }]));
    }

    function render() {
      paintToggles();
      var fresh = root.querySelector('[data-cell="fresh"]');
      var warn = root.querySelector('[data-cell="warn"]');
      var d = st.data;
      fresh.textContent = d && d.refreshed_at ? "Data as of " + cuDate(d.refreshed_at, true) : "";
      var w = (d && d.warnings) || [];
      warn.hidden = !w.length;
      warn.textContent = w.join(" ");
      if (st.error) { body.innerHTML = '<div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>"; return; }
      // While loading (first load or a filter change), a spinner replaces
      // the charts so stale numbers never show.
      if (!d || st.loading) { body.innerHTML = '<div class="fop-center"><div class="fop-spinner"></div><div>Loading…</div></div>'; return; }
      var months = exMonths(d.today);
      EX_CHARTS = {};
      body.innerHTML =
        exCardHtml("Booked to bill", "Booked = orders placed in the month; billed = invoiced and delivered orders shipped in the month (this month: up to today). Ratio = booked / billed.", b2bHtml(d)) +
        // Ordered and billed right under Booked to bill, above the GL switch
        // and its two charts (2026-12-01, on request).
        orderedBilledHtml(d, months) +
        bidsBookedHtml(d, months) +
        yieldHtml(d, months);
    }

    // The last answer for these filters shows at once (viewCacheGet) instead of
    // the spinner, then the fresh one replaces it (no redraw when nothing
    // changed, so an open hover popup stays); a failed refresh keeps it.
    function load() {
      var my = ++st.req;
      var q = { owner: "all", owner_id: st.ownerId, region: st.region, e_user_id: user.e_user_id || "" };
      var key = viewCacheKey("executive", q);
      var cached = viewCacheGet(key);
      var shown = cached ? JSON.stringify(cached) : "";
      st.error = "";
      if (cached) { st.data = cached; st.owners = (cached.owners || []).filter(function (o) { return !o.archived; }); st.loading = false; }
      else st.loading = true;
      render();
      getJson(EXECUTIVE_API, q, 30000).then(function (d) {
        if (my !== st.req) return;
        if (!d || d.success !== true) throw new Error((d && d.error) || "Could not load the Executive Dash.");
        viewCacheSet(key, d);
        st.loading = false;
        if (shown && JSON.stringify(d) === shown) return;
        st.data = d; st.owners = (d.owners || []).filter(function (o) { return !o.archived; });
        render();
      }).catch(function (err) {
        if (my !== st.req) return;
        st.loading = false;
        if (cached) return;
        st.error = (err && err.message) || "Could not load the Executive Dash.";
        render();
      });
    }

    root.addEventListener("click", function (e) {
      var b = e.target.closest("button");
      if (!b || !root.contains(b)) return;
      if (b.hasAttribute("data-region")) {
        st.region = b.getAttribute("data-region");
        setUrlParam("region", st.region === "all" ? null : st.region);
        load();
      } else if (b.hasAttribute("data-view")) {
        // Both sets come in one answer, so switching is local (no reload).
        st.view = b.getAttribute("data-view");
        setUrlParam("view", st.view === "current" ? "current" : null);
        render();
      } else if (b.hasAttribute("data-gl")) {
        st.gl = b.getAttribute("data-gl");
        setUrlParam("gl", st.gl === "ALL" ? null : st.gl);
        render();
      } else if (b.hasAttribute("data-group")) {
        st.group = b.getAttribute("data-group");
        setUrlParam("yield", st.group === "all" ? null : st.group);
        render();
      }
    });
    root.querySelector('[data-cell="owner"]').addEventListener("change", function (e) {
      var v = e.target.value;
      if (v === st.ownerId) return;
      st.ownerId = v;
      setUrlParam("owner_id", v || null);
      load();
    });
    exBindTips(root);
    headerTips(root);
    load();
  }

  // Landing page (2026-11-27, on request: "open to the exec dashboard by
  // default for admins, and open to harvest by default for everyone else").
  // Arriving at plain order-placement/ from outside the app (typed or
  // bookmarked URL, home-screen icon, sign-in return, the site root's
  // redirect) goes to executive/ for FbRail.ADMIN_USERS (who can see it).
  // Everyone else stays here on customer search (2026-11-30, on request:
  // "for non-admin users, have it default to this screen"; was reports/
  // Harvest). Not when the URL carries anything
  // (?e_customer_id=, ?e_sorder_id=, ...), when framed, or when the visit
  // came from another page of the app (the rail's Search / mark links), so
  // customer search is still one tap away.
  function landingRedirect() {
    if (location.search || location.hash || fopEmbedded() || !window.FbRail) return false;
    if (!/\/order-placement\/(index\.html)?$/.test(location.pathname)) return false;
    var ref = null;
    try { ref = document.referrer ? new URL(document.referrer) : null; } catch (e) { ref = null; }
    if (ref && ref.origin === location.origin && !/^\/(index\.html)?$/.test(ref.pathname)) return false;
    var u = window.FB_USER || {};
    if (!(FbRail.isAdmin(u) && FbRail.isExec(u))) return false;
    location.replace("../executive/");
    return true;
  }

  // Customer link (2026-12-01, on request): order-placement/?e_customer_id=<id>
  // with nothing else (the HubSpot card's link) goes to the Customers page
  // with that customer's panel and its orders open (customers/?open=<id>,
  // which settles on ?hs_customer_id=<HubSpot id>&orders=1). ?e_user_id=
  // (acting as a rep) is carried over. Not when framed, on a reload, or with
  // any other param (products, an order, new_order, ...). &direct=1 is the
  // Customers page's own fallback for a customer not in HubSpot: it stays
  // here on the orders list, and the param comes off the URL.
  function customerLinkRedirect() {
    var params = readParams();
    if (params.get("direct")) { setUrlParam("direct", null); return false; }
    var id = String(params.get("e_customer_id") || "").trim();
    if (!/^\d+$/.test(id) || fopEmbedded()) return false;
    var extra = false;
    params.forEach(function (v, k) { if (k !== "e_customer_id" && k !== "e_user_id") extra = true; });
    if (extra) return false;
    try {
      var nav = performance.getEntriesByType("navigation")[0];
      if (nav && nav.type === "reload") return false;
    } catch (e) { /* no Navigation Timing: redirect */ }
    var q = new URLSearchParams({ open: id });
    if (params.get("e_user_id")) q.set("e_user_id", params.get("e_user_id"));
    location.replace("customers/?" + q.toString());
    return true;
  }

  // ── Sales Blitz (docs/sales-blitz/, 2026-12-03, on request) ─────────────
  // "I'm going from here to here, what are all the customers on the way":
  // the rep clicks a start, an end and via points on a Google map (or types
  // addresses); e-order-placement/sales-blitz/route answers with the drive
  // (Google Routes API) and every warehouse company within a few miles of
  // it, in drive order, customers and prospects, with TY / LY sales.
  // The warehouse coordinates are only each ZIP code's centre (HubSpot), so
  // they decide who is in the general area and nothing else (user,
  // 2026-12-03: "from there you should use the actual address to plan the
  // routes"). "Plan the drive" sends the ticked stops to .../sales-blitz/legs,
  // which routes them by street address: Google's best order, the drive into
  // each stop, and where each address really is (the pins move there). The
  // stops go to Google Maps as directions links, 10 stops per link (Google
  // Maps takes 9 waypoints between an origin and a destination).
  // Desktop only ("does not have to work well on mobile").
  var BLITZ_ROUTE_API = N8N + "e-order-placement/sales-blitz/route";
  var BLITZ_LEGS_API = N8N + "e-order-placement/sales-blitz/legs";
  // Saved routes (2026-12-08, on request: reps save routes for themselves,
  // managers assign a route to someone). See initSalesBlitz() "Saved routes".
  var BLITZ_ROUTES_API = N8N + "e-order-placement/sales-blitz/routes";
  var BLITZ_ROUTE_SAVE_API = N8N + "e-order-placement/sales-blitz/route-save";
  // Browser key for the Maps JavaScript API (HTTP-referrer restricted to this
  // site in Google Cloud). Not the n8n key, which stays on the server. Empty:
  // the page works without the map (addresses are typed instead of clicked).
  var GMAPS_JS_KEY = "AIzaSyD-Nfb1akd6oP7ERMoEAaik_nCV5G_Ivk4";
  // Advanced markers need a map ID. This one is "Fairbank Default Map ID"
  // in Google Cloud (Maps Management; JavaScript, vector, tilt and rotation
  // off), made by the user 2026-12-03. Before it: Google's DEMO_MAP_ID.
  var GMAPS_MAP_ID = "6387dd82f59853f1d7af3c4e";
  var GMAPS_DIR = "https://www.google.com/maps/dir/?api=1&travelmode=driving";
  var BZ_WIDTHS = [2, 5, 20, 50];
  var BZ_MAX_POINTS = 10;     // start, 8 via points, end (the route flow's limit)
  var BZ_LEG_POINTS = 150;    // the legs flow's limit
  var BZ_LINK_STOPS = 10;     // origin + 9 waypoints + destination per link
  var BZ_MINS = [[0, "Any sales"], [1000, "$1K+"], [10000, "$10K+"], [50000, "$50K+"]];
  var BZ_GOLD = "#c8962a", BZ_BLUE = "#4a80c4", BZ_NAVY = "#0e2245";
  // Accounts Sales Blitz never lists (2026-12-03, on request). The page's
  // "i" note shows BZ_IGNORE_TEXT, so keep the two in step.
  var BZ_IGNORE_IDS = ["14766"];   // Eclipse customer ids
  var BZ_IGNORE_TEXT = ["***cash*** in the name", "PO Box in the address", "Customer ID 14766"];
  function bzIgnored(r) {
    if (String(r.name || "").toLowerCase().indexOf("***cash***") !== -1) return true;
    if (/\bp\.?\s*o\.?\s*box\b/i.test(String(r.address || "") + " " + String(r.address2 || ""))) return true;
    return BZ_IGNORE_IDS.indexOf(String(r.e_customer_id || "")) !== -1;
  }

  var bzMapsPromise = null;
  function bzLoadMaps() {
    if (bzMapsPromise) return bzMapsPromise;
    bzMapsPromise = new Promise(function (resolve, reject) {
      if (!GMAPS_JS_KEY) { reject(new Error("no-key")); return; }
      window.__fbzMapsReady = function () {
        var g = window.google.maps;
        (g.importLibrary ? Promise.all([g.importLibrary("maps"), g.importLibrary("marker")]) : Promise.resolve())
          .then(function () { resolve(g); }, reject);
      };
      var s = document.createElement("script");
      s.async = true;
      s.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(GMAPS_JS_KEY) + "&loading=async&callback=__fbzMapsReady";
      s.onerror = function () { reject(new Error("Google Maps did not load.")); };
      document.head.appendChild(s);
    });
    return bzMapsPromise;
  }
  // Google's encoded polyline (precision 5) → [{ lat, lng }, ...]
  function bzDecode(str) {
    var out = [], i = 0, lat = 0, lng = 0;
    while (i < str.length) {
      for (var k = 0; k < 2; k++) {
        var shift = 0, result = 0, b;
        do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
        var d = (result & 1) ? ~(result >> 1) : (result >> 1);
        if (k === 0) lat += d; else lng += d;
      }
      out.push({ lat: lat / 1e5, lng: lng / 1e5 });
    }
    return out;
  }
  function bzDur(sec) {
    var min = Math.round((Number(sec) || 0) / 60);
    if (min < 60) return min + " min";
    var h = Math.floor(min / 60), m = min % 60;
    return h + " h" + (m ? " " + m + " min" : "");
  }
  // One decimal under 10 miles, whole miles from 10 up (2026-12-03, on request).
  function bzMiles(n) {
    n = Number(n) || 0;
    return (Math.abs(n) >= 9.95 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString("en-US") + " mi";
  }
  // One stop per street address (accounts sharing an address are one stop).
  function bzKey(r) {
    var a = String(r.address || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!a) return "h" + r.hs_id;
    return a + "|" + ((/\d{5}/.exec(String(r.zip || "")) || [""])[0]) + "|" + String(r.city || "").trim().toLowerCase();
  }
  function bzPt(p) { return Number(p.lat).toFixed(5) + "," + Number(p.lng).toFixed(5); }
  function bzPlural(n, one, many) { return n.toLocaleString("en-US") + " " + (n === 1 ? one : many); }

  function initSalesBlitz(root, user) {
    initHeader(root, user, "blitz");
    if (cuIsPhone()) {
      root.innerHTML = '<div class="fcu fcu--full"><div class="fcu-empty-state">' + lucideIcon("route") +
        "<div>Sales Blitz is built for a desktop screen. Open it on a computer to plan a drive.</div></div></div>";
      return;
    }
    var params = readParams();
    var st = {
      points: [],             // [{ lat, lng, label }]: start, via points, end
      width: 5, owners: [],
      // Owners picked (2026-12-06, on request: "allow picking multiple
      // owners"): "mine", "none" and HubSpot owner ids; empty = All owners.
      who: [],
      kind: "all", min: 0,
      data: null,             // the route flow's answer
      off: {},                // hs_id → true: unticked
      loading: false, error: "", req: 0,
      legs: null, legsSig: "", legsLoading: false, legsError: "", legsReq: 0,
      picked: "", fit: false,
      all: false, allSig: "",  // "Show all customers": the list without a drive (see load())
      // "Show customers not along the route" (see loadExtra()): the owner's
      // other customers, added under the drive's own rows, unticked.
      extra: false, extraRaw: null, extraSig: "", extraRows: [], extraLoading: false, extraError: "", extraReq: 0,
      // The list in the order the rep dragged it into (2026-12-07, on
      // request): seq keys ("pt<id>" for a start, end or via point, bzKey()
      // for a stop), or null for drive order. See sequence().
      order: null,
      // How the drive's times were last asked for: "opt" (Optimize, Google's
      // order) or "keep" (the list's own order, after a drag).
      legsMode: "",
      // After the next drive answer, plan the stops again in this mode
      // (2026-12-07, on request: a point added to an optimized drive
      // re-optimizes it), and keep the ticks the rep set.
      reopt: "", keepOff: false,
      // Departure time for drive times with traffic (2026-12-07, on
      // request): "" = no traffic, "now", or a local "YYYY-MM-DDTHH:MM".
      depart: "",
      // The saved route on screen (2026-12-08): { id, name, mine,
      // assignedBy, ownerName, sig } or null. sig is sigOf(snapshot()) as it
      // stood when saved or opened, so a change shows "Unsaved changes".
      saved: null,
      // A saved route being opened: its ticks (on: hs_id → 1) and drive
      // times, applied when the drive's answer and the customers not along
      // the route are in (see finishRestore()).
      restore: null,
      // Assigned routes not opened yet, and whether the server counts this
      // login as a manager (from sales-blitz/routes).
      newCount: 0, isMgr: false,
    };
    // Acting as a rep: the routes flows always work as the real login, so
    // the saved-route buttons are left off rather than save under the wrong
    // name (2026-12-08).
    var acting = !!user.acting_for;
    st.isMgr = !acting && !!(window.FbRail && FbRail.isExec(user));
    var ptSeq = 0;
    function newPt(p) { return { lat: p.lat, lng: p.lng, label: p.label || "", id: p.id || ++ptSeq }; }
    if (params.get("all") === "1") st.all = true;
    // Customers not along the route are always listed on a drive (2026-12-07).
    st.extra = true;
    var departIn = String(params.get("depart") || "");
    if (departIn === "now" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(departIn)) st.depart = departIn;
    String(params.get("pts") || "").split(";").forEach(function (s) {
      var m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(s.trim());
      if (m && st.points.length < BZ_MAX_POINTS && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) st.points.push(newPt({ lat: +m[1], lng: +m[2] }));
    });
    if (BZ_WIDTHS.indexOf(Number(params.get("width"))) !== -1) st.width = Number(params.get("width"));
    if (params.get("owner") === "mine") st.who.push("mine");
    String(params.get("owner_id") || "").split(",").forEach(function (t) {
      t = t.trim().toLowerCase();
      if (/^(\d{1,15}|none|mine)$/.test(t) && st.who.indexOf(t) === -1) st.who.push(t);
    });
    if (["customer", "prospect"].indexOf(params.get("kind")) !== -1) st.kind = params.get("kind");
    if (BZ_MINS.some(function (m) { return m[0] === Number(params.get("min")); })) st.min = Number(params.get("min"));

    root.innerHTML =
      '<div class="fcu fcu--full fbz">' +
      // .fbz-top (2026-12-03, on request: "the map on the right should never
      // scroll up or down"): the title, the filters, the summary sentence
      // and the Start / End chips stay at the top of the window, so the map
      // under them never moves; only the list scrolls (sizeTop()).
      '<div class="fbz-top" data-cell="top">' +
      '<header class="fcu-head"><div class="fcu-title">' + lucideIcon("route") + "<h1>Sales Blitz</h1>" +
      '<span class="fcu-count" data-cell="count"></span>' +
      '<span class="fbz-ign"><button type="button" class="fbz-ign__btn" data-action="ignored" aria-label="Who is left out of Sales Blitz" aria-expanded="false">' + lucideIcon("info") + "</button>" +
      '<span class="fbz-ign__pop" role="note"><b>Left out of Sales Blitz</b><ul>' +
      BZ_IGNORE_TEXT.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + '</ul><span data-cell="ignored"></span></span></span>' +
      // The saved route's name, and its Routes / Save / Assign buttons
      // (2026-12-08). See paintSaved().
      '<span class="fbz-rname" data-cell="rname"></span></div>' +
      '<div class="frp-head-end"><span class="fcu-count" data-cell="fresh"></span><div class="fbz-rbtns" data-cell="rbtns"></div></div></header>' +
      '<div class="fcu-toolbar">' +
      '<div class="fop-ac fbz-addr"><label class="fcu-search">' + lucideIcon("search") +
      '<input type="search" id="fbz-addr" placeholder="Find a customer, or add a point by address" aria-label="Find a customer, or add a point by address" ' +
      'role="combobox" aria-expanded="false" aria-controls="fbz-addr-list" autocomplete="off"></label>' +
      '<div class="fop-ac__list" id="fbz-addr-list" role="listbox"></div></div>' +
      '<div class="fcu-toggle" role="group" aria-label="Miles either side of the drive">' +
      BZ_WIDTHS.map(function (w) { return '<button type="button" data-width="' + w + '" title="Within ' + w + ' miles of the drive">' + w + " mi</button>"; }).join("") + "</div>" +
      '<div class="fcu-toggle" role="group" aria-label="Show">' +
      '<button type="button" data-kind="all">All</button><button type="button" data-kind="customer">Customers</button>' +
      '<button type="button" data-kind="prospect">Prospects</button></div>' +
      '<select class="fop-input fbz-min" data-cell="min" aria-label="Minimum sales, this year or last year" title="Minimum sales, this year or last year">' +
      BZ_MINS.map(function (m) { return '<option value="' + m[0] + '">' + esc(m[1]) + "</option>"; }).join("") + "</select>" +
      '<select class="fop-input fcu-owner fbz-who" data-cell="who" data-multi aria-label="Owners" title="Whose accounts to list"></select>' +
      // Departure time and traffic (2026-12-07, on request: "add a
      // time/traffic specific button"). See departAsk().
      '<div class="fbz-time"><button type="button" class="fbz-time__btn" data-action="time" aria-haspopup="dialog" aria-expanded="false">' +
      lucideIcon("clock") + '<span data-cell="time-label"></span></button>' +
      '<div class="fbz-time__pop" data-cell="time-pop" role="dialog" aria-label="Departure time and traffic" hidden>' +
      '<label class="fbz-time__opt"><input type="radio" name="fbz-time" value=""> No traffic <span class="fop-muted">(typical drive times)</span></label>' +
      '<label class="fbz-time__opt"><input type="radio" name="fbz-time" value="now"> Leave now, with traffic</label>' +
      '<label class="fbz-time__opt"><input type="radio" name="fbz-time" value="at"> Leave at</label>' +
      '<input type="datetime-local" class="fop-input fbz-time__at" data-cell="time-at" aria-label="Departure date and time">' +
      '<div class="fbz-time__note fop-muted">Traffic is for the time you leave, so later stops on a long day are an estimate.</div>' +
      '<div class="fbz-time__btns"><button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="time-cancel">Cancel</button>' +
      '<button type="button" class="fop-btn fop-btn--sm" data-action="time-apply">Apply</button></div></div></div>' +
      "</div>" +
      // Start / End chips, right aligned, pinned with the filters
      // (2026-12-03, on request); they wrap onto more rows when they
      // do not fit.
      '<div class="fbz-bar"><div class="fbz-points" data-cell="points"></div></div>' +
      '<div class="fcu-warn" data-cell="warn" hidden></div>' +
      "</div>" +
      '<div class="fbz-body">' +
      '<div class="fbz-mapwrap"><div class="fbz-map" data-cell="map"></div>' +
      '<div class="fbz-legend"><span><i class="fbz-dot" style="background:' + BZ_GOLD + '"></i>Customer</span>' +
      '<span><i class="fbz-dot" style="background:' + BZ_BLUE + '"></i>Prospect</span>' +
      '<span><i class="fbz-dot fbz-dot--off"></i>Not ticked</span>' +
      "<span>Planned stops sit at their street address, other pins near their ZIP code's centre</span></div></div>" +
      '<div class="fbz-split" data-cell="split" role="separator" aria-orientation="vertical" aria-label="Resize the map and the list" tabindex="0" title="Drag to resize (double-click to reset)"></div>' +
      '<div class="fbz-side">' +
      // The sentence scrolls away with the list (2026-12-03, on request).
      '<p class="fbz-say" data-cell="say"></p>' +
      '<div class="frp-totals" data-cell="totals"></div>' +
      '<div class="fbz-links" data-cell="links"></div>' +
      '<div class="fbz-headbar" data-cell="headbar" hidden><div class="fbz-headbar__in"></div></div>' +
      '<div class="fcu-frame fbz-frame" data-cell="frame"></div>' +
      "</div></div>" +
      '<div class="fbz-toast" data-cell="toast" role="status" aria-live="polite" hidden></div>' +
      '<div data-cell="bzmodal"></div>' +
      "</div>";

    var cell = function (name) { return root.querySelector('[data-cell="' + name + '"]'); };
    var frame = cell("frame");
    var mapEl = cell("map");
    cell("min").value = String(st.min);

    // The pinned top section: --fbz-pad is where it sits on an unscrolled
    // page (it sticks there, so it never moves), --fbz-top where it ends,
    // which is where the map and the list's header row stick.
    var topEl = cell("top"), fbzEl = root.querySelector(".fbz");
    function sizeTop() {
      // When the Start / End chips fit above the map column (most of the
      // time), they hang under the pinned section on the right
      // (.fbz--lift) and take no room in it, so the "You have N stops"
      // sentence starts level with them at the top of the list
      // (2026-12-03, on request). When they are wider than the map, they
      // get a row of their own in the pinned section and everything
      // below moves down. --fbz-hang is the room the hanging chips need
      // above the map.
      var barEl = topEl.querySelector(".fbz-bar"), ptsEl = cell("points"), mapWrapEl = root.querySelector(".fbz-mapwrap");
      var need = 0, kids = ptsEl.children;
      for (var ki = 0; ki < kids.length; ki++) need += kids[ki].offsetWidth + (ki ? 8 : 0);
      var lift = kids.length > 0 && need > 0 && mapWrapEl.offsetWidth > 0 && need <= mapWrapEl.offsetWidth;
      fbzEl.classList.toggle("fbz--lift", lift);
      fbzEl.style.setProperty("--fbz-hang", (lift ? barEl.offsetHeight + 12 : 0) + "px");
      var pad = Math.max(0, Math.round(fbzEl.getBoundingClientRect().top + window.scrollY));
      fbzEl.style.setProperty("--fbz-pad", pad + "px");
      fbzEl.style.setProperty("--fbz-top", (pad + topEl.offsetHeight) + "px");
      // The page's own bottom padding (plus 1px for rounding): the map
      // stops that far above the window's bottom edge, so with a short
      // list the page is never taller than the window and cannot scroll.
      var host = fbzEl.closest("main") || fbzEl.parentElement;
      var bot = host ? parseFloat(getComputedStyle(host).paddingBottom) || 0 : 0;
      fbzEl.style.setProperty("--fbz-bot", (bot + 1) + "px");
    }
    sizeTop();
    if (window.ResizeObserver) {
      var topObs = new ResizeObserver(sizeTop);
      topObs.observe(topEl);
      topObs.observe(root.querySelector(".fbz-mapwrap"));   // the divider changes the map's width
    }
    window.addEventListener("resize", sizeTop);

    // ── Customer drawer (2026-12-03, on request) ──
    // A click on a customer's name opens the Customers page's right panel
    // (cuPanelKit(), the same one Project Harvest uses), fetched by HubSpot
    // id. Here it lies over the page instead of moving it over
    // (body.fbz-on in styles.css). hs_customer_id in the URL reopens it.
    document.body.classList.add("fbz-on");
    var kit = cuPanelKit(root, user, function (path, q) {
      var s = new URLSearchParams(q || {}).toString();
      return path + (s ? "?" + s : "");
    }, {});
    function openCustomer(r) {
      kit.openPending(r);
      var q = r.hs_id ? { hs_id: r.hs_id, owner: "all", e_user_id: user.e_user_id || "" }
        : { q: "." + r.e_customer_id, owner: "all", e_user_id: user.e_user_id || "" };
      getJson(CUSTOMERS_API, q, LOAD_TIMEOUT_MS).then(function (d) {
        if (!kit.isPending(r)) return;
        var c = (d.customers || []).filter(function (x) {
          return r.hs_id ? String(x.hs_id) === String(r.hs_id) : String(x.e_customer_id) === String(r.e_customer_id);
        })[0];
        if (c) kit.openPanel(c);
        else kit.failPending(r, "This customer was not found in HubSpot.");
      }).catch(function (err) {
        kit.failPending(r, (err && err.message) || "Could not load the customer.");
      });
    }
    kit.restore(params);

    // ── Derived lists ──
    // ── Customers not along the route (2026-12-03, on request) ──
    // With a drive on screen, the button in the action row adds the rest of
    // the owner's customers (the route flow's all=1 list, the same one
    // "Show all customers" uses) under the drive's own rows: unticked, grey
    // on the map, closest to the drive first. Ticking one makes it a stop
    // like any other. Their miles off the route and along it are worked out
    // here from the drive's line (straight-line, to the ZIP code's centre,
    // as for the drive's own rows).
    function placeExtras() {
      var d = st.data;
      st.extraRows = [];
      if (!st.extra || !d || !d.route || !st.extraRaw) return;
      var have = {};
      (d.rows || []).forEach(function (r) { have[r.hs_id] = 1; });
      var path = bzDecode(d.route.polyline);
      if (path.length < 2) return;
      var step = Math.max(1, Math.ceil(path.length / 1500));
      var pts = path.filter(function (p, i) { return i % step === 0 || i === path.length - 1; });
      var RAD = Math.PI / 180, LAT_MI = 69.05, LNG_MI = 69.17;
      var cum = [0];
      for (var i = 1; i < pts.length; i++) {
        var ex = (pts[i].lng - pts[i - 1].lng) * Math.cos(pts[i - 1].lat * RAD) * LNG_MI, ey = (pts[i].lat - pts[i - 1].lat) * LAT_MI;
        cum.push(cum[i - 1] + Math.sqrt(ex * ex + ey * ey));
      }
      st.extraRaw.forEach(function (r) {
        var lat = Number(r.lat), lng = Number(r.lng);
        if (have[r.hs_id] || r.lat == null || r.lng == null || !isFinite(lat) || !isFinite(lng)) return;
        var best = Infinity, along = 0;
        for (var k = 1; k < pts.length; k++) {
          var a = pts[k - 1], cos = Math.cos(a.lat * RAD) * LNG_MI;
          var bx = (pts[k].lng - a.lng) * cos, by = (pts[k].lat - a.lat) * LAT_MI;
          var px = (lng - a.lng) * cos, py = (lat - a.lat) * LAT_MI;
          var len2 = bx * bx + by * by;
          var t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
          var dx = px - t * bx, dy = py - t * by, dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < best) { best = dist; along = cum[k - 1] + t * Math.sqrt(len2); }
        }
        var copy = {};
        Object.keys(r).forEach(function (key) { copy[key] = r[key]; });
        copy.lat = lat; copy.lng = lng; copy.extra = true;
        copy.off_route_miles = Math.round(best * 10) / 10;
        copy.along_miles = Math.round(along * 10) / 10;
        st.extraRows.push(copy);
        // Unticked, unless a saved route being opened had it ticked.
        if (!(st.restore && st.restore.on[copy.hs_id])) st.off[copy.hs_id] = true;
      });
      st.extraRows.sort(function (a, b) { return a.off_route_miles - b.off_route_miles; });
    }
    // The owners picked, as the route flow takes them: one choice keeps the
    // old owner=mine / owner_id=N|none; more go as owner_id=a,b,... (the
    // flow takes "mine" in that list too).
    function whoAsk() {
      var w = st.who;
      if (!w.length) return { owner: "all", owner_id: "" };
      if (w.length === 1 && w[0] === "mine") return { owner: "mine", owner_id: "" };
      return { owner: "all", owner_id: w.join(",") };
    }
    function whoSig() { return st.who.slice().sort().join(","); }
    function whoName(t) {
      if (t === "mine") return "My customers";
      if (t === "none") return "No owner";
      var o = (st.owners || []).filter(function (x) { return String(x.id) === t; })[0];
      return (o && o.name) || "Owner " + t;
    }
    function loadExtra() {
      var sig = whoSig();
      st.extraError = "";
      if (st.extraRaw && st.extraSig === sig) { st.extraLoading = false; placeExtras(); finishRestore(); render(); return; }
      var req = ++st.extraReq;
      st.extraLoading = true;
      render();
      var wa = whoAsk();
      getJson(BLITZ_ROUTE_API, { all: 1, owner: wa.owner, owner_id: wa.owner_id, e_user_id: user.e_user_id || "" }, 45000).then(function (d) {
        if (req !== st.extraReq) return;
        st.extraRaw = (d.rows || []).filter(function (r) { return !bzIgnored(r); });
        st.extraSig = sig; st.extraLoading = false;
        placeExtras();
        finishRestore();
        render();
      }).catch(function (err) {
        if (req !== st.extraReq) return;
        st.extraLoading = false; st.extraRows = [];
        st.extraError = err.message || "Could not load the customers not along the route.";
        finishRestore();
        render();
      });
    }
    function visible() {
      var rows = (st.data && st.data.rows) || [];
      if (st.extra && st.data && st.data.route && st.extraRows.length) rows = rows.concat(st.extraRows);
      return rows.filter(function (r) {
        if (st.kind !== "all" && r.kind !== st.kind) return false;
        if (st.min && Math.max(r.ty_ytd || 0, r.ly_full || 0) < st.min) return false;
        return true;
      });
    }
    function ticked() { return visible().filter(function (r) { return !st.off[r.hs_id]; }); }
    // The drive in order: start, then the via points and the ticked stops by
    // how far along the drive their ZIP code sits, then the end. Accounts at
    // the same street address are one stop.
    function sequence() {
      var d = st.data;
      if (!d || st.points.length < 2) return [];
      var items = [], cum = 0, last = st.points.length - 1, byKey = {};
      st.points.forEach(function (p, i) {
        if (i > 0) cum += Number(((d.route.legs || [])[i - 1] || {}).miles) || 0;
        items.push({
          type: i === 0 ? "start" : i === last ? "end" : "via", key: "pt" + p.id, lat: p.lat, lng: p.lng, label: p.label, via: i, pi: i,
          along: i === 0 ? -1 : i === last ? Infinity : cum,
        });
      });
      ticked().forEach(function (r) {
        var k = bzKey(r);
        if (byKey[k]) { byKey[k].rows.push(r); return; }
        byKey[k] = { type: "stop", key: k, lat: r.lat, lng: r.lng, along: r.along_miles, rows: [r] };
        items.push(byKey[k]);
      });
      items = items.map(function (x, i) { x.i = i; return x; }).sort(function (a, b) { return a.along - b.along || a.i - b.i; });
      // The order the rep dragged the list into (st.order). The start stays
      // first and the end last; anything not in it yet (a stop ticked or a
      // point added since) goes after whatever it follows in drive order.
      if (st.order && st.order.length) {
        var pos = {}, lastRank = -1;
        st.order.forEach(function (k, i) { pos[k] = i; });
        items.forEach(function (x, d) {
          x.d = d;
          if (x.type === "start") x.rank = -Infinity;
          else if (x.type === "end") x.rank = Infinity;
          else if (pos.hasOwnProperty(x.key)) { x.rank = pos[x.key]; lastRank = x.rank; }
          else x.rank = lastRank + 0.5;
        });
        items.sort(function (a, b) { return a.rank - b.rank || a.d - b.d; });
      }
      var n = 0;
      items.forEach(function (x) { if (x.type === "stop") x.n = ++n; });
      return items;
    }
    // What the legs flow is asked: lat,lng for the start, end and via points,
    // h<HubSpot id> for a stop (the flow looks up its street address).
    function seqSig(seq) {
      return seq.map(function (x) { return x.type === "stop" ? "h" + x.rows[0].hs_id : bzPt(x); }).join(";");
    }
    // The drive as planned: the stops in Google's order, the drive into each
    // (legs[i] is the drive into seq[i + 1]) and where each street address is
    // (x.place). Until "Plan the drive" has answered for exactly these stops,
    // they stay in ZIP order with no drive times.
    function planned() {
      var seq = sequence(), p = st.legs;
      if (!p || st.legsSig !== seqSig(seq) || !Array.isArray(p.order) || p.order.length !== seq.length ||
        !Array.isArray(p.legs) || p.legs.length !== seq.length - 1) return { seq: seq, legs: null };
      var out = [], n = 0;
      for (var k = 0; k < p.order.length; k++) {
        var x = seq[p.order[k]], pl = (p.places || [])[k] || {};
        if (!x || out.indexOf(x) !== -1) return { seq: seq, legs: null };
        x.how = pl.how || ""; x.partial = !!pl.partial;
        x.place = pl.how === "address" && pl.lat != null && pl.lng != null ? { lat: pl.lat, lng: pl.lng } : null;
        if (x.type === "stop") x.n = ++n;
        out.push(x);
      }
      return { seq: out, legs: p.legs, zip: Number(p.zip_stops) || 0 };
    }

    // ── Points ──
    function syncUrl() {
      // Every filter is in the URL, so a copied link opens the same view
      // (2026-12-03, on request). Ticks are not filters and are not kept.
      setUrlParam("pts", st.points.length ? st.points.map(bzPt).join(";") : null);
      setUrlParam("width", String(st.width));
      setUrlParam("kind", st.kind);
      setUrlParam("min", String(st.min));
      var wa = whoAsk();
      setUrlParam("owner", wa.owner_id ? null : wa.owner);
      setUrlParam("owner_id", wa.owner_id || null);
      setUrlParam("all", st.all && st.points.length < 2 ? "1" : null);
      setUrlParam("off_route", null);   // always on now; old links drop it
      setUrlParam("depart", st.depart || null);
      // The saved route on screen (2026-12-08): a reload or a copied link
      // opens it again, ticks and drive times included.
      setUrlParam("route", st.saved ? String(st.saved.id) : null);
    }
    // ── Departure time (traffic) ──
    // What the flows are sent as depart: "" (no traffic), "now", or the
    // picked time in UTC; a time already past is sent as now.
    function departDate() {
      if (!st.depart || st.depart === "now") return null;
      var d = new Date(st.depart);   // "YYYY-MM-DDTHH:MM" is read as local time
      return isNaN(d.getTime()) ? null : d;
    }
    function departAsk() {
      if (!st.depart) return "";
      var d = departDate();
      return d && d.getTime() > Date.now() + 60000 ? d.toISOString() : "now";
    }
    function bzClock(d) { return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); }
    function departLabel() {
      if (!st.depart) return "No traffic";
      var d = departDate();
      if (!d || d.getTime() <= Date.now() + 60000) return "Leave now";
      var day = new Date(); day.setHours(0, 0, 0, 0);
      var diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - day) / 864e5);
      var when = diff === 0 ? "today" : diff === 1 ? "tomorrow" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
      return "Leave " + when + " " + bzClock(d);
    }
    // When the drive's times were asked for, and the time the rep leaves:
    // the picked time, else the moment the answer was asked for.
    function departBase(askedAt) {
      var d = departDate();
      return d && d.getTime() > askedAt ? d.getTime() : askedAt;
    }
    function paintTime() {
      cell("time-label").textContent = departLabel();
      root.querySelector(".fbz-time__btn").classList.toggle("fbz-time__btn--on", !!st.depart);
    }
    function openTime(open) {
      var pop = cell("time-pop"), btn = root.querySelector(".fbz-time__btn");
      pop.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      if (!open) return;
      var at = cell("time-at");
      var d = departDate();
      if (!d) { d = new Date(Date.now() + 3600000); d.setMinutes(0, 0, 0); }
      var pad = function (n) { return (n < 10 ? "0" : "") + n; };
      at.value = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
      var mode = !st.depart ? "" : st.depart === "now" ? "now" : "at";
      pop.querySelectorAll('input[name="fbz-time"]').forEach(function (r) { r.checked = r.value === mode; });
    }
    function applyTime() {
      var pop = cell("time-pop");
      var r = pop.querySelector('input[name="fbz-time"]:checked');
      var mode = r ? r.value : "";
      var next = mode === "now" ? "now" : mode === "at" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(cell("time-at").value) ? cell("time-at").value : "";
      openTime(false);
      if (next === st.depart) return;
      st.depart = next;
      syncUrl();
      paintTime();
      // A drive on screen is asked for again with the new times, keeping
      // the ticks, and re-planned if it had been.
      if (st.data && st.data.route) { keepPlan(); load(); }
    }
    function pointName(i) {
      return i === 0 ? "Start" : i === st.points.length - 1 && st.points.length > 1 ? "End" : "Via " + i;
    }
    function pointLetter(i) {
      // V1, V2 ... for via points (2026-12-07), so they never read as the
      // stop numbers they now sit among in the list.
      return i === 0 ? "A" : i === st.points.length - 1 && st.points.length > 1 ? "B" : "V" + i;
    }
    // The start, end and via points are rows of the list now (2026-12-07,
    // on request: "point A and B and the via's should be just in the list
    // on the left"), so the bar above the map keeps only Clear and the
    // "All customers" chip.
    function paintPoints() {
      cell("points").innerHTML = (st.points.length ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="clear-points">Clear points</button>' : "") +
        (st.all && st.points.length < 2 ? '<span class="fbz-point"><b>All customers</b> no drive yet' +
          '<button type="button" data-action="hide-all" aria-label="Hide all customers">' + lucideIcon("x") + "</button></span>" : "");
      if (topEl) sizeTop();
    }
    function addPoint(p) {
      if (st.points.length >= BZ_MAX_POINTS) { st.error = "A drive takes at most " + BZ_MAX_POINTS + " points (start, 8 via points, end). Remove one first."; render(); return; }
      keepPlan();
      p = newPt(p);
      if (st.points.length < 2) st.points.push(p);
      else st.points.splice(st.points.length - 1, 0, p);   // a via point, before the end
      pointsChanged();
    }
    // How the drive's times stand: "opt" / "keep" while they match the
    // list (or are being asked for), else "".
    function planMode() { return st.data && st.data.route && (st.legsLoading || planned().legs) ? st.legsMode : ""; }
    // Before the points change or the drive is asked for again: keep the
    // ticks, and plan the drive again the same way once it answers
    // (2026-12-07, on request: "when its been optimized, and I click to add
    // a location, automatically re-optimize").
    // Only a drive on screen has ticks to keep: after Clear points (or with
    // one point left) the old drive's unticks must not carry onto a new one.
    function keepPlan() { st.reopt = planMode(); st.keepOff = !!(st.data && st.data.route); }
    function pointsChanged() {
      st.fit = true;
      syncUrl();
      paintPoints();
      load();
    }

    // ── Loading ──
    function load() {
      var req = ++st.req;
      // keepPlan() asked for: the ticks carried over, the stops planned again.
      var reopt = st.reopt, keepOff = st.keepOff ? st.off : null;
      st.reopt = ""; st.keepOff = false;
      st.legsReq++;
      st.legs = null; st.legsSig = ""; st.legsLoading = false; st.legsError = "";
      st.error = "";
      st.extraRows = []; st.extraReq++; st.extraLoading = false;
      // "Show all customers" (2026-12-03, on request): with fewer than two
      // points and st.all on, the route flow is asked for all=1 and answers
      // with the owner's customers and no drive (route: null). Two points
      // turn it back into a drive.
      if (st.points.length >= 2) st.all = false;
      if (st.points.length < 2 && !st.all) { st.data = null; st.loading = false; render(); return; }
      var allSig = st.all ? whoSig() : "";
      // Already listed for this owner (a point was added, a width clicked): no new request.
      if (st.all && st.data && st.data.all && st.allSig === allSig) { st.loading = false; st.fit = false; render(); return; }
      st.loading = true;
      render();
      var wa = whoAsk();
      var ask = { owner: wa.owner, owner_id: wa.owner_id, e_user_id: user.e_user_id || "" };
      if (st.all) ask.all = 1;
      else {
        ask.points = st.points.map(bzPt).join(";"); ask.width = st.width;
        if (st.depart) ask.depart = departAsk();
      }
      var askedAt = Date.now();
      getJson(BLITZ_ROUTE_API, ask, 45000).then(function (d) {
        if (req !== st.req) return;
        var all = d.rows || [];
        d.rows = all.filter(function (r) { return !bzIgnored(r); });
        d.asked_at = askedAt;
        d.traffic = !d.all && !!st.depart;
        st.ignored = all.length - d.rows.length;
        st.data = d; st.loading = false; st.off = {};
        if (keepOff) d.rows.forEach(function (r) { if (keepOff[r.hs_id]) st.off[r.hs_id] = true; });
        else st.picked = "";
        // A saved route being opened: only the accounts it had ticked stay
        // ticked; any new to the corridor since it was saved come unticked.
        if (st.restore && d.route) d.rows.forEach(function (r) { if (!st.restore.on[r.hs_id]) st.off[r.hs_id] = true; });
        st.allSig = d.all ? allSig : "";
        if (d.all) st.fit = true;
        if (!st.ownersLoaded) st.owners = d.owners || [];
        if (st.extra && d.route) loadExtra();   // draws the page itself
        else { finishRestore(); render(); }
        if (reopt && d.route) planDrive(reopt === "keep");
      }).catch(function (err) {
        if (req !== st.req) return;
        st.restore = null;
        st.data = null; st.loading = false; st.error = err.message || "Could not load the drive.";
        render();
      });
    }
    // "Plan the drive": the ticked stops, routed by street address. Only on
    // the button, never on its own: one click is a Google request for every
    // 10 stops, billed at Google's higher rate for putting stops in order.
    // keep (2026-12-07): the stops in the list's own order (optimize=0),
    // after the rep dragged it; otherwise Google's best order.
    function planDrive(keep) {
      var seq = sequence();
      if (seq.length < 3 || !st.data || !st.data.route || seq.length > BZ_LEG_POINTS) return;
      var sig = seqSig(seq);
      var req = ++st.legsReq;
      st.legsSig = sig; st.legs = null; st.legsLoading = true; st.legsError = "";
      st.legsMode = keep ? "keep" : "opt";
      render();
      var ask = { points: sig };
      if (keep) ask.optimize = 0;
      if (st.depart) ask.depart = departAsk();
      var askedAt = Date.now();
      getJson(BLITZ_LEGS_API, ask, 90000).then(function (d) {
        if (req !== st.legsReq) return;
        d.asked_at = askedAt;
        d.traffic = !!st.depart;
        st.legs = d; st.legsLoading = false;
        render();
      }).catch(function (err) {
        if (req !== st.legsReq) return;
        st.legsLoading = false; st.legsError = err.message || "The drive could not be planned.";
        render();
      });
    }

    // ── Saved routes (2026-12-08, on request: "they should also be able to
    // save routes for themselves, and the managers (those who can view the
    // exec dash) should be able to assign a route to someone") ──
    // A saved route keeps the drive's setup (points, corridor, filters,
    // departure), which accounts are ticked, the dragged order and the
    // drive times. Customer rows and sales are loaded fresh when it opens;
    // an account new to the corridor since comes unticked. Assigning gives
    // the rep their own copy (marked "Assigned by"), which they can change;
    // the manager's own route is left as it is. Flows: sales-blitz/routes
    // (GET: list, ?id= one) and sales-blitz/route-save (POST: save, rename,
    // delete, assign), both working as the signed-in login.
    function snapshot() {
      var plan = planned(), d = st.data, legsOk = !!plan.legs;
      return {
        v: 1,
        points: st.points.map(function (p) { return { lat: p.lat, lng: p.lng, label: p.label || "", id: p.id }; }),
        width: st.width, who: st.who.slice(), kind: st.kind, min: st.min, depart: st.depart,
        on: ticked().map(function (r) { return r.hs_id; }),
        order: st.order ? st.order.slice() : null,
        legs: legsOk ? st.legs : null, legs_sig: legsOk ? st.legsSig : "", legs_mode: legsOk ? st.legsMode : "",
        stops: plan.seq.filter(function (x) { return x.type === "stop"; }).length,
        miles: legsOk ? st.legs.total_miles : d && d.route ? d.route.miles : null,
        seconds: legsOk ? st.legs.total_seconds : d && d.route ? d.route.seconds : null,
      };
    }
    // What counts as a change: everything but the drive times themselves.
    function sigOf(s) {
      return JSON.stringify([s.points.map(function (p) { return [p.lat, p.lng, p.label]; }), s.width, s.who.slice().sort(), s.kind, s.min,
        s.depart, s.on.map(String).sort(), s.order, s.legs_sig]);
    }
    // A drive on screen, fully loaded: only then is there something to save.
    function canSave() {
      return st.points.length >= 2 && !!(st.data && st.data.route) && !st.loading && !st.extraLoading && !st.legsLoading && !st.restore;
    }
    function isDirty() { return !!(st.saved && canSave() && sigOf(snapshot()) !== st.saved.sig); }
    // The opened route's ticks are in (load() and placeExtras() used them):
    // put back its drive times when the stops still match, and take what
    // the page now shows as the saved state.
    function finishRestore() {
      var rs = st.restore;
      if (!rs) return;
      st.restore = null;
      // "Leave now" times are only good for the moment they were asked for.
      if (rs.legs && rs.sig && st.depart !== "now" && seqSig(sequence()) === rs.sig) {
        st.legs = rs.legs; st.legsSig = rs.sig; st.legsMode = rs.mode === "keep" ? "keep" : "opt";
        st.legsReq++;
      }
      if (st.saved) st.saved.sig = sigOf(snapshot());
    }
    function applyRoute(r) {
      var d = r.data || {};
      st.points = []; ptSeq = 0;
      (Array.isArray(d.points) ? d.points : []).forEach(function (p) {
        var lat = Number(p && p.lat), lng = Number(p && p.lng);
        if (st.points.length >= BZ_MAX_POINTS || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
        var id = Number(p.id);
        st.points.push(newPt({ lat: lat, lng: lng, label: String(p.label || ""), id: id > 0 && Math.floor(id) === id ? id : 0 }));
      });
      st.points.forEach(function (p) { ptSeq = Math.max(ptSeq, p.id); });
      st.width = BZ_WIDTHS.indexOf(Number(d.width)) !== -1 ? Number(d.width) : 5;
      st.who = (Array.isArray(d.who) ? d.who : []).map(String).filter(function (t) { return /^(\d{1,15}|none|mine)$/.test(t); });
      st.kind = ["customer", "prospect"].indexOf(d.kind) !== -1 ? d.kind : "all";
      st.min = BZ_MINS.some(function (m) { return m[0] === Number(d.min); }) ? Number(d.min) : 0;
      st.depart = d.depart === "now" || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(d.depart || "")) ? d.depart : "";
      st.order = Array.isArray(d.order) && d.order.length ? d.order.map(String) : null;
      st.all = false; st.reopt = ""; st.keepOff = false; st.picked = "";
      var on = {};
      (Array.isArray(d.on) ? d.on : []).forEach(function (id) { on[id] = 1; });
      st.restore = { on: on, legs: d.legs && typeof d.legs === "object" ? d.legs : null, sig: String(d.legs_sig || ""), mode: d.legs_mode };
      st.saved = { id: r.route_id, name: r.name || "", mine: r.mine !== false, assignedBy: r.assigned_by_name || "", ownerName: r.owner_name || "", sig: "" };
      cell("min").value = String(st.min);
      st.fit = true;
      syncUrl(); paintPoints(); paintTime(); paintSaved();
      load();
    }
    // Opens a saved route by id (the Routes list, or ?route= in the URL).
    // atStart: the page's first load; if the route cannot be opened, the
    // drive in the URL loads instead.
    function openRoute(id, atStart) {
      closeModal();
      st.loading = true; st.data = null; st.error = "";
      render();
      getJson(BLITZ_ROUTES_API, { id: id }, LOAD_TIMEOUT_MS).then(function (d) {
        if (d.route && d.route.mine && d.route.assigned_by_name && st.newCount > 0) st.newCount--;
        applyRoute(d.route);
      }).catch(function (err) {
        st.loading = false;
        toast(err.message || "The route could not be opened.");
        if (atStart) { st.saved = null; syncUrl(); load(); } else render();
      });
    }
    // Assigned routes the rep has not opened ("New") and the manager check,
    // asked for when the page opens. Quiet if it fails.
    function loadRoutesSummary() {
      if (acting) return;
      getJson(BLITZ_ROUTES_API, {}, LOAD_TIMEOUT_MS).then(function (d) {
        st.newCount = (d.mine || []).filter(function (r) { return r.is_new; }).length;
        st.isMgr = !!d.is_manager;
        paintSaved();
      }).catch(function () { /* the Routes list says what went wrong */ });
    }
    var toastTimer = 0;
    function toast(msg) {
      var el = cell("toast");
      el.textContent = msg; el.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { el.hidden = true; }, 3500);
    }
    // A name for a new route: "Start to End" from the points' labels.
    function routeNameGuess() {
      var a = st.points[0], b = st.points[st.points.length - 1];
      var short = function (p) { return String((p && p.label) || "").split(",")[0].trim(); };
      var n = short(a) && short(b) ? short(a) + " to " + short(b) : "";
      return (n || "Route " + new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })).slice(0, 80);
    }
    // The route name beside the title, and the buttons on the right.
    function paintSaved() {
      var s = st.saved, dirty = isDirty();
      cell("rname").innerHTML = !s ? "" :
        '<span class="fbz-rname__n" title="Saved route">' + lucideIcon("route") + esc(s.name) + "</span>" +
        (s.assignedBy ? '<span class="fbz-rchip" title="' + esc("Assigned to " + (s.mine ? "you" : s.ownerName || "a rep") + " by " + s.assignedBy) + '">Assigned by ' + esc(s.assignedBy) + "</span>" : "") +
        (!s.mine ? '<span class="fbz-rchip fbz-rchip--view" title="You assigned this copy. Changes you make here are not saved to it.">' + esc((s.ownerName || "Their") + "'s copy") + ", view only</span>" : "") +
        (dirty ? '<span class="fbz-rdirty">Unsaved changes</span>' : "");
      var html;
      if (acting) html = '<span class="fbz-rbtns__note" title="Saved routes always use your own login">Saved routes are off while acting as a rep</span>';
      else {
        var ok = canSave();
        var why = ok ? "" : ' disabled title="Pick a start and an end, and wait for the drive to load"';
        var mineSaved = s && s.mine;
        html = '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fbz-rbtn" data-action="routes" title="Your saved routes' + (st.isMgr ? ", and the ones you assigned" : "") + '">' +
            lucideIcon("folderOpen") + "Routes" + (st.newCount ? '<span class="fbz-rnew">' + st.newCount + " new</span>" : "") + "</button>" +
          '<button type="button" class="fop-btn fop-btn--sm fbz-rbtn" data-action="route-save"' + (why || ' title="' + (mineSaved ? "Save the changes to " + esc(s.name) : "Save this route") + '"') + ">" +
            lucideIcon("save") + (s && !s.mine ? "Save as my own" : "Save") + (dirty ? '<i class="fbz-rdot" aria-label="unsaved changes"></i>' : "") + "</button>" +
          (mineSaved ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fbz-rbtn" data-action="route-save-as"' + (why || ' title="Save as a new route"') + ">Save as</button>" : "") +
          (st.isMgr ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm fbz-rbtn" data-action="route-assign"' + (why || ' title="Give a rep their own copy of this route"') + ">" +
            lucideIcon("userPlus") + "Assign</button>" : "");
      }
      var rb = cell("rbtns");
      if (rb.getAttribute("data-html") !== html) { rb.innerHTML = html; rb.setAttribute("data-html", html); }
    }

    // ── Saved route dialogs ──
    // m: { kind: "save" | "save-as" | "assign" | "routes", busy, error, list, listError, edit, del }
    var modal = null;
    function closeModal() {
      modal = null;
      cell("bzmodal").innerHTML = "";
      document.documentElement.classList.remove("fop-modal-open");
    }
    // src (assign only): a saved route picked in the Routes list,
    // { id, name, data }, assigned instead of the drive on screen.
    function openModal(kind, src) {
      modal = { kind: kind, busy: false, error: "", tab: "active", src: src || null };
      if (kind === "routes") loadRouteList();
      paintModal();
      var first = cell("bzmodal").querySelector("input, select");
      if (first) { first.focus(); if (first.select) first.select(); }
    }
    function loadRouteList() {
      modal.list = null; modal.listError = "";
      getJson(BLITZ_ROUTES_API, {}, LOAD_TIMEOUT_MS).then(function (d) {
        if (!modal || modal.kind !== "routes") return;
        modal.list = d;
        st.newCount = (d.mine || []).filter(function (r) { return r.is_new; }).length;
        st.isMgr = !!d.is_manager;
        paintSaved(); paintModal();
      }).catch(function (err) {
        if (!modal || modal.kind !== "routes") return;
        modal.listError = err.message || "Saved routes could not be loaded.";
        paintModal();
      });
    }
    function driveText(r) {
      var parts = [];
      if (r.stops != null) parts.push(bzPlural(Number(r.stops) || 0, "stop", "stops"));
      if (r.seconds) parts.push(bzDur(r.seconds));
      if (r.miles) parts.push(bzMiles(r.miles));
      return parts.join(" · ");
    }
    function paintModal() {
      var host = cell("bzmodal");
      if (!modal) { host.innerHTML = ""; return; }
      document.documentElement.classList.add("fop-modal-open");
      var m = modal, body = "", title = "", wide = false;
      var err = m.error ? '<div class="fop-alert fop-alert--error">' + esc(m.error) + "</div>" : "";
      if (m.kind === "routes") {
        title = "Saved routes"; wide = true;
        var L = m.list;
        if (m.listError) body = '<div class="fop-alert fop-alert--error">' + esc(m.listError) + "</div>";
        else if (!L) body = '<div class="fop-center"><div class="fop-spinner"></div><div>Loading your routes…</div></div>';
        else {
          // Active and Old (archived) tabs. Active routes can only be archived;
          // Old ones can be restored or deleted.
          var old = m.tab === "old";
          var allMine = L.mine || [];
          var active = allMine.filter(function (r) { return !r.archived_at; });
          var olds = allMine.filter(function (r) { return !!r.archived_at; });
          var shown = old ? olds : active;
          var row = function (r) {
            var id = String(r.route_id);
            var busy = m.busyId === id ? " disabled" : "";
            var nameCell = m.edit === id
              ? '<input class="fop-input fbz-rtable__in" data-cell="rename-in" maxlength="80" value="' + esc(r.name) + '" aria-label="Route name">'
              : '<b>' + esc(r.name) + "</b>" +
                '<button type="button" class="fbz-rpen" data-action="rename" data-id="' + esc(id) + '" aria-label="Rename" title="Rename">' + lucideIcon("pencil") + "</button>" +
                (r.is_new ? ' <span class="fbz-rnew">New</span>' : "") +
                (r.assigned_by_name ? ' <span class="fbz-rchip">Assigned by ' + esc(r.assigned_by_name) + "</span>" : "");
            var open = '<button type="button" class="fop-btn fop-btn--sm" data-action="route-open" data-id="' + esc(id) + '">Open</button>';
            var acts = m.edit === id
              ? '<button type="button" class="fop-btn fop-btn--sm" data-action="rename-ok" data-id="' + esc(id) + '">Save</button>' +
                '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="rename-cancel">Cancel</button>'
              : m.del === id
              ? '<span class="fop-muted">Delete this route for good?</span>' +
                '<button type="button" class="fop-btn fop-btn--danger fop-btn--sm" data-action="delete-ok" data-id="' + esc(id) + '">Delete</button>' +
                '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="delete-cancel">Keep</button>'
              : old
              ? open +
                '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="route-restore" data-id="' + esc(id) + '" title="Move back to Active"' + busy + ">" + lucideIcon("archiveRestore") + "Restore</button>" +
                '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="delete" data-id="' + esc(id) + '" aria-label="Delete" title="Delete"' + busy + ">" + lucideIcon("trash2") + "</button>"
              : open +
                (L.is_manager ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="route-row-assign" data-id="' + esc(id) + '" title="Give a rep their own copy of this route"' + busy + ">" +
                  lucideIcon("userPlus") + (m.busyId === id && m.busyAct === "assign" ? "Loading…" : "Assign") + "</button>" : "") +
                '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="route-archive" data-id="' + esc(id) + '" aria-label="Archive" title="Archive (moves it to Old)"' + busy + ">" + lucideIcon("archive") + "</button>";
            return "<tr" + (st.saved && String(st.saved.id) === id ? ' class="fbz-rtable__on"' : "") + "><td>" + nameCell + "</td><td>" + esc(driveText(r)) + "</td>" +
              '<td class="fop-muted">' + esc(r.updated_at ? cuDate(r.updated_at, true) : "") + '</td><td class="fbz-rtable__acts">' + acts + "</td></tr>";
          };
          var tab = function (key, label, n) {
            var on = (key === "old") === old;
            return '<button type="button" class="fop-tab' + (on ? " fop-tab--active" : "") + '" role="tab" aria-selected="' + on + '" data-action="route-tab" data-id="' + key + '">' +
              label + ' <span class="fop-muted">' + n + "</span></button>";
          };
          body = '<div class="fop-tabs fbz-rtabs" role="tablist" aria-label="Saved routes">' + tab("active", "Active", active.length) + tab("old", "Old", olds.length) + "</div>" +
            (shown.length
            ? '<div class="fop-table-wrap"><table class="fop-table fbz-rtable"><thead><tr><th>Route</th><th>Drive</th><th>Saved</th><th></th></tr></thead><tbody>' +
              shown.map(row).join("") + "</tbody></table></div>"
            : '<p class="fop-muted">' + (old ? "No archived routes. Archive a route on the Active tab to move it here." : "No saved routes yet. Plan a drive and click Save.") + "</p>");
          if (L.is_manager && !old) {
            var outs = L.assigned_out || [];
            body += '<h3 class="fbz-rsub">Assigned by you</h3>' + (outs.length
              ? '<div class="fop-table-wrap"><table class="fop-table fbz-rtable"><thead><tr><th>Route</th><th>Rep</th><th>Assigned</th><th>Opened</th><th></th></tr></thead><tbody>' +
                outs.map(function (r) {
                  return "<tr><td><b>" + esc(r.name) + '</b><div class="fop-muted">' + esc(driveText(r)) + "</div></td><td>" + esc(r.owner_name || "") + "</td>" +
                    '<td class="fop-muted">' + esc(r.assigned_at ? cuDate(r.assigned_at, true) : "") + "</td>" +
                    "<td>" + (r.seen_at ? esc(cuDate(r.seen_at, true)) : '<span class="fop-muted">Not yet</span>') + "</td>" +
                    '<td class="fbz-rtable__acts"><button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="route-open" data-id="' + esc(String(r.route_id)) + '" title="Opens the rep\'s copy, view only">View</button></td></tr>';
                }).join("") + "</tbody></table></div>"
              : '<p class="fop-muted">You have not assigned any routes yet. Open or plan one and click Assign.</p>');
          }
        }
        body = err + body + '<div class="fop-row fop-row--end">' +
          (st.saved || st.points.length ? '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="route-new" title="Start a new drive">New route</button>' : "") +
          '<button type="button" class="fop-btn fop-btn--sm" data-action="modal-close">Close</button></div>';
      } else {
        var assign = m.kind === "assign";
        title = assign ? (m.src ? "Assign " + m.src.name : "Assign this route") : m.kind === "save-as" ? "Save as a new route" : "Save route";
        var nameIn = m.name != null ? m.name : m.src ? m.src.name : st.saved ? (m.kind === "save-as" ? (st.saved.name + " (copy)").slice(0, 80) : st.saved.name) : routeNameGuess();
        var reps = (st.owners || []).filter(function (o) { return !CU_OWNER_HIDDEN.hasOwnProperty(o.id); })
          .slice().sort(function (a, b) { return String(a.name || "").localeCompare(String(b.name || ""), "en", { sensitivity: "base" }); });
        body = '<div class="fop-field"><label class="fop-label" for="fbz-m-name">Route name</label>' +
          '<input class="fop-input" id="fbz-m-name" data-cell="m-name" maxlength="80" value="' + esc(nameIn) + '"></div>' +
          (assign ? '<div class="fop-field"><label class="fop-label" for="fbz-m-who">Assign to</label>' +
            '<select class="fop-input" id="fbz-m-who" data-cell="m-who"><option value="">Pick a rep</option>' +
            reps.map(function (o) { return '<option value="' + esc(String(o.id)) + '"' + (String(m.who || "") === String(o.id) ? " selected" : "") + ">" + esc(o.name || "Owner " + o.id) + "</option>"; }).join("") +
            "</select></div>" +
            '<p class="fop-muted fbz-mnote">They get their own copy in Sales Blitz under Routes, marked as assigned by you. Your route stays as it is, and changes either of you make later stay apart.</p>'
            : '<p class="fop-muted fbz-mnote">' + esc(driveText(snapshot())) + ". Saves the start, end and via points, the filters, which stops are ticked and the drive's order. Sales figures load fresh each time you open it.</p>") +
          err +
          '<div class="fop-row fop-row--end"><button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="modal-close">Cancel</button>' +
          '<button type="button" class="fop-btn fop-btn--sm" data-action="modal-ok"' + (m.busy ? " disabled" : "") + ">" +
          (m.busy ? (assign ? "Assigning…" : "Saving…") : assign ? "Assign" : "Save") + "</button></div>";
      }
      host.innerHTML = '<div class="fop-modal fbz-modal" role="dialog" aria-modal="true" aria-labelledby="fbz-m-title">' +
        '<div class="fop-modal__box ' + (wide ? "fbz-modal__box--routes" : "fop-modal__box--sm") + '">' +
        '<h2 class="fop-h2" id="fbz-m-title">' + esc(title) + "</h2>" + body + "</div></div>";
    }
    // Save (new or over the open route), Save as, or Assign.
    function submitModal() {
      var m = modal;
      if (!m || m.busy) return;
      var nameEl = cell("m-name"), whoEl = cell("m-who");
      m.name = nameEl ? nameEl.value : "";
      if (whoEl) m.who = whoEl.value;
      var name = String(m.name || "").replace(/\s+/g, " ").trim();
      if (!name) { m.error = "Give the route a name."; paintModal(); return; }
      if (m.kind === "assign" && !m.who) { m.error = "Pick who to assign the route to."; paintModal(); return; }
      if (!m.src && !canSave()) { m.error = "Wait for the drive to finish loading, then try again."; paintModal(); return; }
      var snap = m.src ? m.src.data : snapshot();
      var body = m.kind === "assign"
        ? { action: "assign", owner_id: m.who, name: name, data: snap, source_route_id: m.src ? m.src.id : st.saved && st.saved.mine ? st.saved.id : "" }
        : { action: "save", name: name, data: snap, route_id: m.kind === "save" && st.saved && st.saved.mine ? st.saved.id : "" };
      m.busy = true; m.error = "";
      paintModal();
      postJson(BLITZ_ROUTE_SAVE_API, body).then(function (d) {
        var r = d.route || {};
        if (m.kind === "assign") {
          closeModal();
          toast("Assigned to " + (r.owner_name || "the rep") + ". It is in their Routes list.");
          return;
        }
        var keepAssigned = m.kind === "save" && st.saved && st.saved.mine && String(st.saved.id) === String(r.route_id);
        st.saved = { id: r.route_id, name: r.name || name, mine: true, assignedBy: keepAssigned ? st.saved.assignedBy : "", ownerName: "", sig: sigOf(snap) };
        closeModal();
        syncUrl(); paintSaved();
        toast("Saved " + (r.name || name) + ".");
      }).catch(function (err) {
        if (modal !== m) return;
        m.busy = false; m.error = err.message || "The route could not be saved.";
        paintModal();
      });
    }
    // Save on the open route of your own saves straight over it.
    function quickSave() {
      if (!canSave()) return;
      if (!st.saved || !st.saved.mine) { openModal("save"); return; }
      var snap = snapshot(), s = st.saved;
      postJson(BLITZ_ROUTE_SAVE_API, { action: "save", route_id: s.id, name: s.name, data: snap }).then(function () {
        if (st.saved === s) { s.sig = sigOf(snap); paintSaved(); }
        toast("Saved " + s.name + ".");
      }).catch(function (err) { toast(err.message || "The route could not be saved."); });
    }
    function routeAction(act, b) {
      var id = b.getAttribute("data-id");
      var m = modal;
      if (act === "routes") openModal("routes");
      else if (act === "route-save") quickSave();
      else if (act === "route-save-as") openModal("save-as");
      else if (act === "route-assign") openModal("assign");
      else if (act === "modal-close") closeModal();
      else if (act === "modal-ok") submitModal();
      else if (act === "route-open") {
        if (isDirty() && !window.confirm("Open another route? Your unsaved changes to " + st.saved.name + " will be lost.")) return;
        openRoute(id, false);
      }
      else if (act === "route-new") {
        if (isDirty() && !window.confirm("Start a new route? Your unsaved changes to " + st.saved.name + " will be lost.")) return;
        closeModal();
        st.saved = null; st.restore = null; st.points = []; st.order = null; st.all = false; st.off = {}; st.picked = "";
        paintSaved(); pointsChanged();
      }
      else if (!m || m.kind !== "routes") return;
      else if (act === "rename") { m.edit = id; m.del = ""; paintModal(); var inp = cell("rename-in"); if (inp) { inp.focus(); inp.select(); } }
      else if (act === "rename-cancel") { m.edit = ""; paintModal(); }
      else if (act === "delete") { m.del = id; m.edit = ""; paintModal(); }
      else if (act === "delete-cancel") { m.del = ""; paintModal(); }
      else if (act === "route-tab") { m.tab = id === "old" ? "old" : "active"; m.edit = ""; m.del = ""; m.error = ""; paintModal(); }
      else if (act === "route-archive" || act === "route-restore") {
        // No confirm: an archived route is one click from coming back.
        m.busyId = id; m.busyAct = "archive"; m.error = ""; paintModal();
        postJson(BLITZ_ROUTE_SAVE_API, { action: act === "route-archive" ? "archive" : "restore", route_id: id }).then(function () {
          if (modal !== m) return;
          m.busyId = ""; loadRouteList(); paintModal();
        }).catch(function (err) {
          if (modal !== m) return;
          m.busyId = ""; m.error = err.message || "That did not work. Try again.";
          paintModal();
        });
      }
      else if (act === "route-row-assign") {
        // Assign a saved route from the list: its saved data, not the drive on screen.
        m.busyId = id; m.busyAct = "assign"; m.error = ""; paintModal();
        getJson(BLITZ_ROUTES_API, { id: id }, LOAD_TIMEOUT_MS).then(function (d) {
          if (modal !== m) return;
          var r = d.route || {};
          if (!r.data) throw new Error("This route could not be loaded.");
          openModal("assign", { id: r.route_id, name: r.name || "", data: r.data });
        }).catch(function (err) {
          if (modal !== m) return;
          m.busyId = ""; m.error = err.message || "This route could not be loaded.";
          paintModal();
        });
      }
      else if (act === "rename-ok" || act === "delete-ok") {
        var del = act === "delete-ok";
        var nm = del ? "" : String((cell("rename-in") || {}).value || "").replace(/\s+/g, " ").trim();
        if (!del && !nm) { m.error = "Give the route a name."; paintModal(); return; }
        b.disabled = true;
        postJson(BLITZ_ROUTE_SAVE_API, del ? { action: "delete", route_id: id } : { action: "rename", route_id: id, name: nm }).then(function () {
          if (st.saved && String(st.saved.id) === id) {
            if (del) st.saved = null; else st.saved.name = nm;
            syncUrl(); paintSaved();
          }
          if (modal !== m) return;
          m.edit = ""; m.del = ""; m.error = "";
          loadRouteList(); paintModal();
        }).catch(function (err) {
          if (modal !== m) return;
          m.error = err.message || "That did not work. Try again.";
          paintModal();
        });
      }
    }

    // ── Google Maps links ──
    function seqName(x) { return x.type === "stop" ? "stop " + x.n : x.type === "via" ? "via " + x.via : x.type; }
    function seqQuery(x, plain) {
      var r = x.rows && x.rows[0];
      var m = r && !plain && r.address && r.city ? cuMapAddress(r) : "";
      var a = m && !/p\.?\s*o\.?\s*box/i.test(m) ? m.replace(/\|/g, " ") : "";
      return a || bzPt(x);
    }
    function mapLinks(seq) {
      var out = [];
      for (var i = 0; i < seq.length - 1; i += BZ_LINK_STOPS) {
        var part = seq.slice(i, i + BZ_LINK_STOPS + 1);
        var make = function (plain) {
          var u = GMAPS_DIR + "&origin=" + encodeURIComponent(seqQuery(part[0], plain)) +
            "&destination=" + encodeURIComponent(seqQuery(part[part.length - 1], plain));
          if (part.length > 2) u += "&waypoints=" + encodeURIComponent(part.slice(1, -1).map(function (x) { return seqQuery(x, plain); }).join("|"));
          return u;
        };
        var url = make(false);
        if (url.length > 2000) url = make(true);   // Google Maps URLs stop at 2,048 characters
        var a = seqName(part[0]), b = seqName(part[part.length - 1]);
        // short: the chip's text, "Start – 10", "10 – 20", "30 – End".
        var sh = function (x) { return x.type === "stop" ? String(x.n) : x.type === "via" ? "Via " + x.via : x.type === "start" ? "Start" : "End"; };
        out.push({ url: url, label: a.charAt(0).toUpperCase() + a.slice(1) + " to " + b, short: sh(part[0]) + " – " + sh(part[part.length - 1]) });
      }
      return out;
    }

    // ── Rendering ──
    // One owner dropdown, no My / All switch (2026-12-03, on request): All
    // owners (the default), My customers, No owner, then every owner A to Z.
    // Several can be ticked (2026-12-06, on request): the list stays open
    // while ticking (select[data-multi] in dropdown.js) and the drive is
    // asked for again once it closes. The closed face names the pick.
    function paintWho() {
      var sel = cell("who");
      if (window.FbDropdown && FbDropdown.isOpen(sel)) return;   // mid-tick: leave the ticks alone
      var list = (st.owners || []).filter(function (o) { return !CU_OWNER_HIDDEN.hasOwnProperty(o.id); })
        .slice().sort(function (a, b) { return String(a.name || "").localeCompare(String(b.name || ""), "en", { sensitivity: "base" }); });
      // An ?owner_id= from the URL before the list arrives still shows as picked.
      st.who.forEach(function (t) {
        if (t !== "mine" && t !== "none" && !list.some(function (o) { return o.id === t; })) list.unshift({ id: t, name: "Owner " + t });
      });
      var on = function (v) { return st.who.indexOf(v) !== -1 ? "1" : "0"; };
      // Ticked owners first, A to Z, then the rest (2026-12-07, on request:
      // "when an owner is checked, it should come to the top of the list").
      // Under All owners / My customers / No owner, which keep their places.
      // Redrawn only while the list is closed, so nothing jumps mid-tick.
      list = list.filter(function (o) { return on(String(o.id)) === "1"; }).concat(list.filter(function (o) { return on(String(o.id)) !== "1"; }));
      var face = !st.who.length ? "All owners" : st.who.length === 1 ? whoName(st.who[0]) : whoName(st.who[0]) + " +" + (st.who.length - 1);
      var html = '<option value="" data-face hidden selected>' + esc(face) + "</option>" +
        '<option value="all" data-multi-all data-on="' + (st.who.length ? "0" : "1") + '">All owners</option>' +
        '<option value="mine" data-on="' + on("mine") + '">My customers</option><option value="none" data-on="' + on("none") + '">No owner</option>' +
        list.map(function (o) { return '<option value="' + esc(o.id) + '" data-on="' + on(String(o.id)) + '">' + esc(o.name) + "</option>"; }).join("");
      if (sel.getAttribute("data-html") !== html) { sel.innerHTML = html; sel.setAttribute("data-html", html); }
      sel.value = "";
      sel.title = st.who.length > 1 ? st.who.map(whoName).join(", ") : "Whose accounts to list";
      sel.classList.toggle("fcu-owner--on", st.who.length > 0);
    }
    function render() {
      root.querySelectorAll("[data-width]").forEach(function (b) { b.setAttribute("aria-pressed", String(Number(b.getAttribute("data-width")) === st.width)); });
      root.querySelectorAll("[data-kind]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-kind") === st.kind)); });
      paintWho();
      var warn = cell("warn");
      var warnings = (st.data && st.data.warnings) || [];
      warn.hidden = !warnings.length;
      warn.textContent = warnings.join(" ");
      cell("fresh").textContent = st.data && st.data.refreshed_at ? "Sales as of " + cuDate(st.data.refreshed_at, true) : "";
      cell("ignored").textContent = st.data && !st.loading && !st.data.all ? bzPlural(st.ignored || 0, "account", "accounts") + " left out of this drive." : "";
      paintSaved();   // the Save button and "Unsaved changes" follow every change
      renderSide();
      sizeTop();
      sizeHead();
      paintMap();
    }
    // The "Show all customers" button names the owner picked (2026-12-03, on
    // request: "Show all of Dave's customers"), by first name.
    function showAllLabel() {
      if (st.who.length > 1) return "Show all customers for these owners";
      var w = st.who[0] || "";
      if (w === "none") return "Show all customers with no owner";
      if (w === "mine") return "Show all of my customers";
      if (w) {
        var o = (st.owners || []).filter(function (x) { return String(x.id) === w; })[0];
        var first = o && String(o.name || "").trim().split(/\s+/)[0];
        return first ? "Show all of " + first + "'s customers" : "Show all of this owner's customers";
      }
      return "Show all customers";
    }
    function renderSide() {
      var d = st.data;
      var say = cell("say"), totals = cell("totals"), links = cell("links");
      if (st.loading || st.error || !d) {
        say.innerHTML = ""; totals.innerHTML = ""; links.innerHTML = "";
        cell("count").textContent = "";
        if (st.loading) frame.innerHTML = '<div class="fop-center"><div class="fop-spinner"></div><div>' + (st.all && st.points.length < 2 ? "Loading customers…" : "Finding the drive and who is on it…") + "</div></div>";
        else if (st.error) frame.innerHTML = '<div class="fcu-empty-state"><div class="fop-alert fop-alert--error">' + esc(st.error) + "</div>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="retry">Try again</button></div>';
        else frame.innerHTML = '<div class="fcu-empty-state">' + lucideIcon("route") + "<div>" +
          // The start has no row of its own until there is a drive.
          (st.points.length === 1 ? "<b>Start:</b> " + esc(st.points[0].label || bzPt(st.points[0]).replace(",", ", ")) +
            ' <button type="button" class="fbz-ptrm" data-rm-point="0" aria-label="Remove the start">' + lucideIcon("x") + "</button><br>Now pick where the drive ends."
            : "Pick where the drive starts: " + (GMAPS_JS_KEY ? "click the map, or type an address above." : "type an address above.")) +
          '</div><div class="fop-muted">Then every customer and prospect near the drive is listed here.</div>' +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="show-all" title="List the customers for the owner picked above, without a drive">' + esc(showAllLabel()) + "</button></div>";
        return;
      }
      var allMode = !!d.all;   // "Show all customers": no drive, so no stops, ticks or distances
      var rows = visible();
      // A ticked customer from "not along the route" is part of the drive:
      // it moves up out of that section to where it falls on the drive
      // (2026-12-03, on request: a numbered row left among the grey ones was
      // hard to follow). Unticked ones stay under the heading.
      if (!allMode && rows.some(function (r) { return r.extra; })) {
        var topRows = [], restRows = [];
        rows.forEach(function (r, i) { (r.extra && st.off[r.hs_id] ? restRows : topRows).push({ r: r, i: i }); });
        topRows.sort(function (a, b) { return (Number(a.r.along_miles) || 0) - (Number(b.r.along_miles) || 0) || a.i - b.i; });
        rows = topRows.concat(restRows).map(function (o) { return o.r; });
      }
      var on = ticked();
      var plan = planned();
      var seq = plan.seq;
      var stops = seq.filter(function (x) { return x.type === "stop"; });
      var customers = on.filter(function (r) { return r.kind === "customer"; }).length;
      var cities = [], seen = {};
      stops.forEach(function (x) {
        var r = x.rows[0];
        var c = [String(r.city || "").trim(), String(r.state || "").trim()].filter(Boolean).join(", ");
        if (c && !seen[c.toLowerCase()]) { seen[c.toLowerCase()] = 1; cities.push(c); }
      });
      // Shown as "Belle Plaine · Wichita": title case, and the state only
      // when the drive crosses more than one.
      var states = {};
      cities.forEach(function (c) { states[c.split(", ")[1] || ""] = 1; });
      var oneState = Object.keys(states).length < 2;
      var cityNames = cities.map(function (c) {
        var p = c.split(", ");
        var name = p[0].toLowerCase().replace(/(^|[\s\-.'])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
        return oneState || !p[1] ? name : name + ", " + p[1];
      });
      var extraCount = rows.filter(function (r) { return r.extra; }).length;
      cell("count").textContent = allMode ? bzPlural(rows.length, "customer", "customers")
        : bzPlural(rows.length - extraCount, "customer", "customers") + " within " + d.width + " mi" +   // never "companies" (2026-12-03, on request)
          (extraCount ? ", " + extraCount.toLocaleString("en-US") + " not along the route" : "");
      say.innerHTML = allMode
        ? "<b>" + bzPlural(rows.length, "customer", "customers") + "</b>" +
          (st.who.length > 1 ? " for these owners" : st.who[0] === "mine" ? " of yours" : st.who[0] === "none" ? " with no owner" : st.who[0] ? " for this owner" : "") +
          ", highest sales first." +
          '<span class="fbz-say__cities">Pick where a drive starts and ends' + (GMAPS_JS_KEY ? " (click the map, or type an address above)" : " (type an address above)") + " to plan stops.</span>"
        : stops.length
        ? "You have <b>" + bzPlural(stops.length, "stop", "stops") + "</b> to make along the way (" +
          bzPlural(customers, "customer", "customers") + ", " + bzPlural(on.length - customers, "prospect", "prospects") + ")." +
          (cities.length ? '<span class="fbz-say__cities">Through <b>' + bzPlural(cities.length, "city", "cities") + "</b>: " +
            esc(cityNames.slice(0, 14).join(" · ")) + (cities.length > 14 ? " and " + (cities.length - 14) + " more" : "") + "</span>" : "")
        : "No stops are ticked along this drive.";
      // legs[i] is the drive into seq[i + 1].
      var legs = plan.legs;
      var tooMany = seq.length > BZ_LEG_POINTS;
      var sum = function (k) { return on.reduce(function (a, r) { return a + (Number(r[k]) || 0); }, 0); };
      // sub: a quieter second figure after the value (the miles of a drive).
      var tile = function (l, v, tip, sub) { return '<div class="frp-tile"' + (tip ? ' title="' + esc(tip) + '"' : "") + '><span class="frp-tile__l">' + esc(l) + '</span><span class="frp-tile__v">' + esc(v) + (sub ? ' <small>' + esc(sub) + "</small>" : "") + "</span></div>"; };
      var places = {};
      if (allMode) rows.forEach(function (r) { places[bzKey(r)] = 1; });
      // With a departure time (2026-12-07): traffic in the tip, and when the
      // drive ends (driving only, no time spent at the stops).
      var trafficTip = function (src) { return src.traffic ? ", with traffic, leaving " + bzClock(new Date(departBase(src.asked_at))) : ", without traffic"; };
      var driveSub = function (miles, secs, src) {
        return [bzMiles(miles), src.traffic ? "arrive " + bzClock(new Date(departBase(src.asked_at) + secs * 1000)) : ""].filter(Boolean).join(" · ");
      };
      totals.innerHTML = allMode
        ? tile("Customers", rows.length.toLocaleString("en-US"), "Customers listed with the filters above") +
          tile("Places", Object.keys(places).length.toLocaleString("en-US"), "Accounts at the same street address count as one place") +
          tile("TY YTD", rpMoney(sum("ty_ytd")), "This year's invoiced sales of the listed customers") +
          tile("LY full", rpMoney(sum("ly_full")), "Last year's invoiced sales of the listed customers")
        : tile("Stops", String(stops.length), bzPlural(on.length, "account", "accounts") + " at " + bzPlural(stops.length, "place", "places")) +
        // One drive tile (2026-12-03, on request): the straight drive until
        // the stops are planned, then the drive with every stop in its
        // place. Working, too many stops and errors show in the action row.
        (legs ? tile("With every stop", bzDur(st.legs.total_seconds), "Driving to each ticked stop's street address, " +
            (st.legsMode === "keep" ? "in the list's order" : "in Google's order") + trafficTip(st.legs), driveSub(st.legs.total_miles, st.legs.total_seconds, st.legs))
          : tile("Straight drive", bzDur(d.route.seconds), "Start to end through the via points, no stops" + trafficTip(d), driveSub(d.route.miles, d.route.seconds, d))) +
        tile("TY YTD", rpMoney(sum("ty_ytd")), "This year's invoiced sales of the ticked accounts") +
        tile("LY full", rpMoney(sum("ly_full")), "Last year's invoiced sales of the ticked accounts");
      var ml = stops.length ? mapLinks(seq) : [];
      // Plan the drive (street addresses), then the Google Maps links. After
      // a drag the drive is timed in the list's order ("Your order"), and
      // Optimize is still there to let Google reorder it.
      var optBtn = '<button type="button" class="fop-btn fop-btn--sm" data-action="plan" title="Routes the ticked stops by street address: best order, drive times, and pins at the real addresses">Optimize</button>';
      var planHtml = !stops.length ? ""
        : st.legsLoading ? '<button type="button" class="fop-btn fop-btn--sm" disabled>' + (st.legsMode === "keep" ? "Timing the drive…" : "Optimizing…") + "</button>"
        : legs && st.legsMode !== "keep" ? '<span class="fbz-done" title="' + esc("Routed by street address, in Google's order." +
            (plan.zip ? " " + bzPlural(plan.zip, "stop has", "stops have") + " no usable street address and " + (plan.zip === 1 ? "uses" : "use") + " the ZIP code's centre." : "")) + '">' +
            "Optimized" + (plan.zip ? " · " + plan.zip + " by ZIP" : "") + "</span>"
        : tooMany ? '<span class="fbz-links__l fbz-links__note">Tick ' + (BZ_LEG_POINTS - 2) + " or fewer stops to optimize the drive (" + stops.length.toLocaleString("en-US") + " now). Narrow it with My customers, a sales minimum or a thinner corridor.</span>"
        : (legs ? '<span class="fbz-done" title="Drive times for the stops in the order of the list, by street address. Optimize lets Google reorder them.">Your order</span>' : "") +
          optBtn + (st.legsError ? '<span class="fbz-links__l fbz-links__note">' + esc(st.legsError) + "</span>" : "");
      links.innerHTML = planHtml + (ml.length
        // No "Google Maps" label at all (2026-12-03, on request); each
        // chip's title still says it opens in Google Maps.
        ? '<span class="fbz-chips">' + ml.map(function (l) {
            return '<a class="fop-btn fop-btn--ghost fop-btn--sm" target="_blank" rel="noopener" href="' + esc(l.url) + '" title="' + esc(l.label + ", opens in Google Maps") + '">' +
              esc(ml.length > 1 ? l.short : "Open route") + EXT_ICON + "</a>";
          }).join("") + "</span>" +
          '<button type="button" class="fop-btn fop-btn--ghost fop-btn--sm" data-action="copy-links" title="Copy ' + (ml.length > 1 ? "all " + ml.length + " links" : "the link") + '">Copy</button>'
        : "") +
        // The owner's other customers, on request (see placeExtras()).
        // Only on a drive (a start and an end): never in "Show all customers".
        // Always listed on a drive since 2026-12-07 (on request: "get rid of
        // the show/hide customers not along the route button and just always
        // show them"), so only a note while they load.
        (!allMode && st.extraLoading ? '<span class="fbz-links__l fbz-links__note">Loading customers not along the route…</span>' : "") +
        (st.extraError ? '<span class="fbz-links__l fbz-links__note">' + esc(st.extraError) + "</span>" : "");
      // hs_id → its stop number and the drive into that stop.
      var info = {};
      seq.forEach(function (x, i) {
        if (x.type !== "stop") return;
        x.rows.forEach(function (r, j) { info[r.hs_id] = { n: x.n, first: j === 0, leg: legs && i > 0 ? legs[i - 1] : null, how: x.how, partial: x.partial }; });
      });
      if (allMode && !rows.length) {
        frame.innerHTML = '<div class="fcu-empty-state"><div>' + (st.kind === "prospect" ? "Show all customers lists customers only." : "No customers match these filters.") + "</div>" +
          '<div class="fop-muted">' + (st.kind === "prospect" ? "Switch to All or Customers, or pick a start and an end to see the prospects near a drive." : "Try another owner or a lower sales minimum.") + "</div></div>";
        return;
      }
      // The list (2026-12-07, on request): the drive in order, the start,
      // end and via points among the stops as rows of their own, so the
      // whole drive reads top to bottom and can be dragged into another
      // order (the six dots left of the tick boxes; see dropMove()). An
      // unticked row sits after the stop or point it follows along the
      // drive; unticked rows from "not along the route" stay last, under
      // their heading.
      var entries = [];
      if (allMode) entries = rows.map(function (r) { return { r: r }; });
      else {
        var after = seq.map(function () { return []; }), tail = [];
        var tailAnchor = seq.length > 1 ? seq[seq.length - 2].key : "";
        rows.forEach(function (r) {
          if (info[r.hs_id]) return;   // ticked: drawn with its stop
          if (r.extra) { tail.push(r); return; }
          var a = Number(r.along_miles) || 0, best = 0, bestAlong = -Infinity;
          seq.forEach(function (x, i) {
            if (x.type === "end") return;
            var xa = x.type === "start" ? -1 : Number(x.along) || 0;
            if (xa <= a && xa >= bestAlong) { bestAlong = xa; best = i; }
          });
          after[best].push(r);
        });
        seq.forEach(function (x, i) {
          var leg = legs && i > 0 ? legs[i - 1] : null;
          if (x.type !== "stop") entries.push({ pt: x, leg: leg });
          else x.rows.forEach(function (r) { entries.push({ r: r, key: x.key }); });
          after[i].forEach(function (r) { entries.push({ r: r, anchor: x.key }); });
        });
        tail.forEach(function (r) { entries.push({ r: r, anchor: tailAnchor }); });
      }
      if (!entries.some(function (e) { return e.r; }) && !st.points.length) {
        frame.innerHTML = '<div class="fcu-empty-state"><div>No customers match these filters.</div></div>';
        return;
      }
      // The tick-all box covers the drive's own rows only, never the
      // customers added from off the route.
      var allOn = rows.every(function (r) { return r.extra || !st.off[r.hs_id]; });
      var sepDone = false;
      var empty = '<span class="fcu-empty">--</span>';
      var grip = '<span class="fbz-grip__h" title="Drag to reorder">' + lucideIcon("gripVertical") + "</span>";
      // The header row is drawn twice: in the bar above the list, which
      // sticks to the top of the window (sizeHead()), and as a flat row
      // (.fbz-ghost) in the list's own table, which only sets the column widths.
      var headRow = function (ghost) { return "<tr>" +
        (allMode ? "" : '<th class="fbz-grip" aria-hidden="true"></th><th class="fbz-check">' + (ghost ? "" : '<input type="checkbox" data-check-all aria-label="Tick every stop"' + (allOn ? " checked" : "") + ">") + "</th>" +
        '<th class="fop-num" data-tip="The order you reach it on the drive (by ZIP code until the drive is optimized or dragged into order)">#</th>') + "<th>Customer</th><th>Address</th><th>Owner</th>" +
        '<th class="fop-num" data-tip="Invoiced sales this year to date">TY YTD</th>' +
        '<th class="fop-num" data-tip="Invoiced sales last year to the same date">LY YTD</th>' +
        '<th class="fop-num" data-tip="Invoiced sales for all of last year">LY full</th>' +
        '<th data-tip="Date of the most recent invoiced order">Last order</th>' +
        (allMode ? "" : '<th class="fop-num" data-tip="Straight-line miles from the drive to the centre of its ZIP code">Off route</th>' +
        '<th class="fop-num" data-tip="Drive from the stop before it (or from the start)">Drive from previous</th>') +
        '<th class="fcu-fill" aria-hidden="true"></th></tr>'; };
      var legHtml = function (leg, how, partial) {
        return esc(bzDur(leg.seconds)) + ' <span class="fop-muted">' + esc(bzMiles(leg.miles)) + "</span>" +
          (how === "zip" ? ' <span class="fop-muted" title="No usable street address: routed to the centre of its ZIP code">ZIP</span>'
            : partial ? ' <span class="fop-muted" title="Google matched only part of this address, so check it">?</span>' : "");
      };
      // A start, end or via point. The start and end stay first and last;
      // via points drag like stops.
      var pointRow = function (e) {
        var x = e.pt, via = x.type === "via";
        return '<tr class="fbz-ptrow fbz-ptrow--' + x.type + '" data-key="' + esc(x.key) + '" data-pt-i="' + x.pi + '"' + (via ? ' data-drag="1"' : "") + ">" +
          '<td class="fbz-grip">' + (via ? grip : "") + '</td><td class="fbz-check"></td>' +
          '<td class="fop-num"><span class="fbz-ptbadge">' + esc(pointLetter(x.pi)) + "</span></td>" +
          '<td class="fbz-name"><div class="fbz-ptcell"><b class="fbz-ptname">' + esc(pointName(x.pi)) + "</b>" +
          '<span class="fbz-namecell__t">' + esc(x.label || "Pin on the map") + "</span>" +
          '<button type="button" class="fbz-ptrm" data-rm-point="' + x.pi + '" aria-label="Remove ' + esc(pointName(x.pi)) + '" title="Remove ' + esc(pointName(x.pi)) + '">' + lucideIcon("x") + "</button></div></td>" +
          '<td class="fop-muted">' + esc(bzPt(x).replace(",", ", ")) + "</td><td></td><td></td><td></td><td></td><td></td><td></td>" +
          '<td class="fop-num">' + (e.leg ? legHtml(e.leg, "", false) : x.type === "start" ? "" : st.legsLoading ? '<span class="fop-muted">…</span>' : "") + "</td>" +
          '<td class="fcu-fill" aria-hidden="true"></td></tr>';
      };
      cell("headbar").firstChild.innerHTML = '<table class="fcu-grid fbz-grid fbz-grid--head"><thead>' + headRow(false) + "</thead></table>";
      // A chip slot (id, AG / LP, Bill / Ship) that no row in the list fills
      // takes no room (2026-12-07, reported: with only prospects, Ship sat
      // far right of the tick box behind two empty slots). Slots any row
      // fills still line up down the list.
      var slotOn = {
        id: rows.some(function (r) { return !!r.e_customer_id; }),
        kind: rows.some(function (r) { return !!cuKind(r.name); }),
        flag: rows.some(function (r) { return !!cuFlagPills(r.billto_shipto_flag); }),
      };
      var nameCols = [slotOn.id ? "58px" : "", slotOn.kind ? "30px" : "", slotOn.flag ? "44px" : "", "72px", "250px"].filter(Boolean).join(" ");
      frame.innerHTML = '<table class="fcu-grid fbz-grid" style="--fbz-namecols: ' + nameCols + '"><thead class="fbz-ghost" aria-hidden="true">' + headRow(true) + "</thead><tbody>" +
        entries.map(function (e) {
          if (e.pt) return pointRow(e);
          var r = e.r;
          var x = info[r.hs_id];
          var drive = !x ? "" : !x.first ? '<span class="fop-muted">same stop</span>'
            : x.leg ? legHtml(x.leg, x.how, x.partial)
            : (st.legsLoading ? '<span class="fop-muted">…</span>' : empty);
          var name = cuShortName(r.name) || r.name || "--";
          var nameHtml = r.e_customer_id
            ? '<a class="fcu-link" data-cust="' + esc(r.hs_id) + '" target="_blank" rel="noopener" href="' + esc(opBase() + "customers/?q=" + encodeURIComponent("." + r.e_customer_id) + "&owner=all") + '" title="' + esc(r.name) + '">' + esc(name) + "</a>"
            : '<span title="' + esc(r.name) + '">' + esc(name) + "</span>";
          var money = function (v) { return v ? esc(rpMoney(v)) : empty; };
          var sep = "";
          if (r.extra && !x && !sepDone) {
            sepDone = true;
            sep = '<tr class="fbz-sep"><td colspan="20">Not along the route, closest to the drive first</td></tr>';
          }
          // Ticked rows carry their stop's key, unticked ones the stop or
          // point they sit after (dropping onto them puts a row there).
          var dragAttrs = allMode ? "" : ' data-drag="1"' + (x ? ' data-key="' + esc(e.key) + '"' : ' data-ukey="' + esc(bzKey(r)) + '" data-anchor="' + esc(e.anchor || "") + '"');
          return sep + '<tr data-hs="' + esc(r.hs_id) + '"' + dragAttrs + ' class="' + (x || allMode ? "" : "fbz-off") + (st.picked === r.hs_id ? " fcu-picked" : "") + '">' +
            (allMode ? "" : '<td class="fbz-grip">' + grip + '</td><td class="fbz-check"><input type="checkbox" data-check="' + esc(r.hs_id) + '" aria-label="Stop at ' + esc(name) + '"' + (x ? " checked" : "") + "></td>" +
            '<td class="fop-num">' + (x ? x.n : "") + "</td>") +
            // The Customers table's fixed slots (id, AG / LP, Bill / Ship;
            // 2026-12-03, on request), then Customer / Prospect and PH, so
            // the chips line up down the list.
            '<td class="fbz-name"><div class="fbz-namecell">' +
            (slotOn.id ? '<span class="fcu-slot fcu-slot--id">' + cuIdPill(r.e_customer_id) + "</span>" : "") +
            (slotOn.kind ? '<span class="fcu-slot fcu-slot--kind">' + cuKindPill(cuKind(r.name)) + "</span>" : "") +
            (slotOn.flag ? '<span class="fcu-slot fcu-slot--flag">' + cuFlagPills(r.billto_shipto_flag) + "</span>" : "") +
            '<span class="fcu-slot fbz-slot--type"><span class="fcu-pill fbz-pill--' + r.kind + '">' + (r.kind === "prospect" ? "Prospect" : "Customer") + "</span></span>" +
            // PH comes after the name (2026-12-03, on request), so names
            // need no empty slot in front of them.
            '<span class="fbz-namecell__end"><span class="fbz-namecell__t">' + nameHtml + "</span>" +
            (/(^|;)(Parts|Equipment) Prospect(;|$)/.test(r.ph_type || "") ? '<span class="fcu-slot fbz-slot--ph"><span class="fcu-pill fbz-pill--ph" title="Project Harvest: ' + esc(r.ph_type) + '">PH</span></span>' : "") +
            "</span></div></td>" +
            "<td>" + (esc([r.address, r.city, r.state].filter(Boolean).join(", ")) || empty) + "</td>" +
            "<td>" + (esc(r.owner_name) || empty) + "</td>" +
            '<td class="fop-num">' + money(r.ty_ytd) + '</td><td class="fop-num">' + money(r.ly_ytd) + '</td><td class="fop-num">' + money(r.ly_full) + "</td>" +
            "<td>" + (r.last_order_date ? esc(cuDate(r.last_order_date)) : empty) + "</td>" +
            (allMode ? "" : '<td class="fop-num">' + esc(bzMiles(r.off_route_miles)) + "</td>" +
            '<td class="fop-num">' + drive + "</td>") +
            '<td class="fcu-fill" aria-hidden="true"></td></tr>';
        }).join("") + "</tbody></table>" +
        (!allMode && !rows.length ? '<div class="fcu-empty-state fbz-none"><div>' + esc(noRowsText(d)) + "</div></div>" : "");
    }
    // Under the start and end rows when no customer is near the drive. Only
    // what can still be tried (2026-12-03, on request): no "wider corridor"
    // at the widest setting, no "All owners" when already there.
    function noRowsText(d) {
      var tries = [];
      if (d.width < Math.max.apply(null, BZ_WIDTHS)) tries.push("a wider corridor");
      if (st.who.length) tries.push("All owners");
      if (st.min) tries.push("a lower sales minimum");
      var tryText = !tries.length ? "" : " Try " + (tries.length > 1 ? tries.slice(0, -1).join(", ") + " or " : "") + tries[tries.length - 1] + ".";
      return "No " + (st.kind === "prospect" ? "prospects" : "customers") + " within " + d.width + " miles of this drive" +
        (st.who.length > 1 ? " for these owners" : st.who.length ? " for this owner" : "") + "." + tryText;
    }
    // The list is as tall as its rows and the page scrolls (2026-12-03, on
    // request). Its header row sits in a bar above it (.fbz-headbar) that is
    // position: sticky against the page, so it stays put without any
    // scripting on scroll (a scripted offset lagged and bounced). The list
    // scrolls sideways, which is why the header cannot be sticky inside it.
    // sizeHead() copies the list's column widths to the bar and keeps the
    // two scrolled sideways together.
    var headBar = cell("headbar");
    headerTips(headBar);
    function sizeHead() {
      var ghost = frame.querySelector("thead.fbz-ghost");
      headBar.hidden = !ghost;
      frame.classList.toggle("fbz-frame--headed", !!ghost);
      if (!ghost) return;
      var tbl = headBar.querySelector("table");
      if (!tbl) return;
      tbl.style.width = frame.querySelector("table").getBoundingClientRect().width + "px";
      var src = ghost.querySelectorAll("th"), dst = tbl.querySelectorAll("th");
      for (var i = 0; i < src.length && i < dst.length; i++) {
        var w = src[i].getBoundingClientRect().width + "px";
        dst[i].style.width = w; dst[i].style.minWidth = w; dst[i].style.maxWidth = w;
      }
      headBar.firstChild.scrollLeft = frame.scrollLeft;
    }
    frame.addEventListener("scroll", function () { headBar.firstChild.scrollLeft = frame.scrollLeft; }, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(sizeHead).observe(frame);
    else window.addEventListener("resize", sizeHead);

    // ── Map ──
    var gm = null, map = null, infoWin = null, routeLine = null, pointMarkers = [], stopMarkers = [], markerByKey = {};
    function stopInfoHtml(list) {
      return '<div class="fbz-info">' + list.map(function (r) {
        // Street on one line, city, state and ZIP on the next, each kept
        // whole (2026-12-03, on request).
        var street = [r.address, r.address2].filter(Boolean).join(", ");
        var cityLine = [r.city, [r.state, r.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        var addrHtml = [street, cityLine].filter(Boolean).map(function (s) { return '<span class="fbz-info__l">' + esc(s) + "</span>"; }).join("");
        // Bottom row (2026-12-03, on request): the Customer / Prospect
        // chip (it used to trail the name) and, on a drive, a small button
        // that ticks or unticks this account (see the map's click listener).
        var onDrive = !!(st.data && st.data.route);
        var foot = '<div class="fbz-info__foot"><span class="fbz-info__kind fbz-info__kind--' + (r.kind === "prospect" ? "prospect" : "customer") + '">' +
          (r.kind === "prospect" ? "Prospect" : "Customer") + "</span>" +
          (onDrive ? '<button type="button" class="fbz-info__btn" data-action="toggle-stop" data-hs="' + esc(r.hs_id) + '">' +
            (st.off[r.hs_id] ? "Include in route" : "Remove from route") + "</button>" : "") + "</div>";
        return "<div><b>" + esc(cuShortName(r.name) || r.name) + "</b>" +
          (addrHtml || "<br>") + (r.ty_ytd || r.ly_full ? (addrHtml ? "" : "<br>") + "TY YTD " + esc(rpMoney(r.ty_ytd)) + " · LY " + esc(rpMoney(r.ly_full))
            // Nothing this year or last (2026-12-03, on request): say so in
            // grey. The year is last calendar year, so it rolls over on Jan 1.
            : '<span class="fbz-info__none">No sales since Jan ' + (new Date().getFullYear() - 1) + "</span>") + foot + "</div>";
      }).join("") + "</div>";
    }
    // Google's advanced markers (2026-12-03, on request; the legacy
    // google.maps.Marker is deprecated). Each marker is an HTML element
    // styled in styles.css (.fbz-pt, .fbz-pin). Google anchors a marker's
    // bottom centre on its point; a stop badge is shifted down by half its
    // height in CSS so its centre sits on the point.
    function pinEl(cls, text) {
      var el = document.createElement("div");
      el.className = cls;
      el.innerHTML = "<span>" + esc(text == null ? "" : text) + "</span>";
      return el;
    }
    function markerPos(m) {
      var p = m.position;
      return { lat: typeof p.lat === "function" ? p.lat() : p.lat, lng: typeof p.lng === "function" ? p.lng() : p.lng };
    }
    // Trash can on the map (2026-12-03, on request): drag a start, end or
    // via pin onto it to remove that point. True when the pin overlaps it.
    var trashEl = null;
    function overTrash(m) {
      if (!trashEl || trashEl.hidden || !m.content) return false;
      var a = m.content.getBoundingClientRect(), b = trashEl.getBoundingClientRect();
      if (!b.width || !a.width) return false;
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }
    function paintMap() {
      if (!map) return;
      var AM = gm.marker.AdvancedMarkerElement;
      pointMarkers.forEach(function (m) { m.map = null; });
      pointMarkers = st.points.map(function (p, i) {
        var m = new AM({
          map: map, position: { lat: p.lat, lng: p.lng }, gmpDraggable: true, zIndex: 1000,
          content: pinEl("fbz-pt", pointLetter(i)), title: pointName(i) + " (drag to move)",
        });
        // The trash can lights up while the pin is over it; a drop there
        // removes the point instead of moving it.
        function hot() { if (trashEl) trashEl.classList.toggle("fbz-trash--hot", overTrash(m)); }
        // Pointer moves are watched on the window as well, in case Google
        // sends no gmp-drag while the pin moves.
        m.addEventListener("gmp-dragstart", function () {
          if (trashEl) { trashEl.hidden = false; trashEl.classList.add("fbz-trash--on"); }
          window.addEventListener("pointermove", hot, true);
        });
        m.addEventListener("gmp-drag", hot);
        m.addEventListener("gmp-dragend", function () {
          window.removeEventListener("pointermove", hot, true);
          var drop = overTrash(m);
          if (trashEl) { trashEl.classList.remove("fbz-trash--on", "fbz-trash--hot"); trashEl.hidden = true; }
          keepPlan();
          if (drop) { st.points.splice(i, 1); pointsChanged(); return; }
          var at = markerPos(m);
          st.points[i] = newPt({ lat: at.lat, lng: at.lng, id: st.points[i].id });
          pointsChanged();
        });
        return m;
      });
      if (routeLine) { routeLine.setMap(null); routeLine = null; }
      stopMarkers.forEach(function (m) { m.map = null; });
      stopMarkers = []; markerByKey = {};
      var d = st.data;
      if (d && !st.loading) {
        // "Show all customers" has no drive (route: null): pins only.
        var path = d.route ? bzDecode(d.route.polyline) : [];
        // After Optimize, the line is the planned drive through every
        // ticked stop (the legs flow's polylines, one per Google request,
        // in drive order), for as long as that plan still matches the
        // ticks (2026-12-03, on request). Otherwise the straight drive.
        if (d.route && planned().legs && st.legs && Array.isArray(st.legs.polylines)) {
          var through = [];
          st.legs.polylines.forEach(function (enc) { if (enc) through = through.concat(bzDecode(enc)); });
          if (through.length > 1) path = through;
        }
        if (d.route) routeLine = new gm.Polyline({ map: map, path: path, strokeColor: BZ_NAVY, strokeOpacity: 0.85, strokeWeight: 5, clickable: false });
        var groups = {}, order = [];
        visible().forEach(function (r) {
          var k = bzKey(r);
          if (!groups[k]) { groups[k] = []; order.push(k); }
          groups[k].push(r);
        });
        // A planned stop sits at its street address. Every other pin only
        // has its ZIP code's centre, so those fan out around it in a spiral
        // (about a third of a mile per ring) instead of hiding each other.
        var placeByKey = {}, fan = {}, numByKey = {};
        planned().seq.forEach(function (x) {
          if (x.type !== "stop") return;
          numByKey[x.key] = x.n;
          if (x.place) placeByKey[x.key] = x.place;
        });
        order.forEach(function (k) {
          var list = groups[k];
          var on = list.some(function (r) { return !st.off[r.hs_id]; });
          var cust = list.some(function (r) { return r.kind === "customer"; });
          var pos = placeByKey[k];
          if (!pos) {
            var c = list[0].lat + "," + list[0].lng;
            var i = fan[c] = (fan[c] || 0) + 1;
            var rad = i === 1 ? 0 : 0.0035 * Math.sqrt(i - 1), ang = (i - 1) * 2.39996;
            pos = { lat: list[0].lat + rad * Math.sin(ang), lng: list[0].lng + rad * Math.cos(ang) / Math.max(0.2, Math.cos(list[0].lat * Math.PI / 180)) };
          }
          // A ticked stop is a numbered badge (its number in the list), gold
          // for a customer and blue for a prospect; an unticked one a small
          // grey dot.
          var isPicked = list.some(function (r) { return r.hs_id === st.picked; });
          var m = new AM({
            map: map, position: pos, zIndex: isPicked ? 20 : on ? 10 : 1, gmpClickable: true,
            // "Show all customers": the grey dot's size, still in its colour (2026-12-03, on request).
            content: pinEl("fbz-pin fbz-pin--" + (!on ? "off" : cust ? "customer" : "prospect") + (d.all ? " fbz-pin--dot" : ""), on && !d.all ? numByKey[k] : ""),
            title: list.map(function (r) { return cuShortName(r.name) || r.name; }).join("\n") + (placeByKey[k] ? "" : d.all ? "\n(placed near its ZIP code's centre)" : "\n(placed near its ZIP code's centre until the drive is planned)"),
          });
          m.addEventListener("gmp-click", function () {
            infoWin.setContent(stopInfoHtml(list));
            infoWin.open({ map: map, anchor: m });
            pick(list[0].hs_id, true);
          });
          stopMarkers.push(m);
          markerByKey[k] = { marker: m, list: list, z: on ? 10 : 1 };
        });
        if (st.fit && path.length) {
          var b = new gm.LatLngBounds();
          path.forEach(function (p) { b.extend(p); });
          map.fitBounds(b, 64);   // room for the start and end pins (a vector map fits tighter than a raster one)
          st.fit = false;
        } else if (st.fit && d.all && stopMarkers.length) {
          var ab = new gm.LatLngBounds();
          stopMarkers.forEach(function (m) { ab.extend(markerPos(m)); });
          map.fitBounds(ab, 64);
          st.fit = false;
        }
      } else if (st.fit && st.points.length === 1) {
        map.panTo({ lat: st.points[0].lat, lng: st.points[0].lng });
      }
    }
    // Highlights a company's row (and scrolls to it when the map was clicked)
    // or pans the map to it (when the row was clicked).
    function pick(hsId, fromMap) {
      st.picked = hsId;
      frame.querySelectorAll("tr.fcu-picked").forEach(function (tr) { tr.classList.remove("fcu-picked"); });
      var tr = null;
      frame.querySelectorAll("tr[data-hs]").forEach(function (x) { if (x.getAttribute("data-hs") === hsId) tr = x; });
      if (tr) { tr.classList.add("fcu-picked"); if (fromMap) tr.scrollIntoView({ block: "center" }); }
      // The picked company's pin goes in front of pins that overlap it
      // (2026-12-03, on request: picking stop 2 left stop 3's badge on top).
      Object.keys(markerByKey).forEach(function (k) {
        var e = markerByKey[k];
        e.marker.zIndex = e.list.some(function (r) { return r.hs_id === hsId; }) ? 20 : e.z;
      });
      if (fromMap || !map) return;
      var r = visible().filter(function (x) { return x.hs_id === hsId; })[0];
      var hit = r && markerByKey[bzKey(r)];
      if (!hit) return;
      map.panTo(markerPos(hit.marker));
      infoWin.setContent(stopInfoHtml(hit.list));
      infoWin.open({ map: map, anchor: hit.marker });
    }
    bzLoadMaps().then(function (g) {
      gm = g;
      var c = BRANCH_COORDS[String(user.default_branch || "")];
      var first = st.points[0];
      map = new g.Map(mapEl, {
        center: first ? { lat: first.lat, lng: first.lng } : c ? { lat: c[0], lng: c[1] } : { lat: 39.5, lng: -98.35 },
        zoom: first || c ? 8 : 5, mapTypeControl: false, streetViewControl: false, clickableIcons: false, gestureHandling: "greedy",
        fullscreenControl: false,   // replaced by the "fill the window" button below
        zoomControl: false, cameraControl: false,   // replaced by the + / − pair below
        mapId: GMAPS_MAP_ID,        // advanced markers need a map ID
      });
      infoWin = new g.InfoWindow();
      // A click on the map adds a via point. While a popup is open Google
      // spends that click closing it and fires no map "click" (reported
      // 2026-12-04), so the click is caught here too: a tap (not a drag)
      // on bare map while the popup was open closes it and adds the point
      // at the tapped spot, unless Google's own "click" got there first.
      var tap = { n: 0, x: 0, y: 0, open: false, added: 0 };
      var pxProj = new g.OverlayView();   // only for its pixel to lat/lng projection
      pxProj.onAdd = pxProj.draw = pxProj.onRemove = function () {};
      pxProj.setMap(map);
      var popupOpen = false;
      infoWin.addListener("closeclick", function () { popupOpen = false; });
      infoWin.addListener("close", function () { popupOpen = false; });
      var openPopup = infoWin.open;
      infoWin.open = function () { popupOpen = true; return openPopup.apply(infoWin, arguments); };
      function bareMap(t) {
        return t && t.closest && !t.closest(".gm-style-iw-a, .gm-style-iw-c, .gm-style-iw-t, gmp-advanced-marker, .fbz-ctl, .gmnoprint, .gm-style-cc, button, a");
      }
      mapEl.addEventListener("pointerdown", function (e) {
        tap.n++; tap.x = e.clientX; tap.y = e.clientY;
        tap.open = popupOpen && e.isPrimary !== false && bareMap(e.target);
      }, true);
      mapEl.addEventListener("pointerup", function (e) {
        if (!tap.open || Math.abs(e.clientX - tap.x) > 6 || Math.abs(e.clientY - tap.y) > 6) return;
        tap.open = false;
        var n = tap.n, x = e.clientX, y = e.clientY;
        setTimeout(function () {
          if (tap.added === n) return;   // Google's "click" added it
          var pr = pxProj.getProjection();
          if (!pr) return;
          var box = map.getDiv().getBoundingClientRect();
          var ll = pr.fromContainerPixelToLatLng(new g.Point(x - box.left, y - box.top));
          if (!ll) return;
          tap.added = n;
          infoWin.close(); popupOpen = false;
          addPoint({ lat: ll.lat(), lng: ll.lng(), label: "" });
        }, 250);
      }, true);
      map.addListener("click", function (e) {
        if (tap.added === tap.n) return;
        tap.added = tap.n;
        addPoint({ lat: e.latLng.lat(), lng: e.latLng.lng(), label: "" });
      });

      // ── Map buttons (2026-12-03, on request) ──
      function mapBtn(label, iconName, fn) {
        var b = document.createElement("button");
        b.type = "button"; b.className = "fbz-ctl"; b.title = label; b.setAttribute("aria-label", label);
        b.innerHTML = lucideIcon(iconName);
        b.addEventListener("click", function (e) { e.stopPropagation(); fn(b); });
        return b;
      }
      // Fill the window: Google's own fullscreen button did nothing where the
      // browser refuses the Fullscreen API (reported 2026-12-03), so the map
      // is stretched over the page with CSS instead. Escape puts it back.
      var fullBtn = mapBtn("Fill the window with the map", "maximize", function () { setFull(!mapEl.classList.contains("fbz-map--full")); });
      // The map moves to <body> while it fills the window: inside the page
      // an ancestor is the containing block for position: fixed, and the
      // list would sit on top of it.
      var mapHome = mapEl.parentNode;
      function setFull(on) {
        if (on) document.body.appendChild(mapEl); else mapHome.insertBefore(mapEl, mapHome.firstChild);
        mapEl.classList.toggle("fbz-map--full", on);
        document.documentElement.classList.toggle("fbz-noscroll", on);
        var label = on ? "Back to the page (Esc)" : "Fill the window with the map";
        fullBtn.title = label; fullBtn.setAttribute("aria-label", label);
        fullBtn.innerHTML = lucideIcon(on ? "minimize" : "maximize");
      }
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && mapEl.classList.contains("fbz-map--full")) setFull(false);
      });
      // My location: a blue dot (and its accuracy ring) that follows the
      // browser's location. Asked for once when the map opens, without moving
      // the map; the button asks again and pans there. A click on the dot
      // adds it as a point of the drive.
      var me = { marker: null, ring: null, pos: null, watch: null, pan: false };
      function mapNote(text) {
        infoWin.setContent('<div class="fbz-info">' + esc(text) + "</div>");
        infoWin.setPosition(map.getCenter());
        infoWin.open({ map: map });
      }
      function panToMe() {
        map.panTo(me.pos);
        if (map.getZoom() < 11) map.setZoom(11);
      }
      function onMe(p) {
        me.pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        if (!me.marker) {
          me.ring = new g.Circle({ map: map, center: me.pos, radius: 0, strokeColor: "#1a73e8", strokeOpacity: 0.35, strokeWeight: 1, fillColor: "#1a73e8", fillOpacity: 0.12, clickable: false });
          me.marker = new g.marker.AdvancedMarkerElement({
            map: map, position: me.pos, zIndex: 900, gmpClickable: true, title: "You are here (click to add it to the drive)",
            content: pinEl("fbz-me", ""),
          });
          me.marker.addEventListener("gmp-click", function () { addPoint({ lat: me.pos.lat, lng: me.pos.lng, label: "My location" }); });
        }
        me.marker.position = me.pos;
        me.ring.setCenter(me.pos);
        me.ring.setRadius(Math.min(Number(p.coords.accuracy) || 0, 5000));
        if (me.pan) { me.pan = false; panToMe(); }
      }
      function locate(pan) {
        if (!navigator.geolocation) { if (pan) mapNote("This browser cannot share a location."); return; }
        if (pan && me.pos) { panToMe(); return; }
        me.pan = pan;
        if (me.watch != null) return;
        me.watch = navigator.geolocation.watchPosition(onMe, function (err) {
          var asked = me.pan;
          me.pan = false;
          if (err && err.code === 1) { navigator.geolocation.clearWatch(me.watch); me.watch = null; }
          if (asked) mapNote(err && err.code === 1 ? "Location is blocked for this site. Allow it in the browser's site settings, then try again." : "Your location could not be found.");
        }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 20000 });
      }
      // Laid out like Google Maps itself (2026-12-03, on request): fill the
      // window top right; bottom right, my location above a + / − zoom pair.
      // Google's own zoom and camera controls are off (zoomControl,
      // cameraControl in the map options) so these are the only ones.
      var topRight = document.createElement("div");
      topRight.className = "fbz-ctls";
      topRight.appendChild(fullBtn);
      map.controls[g.ControlPosition.TOP_RIGHT].push(topRight);
      var zoomBox = document.createElement("div");
      zoomBox.className = "fbz-zoom";
      zoomBox.appendChild(mapBtn("Zoom in", "plus", function () { map.setZoom((map.getZoom() || 0) + 1); }));
      zoomBox.appendChild(mapBtn("Zoom out", "minus", function () { map.setZoom((map.getZoom() || 0) - 1); }));
      var bottomRight = document.createElement("div");
      bottomRight.className = "fbz-ctls";
      bottomRight.appendChild(mapBtn("Show my location", "locateFixed", function () { locate(true); }));
      bottomRight.appendChild(zoomBox);
      map.controls[g.ControlPosition.RIGHT_BOTTOM].push(bottomRight);
      trashEl = document.createElement("div");
      trashEl.className = "fbz-trash";
      trashEl.hidden = true;
      trashEl.title = "Drag a start, end or via pin here to remove it";
      trashEl.setAttribute("aria-hidden", "true");
      trashEl.innerHTML = lucideIcon("trash2");
      map.controls[g.ControlPosition.LEFT_BOTTOM].push(trashEl);
      locate(false);
      st.fit = true;
      paintMap();
    }).catch(function (err) {
      mapEl.innerHTML = '<div class="fcu-empty-state">' + lucideIcon("mapPin") + "<div>" +
        (err && err.message === "no-key" ? "The map is not switched on yet (it needs a Google Maps browser key)." : esc("The map could not load: " + ((err && err.message) || "unknown error"))) +
        '</div><div class="fop-muted">The drive still works: type the start and end addresses above.</div></div>';
    });

    // ── Address type-ahead (the New customer form's endpoint; one Google
    // session from the first keystroke to the pick) ──
    // Customers too (2026-12-07, on request: "in the searchbar, i should
    // also be able to search for customers"): the Customers page's HubSpot
    // search runs beside Google's, and its matches come first. A customer
    // already in the list is ticked and shown; any other is added as a point
    // of the drive at its street address (see custPick()).
    var BZ_AC_CUST = 6;
    // One list for both searches (2026-12-08, on request: the Google
    // addresses came back first and the customers then pushed them down
    // under the mouse). A search changes nothing on screen until both
    // answers are in, and Customers and Addresses sit behind two pills at the
    // top of the list instead of in one long list. A pill the user clicks
    // stays picked while the list is open; otherwise the list opens on
    // Customers, or on Addresses when no customer matches.
    var addr = { items: [], active: 0, session: "", seq: 0, cust: [], places: [], placeMsg: "", asked: false, tab: "cust", tabPicked: false };
    var addrInput = root.querySelector("#fbz-addr");
    var addrList = root.querySelector("#fbz-addr-list");
    function addrSession() {
      try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* older browsers */ }
      return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }
    function addrPaint() {
      var items = [], html = "";
      var item = function (it, inner) {
        var i = items.length;
        items.push(it);
        return '<div class="fop-ac__item' + (i === addr.active ? " fop-ac__item--active" : "") + '" data-addr="' + i + '" role="option">' + inner + "</div>";
      };
      // The pills once addresses were searched too (3 characters and up).
      var both = addr.places.length > 0 || !!addr.placeMsg;
      var tab = both ? addr.tab : "cust";
      if (!addr.asked) {
        html = '<div class="fop-ac__msg">Searching…</div>';
      } else {
        if (both) {
          var pill = function (key, label, n) {
            return '<button type="button" data-addr-tab="' + key + '" aria-pressed="' + (tab === key) + '">' + label + " (" + n + ")</button>";
          };
          html += '<div class="fbz-ac__tabs"><div class="fcu-toggle" role="group" aria-label="Show">' +
            pill("cust", "Customers", addr.cust.length) + pill("place", "Addresses", addr.places.length) + "</div></div>";
        }
        if (tab === "cust") {
          var listed = {};
          visible().forEach(function (r) { listed[r.hs_id] = r; });
          html += addr.cust.map(function (c) {
            var where = [c.city, c.state].filter(Boolean).join(", ");
            var r = listed[c.hs_id];
            return item({ cust: c }, "<b>" + esc(cuShortName(c.name) || c.name) + "</b>" +
              ' <span class="fop-muted">' + esc([c.e_customer_id ? "#" + c.e_customer_id : "", where].filter(Boolean).join(" · ")) + "</span>" +
              (r && st.data && st.data.route ? ' <span class="fbz-ac__tag">' + (st.off[r.hs_id] ? "in the list" : "on the drive") + "</span>" : ""));
          }).join("");
          if (!items.length) html += '<div class="fop-ac__msg">No matching customers</div>';
        } else {
          html += addr.places.map(function (it) {
            return item({ place: it }, "<b>" + esc(it.main) + "</b>" + (it.secondary ? ' <span class="fop-muted">' + esc(it.secondary) + "</span>" : ""));
          }).join("");
          html += items.length ? '<div class="fop-nc__google">Powered by Google</div>' : '<div class="fop-ac__msg">' + esc(addr.placeMsg || "No matching addresses") + "</div>";
        }
      }
      addr.items = items;
      if (addr.active >= items.length) addr.active = 0;
      addrList.innerHTML = html;
      addrList.classList.add("fop-ac__list--open");
      addrInput.setAttribute("aria-expanded", "true");
    }
    function addrClose() {
      addr.items = []; addr.cust = []; addr.places = []; addr.active = 0;
      addr.asked = addr.tabPicked = false; addr.placeMsg = ""; addr.tab = "cust";
      addrList.classList.remove("fop-ac__list--open");
      addrList.innerHTML = "";
      addrInput.setAttribute("aria-expanded", "false");
    }
    var addrSearch = debounce(function () {
      var q = addrInput.value.trim();
      if (document.activeElement !== addrInput) return;
      if (q.length < 2) { addrClose(); return; }
      var seq = ++addr.seq;
      // Customers from 2 characters, addresses (a billed Google request)
      // from 3. A list already open stays as it is until both answer.
      var custP = getJson(CUSTOMERS_API, { q: q, owner: "all", owner_id: "", after: "", e_user_id: user.e_user_id || "" }, 30000).then(function (d) {
        return (d.customers || []).slice(0, BZ_AC_CUST);
      }).catch(function () { return []; });
      var placeP = Promise.resolve({ items: [], msg: "" });
      if (q.length >= 3) {
        if (!addr.session) addr.session = addrSession();
        placeP = getJson(API.newCustomerAddress, { q: q, session: addr.session }).then(function (d) {
          var found = d.suggestions || [];
          return { items: found, msg: found.length ? "" : "No matching addresses" };
        }).catch(function (err) { return { items: [], msg: "Address search failed: " + err.message }; });
      }
      if (!addr.asked) addrPaint();
      Promise.all([custP, placeP]).then(function (res) {
        if (seq !== addr.seq || document.activeElement !== addrInput) return;
        addr.cust = res[0]; addr.places = res[1].items; addr.placeMsg = res[1].msg;
        addr.asked = true; addr.active = 0;
        if (!addr.tabPicked) addr.tab = addr.cust.length || !(addr.places.length || addr.placeMsg) ? "cust" : "place";
        addrPaint();
      });
    }, 300);
    function addrPick(i) {
      var pickIt = addr.items[i];
      if (!pickIt) return;
      addrClose();
      addr.seq++;
      var session = addr.session;
      addr.session = "";
      addrInput.value = "";
      if (pickIt.cust) { custPick(pickIt.cust); return; }
      var it = pickIt.place;
      getJson(API.newCustomerAddress, { place_id: it.place_id, session: session }).then(function (d) {
        if (d.lat == null || d.lng == null) throw new Error("Google has no location for it.");
        addPoint({ lat: d.lat, lng: d.lng, label: [it.main, it.secondary].filter(Boolean).join(", ") });
      }).catch(function (err) {
        st.error = "Could not use that address: " + err.message;
        render();
      });
    }
    // A customer picked in the search box. Already in the list on a drive:
    // ticked (re-planning an optimized or dragged drive), its row
    // highlighted and its pin opened. In "Show all customers": shown.
    // Otherwise: added as a point at its street address, found with the same
    // Google lookup as a typed address (an autocomplete and a details request).
    function custPick(c) {
      var r = visible().filter(function (x) { return String(x.hs_id) === String(c.hs_id); })[0];
      if (r && st.data) {
        var mode = st.data.route && st.off[r.hs_id] ? planMode() : "";
        if (st.data.route) delete st.off[r.hs_id];
        render();
        if (mode) planDrive(mode === "keep");
        pick(r.hs_id, true);
        pick(r.hs_id, false);
        return;
      }
      var name = cuShortName(c.name) || c.name || "Customer";
      var zip = (/\d{5}/.exec(String(c.zip || "")) || [""])[0];
      var text = [c.address, c.city, [c.state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      if (!String(c.city || "").trim() && !zip) {
        st.error = name + " has no address in HubSpot, so it cannot be put on the map.";
        render();
        return;
      }
      var session = addrSession();
      getJson(API.newCustomerAddress, { q: text, session: session }).then(function (d) {
        var top = (d.suggestions || [])[0];
        if (!top) throw new Error("Google did not find " + text + ".");
        return getJson(API.newCustomerAddress, { place_id: top.place_id, session: session });
      }).then(function (d) {
        if (d.lat == null || d.lng == null) throw new Error("Google has no location for it.");
        addPoint({ lat: d.lat, lng: d.lng, label: name });
      }).catch(function (err) {
        st.error = "Could not put " + name + " on the map: " + err.message;
        render();
      });
    }
    addrInput.addEventListener("input", addrSearch);
    addrInput.addEventListener("keydown", function (e) {
      // Tab switches between the Customers and Addresses pills while both show.
      if (e.key === "Tab" && !e.shiftKey && addrList.querySelector("[data-addr-tab]")) {
        e.preventDefault();
        addr.tab = addr.tab === "cust" ? "place" : "cust"; addr.tabPicked = true; addr.active = 0;
        addrPaint();
        return;
      }
      if (!addr.items.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        addr.active = (addr.active + (e.key === "ArrowDown" ? 1 : addr.items.length - 1)) % addr.items.length;
        addrList.querySelectorAll(".fop-ac__item").forEach(function (el, i) { el.classList.toggle("fop-ac__item--active", i === addr.active); });
      } else if (e.key === "Enter") { e.preventDefault(); addrPick(addr.active); }
      else if (e.key === "Escape") addrClose();
    });
    addrInput.addEventListener("blur", function () { setTimeout(addrClose, 150); });
    addrList.addEventListener("mousedown", function (e) {
      // A pill: keeps the focus in the search box and switches the list.
      var tabBtn = e.target.closest("[data-addr-tab]");
      if (tabBtn) {
        e.preventDefault();
        addr.tab = tabBtn.getAttribute("data-addr-tab"); addr.tabPicked = true; addr.active = 0;
        addrPaint();
        return;
      }
      var el = e.target.closest("[data-addr]");
      if (el) { e.preventDefault(); addrPick(Number(el.getAttribute("data-addr"))); }
    });

    // ── Events ──
    // "Include in route" / "Remove from route" in a map popup: ticks or
    // unticks that account, then reopens the popup on its redrawn pin.
    // Caught on the way down (capture), before Google's own handlers.
    mapEl.addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest('[data-action="toggle-stop"]') : null;
      if (!b) return;
      e.stopPropagation();
      var hs = b.getAttribute("data-hs");
      var mode = planMode();
      if (st.off[hs]) delete st.off[hs]; else st.off[hs] = true;
      render();
      // An optimized (or dragged) drive is planned again with the stop in
      // or out (2026-12-07, on request).
      if (mode) planDrive(mode === "keep");
      var r = visible().filter(function (x) { return String(x.hs_id) === hs; })[0];
      var mk = r && markerByKey[bzKey(r)];
      if (mk && infoWin) { infoWin.setContent(stopInfoHtml(mk.list)); infoWin.open({ map: map, anchor: mk.marker }); }
    }, true);
    root.addEventListener("click", function (e) {
      var t = e.target;
      // The customer drawer handles its own clicks (cuPanelKit()).
      if (t.closest('[data-cell="panel"], [data-cell="orders"]')) return;
      var b = t.closest("a[data-cust]");
      if (b) {
        // A plain click opens the drawer; Cmd / Ctrl / Shift / middle click
        // follow the link to the Customers page in a new tab.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        var hs = b.getAttribute("data-cust");
        var cr = visible().filter(function (x) { return String(x.hs_id) === hs; })[0];   // visible(): also the customers not along the route
        if (!cr) return;
        openCustomer(cr);
        st.picked = cr.hs_id;
        var ctr = b.closest("tr");
        if (ctr) ctr.classList.add("fcu-picked");
        return;
      }
      b = t.closest("[data-width]");
      if (b) { st.width = Number(b.getAttribute("data-width")); syncUrl(); load(); return; }
      b = t.closest("[data-kind]");
      if (b) { st.kind = b.getAttribute("data-kind"); syncUrl(); render(); return; }
      b = t.closest("[data-rm-point]");
      if (b) { keepPlan(); st.points.splice(Number(b.getAttribute("data-rm-point")), 1); pointsChanged(); return; }
      // A click on a saved-route dialog's dark backdrop closes it.
      if (t.classList && t.classList.contains("fbz-modal")) { closeModal(); return; }
      b = t.closest("[data-action]");
      if (b) {
        var act = b.getAttribute("data-action");
        if (/^(routes|route-|modal-|rename|delete)/.test(act)) { routeAction(act, b); return; }
        if (act === "clear-points") { st.points = []; st.order = null; st.off = {}; st.picked = ""; st.reopt = ""; st.keepOff = false; pointsChanged(); }
        else if (act === "time") openTime(cell("time-pop").hidden);
        else if (act === "time-cancel") openTime(false);
        else if (act === "time-apply") applyTime();
        else if (act === "retry") load();
        else if (act === "show-all") { st.all = true; syncUrl(); paintPoints(); load(); }
        else if (act === "hide-all") { st.all = false; st.data = null; syncUrl(); paintPoints(); load(); }
        else if (act === "plan") planDrive(false);
        else if (act === "ignored") {
          var open = b.parentNode.classList.toggle("fbz-ign--open");
          b.setAttribute("aria-expanded", String(open));
        }
        else if (act === "copy-links") {
          var text = mapLinks(planned().seq).map(function (l) { return l.label + ": " + l.url; }).join("\n");
          var done = function () { b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; }, 1500); };
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { window.prompt("Copy the links:", text); });
          else window.prompt("Copy the links:", text);
        }
        return;
      }
      if (t.closest("input, a, button")) return;
      var tr = t.closest("tr[data-hs]");
      if (tr) { pick(tr.getAttribute("data-hs"), false); return; }
      // A start, end or via row: the map pans to that point.
      tr = t.closest("tr[data-pt-i]");
      var pt = tr && st.points[Number(tr.getAttribute("data-pt-i"))];
      if (pt && map) map.panTo({ lat: pt.lat, lng: pt.lng });
    });
    // The departure popup closes on a click outside it, or Escape.
    document.addEventListener("mousedown", function (e) {
      var pop = cell("time-pop");
      if (!pop.hidden && !e.target.closest(".fbz-time")) openTime(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !cell("time-pop").hidden) openTime(false);
      // Saved-route dialogs (2026-12-08): Escape closes (or leaves a rename),
      // Enter in a name box saves.
      if (!modal) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (modal.edit) { modal.edit = ""; paintModal(); } else closeModal();
      } else if (e.key === "Enter" && e.target.matches) {
        if (e.target.matches('[data-cell="m-name"]')) { e.preventDefault(); submitModal(); }
        else if (e.target.matches('[data-cell="rename-in"]')) {
          e.preventDefault();
          var ok = cell("bzmodal").querySelector('[data-action="rename-ok"]');
          if (ok) routeAction("rename-ok", ok);
        }
      }
    });
    root.addEventListener("focusin", function (e) {
      if (e.target.matches && e.target.matches('[data-cell="time-at"]')) {
        var at = cell("time-pop").querySelector('input[name="fbz-time"][value="at"]');
        if (at) at.checked = true;
      }
    });

    // ── Drag to reorder (2026-12-07, on request: "the whole list can be
    // draggable-reorderable with six dots to the left of the checkboxes") ──
    // A row drags only from its six dots (the row is made draggable while
    // the pointer is down on them). Dropping it puts its stop, or via point,
    // above or below the row it lands on; an unticked row is ticked on the
    // way. The start and end stay first and last. See dropMove().
    var drag = { tr: null, over: null, after: false };
    function dragMark(tr, after) {
      if (drag.over) drag.over.classList.remove("fbz-drop--before", "fbz-drop--after");
      drag.over = tr; drag.after = after;
      if (tr) tr.classList.add(after ? "fbz-drop--after" : "fbz-drop--before");
    }
    frame.addEventListener("pointerdown", function (e) {
      var h = e.target.closest(".fbz-grip__h");
      var tr = h && h.closest("tr[data-drag]");
      if (tr) tr.draggable = true;
    });
    frame.addEventListener("pointerup", function () {
      frame.querySelectorAll("tr[draggable]").forEach(function (tr) { if (tr !== drag.tr) tr.removeAttribute("draggable"); });
    });
    frame.addEventListener("dragstart", function (e) {
      var tr = e.target.closest && e.target.closest("tr[data-drag]");
      if (!tr || !tr.draggable) { e.preventDefault(); return; }
      drag.tr = tr;
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", tr.getAttribute("data-key") || tr.getAttribute("data-ukey") || ""); } catch (err) { /* old browsers */ }
      // A small label follows the pointer instead of the browser's picture
      // of the row, which was drawn as a see-through band across the page
      // and over the map (reported 2026-12-07).
      var nameEl = tr.querySelector(".fbz-ptname");
      var text = nameEl ? nameEl.textContent + " " + (tr.querySelector(".fbz-namecell__t") || {}).textContent
        : ((tr.querySelector(".fbz-namecell__t") || {}).textContent || "");
      drag.ghost = document.createElement("div");
      drag.ghost.className = "fbz-dragghost";
      drag.ghost.innerHTML = lucideIcon("gripVertical") + "<span>" + esc(String(text || "").trim()) + "</span>";
      document.body.appendChild(drag.ghost);
      try { e.dataTransfer.setDragImage(drag.ghost, 14, 16); } catch (err) { /* old browsers: the row's own picture */ }
      tr.classList.add("fbz-dragging");
    });
    frame.addEventListener("dragover", function (e) {
      if (!drag.tr) return;
      var tr = e.target.closest && e.target.closest("tr[data-key], tr[data-ukey]");
      if (!tr) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      var box = tr.getBoundingClientRect();
      var after = e.clientY > box.top + box.height / 2;
      // Nothing goes above the start or below the end.
      if (tr.classList.contains("fbz-ptrow--start")) after = true;
      if (tr.classList.contains("fbz-ptrow--end")) after = false;
      if (tr === drag.tr) { dragMark(null, false); return; }
      dragMark(tr, after);
    });
    frame.addEventListener("drop", function (e) {
      if (!drag.tr) return;
      e.preventDefault();
      var src = drag.tr, dst = drag.over, after = drag.after;
      dragMark(null, false);
      if (dst && dst !== src) dropMove(src, dst, after);
    });
    frame.addEventListener("dragend", function () {
      dragMark(null, false);
      if (drag.tr) { drag.tr.classList.remove("fbz-dragging"); drag.tr.removeAttribute("draggable"); }
      if (drag.ghost) { drag.ghost.remove(); drag.ghost = null; }
      drag.tr = null;
    });
    // The new order goes in st.order (sequence() follows it). If the via
    // points changed order among themselves, the drive itself changes, so it
    // is asked for again. Drive times already on screen are asked for again
    // in the new order (optimize=0), so the drag is kept.
    function dropMove(src, dst, after) {
      var plan = planned();
      var hadTimes = !!(plan.legs || st.legsLoading);
      var keys = plan.seq.map(function (x) { return x.key; });
      var mk = src.getAttribute("data-key");
      if (!mk) {
        mk = src.getAttribute("data-ukey");
        delete st.off[src.getAttribute("data-hs")];   // an unticked row is ticked by the drag
      }
      keys = keys.filter(function (k) { return k !== mk; });
      var at, dk = dst.getAttribute("data-key");
      if (dk) { at = keys.indexOf(dk); at = at === -1 ? keys.length - 1 : at + (after ? 1 : 0); }
      else { var an = keys.indexOf(dst.getAttribute("data-anchor")); at = an === -1 ? keys.length - 1 : an + 1; }
      at = Math.max(1, Math.min(keys.length - 1, at));
      keys.splice(at, 0, mk);
      st.order = keys;
      var byKey = {};
      st.points.forEach(function (p) { byKey["pt" + p.id] = p; });
      var first = st.points[0], last = st.points[st.points.length - 1];
      var vias = keys.filter(function (k) { return byKey[k] && byKey[k] !== first && byKey[k] !== last; }).map(function (k) { return byKey[k]; });
      var was = st.points.slice(1, -1);
      if (vias.length === was.length && vias.some(function (p, i) { return p !== was[i]; })) {
        st.reopt = hadTimes ? "keep" : ""; st.keepOff = true;
        st.points = [first].concat(vias, [last]);
        pointsChanged();
        return;
      }
      render();
      if (hadTimes) planDrive(true);
    }
    root.addEventListener("change", function (e) {
      var t = e.target;
      if (t.closest('[data-cell="panel"], [data-cell="orders"]')) return;
      if (t.matches('[data-cell="who"]')) {
        var was = whoSig();
        st.who = Array.prototype.slice.call(t.options).filter(function (o) {
          return o.getAttribute("data-on") === "1" && o.value && o.value !== "all";
        }).map(function (o) { return o.value; });
        t.removeAttribute("data-html");   // repaint the face and ticks from st.who
        if (whoSig() === was) { paintWho(); return; }
        syncUrl(); load(); return;
      }
      if (t.matches('[data-cell="min"]')) { st.min = Number(t.value) || 0; syncUrl(); render(); return; }
      if (t.matches("[data-check-all]")) {
        // An optimized (or dragged) drive is planned again with the new
        // ticks (2026-12-08, on request), as the map popup's toggle does.
        var allMode = planMode();
        visible().forEach(function (r) { if (r.extra) return; if (t.checked) delete st.off[r.hs_id]; else st.off[r.hs_id] = true; });
        render();
        if (allMode) planDrive(allMode === "keep");
        return;
      }
      if (t.matches("[data-check]")) {
        var chk = t.getAttribute("data-check");
        // Ticking or unticking a stop on an optimized (or dragged) drive
        // plans it again (2026-12-08, on request: "when it's been optimized
        // and I uninclude a customer from the route, it should automatically
        // re-optimize").
        var chkMode = planMode();
        if (t.checked) delete st.off[chk]; else st.off[chk] = true;
        // An off-route customer changes section when ticked or unticked:
        // highlight it (row and pin) and keep its row on screen, so the
        // eye can follow where it went.
        var moved = visible().filter(function (r) { return r.extra && String(r.hs_id) === chk; })[0];
        if (moved) st.picked = moved.hs_id;
        render();
        if (chkMode) planDrive(chkMode === "keep");
        if (moved) {
          var movedTr = null;
          Array.prototype.forEach.call(root.querySelectorAll('[data-cell="frame"] tr[data-hs]'), function (tr) { if (tr.getAttribute("data-hs") === chk) movedTr = tr; });
          if (movedTr) {
            var mr = movedTr.getBoundingClientRect();
            var topEdge = parseFloat(fbzEl.style.getPropertyValue("--fbz-top")) || 0;
            if (mr.top < topEdge + 48 || mr.bottom > window.innerHeight - 8) movedTr.scrollIntoView({ block: "center", behavior: "smooth" });
          }
        }
      }
    });

    // ── Map / list divider (2026-12-03, on request): drag it, or focus it
    // and use ← →; double-click puts it back. The map's share of the width
    // (20 to 75%) is saved per browser.
    var BZ_SPLIT_KEY = "fbz-split";
    var bodyEl = root.querySelector(".fbz-body"), splitEl = cell("split");
    function setSplit(pct, save) {
      if (pct == null || isNaN(pct)) bodyEl.style.removeProperty("--fbz-split");
      else {
        pct = Math.max(20, Math.min(75, pct));
        bodyEl.style.setProperty("--fbz-split", pct.toFixed(1) + "%");
      }
      if (save) { try { if (pct == null) localStorage.removeItem(BZ_SPLIT_KEY); else localStorage.setItem(BZ_SPLIT_KEY, pct.toFixed(1)); } catch (e) { /* private mode: not saved */ } }
    }
    function splitNow() { return mapEl.getBoundingClientRect().width / bodyEl.getBoundingClientRect().width * 100; }
    try { var savedSplit = parseFloat(localStorage.getItem(BZ_SPLIT_KEY)); if (!isNaN(savedSplit)) setSplit(savedSplit, false); } catch (e) { /* private mode */ }
    splitEl.addEventListener("pointerdown", function (e) {
      if (e.button) return;
      e.preventDefault();
      splitEl.setPointerCapture(e.pointerId);
      splitEl.classList.add("fbz-split--drag");
      bodyEl.classList.add("fbz-body--drag");
      var last = null;
      var move = function (ev) {
        var box = bodyEl.getBoundingClientRect();
        last = (box.right - ev.clientX - 8) / box.width * 100;   // the map is on the right
        setSplit(last, false);
      };
      var up = function () {
        splitEl.removeEventListener("pointermove", move);
        splitEl.removeEventListener("pointerup", up);
        splitEl.removeEventListener("pointercancel", up);
        splitEl.classList.remove("fbz-split--drag");
        bodyEl.classList.remove("fbz-body--drag");
        if (last != null) setSplit(last, true);
      };
      splitEl.addEventListener("pointermove", move);
      splitEl.addEventListener("pointerup", up);
      splitEl.addEventListener("pointercancel", up);
    });
    splitEl.addEventListener("dblclick", function () { setSplit(null, true); });
    splitEl.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      setSplit(splitNow() + (e.key === "ArrowLeft" ? 3 : -3), true);   // left: the divider moves left, the map grows
    });

    // The owner dropdown's names, asked for when the page opens (fixed
    // 2026-12-03: they used to come only with a drive's answer, so the list
    // was just All / My / No owner until a start and an end were picked).
    // Same list as the Customers page: its flow sends the HubSpot owners
    // with every answer. If it fails, a drive's answer still fills the list.
    getJson(CUSTOMERS_API, { q: "", owner: "mine", owner_id: "", after: "", e_user_id: user.e_user_id || "" }, 30000).then(function (d) {
      if (!d.owners || !d.owners.length) return;
      st.owners = d.owners; st.ownersLoaded = true;
      paintWho();
      if (!st.data && !st.loading) renderSide();   // the Show all button names the owner
    }).catch(function () { /* the drive's answer fills it */ });

    paintTime();
    paintPoints();
    // ?route=N opens that saved route (its own points and filters win over
    // the rest of the URL); otherwise the drive in the URL loads.
    var routeIn = String(params.get("route") || "");
    if (/^\d{1,15}$/.test(routeIn) && !acting) openRoute(routeIn, true);
    else { syncUrl(); load(); }
    loadRoutesSummary();
    paintSaved();
  }

  // The contact sidebar (and the customer panel it opens) for a page outside
  // order placement (2026-12-07, Outlook Sync's Emails tab):
  //   var kit = FbContactSidebar.mount(rootEl, { contactChanged: fn });
  //   kit.openContact(contact, { tab: "emails", subject: "Re: ..." });
  // contact: a row shaped like e-order-placement/contacts' (id, firstname,
  // lastname, title, emails, phones, customers, suggest). Set window.FOP_BASE
  // to order placement's folder first, for the links.
  window.FbContactSidebar = {
    mount: function (root, hooks) {
      return cuPanelKit(root, window.FB_USER || {}, function (path, q) {
        var s = new URLSearchParams(q || {}).toString();
        return path + (s ? "?" + s : "");
      }, hooks || {});
    },
  };

  function boot() {
    var root = document.getElementById("app");
    if (!root) return;   // a page that only mounts FbContactSidebar
    var page = root.getAttribute("data-page");
    if (!page && !root.getAttribute("data-layout") && customerLinkRedirect()) return;
    if (!page && !root.getAttribute("data-layout") && landingRedirect()) return;
    // Framed in the Customers orders panel: no sidebar, phone bar or
    // feedback note (CSS under html.fop-embed in styles.css).
    if (page !== "customers" && page !== "deals" && fopEmbedded()) document.documentElement.classList.add("fop-embed");
    if (page === "new-customer") initNewCustomer(root, window.FB_USER || {});
    else if (page === "customers") initCustomers(root, window.FB_USER || {});
    else if (page === "deals") initDeals(root, window.FB_USER || {});
    else if (page === "users") initUsers(root, window.FB_USER || {});
    else if (page === "contacts") initContacts(root, window.FB_USER || {});
    else if (page === "reports") initReports(root, window.FB_USER || {});
    else if (page === "executive") initExecutive(root, window.FB_USER || {});
    else if (page === "blitz") initSalesBlitz(root, window.FB_USER || {});
    else initApp(root);
  }


  // ── Light / dark theme toggle ──────────────────────────────────────────
  // The <head> of each page sets html[data-theme] before paint (saved
  // choice, else the system setting). The "Dark mode" / "Light mode" row in the user
  // menu (initHeader()) switches it and saves the choice in localStorage
  // ("fop-theme").
  var THEME_KEY = "fop-theme";
  var SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  var MOON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  // The user menu row shows the theme a click switches to.
  function paintThemeBtn(btn) {
    var light = currentTheme() === "light";
    btn.innerHTML = (light ? MOON_ICON : SUN_ICON) + "<span>" + (light ? "Dark mode" : "Light mode") + "</span>";
  }

  function bindThemeBtn(btn) {
    paintThemeBtn(btn);
    btn.addEventListener("click", function () {
      var next = currentTheme() === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* private mode: not saved */ }
      paintThemeBtn(btn);
    });
  }

  // Last, so the theme icons above are set before the header uses them.
  // Loaded with defer, so the DOM is ready. Wait for the password gate so
  // FB_USER (writer, branch) is known.
  // Acting as another rep (?e_user_id=, auth.js): wait for their user.
  if (window.FB_USER) (window.FB_USER_READY || Promise.resolve()).then(boot);
  else window.addEventListener("fb:auth", boot, { once: true });
})();
