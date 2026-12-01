// Session-scoped state for the extension: starts the proxy only when Tailscale
// serves it on the tailnet (never under funnel), remembers the last canvas URL
// and turns it into its tailnet URL. Returns messages; the extension shows them.
// While running it re-reads Tailscale every recheckMs and stops the proxy as
// soon as the exposure is lost (funnel enabled, serve mapping removed).
import { createSharedProxy } from './shared.js';
import { publicUrlFor, readTailscale as readTailscaleDefault, resolveExposure } from './tailscale.js';

const OPEN_HINT = 'Open a design (gentle_design open or /gentle:design) to get its tailnet URL.';

/**
 * @typedef {{ level: 'info' | 'warning' | 'error', text: string }} Message
 * @param {{ proxyPort?: number, publicPort?: number, readTailscale?: () => Promise<{ status?: any, serve?: any }>, createProxy?: typeof createSharedProxy, recheckMs?: number, onExposureLost?: (message: Message) => void }} [options]
 */
export function createController({ proxyPort = 34316, publicPort = 8450, readTailscale = readTailscaleDefault, createProxy = createSharedProxy, recheckMs = 15000, onExposureLost = () => {} } = {}) {
  let proxy;
  let timer;

  async function shutdown() {
    clearInterval(timer);
    timer = undefined;
    const current = proxy;
    proxy = undefined;
    registeredUrl = undefined;
    if (current) await current.stop();
    return current !== undefined;
  }

  async function recheck() {
    const checked = proxy;
    if (!checked) return;
    const exposure = resolveExposure({ ...(await readTailscale()), proxyPort, publicPort });
    // A stop/start while reading replaced the proxy; its own rechecks own it.
    if (proxy !== checked) return;
    if (exposure.ok && exposure.publicOrigin === publicOrigin) return;
    if (!(await shutdown())) return;
    const text = exposure.ok ? `Tailscale now serves the proxy on ${exposure.publicOrigin}; run /canvas:tailscale again.` : exposure.message;
    onExposureLost({ level: exposure.ok || exposure.reason !== 'funnel' ? 'warning' : 'error', text: `Canvas proxy stopped. ${text}` });
  }
  let publicOrigin;
  let canvasUrl;
  let registeredUrl;

  async function registerCanvas(lease) {
    while (lease === proxy && canvasUrl && canvasUrl !== registeredUrl) {
      const url = canvasUrl;
      await lease.register(url);
      if (lease !== proxy) throw new Error('Shared canvas proxy disconnected.');
      registeredUrl = url;
    }
  }

  const urlMessage = () => {
    const url = registeredUrl && publicUrlFor(registeredUrl, publicOrigin);
    return url ? { level: 'info', text: `Canvas local: ${registeredUrl}\nCanvas on your tailnet: ${url}` } : undefined;
  };

  // Coalesce adjacent identical requests; opposite requests run in order.
  let pending;
  function transition(kind, run) {
    const previous = pending;
    const url = kind === 'start' ? canvasUrl : undefined;
    if (previous?.kind === kind && previous.url === url) return previous.result;
    if (kind === 'stop' && previous?.kind === 'start') previous.cancelled = true;
    const op = { kind, url, cancelled: false };
    pending = op;
    const begin = () => run(op);
    const result = previous ? previous.result.then(begin, begin) : begin();
    op.result = result.finally(() => { if (pending === op) pending = undefined; });
    return op.result;
  }

  async function startOnce(op) {
    if (proxy) {
      await registerCanvas(proxy);
      return urlMessage() ?? { level: 'info', text: `Proxy ready on ${publicOrigin}. ${OPEN_HINT}` };
    }
    const exposure = resolveExposure({ ...(await readTailscale()), proxyPort, publicPort });
    const stopped = { level: 'info', text: 'Canvas proxy stopped.' };
    if (op.cancelled) return stopped;
    if (!exposure.ok) return { level: exposure.reason === 'funnel' ? 'error' : 'warning', text: exposure.message };
    const next = createProxy({ listenPort: proxyPort, publicOrigin: exposure.publicOrigin, onDisconnect: () => {
      if (proxy !== next) return;
      clearInterval(timer);
      proxy = undefined;
      registeredUrl = undefined;
      onExposureLost({ level: 'warning', text: 'Shared canvas proxy disconnected. Run /canvas:tailscale to reconnect.' });
    } });
    await next.start();
    if (op.cancelled) {
      await next.stop();
      return stopped;
    }
    proxy = next;
    publicOrigin = exposure.publicOrigin;
    try { await registerCanvas(next); } catch (error) { await shutdown(); throw error; }
    timer = setInterval(() => { recheck().catch(() => {}); }, recheckMs);
    timer.unref?.();
    return urlMessage() ?? { level: 'info', text: `Proxy ready on ${publicOrigin}. ${OPEN_HINT}` };
  }

  return {
    start() { return transition('start', startOnce); },
    stop() {
      return transition('stop', async () => (await shutdown())
        ? { level: 'info', text: 'Canvas proxy stopped.' }
        : { level: 'info', text: 'Canvas proxy is not running.' });
    },
    status() {
      if (!proxy) return { level: 'info', text: 'Canvas proxy is not running. Start it with /canvas:tailscale.' };
      return urlMessage() ?? { level: 'info', text: `Proxy running on 127.0.0.1:${proxyPort} behind ${publicOrigin}. ${OPEN_HINT}` };
    },
    /** Records a canvas URL and starts the proxy if needed; returns both addresses or why not. */
    async openCanvas(url) {
      canvasUrl = url;
      try {
        return await this.start();
      } catch (error) {
        return { level: 'error', text: `Canvas local: ${url}\nCould not start the canvas proxy: ${error.message}` };
      }
    },
    /** Records a canvas URL; returns its tailnet URL when the proxy is running. */
    recordCanvasUrl(url) {
      canvasUrl = url;
      return proxy ? publicUrlFor(url, publicOrigin) : undefined;
    },
  };
}
