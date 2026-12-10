// Shared phone helpers, copied from n8n-flows/lib/phones.js (2026-12-10 (on request)).
// Do not edit a copy inside a Code node: edit lib/phones.js, then run
// node n8n-flows/tools/lib-sync.js ops <workflow.json> (see lib/README.md).
// Plain function declarations, no imports, so the block can sit in any Code node.

// A phone label (all_phones label, Eclipse phone description): no ( ) ; or
// line breaks, spaces collapsed, at most 40 characters.
function cleanLabel(x) {
  return String(x == null ? '' : x).replace(/[()\r\n;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

// { main, ext }: "316-213-1089 x9", "ext. 9", "extension 9", "#9", and the
// multiplication signs some pastes carry (x, ×, ✕, ✖; customer-update's rule).
function splitExt(raw) {
  const t = String(raw || '').trim().replace(/[×✕✖]/g, ' x ');
  const m = t.match(/^(.*?)\s*(?:ext\.?|extension|x|#)\s*(\d{1,10})\s*$/i);
  return m ? { main: m[1].trim(), ext: m[2] } : { main: t, ext: '' };
}

// HubSpot phone / mobilephone: "+13162131089", " ext9" kept. 10 digits, or
// 11 starting with 1, are NANP; a number with a leading + keeps its digits;
// anything else as typed. (HubSpot refused the display format, contact
// update execution 454076.)
function phoneE164(raw) {
  const se = splitExt(raw);
  const main = se.main;
  const d = main.replace(/\D/g, '');
  const n = d.length === 10 && !main.startsWith('+') ? '+1' + d : d.length === 11 && d[0] === '1' ? '+' + d : main.startsWith('+') ? '+' + d : main;
  return n + (se.ext ? ' ext' + se.ext : '');
}

// As ProfitPad CRM shows it and all_phones holds it: "+1 316-213-1089 ext9".
// A number already written with its country code ("+44 20 7946 0958") is kept.
function phoneDisplay(raw) {
  const se = splitExt(raw);
  const main = se.main;
  const d = main.replace(/\D/g, '');
  let out;
  if (d.length === 10 && !main.startsWith('+')) out = '+1 ' + d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6);
  else if (d.length === 11 && d[0] === '1' && (!main.startsWith('+') || !/[\s-]/.test(main))) out = '+1 ' + d.slice(1, 4) + '-' + d.slice(4, 7) + '-' + d.slice(7);
  else if (main.startsWith('+')) out = main.replace(/\s+/g, ' ');
  else out = main;
  return out + (se.ext ? ' ext' + se.ext : '');
}

// Same number whatever the format, for spotting repeats: digits without a
// leading US 1, plus "x" and the extension.
function phoneKey(v) {
  const se = splitExt(v);
  const x = se.main.replace(/\D/g, '');
  return (x.length === 11 && x[0] === '1' ? x.slice(1) : x) + (se.ext ? 'x' + se.ext : '');
}

// A display number ("+1 316-213-1089 ext9") as Eclipse holds it
// ("316-213-1089 x9"); anything else unchanged.
function eclipseNumber(n) {
  const m = String(n || '').match(/^\+1 (\d{3}-\d{3}-\d{4})(?: ext(\d+))?$/);
  return m ? m[1] + (m[2] ? ' x' + m[2] : '') : String(n || '');
}

// all_phones text (one "<number> (<label>)" per line) back to [{ number, label }].
function parseAllPhones(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => { const m = l.match(/^(.*?)\s*\(([^()]*)\)\s*$/); return m ? { number: m[1].trim(), label: cleanLabel(m[2]) } : { number: l, label: '' }; });
}

// [{ number, label }] to all_phones text, primary first.
function allPhonesText(list) {
  return (list || []).map((x) => phoneDisplay(x.number) + (x.label ? ' (' + x.label + ')' : '')).join('\n');
}

// <node-only> (lib-sync.js and build.js leave this part out of Code nodes)
if (typeof module !== 'undefined') module.exports = { cleanLabel, splitExt, phoneE164, phoneDisplay, phoneKey, eclipseNumber, parseAllPhones, allPhonesText };
// </node-only>
