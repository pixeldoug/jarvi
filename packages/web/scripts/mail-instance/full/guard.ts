// Import before App. Real browser storage, auth headers, analytics, external links
// and non-local transports have no role in this synthetic session.
function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    key: index => [...store.keys()][index] ?? null,
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: key => { store.delete(key); },
    clear: () => { store.clear(); },
  };
}

// OAuth redirects need a private tab-local return slot, captured by the
// separate entry before the app receives these memory-only storage facades.
for (const key of ['localStorage', 'sessionStorage']) {
  Object.defineProperty(window, key, { value: memoryStorage(), configurable: false });
}
// Satisfies the web app's local session check only. Never sent to the server.
localStorage.setItem('jarvi_token', 'offline-profile');

let localSession: string | undefined;
export function setLabSession(token: string) { localSession = token; }
const localFetch = window.fetch.bind(window);
const blocked = () => Response.json({ error: 'offline' }, { status: 403 });
window.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.search || !url.pathname.startsWith('/api/')) return blocked();
  const path = url.pathname;
  // The normal shell asks for an automatic calendar sync on every mount.
  if (path === '/api/google-calendar/sync') return Response.json({ imported: 0, updated: 0, removed: 0 });
  const method = req.method;
  const toggle = method === 'PATCH' && /^\/api\/tasks\/[a-f0-9-]{36}\/toggle$/.test(path);
  const simulation = method === 'POST' && req.headers.get('X-Jarvi-Simulation') === '1' &&
    (path.startsWith('/api/mail/') || path === '/api/instance/reset' ||
      /^\/api\/pending-tasks\/[a-f0-9-]{36}\/(confirm|reject|analyze)$/.test(path));
  if (method !== 'GET' && !toggle && !simulation) return blocked();
  const headers = new Headers({ 'X-Jarvi-Locale': req.headers.get('X-Jarvi-Locale') || 'pt-BR' });
  if (localSession) headers.set('Authorization', 'Bearer ' + localSession);
  if (method !== 'GET') {
    headers.set('X-Jarvi-Simulation', '1');
    headers.set('Content-Type', 'application/json');
  }
  return localFetch(path, {
    headers, method, credentials: 'omit', redirect: 'error', cache: 'no-store',
    body: toggle ? '{}' : simulation ? await req.text() : undefined, signal: req.signal,
  });
};
window.open = () => null;
function guardLink(event: MouseEvent) {
  const anchor = event.target instanceof Element && event.target.closest('a[href]');
  if (anchor instanceof HTMLAnchorElement && new URL(anchor.href).origin !== location.origin) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}
document.addEventListener('click', guardLink, true);
document.addEventListener('auxclick', guardLink, true);
export {};
