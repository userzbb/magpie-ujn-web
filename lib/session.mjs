import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WEBVPN_ORIGIN } from './settings.mjs';
import { upstreamFromRequestUrl } from './url.mjs';

export const REQUIRED_COOKIE = 'wengine_vpn_ticketwebvpn_ujn_edu_cn';
export const TOKEN_COOKIE = 'token';
export const MAX_PASTE_BYTES = 64 * 1024;
export const SESSION_ID_PATTERN = /^[0-9a-f]{32}$/;
export const MAX_IDENTITY_LENGTH = 200;

const JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const COOKIE_VALUE = /^[^\s",;\\]+$/;
const WEBVPN_DOMAIN = 'webvpn.ujn.edu.cn';

function failure(kind, detail) {
  return { ok: false, failure: kind, detail };
}

function addPair(cookies, name, value) {
  const key = String(name ?? '').trim();
  const val = String(value ?? '').trim();
  if (!key || !COOKIE_NAME.test(key)) return false;
  if (!val || !COOKIE_VALUE.test(val)) return false;
  if (!cookies.has(key)) cookies.set(key, val);
  return true;
}

function addHeader(cookies, header) {
  for (const part of String(header).split(';')) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq <= 0) continue;
    addPair(cookies, piece.slice(0, eq), piece.slice(eq + 1));
  }
}

function addRow(cookies, line) {
  const columns = line.split('\t').map((column) => column.trim());
  if (columns.length < 2) return;
  const domain = columns[2] || '';
  if (domain && !domain.includes(WEBVPN_DOMAIN)) return;
  addPair(cookies, columns[0], columns[1]);
}

function fromJson(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const cookies = new Map();
  let token = '';
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const domain = typeof item.domain === 'string' ? item.domain : '';
      if (domain && !domain.includes(WEBVPN_DOMAIN)) continue;
      addPair(cookies, item.name, item.value);
    }
    return { cookies, token, url: '' };
  }
  if (value && typeof value === 'object') {
    if (typeof value.cookie === 'string') addHeader(cookies, value.cookie);
    if (typeof value.token === 'string') token = value.token.trim();
    const url = typeof value.url === 'string' ? value.url.trim() : '';
    if (cookies.size === 0 && !token) return null;
    return { cookies, token, url };
  }
  return null;
}

function serialize(cookies) {
  return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/**
 * Parse what the user pasted from their own browser: the URL of one request
 * of the campus app and that request's Cookie header, in either order, one per
 * line — or {"url": "...", "cookie": "...", "token": "..."}. DevTools
 * cookie-table rows and a Cookie-Editor JSON array are accepted as the cookie
 * part. The upstream (baseURL, hostQuery) comes from the URL, so the plugin
 * stores no campus address of its own.
 */
export function parsePaste(text, { origin = WEBVPN_ORIGIN } = {}) {
  const raw = typeof text === 'string' ? text : '';
  if (raw.trim() === '') return failure('malformed', { reason: 'empty' });
  if (Buffer.byteLength(raw, 'utf8') > MAX_PASTE_BYTES) return failure('malformed', { reason: 'too_long' });

  const urlCandidates = [];
  const rest = [];
  for (const line of raw.split(/\r?\n/)) {
    const entry = line.trim();
    if (!entry) continue;
    if (/^(?:request\s+url|url)\s*:/i.test(entry) || /^https?:\/\//i.test(entry)) {
      const found = entry.match(/https?:\/\/[^\s"'<>]+/i);
      if (found) urlCandidates.push(found[0]);
      continue;
    }
    rest.push(entry);
  }

  let cookies = new Map();
  let explicitToken = '';
  const body = rest.join('\n').trim();

  if (body.startsWith('{') || body.startsWith('[')) {
    const parsed = fromJson(body);
    if (!parsed) return failure('malformed', { reason: 'json' });
    cookies = parsed.cookies;
    explicitToken = parsed.token;
    if (parsed.url) urlCandidates.unshift(parsed.url);
  } else {
    for (const entry of rest) {
      const bearer = /^authorization\s*:\s*bearer\s+(\S+)$/i.exec(entry);
      if (bearer) {
        if (!explicitToken) explicitToken = bearer[1];
        continue;
      }
      if (entry.includes('\t')) {
        addRow(cookies, entry);
        continue;
      }
      addHeader(cookies, entry.replace(/^cookie\s*:\s*/i, '').replace(/^["']|["']$/g, ''));
    }
  }

  let upstream = null;
  let reason = 'missing';
  for (const candidate of urlCandidates) {
    const parts = upstreamFromRequestUrl(candidate, origin);
    if (parts.ok) {
      upstream = parts;
      break;
    }
    if (reason === 'missing') reason = parts.reason;
  }
  if (!upstream) return failure('url', { reason });

  if (cookies.size === 0 && !explicitToken) return failure('malformed', { reason: 'no_cookies' });

  const missing = [];
  if (!cookies.has(REQUIRED_COOKIE)) missing.push('webvpn_session');

  let token = '';
  if (explicitToken && JWT.test(explicitToken)) token = explicitToken;
  else if (JWT.test(cookies.get(TOKEN_COOKIE) || '')) token = cookies.get(TOKEN_COOKIE);
  else token = [...cookies.values()].find((value) => JWT.test(value)) || '';
  if (!token) missing.push('app_token');

  if (missing.length > 0) return failure('incomplete', { missing });
  return { ok: true, cookie: serialize(cookies), token, baseURL: upstream.baseURL, hostQuery: upstream.hostQuery };
}

function sanitizeIdentity(value) {
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, MAX_IDENTITY_LENGTH);
}

/** Identity shown on the account card: the user id inside the token, else a stable fingerprint. */
export function identityFromToken(token) {
  const parts = String(token).split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      const id = payload?.id;
      if (typeof id === 'string' && sanitizeIdentity(id)) return sanitizeIdentity(id);
    } catch {
      /* an opaque token is fine; fall through to the fingerprint */
    }
  }
  return `token-${crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12)}`;
}

export function newSessionId() {
  return crypto.randomBytes(16).toString('hex');
}

export function sessionsDir(dataDir) {
  return path.join(dataDir, 'sessions');
}

function sessionPath(dataDir, id) {
  if (!SESSION_ID_PATTERN.test(String(id))) throw new Error('Invalid session id');
  return path.join(sessionsDir(dataDir), `${id}.json`);
}

export function validateSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (!SESSION_ID_PATTERN.test(String(session.id))) return false;
  for (const key of ['cookie', 'token', 'identity', 'baseURL', 'hostQuery']) {
    if (typeof session[key] !== 'string' || session[key] === '') return false;
    if (/[\r\n]/.test(session[key])) return false;
  }
  for (const key of ['createdAt', 'lastUsedAt', 'lastVerifiedAt']) {
    if (!Number.isInteger(session[key]) || session[key] <= 0) return false;
  }
  if (session.lastUsedAt < session.createdAt) return false;
  return true;
}

export function readSession(dataDir, id) {
  let raw;
  try {
    raw = fs.readFileSync(sessionPath(dataDir, id), 'utf8');
  } catch {
    return null;
  }
  try {
    const session = JSON.parse(raw);
    return validateSession(session) ? session : null;
  } catch {
    return null;
  }
}

export function writeSession(dataDir, session) {
  if (!validateSession(session)) throw new Error('Refusing to store an invalid session');
  const dir = sessionsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = sessionPath(dataDir, session.id);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, target);
  return session;
}

export function touchSession(dataDir, id, now = Date.now()) {
  const session = readSession(dataDir, id);
  if (!session) return null;
  session.lastUsedAt = Math.max(now, session.createdAt);
  try {
    writeSession(dataDir, session);
  } catch {
    return session;
  }
  return session;
}

export function listSessions(dataDir) {
  let names;
  try {
    names = fs.readdirSync(sessionsDir(dataDir));
  } catch {
    return [];
  }
  const sessions = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const session = readSession(dataDir, name.slice(0, -'.json'.length));
    if (session) sessions.push(session);
  }
  return sessions;
}

export function deleteSession(dataDir, id) {
  try {
    fs.rmSync(sessionPath(dataDir, id), { force: true });
    return true;
  } catch {
    return false;
  }
}

export function buildSession({ id, cookie, token, identity, baseURL, hostQuery, now = Date.now() }) {
  return {
    id: id || newSessionId(),
    cookie,
    token,
    identity: sanitizeIdentity(identity || identityFromToken(token)),
    createdAt: now,
    lastUsedAt: now,
    lastVerifiedAt: now,
    baseURL,
    hostQuery,
  };
}
