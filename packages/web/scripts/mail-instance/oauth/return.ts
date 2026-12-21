// Loaded before the storage facades. Only this tab may finish the redirect.
// The app itself sees fresh, memory-only storage, including on callback.
const tab = window.sessionStorage;
const key = 'jarvi:test:mail:pending';
const outcome = location.hash.slice(1);
if (outcome) history.replaceState(null, '', location.pathname + location.search);

type Pending = { provider: string; session: string; verifier: string };
function take() {
  const value = tab.getItem(key);
  tab.removeItem(key);
  if (!value || !outcome) return;
  try {
    const saved: Pending = JSON.parse(value);
    if (saved.provider !== 'gmail' && saved.provider !== 'outlook') return;
    const app = saved.provider === 'gmail' ? 'gmail' : 'outlook-mail';
    if (location.pathname !== '/apps' || location.search !== '?app=' + app) return;
    return { ...saved, handoff: /^handoff=([\w-]{43})$/.exec(outcome)?.[1] };
  } catch { return; }
}

let pending = take();
export function consume() {
  const data = pending;
  pending = undefined;
  return data;
}
export function leave(target: string, data: Pending) {
  const expected = data.provider === 'gmail' ? 'https://accounts.google.com/o/oauth2/v2/auth'
    : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
  const url = new URL(target);
  if (url.origin + url.pathname !== expected || url.username || url.password || url.hash ||
      url.searchParams.get('redirect_uri') !== location.origin + '/api/mail/' + data.provider + '/callback' ||
      url.searchParams.get('code_challenge_method') !== 'S256' || !url.searchParams.get('state')) {
    throw new Error('Invalid provider');
  }
  tab.setItem(key, JSON.stringify(data));
  location.replace(url.href);
}
