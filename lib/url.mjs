import crypto from 'node:crypto';
import { APP_HOST, HOST_QUERY, PATH_SEGMENT, WEBVPN_ORIGIN } from './settings.mjs';

const WRD_CONSTANT = Buffer.from('wrdvpnisthebest!', 'utf8');

/**
 * WebVPN encodes the target host into a path segment:
 * hex("wrdvpnisthebest!" || AES-128-CTR(key = iv = the same constant, host)).
 * It is public and identical for every user; it is not a credential.
 */
export function webvpnPathSegment(host) {
  const cipher = crypto.createCipheriv('aes-128-ctr', WRD_CONSTANT, WRD_CONSTANT);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(host, 'utf8')), cipher.final()]);
  return Buffer.concat([WRD_CONSTANT, encrypted]).toString('hex');
}

export function isCanonicalSegment() {
  return webvpnPathSegment(APP_HOST) === PATH_SEGMENT;
}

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

export function entryUrlFor(pathSegment = PATH_SEGMENT) {
  return `${WEBVPN_ORIGIN}/https/${pathSegment}/`;
}
