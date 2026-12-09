/* Dropdowns, the ProfitPad CRM way (its web/src/components/Select.tsx and
   web/src/public/dropdown.ts), for every <select> on every page that loads
   this file.

   The native <select> stays where it is and stays the closed face, so its
   styling (select.fop-input, the phone floating labels), its value, its
   change events and the app's keyboard handlers that look for a SELECT keep
   working. Only its native list is replaced: a click, a tap, or ArrowDown /
   ArrowUp / Enter / Space on a focused select opens a list drawn like the
   CRM's under it (above it when there is no room below). Lists longer than
   10 get a search box, which puts a choice whose value is exactly the search
   first, then every choice whose label contains it. Keyboard in the list:
   arrows, Home / End, Enter picks, Escape and Tab close, and typing a letter
   (no search box) jumps to the next choice starting with it. Picking sets the
   select's value and fires input and change, like the native list. A click
   outside, scrolling the page or resizing the window closes it (on a touch
   screen the list follows the select instead).

   Delegated on document, so selects drawn later (innerHTML renders) need no
   setup. Leave one native with data-native-select; multiple / size > 1
   selects are left alone. FbDropdown.open(select) opens one from code.

   Multi-pick (select[data-multi], 2026-12-06, Sales Blitz owners): the
   select's one selected option is a hidden face (data-face) that shows a
   summary; the other options are ticked by data-on="1". A pick toggles the
   tick and keeps the list open; an option with data-multi-all is "none of
   them" (ticking it clears the rest, and it is ticked again when nothing
   else is). Closing the list fires one change event when anything changed,
   and the page reads the ticks off the options.
   Styled by the "Dropdowns" block in order-placement/styles.css (.fdd-*). */
(function () {
  "use strict";
  if (window.FbDropdown) return;

  var SEARCH_FROM = 11;
  var CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  var touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  var counter = 0;

  // the one open list: { select, pop, search, options, shown, active, searchable, openedAt }
  var cur = null;

  // On a touch screen nothing is focused from code (2026-11-27, iOS Chrome:
  // the Executive Dash and Harvest owner pickers would not open). Focusing
  // the select there brings up iOS's own picker, and focusing the search box
  // brings up the keyboard; the two fought and the list closed again. The
  // search box is still there to tap.
  function focusSel(el) { if (!touch && el && el.isConnected) el.focus({ preventScroll: true }); }

  function managed(t) {
    return t && t.tagName === "SELECT" && !t.multiple && !(t.size > 1) && !t.hasAttribute("data-native-select");
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; });
  }

  // data-list-label (2026-11-27): the text in the open list and for search
  // when the closed face should show something shorter (the phone country
  // picker: a flag closed, "🇨🇦 Canada +1" in the list, as in the CRM).
  function isMulti(select) { return select.hasAttribute("data-multi"); }
  function isOn(o) { return o.getAttribute("data-on") === "1"; }

  function labelOf(o) { return (o.getAttribute("data-list-label") || o.label || o.textContent || "").trim(); }

  // Search text (2026-12-08, on request): lower case, and dots, hyphens and
  // any other punctuation count as spaces, so "ups red" finds UPS.RED and
  // "spee dee" finds SPEE-DEE. Runs of spaces count as one.
  function searchText(s) {
    return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  // rows: { o: option } or { group: "label" } (optgroup headers, hidden while searching)
  function rowsFor(select, q) {
    var rows = [];
    var all = Array.prototype.slice.call(select.options).filter(function (o) { return !o.hasAttribute("data-face"); });
    q = searchText(q);
    if (q) {
      var exact = all.filter(function (o) { return searchText(o.value) === q; });
      var rest = all.filter(function (o) { return exact.indexOf(o) < 0 && searchText(labelOf(o)).indexOf(q) >= 0; });
      return exact.concat(rest).map(function (o) { return { o: o }; });
    }
    // Owner pickers (select.fcu-owner; 2026-12-03, on request): the picked
    // owner is first in the open list, above the fixed choices, so it is in
    // view without scrolling. Not for the blank choice or All / My / No
    // owner, which are already at the top. The <select> itself is untouched.
    var pickedOpt = select.options[select.selectedIndex];
    if (!isMulti(select) && select.classList.contains("fcu-owner") && pickedOpt && ["", "all", "mine", "none"].indexOf(pickedOpt.value) === -1) {
      all.splice(all.indexOf(pickedOpt), 1);
      all.unshift(pickedOpt);
    }
    var lastGroup = null;
    all.forEach(function (o) {
      var g = o.parentNode && o.parentNode.tagName === "OPTGROUP" ? o.parentNode : null;
      if (g && g !== lastGroup) rows.push({ group: g.label });
      lastGroup = g;
      rows.push({ o: o });
    });
    return rows;
  }

  function draw() {
    var q = cur.search ? cur.search.value.trim().toLowerCase() : "";
    var rows = rowsFor(cur.select, q);
    cur.shown = rows.filter(function (r) { return r.o; }).map(function (r) { return r.o; });
    if (cur.active >= cur.shown.length) cur.active = 0;
    var i = -1;
    var html = rows.map(function (r) {
      if (!r.o) return '<div class="fdd-group" role="presentation">' + esc(r.group) + "</div>";
      i++;
      var o = r.o, sel = isMulti(cur.select) ? isOn(o) : o.selected && o.value === cur.select.value;
      return '<div class="fdd-opt' + (isMulti(cur.select) ? " fdd-opt--multi" : "") + (i === cur.active ? " fdd-opt--active" : "") + (sel ? " fdd-opt--sel" : "") + '" role="option" data-i="' + i + '"' +
        ' aria-selected="' + sel + '"' + (o.disabled ? ' aria-disabled="true"' : "") + ">" +
        (isMulti(cur.select) ? '<i class="fdd-box" aria-hidden="true">' + (sel ? CHECK : "") + "</i>" : "") +
        "<span>" + (esc(labelOf(o)) || "&nbsp;") + "</span>" + (sel && !isMulti(cur.select) ? CHECK : "") + "</div>";
    }).join("");
    if (!cur.shown.length) html += '<div class="fdd-none">No matches</div>';
    cur.options.innerHTML = html;
  }

  function optRow(i) { return cur.options.querySelector('[data-i="' + i + '"]'); }

  function setActive(i) {
    var old = optRow(cur.active);
    if (old) old.classList.remove("fdd-opt--active");
    cur.active = i;
    var row = optRow(i);
    if (row) {
      row.classList.add("fdd-opt--active");
      row.scrollIntoView({ block: "nearest" });
    }
  }

  function move(from, step) {
    for (var i = from + step; i >= 0 && i < cur.shown.length; i += step) {
      if (!cur.shown[i].disabled) return setActive(i);
    }
  }

  function place() {
    var r = cur.select.getBoundingClientRect();
    var pop = cur.pop;
    var below = window.innerHeight - r.bottom - 8;
    var above = r.top - 8;
    var up = below < 240 && above > below;
    pop.style.minWidth = r.width + "px";
    pop.style.maxHeight = Math.min(340, (up ? above : below) - 4) + "px";
    if (up) { pop.style.top = "auto"; pop.style.bottom = (window.innerHeight - r.top + 4) + "px"; }
    else { pop.style.bottom = "auto"; pop.style.top = (r.bottom + 4) + "px"; }
    // keep it inside the window when it is wider than the select
    var over = r.left + pop.offsetWidth - (window.innerWidth - 8);
    pop.style.left = Math.max(8, over > 0 ? r.left - over : r.left) + "px";
  }

  function open(select) {
    if (!managed(select) || select.disabled) return;
    if (cur && cur.select === select) return;
    close(false);
    var id = "fdd-list-" + (++counter);
    var pop = document.createElement("div");
    pop.className = "fdd-pop";
    var searchable = select.options.length >= SEARCH_FROM;
    // Opening a list closes the phone keyboard (2026-12-09, on request; at
    // first only lists without a search box, then all): blur the text field
    // that has it, so the list isn't half covered. The search box is never
    // focused from code on a touch screen (focusSel), so a rep taps it to type.
    if (touch) {
      var ae = document.activeElement;
      if (ae && ae !== select && (ae.isContentEditable || ae.tagName === "TEXTAREA" ||
          (ae.tagName === "INPUT" && !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/i.test(ae.type)))) ae.blur();
    }
    var label = select.getAttribute("aria-label") || (select.labels && select.labels[0] ? select.labels[0].textContent.trim() : "");
    pop.innerHTML = (searchable ? '<input class="fdd-search" type="text" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false">' : "") +
      '<div class="fdd-options" role="listbox" id="' + id + '"' + (label ? ' aria-label="' + esc(label) + '"' : "") + "></div>";
    document.body.appendChild(pop);
    cur = {
      select: select, pop: pop, search: pop.querySelector(".fdd-search"), options: pop.querySelector(".fdd-options"),
      shown: [], active: Math.max(0, select.selectedIndex), searchable: searchable, openedAt: Date.now(), dirty: false
    };
    draw();
    // the picked option's place among the shown ones (optgroup headers are not options)
    cur.active = isMulti(select) ? 0 : Math.max(0, cur.shown.indexOf(select.options[select.selectedIndex]));
    draw();
    place();
    select.classList.add("fdd-open");
    select.setAttribute("aria-expanded", "true");
    select.setAttribute("aria-controls", id);
    var row = optRow(cur.active);
    if (row) row.scrollIntoView({ block: "nearest" });
    if (cur.search) {
      cur.search.addEventListener("input", function () { cur.active = 0; draw(); });
      focusSel(cur.search);
    } else if (document.activeElement !== select) {
      focusSel(select);
    }
    pop.addEventListener("mousedown", function (e) {
      // clicks in the list keep focus on the select or the search box, and
      // are not "a click elsewhere" to the page (closing its own lists)
      e.stopPropagation();
      if (e.target !== cur.search) e.preventDefault();
    });
    pop.addEventListener("mousemove", function (e) {
      var r = e.target.closest && e.target.closest(".fdd-opt");
      if (r && Number(r.getAttribute("data-i")) !== cur.active) setActive(Number(r.getAttribute("data-i")));
    });
    pop.addEventListener("click", function (e) {
      e.stopPropagation();
      var r = e.target.closest && e.target.closest(".fdd-opt");
      if (r) pick(cur.shown[Number(r.getAttribute("data-i"))]);
    });
  }

  function close(refocus) {
    if (!cur) return;
    var c = cur;
    cur = null;
    if (c.pop.parentNode) c.pop.parentNode.removeChild(c.pop);
    c.select.classList.remove("fdd-open");
    c.select.setAttribute("aria-expanded", "false");
    if (refocus) focusSel(c.select);
    if (c.dirty && c.select.isConnected) {
      c.select.dispatchEvent(new Event("input", { bubbles: true }));
      c.select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function pick(o) {
    if (!cur || !o || o.disabled) return;
    var select = cur.select;
    if (isMulti(select)) {
      var opts = Array.prototype.slice.call(select.options).filter(function (x) { return !x.hasAttribute("data-face"); });
      var allOpt = opts.filter(function (x) { return x.hasAttribute("data-multi-all"); })[0];
      if (o === allOpt) opts.forEach(function (x) { x.setAttribute("data-on", x === allOpt ? "1" : "0"); });
      else {
        o.setAttribute("data-on", isOn(o) ? "0" : "1");
        var any = opts.some(function (x) { return x !== allOpt && isOn(x); });
        if (allOpt) allOpt.setAttribute("data-on", any ? "0" : "1");
      }
      cur.dirty = true;
      var top = cur.options.scrollTop;
      draw();
      cur.options.scrollTop = top;
      return;
    }
    close(true);
    if (o.selected && o.value === select.value) return;
    o.selected = true;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Opening: a mouse press on a select (instead of its native list) ...
  document.addEventListener("mousedown", function (e) {
    var t = e.target;
    if (cur && !cur.pop.contains(t) && t !== cur.select) close(false);
    if (e.button !== 0 || !managed(t) || t.disabled) return;
    e.preventDefault();
    if (cur && cur.select === t) { close(true); return; }
    t.focus({ preventScroll: true });
    open(t);
  }, true);

  // Installed iPhone app (html.fb-ios-app, set by auth.js; 2026-12-09):
  // there iOS opened its own picker as well as ours, preventDefault on
  // touchend did not stop it. styles.css makes managed selects ignore taps
  // in that mode (pointer-events: none), so a tap lands on an ancestor; this
  // finds the managed select under the finger inside that ancestor.
  function tapTarget(t, p) {
    if (managed(t) || !p || !t || !t.querySelectorAll) return t;
    if (!document.documentElement.classList.contains("fb-ios-app")) return t;
    if (cur && cur.pop.contains(t)) return t;
    var all = t.querySelectorAll("select");
    for (var i = 0; i < all.length; i++) {
      var s = all[i];
      if (!managed(s)) continue;
      var r = s.getBoundingClientRect();
      if (r.width && p.clientX >= r.left && p.clientX <= r.right && p.clientY >= r.top && p.clientY <= r.bottom) return s;
    }
    return t;
  }

  // ... or a tap (a phone opens its own picker on touchend)
  // (not after a drag that started on it: that was the page scrolling)
  var touchFrom = null;
  document.addEventListener("touchend", function (e) {
    var p0 = e.changedTouches && e.changedTouches[0];
    var t = tapTarget(e.target, p0);
    if (!managed(t) || t.disabled) return;
    var p = e.changedTouches && e.changedTouches[0];
    if (p && touchFrom && Math.abs(p.clientX - touchFrom.x) + Math.abs(p.clientY - touchFrom.y) > 10) return;
    e.preventDefault();
    if (cur && cur.select === t) {
      // the tap that opened it, landing again
      if (Date.now() - cur.openedAt > 400) close(true);
      return;
    }
    open(t);
  }, { capture: true, passive: false });
  // If the phone focuses the select anyway (its own picker on the way), take
  // the focus back off it while our list is open for it.
  // Installed iPhone app: any managed select focused from code (an edit
  // starting, say) brings up iOS's picker, so it never keeps focus there.
  document.addEventListener("focusin", function (e) {
    if (touch && cur && e.target === cur.select) e.target.blur();
    else if (touch && managed(e.target) && document.documentElement.classList.contains("fb-ios-app")) e.target.blur();
  }, true);
  document.addEventListener("touchstart", function (e) {
    var p = e.touches && e.touches[0];
    touchFrom = p ? { x: p.clientX, y: p.clientY } : null;
    var t = tapTarget(e.target, p);
    if (cur && !cur.pop.contains(t) && t !== cur.select) close(false);
  }, { capture: true, passive: true });

  // ... or a key on a focused select the page did not use itself (window,
  // bubbling: after the app's own handlers, which may preventDefault).
  window.addEventListener("keydown", function (e) {
    var t = e.target;
    if (cur || e.defaultPrevented || !managed(t) || t.disabled || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || (!e.altKey && (e.key === "Enter" || e.key === " "))) {
      e.preventDefault();
      open(t);
    }
  });

  // An open list owns the keyboard (window, capturing: before the page sees it).
  window.addEventListener("keydown", function (e) {
    if (!cur) return;
    var t = e.target;
    if (t !== cur.select && t !== cur.search) return;
    e.stopPropagation();
    var k = e.key;
    if (k === "ArrowDown") { e.preventDefault(); move(cur.active, 1); }
    else if (k === "ArrowUp") { e.preventDefault(); move(cur.active, -1); }
    else if (k === "Home" && !cur.search) { e.preventDefault(); move(-1, 1); }
    else if (k === "End" && !cur.search) { e.preventDefault(); move(cur.shown.length, -1); }
    else if (k === "Enter" || (k === " " && !cur.search)) { e.preventDefault(); pick(cur.shown[cur.active]); }
    else if (k === "Escape") { e.preventDefault(); close(true); }
    else if (k === "Tab") { e.preventDefault(); close(true); }
    else if (!cur.search && k.length === 1 && !e.metaKey && !e.ctrlKey) {
      // a native select would change its value on a letter
      e.preventDefault();
      var n = cur.shown.length, low = k.toLowerCase();
      for (var s = 1; s <= n; s++) {
        var i = (cur.active + s) % n;
        if (!cur.shown[i].disabled && labelOf(cur.shown[i]).toLowerCase().indexOf(low) === 0) return setActive(i);
      }
    }
  }, true);

  // Leaving the search box for somewhere else closes the list.
  document.addEventListener("focusout", function (e) {
    if (!cur || e.target !== cur.search) return;
    var to = e.relatedTarget;
    if (to && (to === cur.select || cur.pop.contains(to))) return;
    setTimeout(function () { if (cur && document.activeElement !== cur.search && document.activeElement !== cur.select) close(false); }, 0);
  }, true);

  // Scrolling the page or resizing the window closes it with a mouse; on a
  // touch screen (page scrolled to a field, keyboard opening) it follows.
  window.addEventListener("scroll", function (e) {
    if (!cur || cur.pop.contains(e.target)) return;
    if (!cur.select.isConnected) close(false);
    else if (touch) place();
    else close(false);
  }, true);
  window.addEventListener("resize", function () {
    if (!cur) return;
    if (touch && cur.select.isConnected) place();
    else close(false);
  });
  if (window.visualViewport) window.visualViewport.addEventListener("resize", function () { if (cur && touch && cur.select.isConnected) place(); });
  window.addEventListener("blur", function () { setTimeout(function () { if (cur && document.activeElement instanceof HTMLIFrameElement) close(false); }, 0); });

  // The page redrew the select away (renders replace innerHTML): drop its list.
  new MutationObserver(function () { if (cur && !cur.select.isConnected) close(false); })
    .observe(document.documentElement, { childList: true, subtree: true });

  window.FbDropdown = { open: open, close: function () { close(true); }, isOpen: function (s) { return !!cur && (!s || cur.select === s); } };
})();
