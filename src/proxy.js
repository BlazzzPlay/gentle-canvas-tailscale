// Loopback reverse proxy in front of the gentle-design canvas.
//
// The canvas listens on a random loopback port with a random URL token and
// writes neither to disk. Registered mode routes only to a session's explicit
// target. The legacy discovery mode probes loopback listeners for a 200 HTML
// page containing the token. PROXY_MARK prevents proxies from probing each other.
import { execFileSync } from 'node:child_process';
import http from 'node:http';

export const PROXY_MARK = 'x-canvas-proxy';
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const NOT_FOUND = 'gentle-design canvas not found: open it (gentle_design open) and use its token path\n';

/** Loopback TCP listeners owned by this user (ss only names processes we own). */
export function userLoopbackPorts() {
  let out;
  try {
    out = execFileSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  } catch {
    return [];
  }
  const ports = new Set();
  for (const line of out.split('\n')) {
    const m = line.match(/\s127\.0\.0\.1:(\d+)\s.*users:\(\(/);
    if (m) ports.add(Number(m[1]));
  }
  return [...ports];
}

function probe(port, token) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: `/${token}/`, headers: { host: `127.0.0.1:${port}`, [PROXY_MARK]: 'probe' }, timeout: 1000 }, (res) => {
      if (res.headers[PROXY_MARK] || res.statusCode !== 200 || !String(res.headers['content-type']).startsWith('text/html')) {
        res.resume();
        return resolve(false);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 65536) body += c; });
      res.on('end', () => resolve(body.includes(`/${token}/`)));
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/**
 * @param {{ listenPort?: number, publicOrigin: string, candidatePorts?: () => number[], onFound?: (port: number) => void }} options
 */
export function createCanvasProxy({ listenPort = 34316, publicOrigin, candidatePorts = userLoopbackPorts, onFound = () => {} }) {
  let upstream; // { port, token }

  async function discover(token) {
    const ports = candidatePorts().filter((p) => p !== listener.port);
    const hits = await Promise.all(ports.map((p) => probe(p, token)));
    const port = ports[hits.indexOf(true)];
    if (port === undefined) return undefined;
    upstream = { port, token };
    onFound(port);
    return upstream;
  }

  async function resolveUpstream(path) {
    const token = path.split('/')[1] ?? '';
    if (!TOKEN.test(token)) return upstream;
    if (upstream?.token === token && (await probe(upstream.port, token))) return upstream;
    return discover(token);
  }

  const listener = createListener(listenPort, async (q, s) => {
    const up = await resolveUpstream(q.url ?? '/');
    if (!up) return notFound(s);
    forward(q, s, '127.0.0.1', up.port, publicOrigin, (e) => {
      upstream = undefined;
      badGateway(s, e);
    });
  });
  return {
    start: listener.start,
    stop: listener.stop,
    get port() { return listener.port; },
    get canvasPort() { return upstream?.port; },
  };
}

function pathToken(path) {
  return path?.startsWith('/') ? path.split(/[/?#]/)[1] : undefined;
}

/** Routes only to targets registered by their opaque session owner. */
export function createRegisteredProxy({ listenPort = 34316, publicOrigin }) {
  const owners = new Map();
  const routes = new Map();
  const listener = createListener(listenPort, (q, s) => {
    const route = routes.get(pathToken(q.url));
    if (!route || route.port === listener.port) return notFound(s);

    const request = forward(q, s, route.host, route.port, publicOrigin, (e) => {
      if (s.destroyed) return;
      if (s.headersSent) return s.destroy();
      badGateway(s, e);
    });
    const cancel = () => { request.destroy(); s.destroy(); };
    request.on('response', (response) => response.on('error', cancel));
    route.active.add(cancel);
    s.once('close', () => {
      route.active.delete(cancel);
      if (!s.writableFinished) request.destroy();
    });
  });

  function unregister(owner) {
    const route = owners.get(owner);
    if (!route) return;
    owners.delete(owner);
    routes.delete(route.token);
    for (const cancel of route.active) cancel();
  }

  return {
    start: listener.start,
    stop: listener.stop,
    register(owner, url) {
      // Match the authority as supplied: no credentials, DNS aliases or
      // alternate IP spellings introduced by URL normalization.
      const target = typeof url === 'string' && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/[^\s\\]*)$/i.exec(url);
      if (!target) throw new Error('Expected an HTTP loopback canvas URL with a port');
      const [, authority, portText, path] = target;
      const host = authority.toLowerCase();
      const port = Number(portText);
      if (port < 1 || port > 65535) throw new Error('Invalid canvas port');
      if (port === listenPort || port === listener.port) throw new Error('Canvas port must not be the proxy port');
      const token = pathToken(path);
      if (!TOKEN.test(token ?? '') || token !== pathToken(new URL(url).pathname)) throw new Error('Invalid canvas token');

      const previous = owners.get(owner);
      if (routes.has(token) && routes.get(token) !== previous) throw new Error('Canvas token is already registered');
      if (previous?.token === token && previous.port === port && previous.host === host) return;
      unregister(owner);
      const route = { token, host, port, active: new Set() };
      owners.set(owner, route);
      routes.set(token, route);
    },
    unregister,
  };
}

function forward(q, s, host, port, publicOrigin, onError) {
  const authority = `${host}:${port}`;
  const local = `http://${authority}`;
  const h = { ...q.headers, host: authority };
  delete h[PROXY_MARK];
  if (h.origin && h.origin !== 'null') h.origin = local;
  delete h.referer;
  const connectHost = host === 'localhost' ? '127.0.0.1' : host.replace(/^\[|\]$/g, '');
  const p = http.request({ host: connectHost, port, path: q.url, method: q.method, headers: h }, (r) => {
    const rh = { ...r.headers, [PROXY_MARK]: '1' };
    const csp = rh['content-security-policy'];
    if (csp) rh['content-security-policy'] = String(csp).replaceAll(local, `${local} ${publicOrigin}`);
    s.writeHead(r.statusCode, rh);
    r.pipe(s);
  });
  p.on('error', onError);
  q.pipe(p);
  return p;
}

function badGateway(s, error) {
  if (!s.headersSent) s.writeHead(502, { [PROXY_MARK]: '1' });
  s.end(String(error));
}

function notFound(s) {
  s.writeHead(502, { 'content-type': 'text/plain', [PROXY_MARK]: '1' });
  s.end(NOT_FOUND);
}

function createListener(listenPort, handle) {
  let ownPort;
  const server = http.createServer(async (q, s) => {
    if (q.headers[PROXY_MARK]) {
      s.writeHead(404, { [PROXY_MARK]: '1' });
      return s.end();
    }
    try {
      await handle(q, s);
    } catch (e) {
      if (!s.headersSent) s.writeHead(500, { [PROXY_MARK]: '1' });
      s.end(String(e));
    }
  });
  server.requestTimeout = 0; // the canvas keeps an SSE stream open (/events)

  return {
    /** Starts listening on 127.0.0.1 and resolves with the bound port. */
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(listenPort, '127.0.0.1', () => {
          server.off('error', reject);
          ownPort = server.address().port;
          resolve(ownPort);
        });
      });
    },
    /** Idempotent. */
    stop() {
      return new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
    get port() { return ownPort; },
  };
}
