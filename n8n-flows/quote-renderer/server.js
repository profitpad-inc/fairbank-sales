// Quote PDF renderer for Fairbank's n8n (quote-pdf flow).
//
// Same approach as the ProfitPad CRM's document templates
// (api/src/templates.ts renderPdf): headless Chromium (Playwright) prints an
// HTML page to PDF with scripts off and no network, so every image must
// already be in the page (data: URLs). The CRM's API drives a Playwright
// browser server over a websocket; n8n can't, so this wraps the browser in a
// small HTTP service instead:
//
//   POST /pdf    body: the HTML (text/html, up to 5 MB)   → application/pdf
//   GET  /health                                          → { ok: true }
//
// Optional query params on /pdf: format=Letter|Legal|A4, landscape=1,
// margin=<css length, 1 to 4 values> (default 0). A CSS @page rule in the
// page wins (preferCSSPageSize), as in the CRM.
//
// Reachable only on the Docker network n8n_net (no published port).

const http = require('node:http');
const { chromium } = require('playwright-core');

const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 5 * 1024 * 1024;
const MAX_RENDERS = 2;
const RENDER_TIMEOUT = 15000;

let browser = null;
function getBrowser() {
  if (browser) return browser;
  browser = chromium.launch({ args: ['--disable-dev-shm-usage'] }).then((b) => {
    b.on('disconnected', () => { browser = null; });
    return b;
  });
  browser.catch(() => { browser = null; });
  return browser;
}

// at most MAX_RENDERS at once; others wait their turn
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= MAX_RENDERS) await new Promise((resolve) => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    const next = waiting.shift();
    if (next) next();
  }
}

function margins(raw) {
  const parts = String(raw || '0').trim().split(/\s+/).slice(0, 4);
  const ok = parts.every((p) => /^\d+(\.\d+)?(in|mm|cm|px)?$/.test(p));
  const [top, right = top, bottom = top, left = right] = ok ? parts : ['0'];
  return { top, right, bottom, left };
}

async function renderPdf(html, opts) {
  return slot(async () => {
    const b = await getBrowser();
    const context = await b.newContext({ javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
    try {
      // data: URLs never reach the router; everything else is refused
      await context.route('**/*', (route) => route.abort('blockedbyclient'));
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: RENDER_TIMEOUT });
      const pdf = await page.pdf({
        format: opts.format,
        landscape: opts.landscape,
        margin: margins(opts.margin),
        printBackground: true,
        preferCSSPageSize: true,
      });
      return Buffer.from(pdf);
    } finally {
      await context.close().catch(() => undefined);
    }
  });
}

const PAGE_COUNT = '__PAGE_COUNT__';
// pages in a PDF Chromium wrote (same check as the CRM's pdfPages)
const pdfPages = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length;

function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}
const sendJson = (res, status, obj) => send(res, status, 'application/json', JSON.stringify(obj));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://renderer');
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, running, waiting: waiting.length });
  if (req.method !== 'POST' || url.pathname !== '/pdf') return sendJson(res, 404, { error: 'POST /pdf with the HTML as the body' });

  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { tooBig = true; return; }
    chunks.push(c);
  });
  req.on('end', async () => {
    if (tooBig) return sendJson(res, 413, { error: 'The page is over 5 MB.' });
    const html = Buffer.concat(chunks).toString('utf8');
    if (!html.trim()) return sendJson(res, 400, { error: 'Empty body: send the page HTML.' });
    const f = String(url.searchParams.get('format') || 'Letter').toLowerCase();
    const opts = {
      format: f === 'a4' ? 'A4' : f === 'legal' ? 'Legal' : 'Letter',
      landscape: url.searchParams.get('landscape') === '1',
      margin: url.searchParams.get('margin') || '0',
    };
    const started = Date.now();
    try {
      // "__PAGE_COUNT__" in the page becomes the printed page count: printed
      // once with 1, and again with the real count when it is more.
      let pdf = await renderPdf(html.split(PAGE_COUNT).join('1'), opts);
      if (html.includes(PAGE_COUNT)) {
        const pages = pdfPages(pdf);
        if (pages > 1) pdf = await renderPdf(html.split(PAGE_COUNT).join(String(pages)), opts);
      }
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdf.length, 'x-render-ms': String(Date.now() - started) });
      res.end(pdf);
    } catch (err) {
      console.error('render failed:', err && err.message);
      sendJson(res, 500, { error: 'Render failed: ' + ((err && err.message) || err) });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => console.log('quote renderer listening on ' + PORT));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    server.close();
    if (browser) await (await browser).close().catch(() => undefined);
    process.exit(0);
  });
}
