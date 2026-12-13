import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeBaseURL, resolveUpstreamUrl, upstreamFromRequestUrl } from '../lib/url.mjs';

const ORIGIN = 'https://webvpn.ujn.edu.cn';
const HOST_QUERY = 'vpn-12-o2-chat.ujn.edu.cn';
const BASE = `${ORIGIN}/https/0123456789abcdef/api`;

describe('1. upstream from a pasted request URL', () => {
  it('takes the origin, the path up to /api and the single query marker', () => {
    assert.deepEqual(upstreamFromRequestUrl(`${BASE}/models?${HOST_QUERY}`, ORIGIN), {
      ok: true,
      baseURL: BASE,
      hostQuery: HOST_QUERY,
    });
  });

  it('accepts a chat request and a URL that stops at /api', () => {
    assert.equal(upstreamFromRequestUrl(`${BASE}/chat/completions?${HOST_QUERY}`, ORIGIN).baseURL, BASE);
    assert.equal(upstreamFromRequestUrl(`${BASE}?${HOST_QUERY}`, ORIGIN).baseURL, BASE);
  });

  it('refuses another origin', () => {
    assert.deepEqual(upstreamFromRequestUrl('https://evil.example.com/api/models?m', ORIGIN), { ok: false, reason: 'origin' });
    assert.deepEqual(upstreamFromRequestUrl('https://webvpn.ujn.edu.cn.evil.com/api/models?m', ORIGIN), { ok: false, reason: 'origin' });
  });

  it('refuses a page, a query it cannot reproduce, plain http and junk', () => {
    assert.equal(upstreamFromRequestUrl(`${ORIGIN}/https/abc/`, ORIGIN).reason, 'path');
    assert.equal(upstreamFromRequestUrl(`${BASE}/models`, ORIGIN).reason, 'query');
    assert.equal(upstreamFromRequestUrl(`${BASE}/models?a=1&b=2`, ORIGIN).reason, 'query');
    assert.equal(upstreamFromRequestUrl(`${BASE}/models?vpn-1=2`, ORIGIN).reason, 'query');
    assert.equal(upstreamFromRequestUrl(`http://webvpn.ujn.edu.cn/https/x/api/models?m`, ORIGIN).reason, 'scheme');
    assert.equal(upstreamFromRequestUrl('not a url', ORIGIN).reason, 'invalid');
  });

  it('allows loopback http so a test can stand in for the campus', () => {
    assert.deepEqual(upstreamFromRequestUrl('http://127.0.0.1:4321/api/models?m', 'http://127.0.0.1:4321'), {
      ok: true,
      baseURL: 'http://127.0.0.1:4321/api',
      hostQuery: 'm',
    });
  });
});

describe('2. base URL rules', () => {
  it('strips trailing slashes', () => {
    assert.equal(normalizeBaseURL('https://example.edu.cn/api/'), 'https://example.edu.cn/api');
  });

  it('requires https, except on loopback for tests', () => {
    assert.equal(normalizeBaseURL('http://127.0.0.1:4000/api'), 'http://127.0.0.1:4000/api');
    assert.equal(normalizeBaseURL('http://localhost:4000/api'), 'http://localhost:4000/api');
    assert.throws(() => normalizeBaseURL('http://example.edu.cn/api'), /https/);
    assert.throws(() => normalizeBaseURL('not a url'));
  });

  it('rejects a base URL carrying a query', () => {
    assert.throws(() => normalizeBaseURL('https://example.edu.cn/api?x=1'));
  });
});

describe('3. request mapping', () => {
  it('puts the path before the query string', () => {
    const chat = resolveUpstreamUrl(BASE, `${BASE}/chat/completions`, HOST_QUERY);
    assert.equal(chat.kind, 'chat');
    assert.equal(chat.url, `${BASE}/chat/completions?${HOST_QUERY}`);
    assert.ok(chat.url.indexOf('/chat/completions') < chat.url.indexOf('?'));

    const models = resolveUpstreamUrl(BASE, `${BASE}/models`, HOST_QUERY);
    assert.equal(models.kind, 'models');
    assert.equal(models.url, `${BASE}/models?${HOST_QUERY}`);
  });

  it('rejects anything but the two endpoints', () => {
    assert.throws(() => resolveUpstreamUrl(BASE, `${BASE}/v1/messages`, HOST_QUERY), (error) => error.status === 404);
    assert.throws(() => resolveUpstreamUrl(BASE, `${BASE}/models/extra`, HOST_QUERY), (error) => error.status === 404);
    assert.throws(() => resolveUpstreamUrl(BASE, 'https://elsewhere.example.com/api/models', HOST_QUERY), (error) => error.status === 404);
  });

  it('rejects a request URL that already carries a query', () => {
    assert.throws(
      () => resolveUpstreamUrl(BASE, `${BASE}/models?x=1`, HOST_QUERY),
      (error) => error.status === 400,
    );
  });

  it('rejects an unusable host query', () => {
    assert.throws(() => resolveUpstreamUrl(BASE, `${BASE}/models`, ''), (error) => error.status === 400);
    assert.throws(() => resolveUpstreamUrl(BASE, `${BASE}/models`, 'a?b'), (error) => error.status === 400);
  });
});
