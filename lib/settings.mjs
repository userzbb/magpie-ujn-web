import path from 'node:path';
import { pathSegmentFor } from './webvpn.mjs';

export const PROVIDER_ID = 'ujn-web';
export const PROVIDER_NAME = 'UJN Web';

export const WEBVPN_ORIGIN = 'https://webvpn.ujn.edu.cn';
export const APP_HOST = 'chat.ujn.edu.cn';
/** WebVPN's path segment for the campus app: derived from the host, never written out. */
export const PATH_SEGMENT = pathSegmentFor(APP_HOST);
export const HOST_QUERY = 'vpn-12-o2-chat.ujn.edu.cn';
/** The WebVPN portal: the only address the plugin ever asks the user to open. */
export const ENTRY_URL = `${WEBVPN_ORIGIN}/`;
export const API_BASE = `${WEBVPN_ORIGIN}/https/${PATH_SEGMENT}/api`;

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0';

export const DATA_DIR_NAME = 'ujn-web';
export const DATA_DIR_ENV = 'UJN_WEB_DATA_DIR';

const KNOWN_OPTIONS = {
  apiBase: { type: 'string', default: API_BASE },
  hostQuery: { type: 'string', default: HOST_QUERY },
  entryURL: { type: 'string', default: ENTRY_URL },
  requestTimeoutMs: { type: 'integer', default: 570000 },
  contextLimit: { type: 'integer', default: 262144 },
  outputLimit: { type: 'integer', default: 8192 },
  modelCacheMs: { type: 'integer', default: 600000 },
  openBrowser: { type: 'boolean', default: true },
};

export function knownOptionKeys() {
  return Object.keys(KNOWN_OPTIONS);
}

function fail(key, expected, value) {
  throw new Error(`Invalid plugin option "${key}": expected ${expected}, got ${JSON.stringify(value)}`);
}

function check(key, rule, value) {
  if (rule.type === 'string') {
    if (typeof value !== 'string' || value.trim() === '') fail(key, 'a non-empty string', value);
    return value.trim();
  }
  if (rule.type === 'integer') {
    if (!Number.isInteger(value) || value <= 0) fail(key, 'a positive integer', value);
    return value;
  }
  if (typeof value !== 'boolean') fail(key, 'a boolean', value);
  return value;
}

/** Resolve plugin options against the whitelist. Unknown keys throw. */
export function settings(options = {}) {
  const given = options && typeof options === 'object' ? options : {};
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(KNOWN_OPTIONS, key)) {
      throw new Error(`Unknown plugin option: ${key}. Known options: ${knownOptionKeys().join(', ')}`);
    }
  }
  const resolved = {};
  for (const [key, rule] of Object.entries(KNOWN_OPTIONS)) {
    resolved[key] = Object.hasOwn(given, key) && given[key] !== undefined ? check(key, rule, given[key]) : rule.default;
  }
  return resolved;
}

export function resolveDataDir(directory) {
  const override = process.env[DATA_DIR_ENV];
  if (override && override.trim() !== '') return path.resolve(override.trim());
  return path.join(directory || process.cwd(), DATA_DIR_NAME);
}

export function pluginIcon() {
  return ICON;
}

const ICON =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIj4KICA8ZGVmcz4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0idWpuIiB4MT0iMiIgeTE9IjMiIHgyPSIyMiIgeTI9IjIxIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+CiAgICAgIDxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzFFNUFBOCIvPgogICAgICA8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwQjdBNUIiLz4KICAgIDwvbGluZWFyR3JhZGllbnQ+CiAgPC9kZWZzPgogIDxwYXRoIGQ9Ik01IDNoMTR2MTBhNyA3IDAgMCAxLTE0IDBWM1oiIHN0cm9rZT0idXJsKCN1am4pIiBzdHJva2Utd2lkdGg9IjEuOCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPgogIDxwYXRoIGQ9Ik05IDh2NWEzIDMgMCAwIDAgNiAwVjgiIHN0cm9rZT0idXJsKCN1am4pIiBzdHJva2Utd2lkdGg9IjEuOCIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIi8+CiAgPHBhdGggZD0iTTEyIDIwdjEuNU04IDIxLjVoOCIgc3Ryb2tlPSJ1cmwoI3VqbikiIHN0cm9rZS13aWR0aD0iMS44IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz4KPC9zdmc+Cg==';
