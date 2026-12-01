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

// ---- POST /image: HEIC / HEIF to PNG or JPEG (libheif's heif-dec) ----------
// Body: the image bytes (up to 40 MB). ?format=png (default) or jpeg,
// &quality=1-100 (JPEG only, default 90). Answers the converted image, or
// 415 when the decoder cannot read it. Only the primary image is written.
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MAX_IMAGE = 40 * 1024 * 1024;
const IMAGE_TIMEOUT = 60000;
const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: IMAGE_TIMEOUT, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) { err.stderr = String(stderr || ''); return reject(err); }
    resolve(stdout);
  });
});

async function convertHeif(buf, format, quality) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'heif-'));
  try {
    const input = path.join(dir, 'in.heic');
    const output = path.join(dir, 'out.' + (format === 'jpeg' ? 'jpg' : 'png'));
    await fs.writeFile(input, buf);
    const args = (format === 'jpeg' ? ['-q', String(quality)] : []).concat([input, output]);
    // libheif 1.17 calls the tool heif-dec; older builds heif-convert
    try {
      await run('heif-dec', args);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      await run('heif-convert', args);
    }
    // some builds add a suffix (out-1.png) for files with several images
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('out')).sort();
    if (!files.length) throw new Error('the decoder wrote no image');
    return await fs.readFile(path.join(dir, files.includes(path.basename(output)) ? path.basename(output) : files[0]));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// &b64=1: the body is JSON { "data": "<base64>" } and the answer is JSON
// { contentType, bytes, data: "<base64>" }. For n8n Code nodes, whose
// this.helpers.httpRequest does not send a raw Buffer body intact.
function handleImage(req, res, url) {
  const format = String(url.searchParams.get('format') || 'png').toLowerCase() === 'jpeg' ? 'jpeg' : 'png';
  const q = Math.round(Number(url.searchParams.get('quality') || 90));
  const quality = q >= 1 && q <= 100 ? q : 90;
  const b64 = url.searchParams.get('b64') === '1';
  const limit = b64 ? Math.ceil(MAX_IMAGE * 1.4) : MAX_IMAGE;
  const chunks = [];
  let size = 0;
  let tooBig = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > limit) { tooBig = true; return; }
    chunks.push(c);
  });
  req.on('end', async () => {
    if (tooBig) return sendJson(res, 413, { error: 'The image is over 40 MB.' });
    if (!size) return sendJson(res, 400, { error: 'Empty body: send the image bytes.' });
    let input = Buffer.concat(chunks);
    if (b64) {
      try {
        input = Buffer.from(String(JSON.parse(input.toString('utf8')).data || ''), 'base64');
      } catch (err) {
        return sendJson(res, 400, { error: 'With b64=1 send JSON { "data": "<base64>" }.' });
      }
      if (!input.length) return sendJson(res, 400, { error: 'Empty data: send the image as base64.' });
    }
    const started = Date.now();
    try {
      const out = await slot(() => convertHeif(input, format, quality));
      const contentType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      if (b64) return sendJson(res, 200, { contentType, bytes: out.length, ms: Date.now() - started, data: out.toString('base64') });
      res.writeHead(200, { 'content-type': contentType, 'content-length': out.length, 'x-convert-ms': String(Date.now() - started) });
      res.end(out);
    } catch (err) {
      console.error('image convert failed:', err && err.message, err && err.stderr);
      sendJson(res, err && err.code === 'ENOENT' ? 500 : 415, { error: 'Could not convert the image: ' + String((err && (err.stderr || err.message)) || err).trim().slice(0, 400) });
    }
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://renderer');
  if (req.method === 'GET' && url.pathname === '/health') return sendJson(res, 200, { ok: true, running, waiting: waiting.length });
  if (req.method === 'POST' && url.pathname === '/image') return handleImage(req, res, url);
  if (req.method !== 'POST' || url.pathname !== '/pdf') return sendJson(res, 404, { error: 'POST /pdf with the HTML as the body, or POST /image with HEIC bytes' });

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
