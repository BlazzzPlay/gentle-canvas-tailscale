import { fork } from 'node:child_process';
import { lstatSync, mkdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const PROTOCOL = 'gentle-canvas-tailscale/1';
export const CONTROL_TIMEOUT = 8000;
const FRAME_LIMIT = 16384;
const BROKER = fileURLToPath(new URL('./broker.js', import.meta.url));

// A fixed, owner-only directory under Linux's sticky /tmp lets sessions with
// different environments find the same socket. Never follow a substituted path.
export function controlPath(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid shared canvas proxy port.');
  const tmp = lstatSync('/tmp');
  if (!tmp.isDirectory() || tmp.uid !== 0 || !(tmp.mode & 0o1000)) throw new Error('Unsafe shared canvas proxy socket parent.');
  const uid = process.getuid();
  const dir = `/tmp/gentle-canvas-tailscale-${uid}`;
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700) {
    throw new Error('Unsafe shared canvas proxy socket directory.');
  }
  return `${dir}/${port}.sock`;
}

export function verifyControlSocket(path) {
  const stat = lstatSync(path);
  if (!stat.isSocket() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600) {
    throw new Error('Unsafe shared canvas proxy control socket.');
  }
}

export function readFrames(socket, receive) {
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    pending += chunk;
    while (!socket.destroyed) {
      const end = pending.indexOf('\n');
      if ((end < 0 ? pending.length : end) > FRAME_LIMIT) return socket.destroy();
      if (end < 0) return;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      let frame;
      try { frame = JSON.parse(line); }
      catch { return socket.destroy(); }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return socket.destroy();
      receive(frame);
    }
  });
}

export function frame(message) {
  return `${JSON.stringify(message)}\n`;
}

function startBroker(port, origin) {
  return new Promise((resolve, reject) => {
    const child = fork(BROKER, [String(port), origin], { detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.unref();
    child.once('error', reject);
    child.once('disconnect', () => reject(new Error('Shared canvas broker exited before it was ready.')));
    child.once('message', (message) => {
      if (message?.ready === true) resolve();
      else reject(Object.assign(new Error(message?.error ?? 'Shared canvas broker failed to start.'), { code: message?.code }));
    });
  });
}

const unavailable = (error) => ['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET', 'BROKER_CLOSED'].includes(error.code);
const closed = () => Object.assign(new Error('Shared canvas proxy disconnected.'), { code: 'BROKER_CLOSED' });

/** Each instance owns one lease, identified by its control connection. */
export function createSharedProxy({ listenPort, publicOrigin, onDisconnect = () => {} }) {
  let current;
  let starting;
  let stopping;

  async function attach(path) {
    verifyControlSocket(path);
    const socket = createConnection(path);
    const lease = { socket, releasing: false };
    let pending;
    let failure;
    let queue = Promise.resolve();
    socket.on('error', (error) => { failure = error; });
    socket.on('close', () => {
      pending?.reject(failure ?? closed());
      if (current !== lease) return;
      current = undefined;
      if (!lease.releasing) onDisconnect();
    });
    readFrames(socket, (reply) => {
      if (!pending || reply.kind !== pending.kind) return socket.destroy(new Error('Invalid shared canvas broker reply.'));
      if (typeof reply.error === 'string') pending.reject(new Error(reply.error));
      else if (reply.ok === true) pending.resolve(reply);
      else socket.destroy(new Error('Invalid shared canvas broker reply.'));
    });
    lease.request = (kind, fields) => {
      const data = frame({ kind, ...fields });
      if (data.length > FRAME_LIMIT + 1) return Promise.reject(new Error('Shared canvas proxy request is too large.'));
      const result = queue.then(() => {
        if (socket.destroyed) throw failure ?? closed();
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => socket.destroy(new Error('Shared canvas proxy control request timed out.')), CONTROL_TIMEOUT);
          pending = {
            kind,
            resolve(reply) { clearTimeout(timeout); pending = undefined; resolve(reply); },
            reject(error) { clearTimeout(timeout); pending = undefined; reject(error); },
          };
          socket.write(data);
        });
      });
      queue = result.catch(() => {});
      return result;
    };
    try {
      const reply = await lease.request('hello', { protocol: PROTOCOL, listenPort, publicOrigin });
      if (reply.protocol !== PROTOCOL || reply.listenPort !== listenPort || reply.publicOrigin !== publicOrigin) {
        throw new Error('Shared canvas broker protocol, port or origin mismatch.');
      }
      current = lease;
      socket.unref();
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }

  async function acquire() {
    if (typeof publicOrigin !== 'string' || !publicOrigin.startsWith('https://') || new URL(publicOrigin).origin !== publicOrigin) {
      throw new Error('Invalid shared canvas proxy public origin.');
    }
    const path = controlPath(listenPort);
    try { return await attach(path); }
    catch (error) { if (!unavailable(error)) throw error; }

    let occupied;
    try { await startBroker(listenPort, publicOrigin); }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; occupied = error; }
    // The loopback bind is the election: a concurrent winner may not have
    // opened its control socket yet. A foreign TCP listener never gets a token.
    for (let attempt = 0; ; attempt++) {
      try { return await attach(path); }
      catch (error) {
        if (!unavailable(error)) throw error;
        if (attempt === 39) throw occupied ?? error;
        await delay(25);
      }
    }
  }

  function start() {
    if (stopping) return stopping.then(start);
    if (starting) return starting;
    if (current) return Promise.resolve();
    starting = acquire().finally(() => { starting = undefined; });
    return starting;
  }

  return {
    start,
    async register(url) {
      const lease = current;
      if (!lease || stopping) throw new Error('Shared canvas proxy lease is not started.');
      if (typeof url !== 'string') throw new Error('Expected a canvas URL.');
      lease.socket.ref();
      try { await lease.request('register', { url }); }
      finally { if (!stopping) lease.socket.unref(); }
    },
    stop() {
      if (stopping) return stopping;
      if (current) current.releasing = true;
      stopping = (async () => {
        if (starting) { try { await starting; } catch { return; } }
        const lease = current;
        if (!lease) return;
        lease.releasing = true;
        lease.socket.ref();
        try { await lease.request('release'); }
        catch (error) { if (!unavailable(error)) throw error; }
        finally { current = undefined; lease.socket.destroy(); }
      })().finally(() => { stopping = undefined; });
      return stopping;
    },
  };
}
