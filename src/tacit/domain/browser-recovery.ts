/** Network-only recovery for an already opened loopback workbench during a host restart. */
import { createHash } from 'node:crypto'

export const BROWSER_RECOVERY_WORKER = '/dt-workbench-recovery.js'

const reconnect = `
const target = new URL('/', location.origin);
const current = new URL(location.href);
for (const name of ['tacit', 'tacitSession']) {
  const value = current.searchParams.get(name);
  if (value) target.searchParams.set(name, value);
}
target.hash = current.hash;
let delay = 1000;
async function reconnect() {
  const probe = new AbortController();
  const timeout = setTimeout(() => probe.abort(), 3000);
  try {
    const response = await fetch('/tacit/api/liveness', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: probe.signal,
    });
    if (response.status === 401) { location.replace(target.href); return; }
    if (response.ok) {
      const status = await response.json();
      if (status.alive === true && status.runtime === 'superagent+harness') {
        location.replace(target.href);
        return;
      }
    }
  } catch { /* The local host is still restarting. */ }
  finally { clearTimeout(timeout); }
  delay = Math.min(delay + 500, 5000);
  setTimeout(reconnect, delay);
}
setTimeout(reconnect, delay);
`

const offlineDocument = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>正在重新连接 DeepTacit</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f8f9f6;color:#354d3d;font:15px/1.8 system-ui,sans-serif}main{padding:24px}h1{font-size:20px}</style>' +
  '<main role="status"><h1>正在重新连接 DeepTacit…</h1><p>本机服务就绪后会自动打开刚才的工作台。</p></main><script>' + reconnect + '</script></html>'
const reconnectHash = createHash('sha256').update(reconnect).digest('base64')

export const browserRecoveryWorker = `
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.destination !== 'document' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || (url.pathname !== '/' && url.pathname !== '/index.html') ||
      url.searchParams.has('token') || url.searchParams.getAll('tacit').length !== 1 ||
      !url.searchParams.get('tacit').startsWith('/tacit/')) return;
  event.respondWith((async () => {
    const attempt = new AbortController();
    const timeout = setTimeout(() => attempt.abort(), 6000);
    try {
      const response = await fetch(request, { cache: 'no-store', signal: attempt.signal });
      if (![502, 503, 504].includes(response.status)) return response;
    } catch { /* The listener can be temporarily closed during a deployment. */ }
    finally { clearTimeout(timeout); }
    return new Response(${JSON.stringify(offlineDocument)}, {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'sha256-${reconnectHash}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    });
  })());
});
`

export function injectBrowserRecovery(html: string): string {
  const bootstrap = `<script>
(() => {
  if (window.top !== window || !('serviceWorker' in navigator) ||
      !new URLSearchParams(location.search).get('tacit')?.startsWith('/tacit/')) return;
  const workers = navigator.serviceWorker;
  const path = ${JSON.stringify(BROWSER_RECOVERY_WORKER)};
  const owned = worker => worker?.scriptURL === new URL(path, location.origin).href;
  const showActive = () => {
    if (owned(workers.controller)) document.documentElement.setAttribute('data-tacit-browser-recovery', 'active');
  };
  workers.getRegistration('/').then(registration => {
    const existing = registration?.active ?? registration?.waiting ?? registration?.installing;
    if (existing && !owned(existing)) return;
    workers.addEventListener('controllerchange', showActive);
    showActive();
    return workers.register(path, { scope: '/', updateViaCache: 'none' });
  }).catch(() => { /* Some browser policies disable service workers. */ });
})();
</script>`
  return html.replace(/<\/body\s*>/i, closing => bootstrap + closing)
}
