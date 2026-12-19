// These clients supply paths starting with /api/. Accept either a server
// origin or an /api endpoint, preserving an empty value for same-origin calls.
const configuredUrl = (import.meta.env.VITE_API_URL ?? 'http://localhost:3001').replace(/\/+$/, '');
export const API_BASE_URL = configuredUrl.replace(/(^|[^/])\/api$/, '$1');
