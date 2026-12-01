import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createController } from '../src/controller.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('three project sessions share a listener independent of the first session', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-projects-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reservation = http.createServer();
  const proxyPort = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const host = 'projects.example.ts.net';
  const serve = { Web: { [`${host}:8450`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${proxyPort}` } } } } };
  await writeFile(join(dir, 'tailscale'), `#!/bin/sh\ncase "$1" in\nstatus) echo '${JSON.stringify({ Self: { DNSName: host } })}';;\nserve) echo '${JSON.stringify(serve)}';;\nesac\n`, { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  t.after(() => { process.env.PATH = path; });

  const projects = await Promise.all(['a', 'b', 'c'].map(async name => {
    const canvas = http.createServer((_req, res) => res.end(name));
    const port = await listen(canvas);
    const session = createController({ proxyPort });
    t.after(async () => { await session.stop(); canvas.closeAllConnections(); await new Promise(resolve => canvas.close(resolve)); });
    const route = `/${name.repeat(24)}/d/site/`;
    return { name, session, url: `http://127.0.0.1:${port}${route}`, route };
  }));
  const open = async p => assert.deepEqual(await p.session.openCanvas(p.url), { level: 'info', text: `Canvas local: ${p.url}\nCanvas on your tailnet: https://${host}:8450${p.route}` });
  const get = p => fetch(`http://127.0.0.1:${proxyPort}${p.route}`);
  await open(projects[0]);
  await Promise.all(projects.slice(1).map(open));
  for (const p of projects) assert.equal(await (await get(p)).text(), p.name);
  await projects[0].session.stop();
  assert.equal((await get(projects[0])).status, 502);
  for (const p of projects.slice(1)) assert.equal(await (await get(p)).text(), p.name);
  await projects[1].session.stop();
  await projects[2].session.stop();
  await assert.rejects(get(projects[2]));
});
