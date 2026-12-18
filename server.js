// MediaFire Folder Grabber - no dependencies, needs Node 18+
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const DEFAULT_DEST = path.join(os.homedir(), 'Downloads', 'MediaFire');
const PORT = Number(process.env.PORT) || 3000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const TIMEOUT_MS = 30000; // for API calls, page lookups and waiting for a download to start
const MAX_ATTEMPTS = 3;

// An error that retrying cannot fix (bad link, removed file, invalid folder...)
class PermanentError extends Error {}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function retry(fn, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const cancelled = signal && signal.aborted;
      if (e instanceof PermanentError || cancelled || attempt >= MAX_ATTEMPTS) throw e;
      await sleep(attempt * 1000);
    }
  }
}

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', c => {
      data += c;
      if (data.length > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function folderKeyFromUrl(u) {
  const s = String(u).trim();
  const m = s.match(/mediafire\.com\/(?:folder|\?)\/?([a-z0-9]+)/i);
  if (m) return m[1];
  return /^[a-z0-9]{10,16}$/i.test(s) ? s : null; // a bare folder key also works
}

function assertMediaFire(value) {
  let u;
  try { u = new URL(value); } catch { throw new PermanentError('Invalid link'); }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)mediafire\.com$/i.test(u.hostname)) {
    throw new PermanentError('Only mediafire.com links are allowed');
  }
  return u;
}

// The page only talks to this server from http://localhost:PORT. Refusing any other
// Host or Origin stops other websites in your browser from driving the local server
// (for example to write files to your disk) and blocks DNS-rebinding tricks.
function isLocalRequest(req) {
  const hosts = new Set();
  for (const h of ['localhost', '127.0.0.1']) {
    hosts.add(`${h}:${PORT}`);
    if (PORT === 80) hosts.add(h);
  }
  const host = String(req.headers.host || '').toLowerCase();
  if (!hosts.has(host)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const m = /^http:\/\/(.+)$/i.exec(origin);
  return !!m && hosts.has(m[1].toLowerCase());
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i; // reserved names on Windows

function cleanSegment(s) {
  s = String(s).replace(/[<>:"|?*\x00-\x1f]/g, '_').trim().replace(/[. ]+$/, '');
  return RESERVED.test(s) ? '_' + s : s;
}

// Work out where a file goes, making sure it stays inside the destination folder
function resolveTarget(dest, rel) {
  const d = String(dest || '').trim().replace(/^~(?=$|[\\/])/, os.homedir());
  const base = path.resolve(d || DEFAULT_DEST);
  const parts = String(rel || 'file')
    .split(/[\\/]+/)
    .map(cleanSegment)
    .filter(s => s && s !== '.' && s !== '..');
  if (!parts.length) throw new PermanentError('Bad file name');
  const target = path.join(base, ...parts);
  const within = path.relative(base, target);
  if (!within || within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within)) {
    throw new PermanentError('Bad file path');
  }
  return { base, target };
}

function api(endpoint, params) {
  return retry(async () => {
    const qs = new URLSearchParams({ ...params, response_format: 'json' });
    const r = await fetch(`https://www.mediafire.com/api/1.5/${endpoint}?${qs}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const j = await r.json();
    if (!j.response || j.response.result !== 'Success') {
      throw new PermanentError((j.response && j.response.message) || 'MediaFire API error');
    }
    return j.response;
  });
}

async function listFolder(key, prefix, out) {
  // files (paged)
  for (let chunk = 1; ; chunk++) {
    const res = await api('folder/get_content.php', { folder_key: key, content_type: 'files', chunk, chunk_size: 1000 });
    const files = res.folder_content.files || [];
    for (const f of files) {
      out.push({
        name: f.filename,
        path: prefix + f.filename,
        size: Number(f.size || 0),
        link: f.links && f.links.normal_download,
      });
    }
    if (res.folder_content.more_chunks !== 'yes') break;
  }
  // subfolders
  for (let chunk = 1; ; chunk++) {
    const res = await api('folder/get_content.php', { folder_key: key, content_type: 'folders', chunk, chunk_size: 1000 });
    const folders = res.folder_content.folders || [];
    for (const d of folders) await listFolder(d.folderkey, prefix + d.name + '/', out);
    if (res.folder_content.more_chunks !== 'yes') break;
  }
}

async function directLink(pageUrl) {
  const u = assertMediaFire(pageUrl);
  const r = await fetch(u, {
    headers: { 'User-Agent': UA },
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  assertMediaFire(r.url || u.href); // a redirect must not leave mediafire.com
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('text/html')) { // already a file
    if (r.body) r.body.cancel().catch(() => {});
    return { url: r.url || u.href };
  }
  const html = await r.text();
  const m = html.match(/id="downloadButton"[^>]*href="([^"]+)"/i) ||
            html.match(/href="(https?:\/\/download[^"]+mediafire\.com[^"]+)"/i) ||
            html.match(/aria-label="Download file"[^>]*href="([^"]+)"/i);
  if (!m) throw new PermanentError('Direct link not found (file may be removed or password protected)');
  const direct = m[1].replace(/&amp;/g, '&');
  assertMediaFire(direct);
  return { url: direct };
}

// Start fetching a file. The timeout only covers waiting for the response to begin;
// the transfer itself can take as long as it needs.
async function fetchFile(url, signal) {
  const ctrl = new AbortController();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function openUpstream(pageUrl, signal) {
  const { url: direct } = await directLink(pageUrl);
  const up = await fetchFile(direct, signal);
  if (!up.ok) {
    if (up.body) up.body.cancel().catch(() => {});
    const msg = 'MediaFire returned ' + up.status;
    throw (up.status >= 500 || up.status === 429) ? new Error(msg) : new PermanentError(msg);
  }
  return up;
}

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

async function handle(req, res) {
  if (!isLocalRequest(req)) {
    return send(res, 403, { error: `Forbidden: open this tool at http://localhost:${PORT}` });
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === '/api/list') {
      const key = folderKeyFromUrl(url.searchParams.get('url') || '');
      if (!key) return send(res, 400, { error: 'Could not find a folder key in that link. Use a link like https://www.mediafire.com/folder/abc123xyz/Name' });
      const info = await api('folder/get_info.php', { folder_key: key });
      const files = [];
      await listFolder(key, '', files);
      return send(res, 200, { name: info.folder_info.name, files });
    }

    if (url.pathname === '/api/download') {
      const page = url.searchParams.get('link');
      const name = url.searchParams.get('name') || 'file';
      const ctrl = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
      const upstream = await retry(() => openUpstream(page, ctrl.signal), ctrl.signal);
      const headers = {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      };
      const len = upstream.headers.get('content-length');
      if (len && !upstream.headers.get('content-encoding')) headers['Content-Length'] = len;
      res.writeHead(200, headers);
      await pipeline(Readable.fromWeb(upstream.body), res, { signal: ctrl.signal });
      return;
    }

    if (url.pathname === '/api/defaultdest') {
      return send(res, 200, { dest: DEFAULT_DEST });
    }

    // Save a file straight to disk on this computer (no browser save prompt)
    if (url.pathname === '/api/save' && req.method === 'POST') {
      if (!/^application\/json/i.test(req.headers['content-type'] || '')) {
        return send(res, 415, { error: 'Content-Type must be application/json' });
      }
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (e) {
        return send(res, 400, { error: e.message === 'Request body too large' ? e.message : 'Invalid JSON' });
      }
      const { target } = resolveTarget(body.dest, body.relpath || body.name);

      // Re-running the same folder skips files that are already complete
      const expected = Number(body.size) || 0;
      const existing = fs.statSync(target, { throwIfNoEntry: false });
      if (existing && existing.isFile() && expected > 0 && existing.size === expected) {
        return send(res, 200, { ok: true, skipped: true, path: target });
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      const ctrl = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
      // Download to a .part file first so an interrupted download never looks finished
      const tmp = target + '.part';
      try {
        await retry(async () => {
          const upstream = await openUpstream(body.link, ctrl.signal);
          await pipeline(Readable.fromWeb(upstream.body), fs.createWriteStream(tmp), { signal: ctrl.signal });
        }, ctrl.signal);
        fs.renameSync(tmp, target);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      return send(res, 200, { ok: true, path: target });
    }

    // static UI
    if (url.pathname !== '/' && url.pathname !== '/index.html') return send(res, 404, { error: 'Not found' });
    const html = fs.readFileSync(path.join(__dirname, 'index.html'));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(html);
  } catch (e) {
    if (!res.headersSent) send(res, e instanceof PermanentError ? 400 : 500, { error: e.message });
    else res.end();
  }
}

function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
}

if (require.main === module) {
  const server = createServer();
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use. Close whatever is using it, or choose another port (see the README).`
      : e.message);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`MediaFire Grabber running at http://localhost:${PORT}`));
}

module.exports = { createServer, folderKeyFromUrl, cleanSegment, resolveTarget, assertMediaFire, isLocalRequest, PORT };
