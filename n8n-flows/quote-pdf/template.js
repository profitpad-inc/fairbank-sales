// Fairbank quotation, the Eclipse printout layout, as an HTML page for the
// quote renderer (Chromium prints it to PDF). Source of truth for the
// `Build HTML` Code node in n8n-flows/quote-pdf.json: build-flow.js pastes
// this file into that node, so edit here and rebuild.
//
// Mirrors the Eclipse quote PDF (e.g. "Quote 65717814453.pdf", S2735070.0001)
// and reuses the CSS of Fairbank's HubSpot quote template (copied into the
// ProfitPad CRM as scripts/document-templates/fairbank-quotation.liquid).
//
// buildQuoteHtml(q) takes:
//   quoteNumber        'S2735070.0001'
//   expirationDate     'YYYY-MM-DD' or ''
//   branch             { name, lines: ['989 W Steeple Bay Pkwy', 'WICHITA, KS 67217', 'Phone …', 'Fax …'] }
//   quoteTo, shipTo    { name, lines: [street…, 'City, ST 12345'] }
//   customerNumber, customerPo, jobName, salesperson, writer, shipVia,
//   terms, shipDate ('YYYY-MM-DD' or ''), freightAllowed ('Yes' / 'No')
//   lines              [{ qty, uom, title, descLines: [], unitPrice, ext }]
//   subtotal, shipping, amountDue   numbers
//   notes              optional text (replaces the standard notes)
//   printedBy, printedAt (ISO; shown in America/Chicago, as Eclipse does)
//   logoDataUrl, barcodeDataUrl     data: URLs (the renderer has no network)
// The page count box reads "1 of __PAGE_COUNT__"; the renderer fills it in.

const QUOTE_CSS = `
  @page { size: Letter; margin: 0.3in 0.5in 0.35in; }
  :root {
    --font-base: 9.5pt; --font-quotation-title: 20pt; --font-branch-info: 9pt;
    --font-meta: 8.5pt; --font-meta-header: 8pt; --font-addr: 9pt; --font-addr-label: 8pt;
    --font-info-header: 7.5pt; --font-info-cell: 9pt; --font-lines-header: 8.5pt;
    --font-lines-cell: 9pt; --font-lines-sub: 8pt; --font-notes: 9pt; --font-totals: 9pt; --font-footer: 7.5pt;
    --color-text: #000; --color-text-footer: #444; --color-border: #000; --color-header-bg: #ebebeb;
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: var(--font-base); color: var(--color-text);
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }

  .fq-header { display: table; width: 100%; padding-bottom: 4px; }
  .fq-header-left { display: table-cell; width: 65%; vertical-align: top; padding: 4px 10px 4px 0; }
  .fq-header-right { display: table-cell; width: 35%; vertical-align: top; }
  .fq-logo img { max-height: 100px; max-width: 420px; display: block; margin: 12px 0 6px; }
  .fq-branch-info { font-size: var(--font-branch-info); line-height: 1; margin-top: 36px; }

  .fq-barcode { display: block; width: 100%; height: 26px; margin: 0 auto 4px; }
  .fq-quotation-title { text-align: center; font-size: var(--font-quotation-title); font-weight: bold;
    letter-spacing: 1px; margin-bottom: 6px; line-height: 1; }

  .fq-right-meta { width: 100%; border-collapse: collapse; border: 1px solid var(--color-border); font-size: var(--font-meta); }
  .fq-right-meta th { font-weight: bold; font-size: var(--font-meta-header); text-align: center; padding: 2px 4px;
    border-bottom: 1px solid var(--color-border); background: var(--color-header-bg); line-height: 1; }
  .fq-right-meta td { padding: 2px 4px; vertical-align: top; line-height: 1; }
  .fq-right-meta .sep-right { border-right: 1px solid var(--color-border); }
  .fq-right-meta .sep-bottom { border-bottom: 1px solid var(--color-border); }
  .fq-right-meta .branch-cell { padding: 4px 6px; }
  .fq-right-meta .page-cell { text-align: right; vertical-align: middle; }

  .fq-addresses { display: table; width: 100%; border-bottom: 1px solid var(--color-border); }
  .fq-addr-cell { display: table-cell; width: 50%; padding: 10px 12px 16px; vertical-align: top;
    font-size: var(--font-addr); line-height: 1; }
  .fq-addr-label { font-size: var(--font-addr-label); margin-bottom: 30px; letter-spacing: 0.3px; }
  .fq-addr-line { padding-left: 30px; }

  .fq-info { width: 100%; border-collapse: collapse; }
  .fq-info + .fq-info { margin-top: -1px; }
  .fq-info th { font-weight: normal; font-size: var(--font-info-header); text-align: center; padding: 6px 4px;
    border: 1px solid var(--color-border); letter-spacing: 0.2px; white-space: nowrap; background: var(--color-header-bg); }
  .fq-info td { font-size: var(--font-info-cell); text-align: center; padding: 6px 5px; height: 26px;
    border: 1px solid var(--color-border); vertical-align: middle; }

  .fq-lines { width: 100%; border-collapse: collapse; margin-top: -1px; }
  .fq-lines thead th { font-weight: normal; font-size: var(--font-lines-header); text-align: center; padding: 3px 5px;
    border: 1px solid var(--color-border); background: var(--color-header-bg); white-space: nowrap; line-height: 1; }
  .fq-lines tbody td { font-size: var(--font-lines-cell); padding: 2px 5px; vertical-align: top;
    border-right: 1px solid var(--color-border); line-height: 1; }
  .fq-lines tbody td:first-child { border-left: 1px solid var(--color-border); text-align: right; }
  .fq-lines tbody td.num { text-align: right; white-space: nowrap; }
  .fq-lines tbody tr.li-main td { padding-top: 6px; }
  .fq-lines tbody tr.li-desc td { padding-top: 1px; padding-bottom: 1px; font-size: var(--font-lines-sub); }
  .fq-lines tbody.li-group { break-inside: avoid; page-break-inside: avoid; }
  .fq-lines tfoot tr.li-close td { height: 0; padding: 0; font-size: 0; line-height: 0;
    border-top: 1px solid var(--color-border); border-right: 1px solid var(--color-border); }
  .fq-lines tfoot tr.li-close td:first-child { border-left: 1px solid var(--color-border); }
  .fq-lines tbody tr.li-spacer td { padding: 0; border-bottom: 1px solid var(--color-border); }
  .fq-lines tbody tr.li-spacer td:first-child { border-left: 1px solid var(--color-border); }

  .fq-bottom { display: table; width: 100%; break-inside: avoid; }
  .fq-notes { display: table-cell; width: 66%; padding: 6px 10px 6px 0; vertical-align: top;
    font-size: var(--font-notes); line-height: 1.05; }
  .fq-notes p { margin: 0 0 10px; }
  .fq-totals { display: table-cell; width: 34%; padding: 0 0 6px; vertical-align: top; }
  .fq-totals table { width: 100%; border-collapse: collapse; border: 1px solid var(--color-border); margin-top: -1px; }
  .fq-totals td { font-size: var(--font-totals); padding: 6px; border: 1px solid var(--color-border); width: 50%; line-height: 1.6; }
  .fq-totals td:last-child { text-align: right; white-space: nowrap; }
  .fq-totals .total-final td { padding: 8px 6px; }

  .fq-footer { margin-top: 36px; font-size: var(--font-footer); color: var(--color-text-footer); }
`;

function buildQuoteHtml(q) {
  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const lines = (arr) => (arr || []).filter((x) => String(x || '').trim()).map(esc).join('<br>');
  const fixed = (n, d) => (n == null || !isFinite(Number(n)) ? '' : Number(n).toFixed(d));
  const mdy = (iso) => {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[2] + '/' + m[3] + '/' + m[1] : '';
  };
  const printed = (() => {
    const d = q.printedAt ? new Date(q.printedAt) : new Date();
    const parts = {};
    for (const p of new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZoneName: 'short',
    }).formatToParts(d)) parts[p.type] = p.value;
    return parts.month + '/' + parts.day + '/' + parts.year + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second +
      ' ' + String(parts.dayPeriod || '').toUpperCase() + ' ' + (parts.timeZoneName || '');
  })();

  const branch = q.branch || {};
  const branchBlock = esc(branch.name) + (branch.lines && branch.lines.length ? '<br>' + lines(branch.lines) : '');

  // The column dividers run down to the totals, as on the Eclipse form: a
  // spacer row fills what the lines leave of one page (about 400px of line
  // area; each line is about 14px for its main row and 11px per sub-line).
  const used = (q.lines || []).reduce((h, l) => h + 16 + 11 * ((l.descLines || []).length), 0);
  const spacer = Math.max(24, 400 - used);

  const lineRows = (q.lines || []).map((l) => {
    const uom = esc(l.uom || 'ea');
    return '<tbody class="li-group"><tr class="li-main">' +
      '<td>' + esc(l.qty) + uom + '</td>' +
      '<td>' + esc(l.title) + '</td>' +
      '<td class="num">' + (l.unitPrice == null ? '' : fixed(l.unitPrice, 3) + '/' + uom) + '</td>' +
      '<td class="num">' + fixed(l.ext, 2) + '</td></tr>' +
      ((l.descLines || []).length
        ? '<tr class="li-desc"><td></td><td>' + lines(l.descLines) + '</td><td></td><td></td></tr>'
        : '') +
      '</tbody>';
  }).join('');

  const notes = q.notes
    ? '<p>' + esc(q.notes).replace(/\r?\n/g, '<br>') + '</p>'
    : '<p>This is a Quotation.<br>Price is firm for 10 days, subject to change without notice after 10 days.<br>Applicable taxes extra.</p>' +
      '<p>WARNING: Products may Contain Phthalates or Nickel -<br>www.P65Warnings.ca.gov</p>';

  const addr = (label, a) => '<div class="fq-addr-cell"><div class="fq-addr-label">' + label + '</div>' +
    '<div class="fq-addr-line">' + lines([a && a.name].concat((a && a.lines) || [])) + '</div></div>';

  return '<!doctype html><html><head><meta charset="utf-8"><title>Quote ' + esc(q.quoteNumber) + '</title>' +
    '<style>' + QUOTE_CSS + '</style></head><body>' +
    '<div class="fq-header"><div class="fq-header-left">' +
      (q.logoDataUrl ? '<div class="fq-logo"><img src="' + esc(q.logoDataUrl) + '" alt="Fairbank"></div>' : '') +
      '<div class="fq-branch-info">' + branchBlock + '</div></div>' +
    '<div class="fq-header-right">' +
      (q.barcodeDataUrl ? '<img class="fq-barcode" src="' + esc(q.barcodeDataUrl) + '" alt="">' : '') +
      '<div class="fq-quotation-title">Quotation</div>' +
      '<table class="fq-right-meta" cellpadding="0" cellspacing="0">' +
        '<colgroup><col style="width:45%"><col style="width:23%"><col style="width:32%"></colgroup>' +
        '<tr><th class="sep-right">EXPIRATION DATE</th><th colspan="2">QUOTE NUMBER</th></tr>' +
        '<tr><td class="sep-right sep-bottom">' + esc(mdy(q.expirationDate)) + '</td><td colspan="2" class="sep-bottom">' + esc(q.quoteNumber) + '</td></tr>' +
        '<tr><td colspan="2" rowspan="2" class="sep-right branch-cell">' + branchBlock + '</td><th>PAGE NO.</th></tr>' +
        '<tr><td class="page-cell">1 of __PAGE_COUNT__</td></tr>' +
      '</table></div></div>' +
    '<div class="fq-addresses">' + addr('QUOTE TO:', q.quoteTo) + addr('SHIP TO:', q.shipTo) + '</div>' +
    '<table class="fq-info"><tr><th style="width:18%">CUSTOMER NUMBER</th><th style="width:27%">CUSTOMER PO NUMBER</th>' +
      '<th style="width:28%">JOB NAME / RELEASE NUMBER</th><th style="width:27%">SALESPERSON</th></tr>' +
      '<tr><td>' + esc(q.customerNumber) + '</td><td>' + esc(q.customerPo) + '</td><td>' + esc(q.jobName) + '</td><td>' + esc(q.salesperson) + '</td></tr></table>' +
    '<table class="fq-info"><tr><th style="width:28%">WRITER</th><th style="width:20%">SHIP VIA</th><th style="width:22%">TERMS</th>' +
      '<th style="width:15%">SHIP DATE</th><th style="width:15%">FREIGHT ALLOWED</th></tr>' +
      '<tr><td>' + esc(q.writer) + '</td><td>' + esc(q.shipVia) + '</td><td>' + esc(q.terms) + '</td><td>' + esc(mdy(q.shipDate)) + '</td><td>' + esc(q.freightAllowed || 'No') + '</td></tr></table>' +
    '<table class="fq-lines" cellpadding="0" cellspacing="0">' +
      '<thead><tr><th style="width:18%">ORDER QTY</th><th style="width:48%">DESCRIPTION</th>' +
      '<th style="width:17%">UNIT PRICE</th><th style="width:17%">EXT PRICE</th></tr></thead>' +
      lineRows +
      '<tbody><tr class="li-spacer"><td style="height:' + spacer + 'px"></td><td></td><td></td><td></td></tr></tbody>' +
      '<tfoot><tr class="li-close"><td></td><td></td><td></td><td></td></tr></tfoot></table>' +
    '<div class="fq-bottom"><div class="fq-notes">' + notes + '</div>' +
      '<div class="fq-totals"><table cellpadding="0" cellspacing="0">' +
        '<tr><td>Subtotal<br>S&amp;H Charges</td><td>' + fixed(q.subtotal, 2) + '<br>' + fixed(q.shipping || 0, 2) + '</td></tr>' +
        '<tr class="total-final"><td>Amount Due</td><td>' + fixed(q.amountDue, 2) + '</td></tr>' +
      '</table></div></div>' +
    '<div class="fq-footer">Printed By: ' + esc(q.printedBy) + ' on ' + esc(printed) + '</div>' +
    '</body></html>';
}

// Code 128 (set B, with set C for runs of digits) as an SVG data URL, so the
// barcode needs no outside service. Bars only, no text.
function code128DataUrl(text) {
  const P = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
  const s = String(text || '');
  const codes = [];
  let set = null, i = 0;
  const digitRun = (k) => { let n = 0; while (k + n < s.length && /\d/.test(s[k + n])) n++; return n; };
  while (i < s.length) {
    const run = digitRun(i);
    if (run >= 4 || (set === 'C' && run >= 2)) {
      const even = run - (run % 2);
      if (set !== 'C') { codes.push(set === null ? 105 : 99); set = 'C'; }
      for (let k = 0; k < even; k += 2) codes.push(Number(s.substr(i + k, 2)));
      i += even;
    } else {
      if (set !== 'B') { codes.push(set === null ? 104 : 100); set = 'B'; }
      const c = s.charCodeAt(i);
      codes.push(c >= 32 && c <= 127 ? c - 32 : 0);
      i++;
    }
  }
  let sum = codes[0];
  for (let k = 1; k < codes.length; k++) sum += codes[k] * k;
  codes.push(sum % 103, 106);
  const quiet = 10;
  let x = quiet, rects = '';
  for (const c of codes) {
    const w = P[c];
    for (let k = 0; k < w.length; k++) {
      const n = Number(w[k]);
      if (k % 2 === 0) rects += '<rect x="' + x + '" y="0" width="' + n + '" height="40"/>';
      x += n;
    }
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (x + quiet) + ' 40" preserveAspectRatio="none" shape-rendering="crispEdges">' + rects + '</svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

if (typeof module !== 'undefined') module.exports = { buildQuoteHtml, code128DataUrl, QUOTE_CSS };
