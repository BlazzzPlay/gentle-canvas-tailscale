import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSharedProxy } from '../src/shared.js';

const host = 'box.tailnet.ts.net';
const publicOrigin = `https://${host}:8450`;
const otherOrigin = `https://${host}:8443`;
const A = 'token_for_canvas_alpha';
const B = 'token_for_canvas_beta';

async function listen(t, answer) {
  const server = http.createServer(answer).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t?.after(() => close(server));
  return server;
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function get(port, token) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/${token}/`, agent: false }, (res) => {
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('HTTP test request timed out')));
  });
}

async function fixture(t, { foreign = false } = {}) {
  const scratch = await mkdtemp(join(tmpdir(), 'canvas-broker-test-'));
  const oldPath = process.env.PATH;
  process.env.PATH = `${scratch}:${oldPath}`;
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(scratch, { recursive: true, force: true });
  });
  const server = await listen(foreign ? t : undefined, (_, res) => res.end('foreign'));
  const listenPort = server.address().port;
  if (!foreign) await close(server);
  const configFile = join(scratch, 'serve.json');
  const pidFile = join(scratch, 'broker.pid');
  await writeFile(join(scratch, 'tailscale'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'status') {
  fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.ppid));
  console.log(${JSON.stringify(JSON.stringify({ Self: { DNSName: `${host}.` } }))});
} else if (process.argv.slice(2).join(' ') === 'serve status --json') {
  process.stdout.write(fs.readFileSync(${JSON.stringify(configFile)}));
} else { process.exitCode = 1; }
`, { mode: 0o700 });
  const mapping = async (funnel = false) => writeFile(configFile, JSON.stringify({
    Web: { [`${host}:8450`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${listenPort}` } } } },
    AllowFunnel: { [`${host}:8450`]: funnel },
  }));
  await mapping();
  const options = { listenPort, publicOrigin };
  return {
    listenPort, options, mapping,
    async brokerPid() { return Number(await readFile(pidFile, 'utf8')); },
    lease(overrides) {
      const lease = createSharedProxy({ ...options, ...overrides });
      t.after(() => lease.stop());
      return lease;
    },
  };
}

async function canvas(t, token) {
  const server = await listen(t, (req, res) => {
    if (req.url !== `/${token}/`) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`canvas at /${token}/`);
  });
  return `http://127.0.0.1:${server.address().port}/${token}/`;
}

async function childLease(t, options, url) {
  const script = `
    import { createSharedProxy } from ${JSON.stringify(new URL('../src/shared.js', import.meta.url).href)};
    const lease = createSharedProxy(${JSON.stringify(options)});
    await lease.start();
    await lease.register(${JSON.stringify(url)});
    process.send('ready');
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(async () => { child.kill('SIGKILL'); await exited; });
  assert.equal(await Promise.race([once(child, 'message').then(([msg]) => msg), exited.then(([code, signal]) => `exit ${code ?? signal}`)]), 'ready');
  return { child, exited };
}

async function until(check, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, 'condition did not become true');
    await delay(25);
  }
}

async function isStopped(port, token) {
  try { await get(port, token); return false; }
  catch (error) {
    // An accepted request can reset during shutdown; only refusal proves closure.
    if (error.code === 'ECONNRESET') return false;
    assert.equal(error.code, 'ECONNREFUSED');
    return true;
  }
}

test('concurrent sessions share the listener; releasing one preserves the other and final stop frees the port', { timeout: 12000 }, async (t) => {
  const f = await fixture(t);
  const unexpected = [];
  const first = f.lease({ onDisconnect: () => unexpected.push('first') });
  const second = f.lease({ onDisconnect: () => unexpected.push('second') });
  const [urlA, urlB] = await Promise.all([canvas(t, A), canvas(t, B)]);
  await assert.rejects(first.register(urlA), /lease|started/i);
  await Promise.all([first.start(), second.start()]);
  const dir = await lstat(`/tmp/gentle-canvas-tailscale-${process.getuid()}`);
  const control = await lstat(`/tmp/gentle-canvas-tailscale-${process.getuid()}/${f.listenPort}.sock`);
  assert.ok(dir.isDirectory());
  assert.equal(dir.uid, process.getuid());
  assert.equal(dir.mode & 0o777, 0o700);
  assert.ok(control.isSocket());
  assert.equal(control.uid, process.getuid());
  assert.equal(control.mode & 0o777, 0o600);
  await Promise.all([first.register(urlA), second.register(urlB)]);
  await assert.rejects(first.register(urlB), /already registered/i);
  assert.deepEqual(await get(f.listenPort, A), { status: 200, body: `canvas at /${A}/` });
  assert.deepEqual(await get(f.listenPort, B), { status: 200, body: `canvas at /${B}/` });
  await first.stop();
  assert.equal((await get(f.listenPort, A)).status, 502);
  assert.equal((await get(f.listenPort, B)).status, 200);
  await second.stop();
  await assert.rejects(get(f.listenPort, B), { code: 'ECONNREFUSED' });
  assert.deepEqual(unexpected, []);
});

test('a crashed creator loses only its leases; the other session keeps serving', { timeout: 12000 }, async (t) => {
  const f = await fixture(t);
  const urlA = await canvas(t, A);
  const urlB = await canvas(t, B);
  const first = await childLease(t, f.options, urlA);
  const second = await childLease(t, f.options, urlB);
  first.child.kill('SIGKILL');
  assert.deepEqual(await first.exited, [null, 'SIGKILL']);
  await until(async () => (await get(f.listenPort, A)).status === 502);
  assert.equal((await get(f.listenPort, B)).status, 200);
  second.child.kill('SIGKILL');
  assert.deepEqual(await second.exited, [null, 'SIGKILL']);
  await until(() => isStopped(f.listenPort, B));
});

test('broker loss notifies once and a new start recovers the stale control socket', { timeout: 12000 }, async (t) => {
  const f = await fixture(t);
  let losses = 0;
  const lease = f.lease({ onDisconnect: () => { losses++; } });
  const url = await canvas(t, A);
  await lease.start();
  await lease.register(url);
  process.kill(await f.brokerPid(), 'SIGKILL');
  await until(() => losses === 1);
  await assert.rejects(lease.register(url), /lease|started/i);
  await lease.start();
  assert.equal((await get(f.listenPort, A)).status, 502);
  await lease.register(url);
  assert.equal((await get(f.listenPort, A)).status, 200);
  await lease.stop();
  assert.equal(losses, 1);
});

test('refuses a different origin without taking a lease or disturbing the active broker', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const primary = f.lease();
  const wrong = f.lease({ publicOrigin: otherOrigin, onDisconnect: () => assert.fail('no lease was acquired') });
  const url = await canvas(t, A);
  await primary.start();
  await assert.rejects(wrong.start(), /origin/i);
  await assert.rejects(wrong.register(url), /lease|started/i);
  await primary.register(url);
  assert.equal((await get(f.listenPort, A)).status, 200);
  await primary.stop();
  await assert.rejects(get(f.listenPort, A), { code: 'ECONNREFUSED' });
});

test('does not send a canvas URL to unsafe IPC or a broker with the wrong port', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  // Establish the real owner-only directory, then replace the stopped broker
  // with an in-test peer to verify the client's outgoing control messages.
  const lease = f.lease({ onDisconnect: () => assert.fail('no lease was acquired') });
  await lease.start();
  await lease.stop();
  const messages = [];
  let peerClosed;
  const fake = createServer((socket) => {
    peerClosed = once(socket, 'close');
    let input = '';
    socket.setEncoding('utf8');
    socket.on('data', (data) => {
      input += data;
      while (input.includes('\n')) {
        const end = input.indexOf('\n');
        const message = JSON.parse(input.slice(0, end));
        input = input.slice(end + 1);
        messages.push(message);
        socket.write(`${JSON.stringify({ ...message, ok: true, listenPort: 0 })}\n`);
      }
    });
  });
  const path = `/tmp/gentle-canvas-tailscale-${process.getuid()}/${f.listenPort}.sock`;
  fake.listen(path);
  await once(fake, 'listening');
  t.after(() => close(fake));
  await chmod(path, 0o666);
  await assert.rejects(lease.start(), /unsafe.*control socket/i);
  assert.deepEqual(messages, []);
  await chmod(path, 0o600);
  await assert.rejects(lease.start(), /protocol, port or origin mismatch/i);
  await assert.rejects(lease.register(`http://127.0.0.1:12345/${A}/`), /lease|started/i);
  await peerClosed;
  assert.deepEqual(messages, [{ kind: 'hello', protocol: 'gentle-canvas-tailscale/1', ...f.options }]);
});

test('a foreign port owner is left alone', { timeout: 12000 }, async (t) => {
  const f = await fixture(t, { foreign: true });
  const lease = f.lease();
  await assert.rejects(lease.start(), { code: 'EADDRINUSE' });
  await assert.rejects(lease.register(`http://127.0.0.1:12345/${A}/`), /lease|started/i);
  assert.deepEqual(await get(f.listenPort, A), { status: 200, body: 'foreign' });
});

test('refuses Funnel on startup and shuts down when Funnel changes while the client is frozen', { timeout: 27000 }, async (t) => {
  const f = await fixture(t);
  const lease = f.lease({ onDisconnect: () => assert.fail('no lease was acquired') });
  await f.mapping(true);
  await assert.rejects(lease.start(), /tailscale funnel/i);
  await assert.rejects(get(f.listenPort, A), { code: 'ECONNREFUSED' });
  await f.mapping();
  const { child } = await childLease(t, f.options, await canvas(t, A));
  child.kill('SIGSTOP');
  assert.equal((await get(f.listenPort, A)).status, 200);
  await f.mapping(true);
  await until(() => isStopped(f.listenPort, A), 22000);
});
