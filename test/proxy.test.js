// The proxy must reach the real canvas by its token, never a SPA that answers
// 200 HTML to any path, and never another copy of itself (which serves the same
// canvas page); a probe from one copy must not make another copy search.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, test } from 'node:test';
import * as proxyModule from '../src/proxy.js';

const { createCanvasProxy, createRegisteredProxy, PROXY_MARK } = proxyModule;

const TOKEN = 'testtoken_' + Math.random().toString(36).slice(2, 14).padEnd(12, 'x');
const PUB = 'https://example-host.tailnet.ts.net:8450';
const cleanup = [];
after(async () => { for (const fn of cleanup) await fn(); });

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => {
      cleanup.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
      resolve(server.address().port);
    });
  });
}

function get(port, path, headers = {}, payload) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers, method: payload === undefined ? 'GET' : 'POST' }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function startProxy(candidates) {
  const found = [];
  const proxy = createCanvasProxy({ listenPort: 0, publicOrigin: PUB, candidatePorts: () => candidates(), onFound: (p) => found.push(p) });
  const port = await proxy.start();
  cleanup.push(() => proxy.stop());
  return { proxy, port, found };
}

const canvasPort = await listen((q, s) => {
  if (q.url === `/${TOKEN}/`) {
    s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return s.end(`<script>{"base":"/${TOKEN}/"}</script>fake-canvas`);
  }
  if (q.url === `/${TOKEN}/files/a.html`) {
    s.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': `default-src 'self'; frame-ancestors http://127.0.0.1:${canvasPortRef.port} http://localhost:${canvasPortRef.port}` });
    return s.end('artboard');
  }
  if (q.url === `/${TOKEN}/echo`) {
    s.writeHead(200, { 'content-type': 'application/json' });
    return s.end(JSON.stringify({ host: q.headers.host, origin: q.headers.origin ?? null, referer: q.headers.referer ?? null, mark: q.headers[PROXY_MARK] ?? null }));
  }
  s.writeHead(404, { 'content-type': 'application/json' });
  s.end('{"error":"not-found"}');
});
const canvasPortRef = { port: canvasPort };
const spaPort = await listen((q, s) => {
  s.writeHead(200, { 'content-type': 'text/html' });
  s.end('<html>spa</html>');
});

test('finds the canvas by token, never a catch-all SPA nor another proxy copy', async () => {
  const a = await startProxy(() => [spaPort, canvasPort]);
  const viaA = await get(a.port, `/${TOKEN}/`);
  assert.equal(viaA.status, 200);
  assert.match(viaA.body, /fake-canvas/);
  assert.deepEqual(a.found, [canvasPort]);

  // A serves the canvas page for TOKEN; B sees A as a candidate and must skip it.
  const b = await startProxy(() => [a.port, spaPort, canvasPort]);
  const viaB = await get(b.port, `/${TOKEN}/`);
  assert.equal(viaB.status, 200);
  assert.match(viaB.body, /fake-canvas/);
  assert.deepEqual(b.found, [canvasPort]);
  assert.deepEqual(a.found, [canvasPort], "B's probe never made A search again");
});

test('rewrites Host and Origin, drops Referer and adds the public origin to the CSP', async () => {
  const p = await startProxy(() => [canvasPort]);
  const echo = await get(p.port, `/${TOKEN}/echo`, { origin: PUB, referer: `${PUB}/x` });
  assert.deepEqual(JSON.parse(echo.body), { host: `127.0.0.1:${canvasPort}`, origin: `http://127.0.0.1:${canvasPort}`, referer: null, mark: null });
  const art = await get(p.port, `/${TOKEN}/files/a.html`);
  assert.equal(art.headers['content-security-policy'], `default-src 'self'; frame-ancestors http://127.0.0.1:${canvasPort} ${PUB} http://localhost:${canvasPort}`);
  assert.equal(art.headers[PROXY_MARK], '1');
});

test('unknown token answers 502 with a hint', async () => {
  const p = await startProxy(() => [spaPort, canvasPort]);
  const res = await get(p.port, '/unknownunknownunknown00/');
  assert.equal(res.status, 502);
  assert.equal(res.body, 'gentle-design canvas not found: open it (gentle_design open) and use its token path\n');
  assert.deepEqual(p.found, []);
});

test('a marked probe gets 404 without discovery', async () => {
  const p = await startProxy(() => [canvasPort]);
  const res = await get(p.port, `/${TOKEN}/`, { [PROXY_MARK]: 'probe' });
  assert.equal(res.status, 404);
  assert.deepEqual(p.found, []);
});

const A = 'project_a_token_1234';
const B = 'project_b_token_1234';
const local = (port, token) => `http://127.0.0.1:${port}/${token}/`;

async function startRegistered() {
  const proxy = createRegisteredProxy({ listenPort: 0, publicOrigin: PUB });
  const port = await proxy.start();
  cleanup.push(() => proxy.stop());
  return { proxy, port };
}

async function expectUnrouted(port, path, headers = {}, status = 502) {
  const result = await get(port, path, headers);
  assert.equal(result.status, status);
  assert.equal(result.headers[PROXY_MARK], '1');
  assert.equal(result.body, status === 404 ? '' : 'gentle-design canvas not found: open it (gentle_design open) and use its token path\n');
}

test('registered proxy selects by token without probing and keeps canvas HTTP forwarding', async () => {
  const { proxy, port } = await startRegistered();
  const seen = [];
  const first = await listen(async (q, s) => {
    q.setEncoding('utf8');
    let body = '';
    for await (const chunk of q) body += chunk;
    seen.push(q.url);
    s.writeHead(201, { 'content-security-policy': `frame-ancestors http://127.0.0.1:${first}` });
    s.end(JSON.stringify([q.method, body, q.headers.host, q.headers.origin, q.headers.referer, q.headers[PROXY_MARK]]));
  });
  const second = await listen((q, s) => { seen.push(q.url); s.end('second'); });
  proxy.register({}, `${local(first, A)}d/example/`);
  proxy.register({}, local(second, B));
  const path = `/${A}/comments?design=example`;
  const result = await get(port, path, { origin: PUB, referer: PUB }, 'new comment');
  assert.equal(result.status, 201);
  assert.equal(result.headers[PROXY_MARK], '1');
  assert.equal(result.headers['content-security-policy'], `frame-ancestors http://127.0.0.1:${first} ${PUB}`);
  assert.deepEqual(JSON.parse(result.body), ['POST', 'new comment', `127.0.0.1:${first}`, `http://127.0.0.1:${first}`, null, null]);
  assert.equal((await get(port, `/${B}/`)).body, 'second');
  for (const missing of ['/', '/events', '/unknown_token_123456/', `//${A}/`, `http://127.0.0.1:${port}/${A}/`]) {
    await expectUnrouted(port, missing);
  }
  await expectUnrouted(port, `/${A}/`, { [PROXY_MARK]: 'probe' }, 404);
  assert.deepEqual(seen, [path, `/${B}/`]);
});

test('registered proxy rejects invalid targets, self-routing and token collisions without changing routes', async () => {
  const { proxy, port } = await startRegistered();
  const a = {};
  const b = {};
  const seen = [];
  const first = await listen((q, s) => { seen.push(q.url); s.end('first'); });
  const second = await listen((q, s) => { seen.push(q.url); s.end('second'); });
  proxy.register(a, local(first, A));
  proxy.register(b, local(second, B));

  const invalid = [
    `http://example.com:${first}/${A}/`, `http://127.0.0.1.example.com:${first}/${A}/`,
    `https://127.0.0.1:${first}/${A}/`, `http://user@127.0.0.1:${first}/${A}/`,
    local(0, A), local(65536, A), local(port, A), local(first, 'short'),
    local(first, 'a'.repeat(129)), local(first, `!${A}`), local(first, `${A}/../${B}`),
  ];
  for (const url of invalid) assert.throws(() => proxy.register(a, url));
  assert.throws(() => proxy.register(a, local(first, B)));
  assert.throws(() => proxy.register({}, local(first, A)));
  proxy.unregister({});
  assert.deepEqual(seen, []);
  assert.equal((await get(port, `/${A}/`)).body, 'first');
  assert.equal((await get(port, `/${B}/`)).body, 'second');
  assert.deepEqual(seen, [`/${A}/`, `/${B}/`]);
});

function openEventStream(port, token) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: `/${token}/events` }, (res) => {
      res.on('error', reject);
      res.once('data', (chunk) => {
        const closed = new Promise((done) => res.once('close', () => done(res.complete)));
        resolve({ status: res.statusCode, first: chunk.toString(), closed });
      });
      res.once('end', () => reject(new Error('Event stream ended before emitting an event')));
    }).on('error', reject);
  });
}

test('rotation and unregister abort live streams on both sides without disturbing another owner', { timeout: 5000 }, async () => {
  const { proxy, port } = await startRegistered();
  const owner = {};
  const peer = {};
  const streams = [];
  const upstream = await listen((q, s) => {
    if (!q.url.endsWith('/events')) return s.end('canvas');
    streams.push(new Promise((resolve) => s.once('close', () => resolve(s.writableFinished))));
    s.writeHead(200, { 'content-type': 'text/event-stream' });
    s.write('data: ready\n\n');
  });
  const rotated = 'rotated_token_123456';
  proxy.register(owner, local(upstream, A));
  proxy.register(peer, local(upstream, B));
  const original = await openEventStream(port, A);
  assert.equal(original.status, 200);
  assert.equal(original.first, 'data: ready\n\n');
  proxy.register(owner, `${local(upstream, A)}d/another-design/`);
  proxy.register(owner, local(upstream, rotated));
  assert.deepEqual(await Promise.all([original.closed, streams[0]]), [false, false]);
  await expectUnrouted(port, `/${A}/events`);
  assert.equal((await get(port, `/${B}/`)).body, 'canvas');

  const next = await openEventStream(port, rotated);
  assert.equal(next.status, 200);
  assert.equal(next.first, 'data: ready\n\n');
  proxy.unregister(owner);
  assert.deepEqual(await Promise.all([next.closed, streams[1]]), [false, false]);
  await expectUnrouted(port, `/${rotated}/events`);
  assert.equal((await get(port, `/${B}/`)).body, 'canvas');
});
