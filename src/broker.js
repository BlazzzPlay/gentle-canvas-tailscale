// Independent Node process: Tailscale checks and the proxy outlive the
// launching session, but every route is owned by a live control connection.
import { unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { createRegisteredProxy } from './proxy.js';
import { CONTROL_TIMEOUT, PROTOCOL, controlPath, frame, readFrames, verifyControlSocket } from './shared.js';
import { readTailscale, resolveExposure } from './tailscale.js';

const listenPort = Number(process.argv[2]);
const publicOrigin = process.argv[3];
const RECHECK_MS = 15000;
process.umask(0o077);

function report(reply) {
  if (process.connected) process.send(reply, () => { if (process.connected) process.disconnect(); });
}

async function removeStaleSocket(path) {
  try { verifyControlSocket(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  await new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.setTimeout(CONTROL_TIMEOUT, () => socket.destroy(new Error('Shared canvas control socket did not respond.')));
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('Shared canvas control socket is already in use.'));
    });
    socket.once('error', (error) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve();
      else reject(error);
    });
  });
  try { unlinkSync(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function checkExposure() {
  const exposure = resolveExposure({ ...(await readTailscale()), proxyPort: listenPort });
  if (!exposure.ok) throw new Error(exposure.message);
  if (exposure.publicOrigin !== publicOrigin) {
    throw new Error(`Tailscale proxy origin mismatch: expected ${publicOrigin}, got ${exposure.publicOrigin}.`);
  }
}

async function run() {
  const path = controlPath(listenPort);
  await checkExposure();
  const proxy = createRegisteredProxy({ listenPort, publicOrigin });
  // Bind TCP before publishing control IPC. Only this winner may recover a
  // stale socket, and a foreign TCP owner is never contacted or displaced.
  await proxy.start();

  const leases = new Set();
  const peers = new Set();
  let stopping = false;
  let idle;
  let recheck;

  function removeLease(socket) {
    if (leases.delete(socket)) proxy.unregister(socket);
  }

  async function shutdown(releasing) {
    if (stopping) return;
    stopping = true;
    clearTimeout(idle);
    clearTimeout(recheck);
    // Node removes the Unix socket when close is called. Unpublish it before
    // freeing the election port so this server cannot unlink a successor.
    server.close();
    const stopped = proxy.stop();
    for (const socket of peers) {
      removeLease(socket);
      if (socket !== releasing) socket.destroy();
    }
    await stopped;
    if (releasing && !releasing.destroyed) {
      releasing.end(frame({ kind: 'release', ok: true }), () => releasing.destroy());
    }
  }

  const server = createServer((socket) => {
    if (stopping) return socket.destroy();
    peers.add(socket);
    let ending = false;
    function end(message) {
      ending = true;
      socket.end(frame(message), () => socket.destroy());
    }
    const handshake = setTimeout(() => socket.destroy(), CONTROL_TIMEOUT);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(handshake);
      peers.delete(socket);
      const owned = leases.has(socket);
      removeLease(socket);
      if (owned && !leases.size) void shutdown();
    });
    readFrames(socket, (message) => {
      if (stopping || ending) return;
      const { kind } = message;
      if (!leases.has(socket)) {
        if (kind !== 'hello' || message.protocol !== PROTOCOL || message.listenPort !== listenPort || message.publicOrigin !== publicOrigin) {
          end({ kind: 'hello', error: 'Shared canvas broker protocol, port or origin mismatch.' });
          return;
        }
        clearTimeout(handshake);
        clearTimeout(idle);
        leases.add(socket);
        socket.write(frame({ kind, ok: true, protocol: PROTOCOL, listenPort, publicOrigin }));
      } else if (kind === 'register') {
        try {
          proxy.register(socket, message.url);
          socket.write(frame({ kind, ok: true }));
        } catch (error) {
          socket.write(frame({ kind, error: error.message }));
        }
      } else if (kind === 'release') {
        removeLease(socket);
        if (!leases.size) void shutdown(socket);
        else end({ kind, ok: true });
      } else socket.destroy();
    });
  });

  try {
    await removeStaleSocket(path);
    // Bind with 0600 from the first instant, with no publish/chmod race.
    process.umask(0o177);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
  } catch (error) {
    await shutdown();
    throw error;
  }
  server.on('error', () => { void shutdown(); });
  // The starter can die after spawning the broker but before acquiring a lease.
  idle = setTimeout(() => { void shutdown(); }, CONTROL_TIMEOUT);
  async function recheckExposure() {
    try { await checkExposure(); }
    catch { await shutdown(); }
    if (!stopping) recheck = setTimeout(recheckExposure, RECHECK_MS);
  }
  recheck = setTimeout(recheckExposure, RECHECK_MS);
  report({ ready: true });
}

run().catch((error) => {
  report({ error: error.message, code: error.code });
  process.exitCode = 1;
});
