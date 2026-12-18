// Run with: npm test   (needs Node 18+, no packages to install)
process.env.PORT = process.env.PORT || '38417';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createServer, folderKeyFromUrl, cleanSegment, resolveTarget, assertMediaFire, PORT,
} = require('../server.js');

// ---- tiny helpers ------------------------------------------------------------

function request({ method = 'GET', pathname = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, method, path: pathname, headers: { Host: `localhost:${PORT}`, ...headers } },
      res => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not json */ }
          resolve({ status: res.statusCode, headers: res.headers, text: data, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const postJson = (obj, headers = {}) => request({
  method: 'POST',
  pathname: '/api/save',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(obj),
});

// Pretend to be MediaFire so the tests never touch the network
const realFetch = global.fetch;
function fakeMediaFire(url) {
  const u = String(url);
  const json = obj => new Response(JSON.stringify({ response: { result: 'Success', ...obj } }), {
    headers: { 'content-type': 'application/json' },
  });
  if (u.includes('/folder/get_info.php')) return json({ folder_info: { name: 'Demo' } });
  if (u.includes('/folder/get_content.php')) {
    const q = new URL(u).searchParams;
    if (q.get('folder_key') === 'rootkey' && q.get('content_type') === 'files') {
      return json({ folder_content: { files: [{ filename: 'a.txt', size: '3', links: { normal_download: 'https://www.mediafire.com/file/a/a.txt/file' } }] } });
    }
    if (q.get('folder_key') === 'rootkey' && q.get('content_type') === 'folders') {
      return json({ folder_content: { folders: [{ folderkey: 'subkey', name: 'Sub' }] } });
    }
    if (q.get('folder_key') === 'subkey' && q.get('content_type') === 'files') {
      return json({ folder_content: { files: [{ filename: 'b.txt', size: '5', links: { normal_download: 'https://www.mediafire.com/file/b/b.txt/file' } }] } });
    }
    return json({ folder_content: {} });
  }
  if (u.startsWith('https://www.mediafire.com/file/good/')) {
    return new Response('<a id="downloadButton" href="https://download1.mediafire.com/x/good.txt">', { headers: { 'content-type': 'text/html' } });
  }
  if (u.startsWith('https://www.mediafire.com/file/evil/')) {
    return new Response('<a id="downloadButton" href="https://evil.example/steal">', { headers: { 'content-type': 'text/html' } });
  }
  if (u.startsWith('https://download1.mediafire.com/')) return new Response('hello world');
  throw new Error('Unexpected network request in test: ' + u);
}

let server;
let tmp;

test.before(async () => {
  global.fetch = async input => fakeMediaFire(input);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfg-test-'));
  server = createServer();
  await new Promise(resolve => server.listen(PORT, '127.0.0.1', resolve));
});

test.after(async () => {
  global.fetch = realFetch;
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---- pure helpers ------------------------------------------------------------

test('folderKeyFromUrl understands the usual link shapes', () => {
  assert.equal(folderKeyFromUrl('https://www.mediafire.com/folder/abc123xyz/My%20Folder'), 'abc123xyz');
  assert.equal(folderKeyFromUrl('https://www.mediafire.com/?abc123xyz'), 'abc123xyz');
  assert.equal(folderKeyFromUrl('  abcdefghij123  '), 'abcdefghij123');
  assert.equal(folderKeyFromUrl('https://example.com/folder/abc123xyz'), null);
  assert.equal(folderKeyFromUrl('not a link'), null);
});

test('assertMediaFire only allows mediafire.com hosts', () => {
  assert.ok(assertMediaFire('https://www.mediafire.com/file/x/y'));
  assert.ok(assertMediaFire('https://download1234.mediafire.com/abc/file.zip'));
  assert.throws(() => assertMediaFire('https://evil.example/mediafire.com'), /Only mediafire\.com/);
  assert.throws(() => assertMediaFire('https://mediafire.com.evil.example/x'), /Only mediafire\.com/);
  assert.throws(() => assertMediaFire('file:///etc/passwd'), /Only mediafire\.com/);
  assert.throws(() => assertMediaFire('nope'), /Invalid link/);
});

test('cleanSegment fixes names that are illegal on Windows', () => {
  assert.equal(cleanSegment('a<b>c.txt'), 'a_b_c.txt');
  assert.equal(cleanSegment('name. '), 'name');
  assert.equal(cleanSegment('CON'), '_CON');
  assert.equal(cleanSegment('nul.txt'), '_nul.txt');
  assert.equal(cleanSegment('..foo'), '..foo');
});

test('resolveTarget keeps files inside the destination folder', () => {
  const { base, target } = resolveTarget(tmp, 'Sub/dir/file.txt');
  assert.equal(base, path.resolve(tmp));
  assert.equal(target, path.join(tmp, 'Sub', 'dir', 'file.txt'));

  const escaped = resolveTarget(tmp, '../../etc/passwd').target;
  assert.ok(escaped.startsWith(path.resolve(tmp) + path.sep));
  const backslashes = resolveTarget(tmp, '..\\..\\evil.txt').target;
  assert.ok(backslashes.startsWith(path.resolve(tmp) + path.sep));

  assert.throws(() => resolveTarget(tmp, '../..'), /Bad file name/);
});

// ---- the HTTP server ---------------------------------------------------------

test('serves the page on localhost with safe headers', async () => {
  const r = await request();
  assert.equal(r.status, 200);
  assert.match(r.text, /MediaFire Folder Grabber/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal((await request({ pathname: '/nope' })).status, 404);
});

test('rejects requests with a foreign Host header (DNS rebinding)', async () => {
  const r = await request({ headers: { Host: 'evil.example' } });
  assert.equal(r.status, 403);
});

test('rejects requests that come from another website (Origin check)', async () => {
  const r = await postJson({ link: 'https://www.mediafire.com/file/good/x', name: 'x.txt', dest: tmp }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(fs.existsSync(path.join(tmp, 'x.txt')), false);
  const sameOrigin = await request({ headers: { Origin: `http://localhost:${PORT}` } });
  assert.equal(sameOrigin.status, 200);
});

test('save refuses a body that is not JSON content', async () => {
  const r = await request({ method: 'POST', pathname: '/api/save', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
  const bad = await request({ method: 'POST', pathname: '/api/save', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
});

test('lists a folder including subfolders', async () => {
  const r = await request({ pathname: '/api/list?url=' + encodeURIComponent('https://www.mediafire.com/folder/rootkey/Demo') });
  assert.equal(r.status, 200);
  assert.equal(r.json.name, 'Demo');
  assert.deepEqual(r.json.files.map(f => f.path), ['a.txt', 'Sub/b.txt']);
  assert.deepEqual(r.json.files.map(f => f.size), [3, 5]);
});

test('list gives a clear error for a bad link', async () => {
  const r = await request({ pathname: '/api/list?url=' + encodeURIComponent('https://example.com/nothing') });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /folder key/);
});

test('save writes the file, then skips it on a re-run', async () => {
  const payload = { link: 'https://www.mediafire.com/file/good/good.txt/file', name: 'good.txt', relpath: 'Folder/good.txt', size: 11, dest: tmp };
  const first = await postJson(payload);
  assert.equal(first.status, 200);
  assert.equal(first.json.skipped, undefined);
  const target = path.join(tmp, 'Folder', 'good.txt');
  assert.equal(fs.readFileSync(target, 'utf8'), 'hello world');
  assert.equal(fs.existsSync(target + '.part'), false);

  const second = await postJson(payload);
  assert.equal(second.status, 200);
  assert.equal(second.json.skipped, true);
});

test('save cannot write outside the destination folder', async () => {
  const r = await postJson({ link: 'https://www.mediafire.com/file/good/good.txt/file', relpath: '../../escape.txt', dest: path.join(tmp, 'inner') });
  assert.equal(r.status, 200);
  assert.equal(fs.existsSync(path.join(tmp, 'escape.txt')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'inner', 'escape.txt')), true);
});

test('save refuses links that are not on mediafire.com', async () => {
  const offsite = await postJson({ link: 'https://evil.example/file', name: 'a.txt', dest: tmp });
  assert.equal(offsite.status, 400);
  assert.match(offsite.json.error, /Only mediafire\.com/);

  // a mediafire page that points the download at another site
  const sneaky = await postJson({ link: 'https://www.mediafire.com/file/evil/x/file', name: 'b.txt', dest: tmp });
  assert.equal(sneaky.status, 400);
  assert.equal(fs.existsSync(path.join(tmp, 'b.txt')), false);
});
