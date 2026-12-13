import { HOST_QUERY } from './settings.mjs';

export function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeBaseURL(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw httpError(400, 'The upstream base URL is not a valid URL.');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw httpError(400, 'The upstream base URL must use https.');
  }
  if (url.search || url.hash) throw httpError(400, 'The upstream base URL must not carry a query or fragment.');
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  return base;
}

const ALLOWED_PATHS = new Map([
  ['/chat/completions', 'chat'],
  ['/models', 'models'],
]);

/**
 * Map a request URL built by Magpie (base + path) onto the campus endpoint.
 * The path MUST come before the query string: WebVPN routes on the path, and a
 * query placed first answers 405.
 */
export function resolveUpstreamUrl(baseURL, input, hostQuery = HOST_QUERY) {
  const base = normalizeBaseURL(baseURL);
  const requested = new URL(typeof input === 'string' ? input : String(input?.url ?? input));
  if (requested.search || requested.hash) {
    throw httpError(400, 'The request URL must not carry a query or fragment.');
  }
  const baseURLObject = new URL(base);
  if (requested.origin !== baseURLObject.origin) throw httpError(404, 'Endpoint not found');
  if (!requested.pathname.startsWith(baseURLObject.pathname)) throw httpError(404, 'Endpoint not found');
  const relative = requested.pathname.slice(baseURLObject.pathname.length);
  const kind = ALLOWED_PATHS.get(relative);
  if (!kind) throw httpError(404, 'Endpoint not found');
  const query = String(hostQuery || '').trim();
  if (!query || /[?&=#]/.test(query)) throw httpError(400, 'The upstream host query is invalid.');
  return { kind, url: `${base}${relative}?${query}` };
}
