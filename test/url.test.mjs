import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APP_HOST, API_BASE, ENTRY_URL, HOST_QUERY, PATH_SEGMENT, WEBVPN_ORIGIN } from '../lib/settings.mjs';
import { entryUrlFor, isCanonicalSegment, normalizeBaseURL, resolveUpstreamUrl, webvpnPathSegment } from '../lib/url.mjs';

describe('1. WebVPN path segment', () => {
  it('matches the golden value for the campus host', () => {
    assert.equal(webvpnPathSegment(APP_HOST), PATH_SEGMENT);
    assert.equal(isCanonicalSegment(), true);
  });

  it('is stable per host and differs between hosts', () => {
    assert.equal(webvpnPathSegment(APP_HOST), webvpnPathSegment(APP_HOST));
    assert.notEqual(webvpnPathSegment('other.ujn.edu.cn'), PATH_SEGMENT);
  });

  it('builds the entry page the user signs in on', () => {
    assert.equal(entryUrlFor(), ENTRY_URL);
    assert.equal(ENTRY_URL, `${WEBVPN_ORIGIN}/https/${PATH_SEGMENT}/`);
    assert.equal(API_BASE, `${WEBVPN_ORIGIN}/https/${PATH_SEGMENT}/api`);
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
    const chat = resolveUpstreamUrl(API_BASE, `${API_BASE}/chat/completions`);
    assert.equal(chat.kind, 'chat');
    assert.equal(chat.url, `${API_BASE}/chat/completions?${HOST_QUERY}`);
    assert.ok(chat.url.indexOf('/chat/completions') < chat.url.indexOf('?'));

    const models = resolveUpstreamUrl(API_BASE, `${API_BASE}/models`);
    assert.equal(models.kind, 'models');
    assert.equal(models.url, `${API_BASE}/models?${HOST_QUERY}`);
  });

  it('rejects anything but the two endpoints', () => {
    assert.throws(() => resolveUpstreamUrl(API_BASE, `${API_BASE}/v1/messages`), (error) => error.status === 404);
    assert.throws(() => resolveUpstreamUrl(API_BASE, `${API_BASE}/models/extra`), (error) => error.status === 404);
    assert.throws(() => resolveUpstreamUrl(API_BASE, 'https://elsewhere.example.com/api/models'), (error) => error.status === 404);
  });

  it('rejects a request URL that already carries a query', () => {
    assert.throws(
      () => resolveUpstreamUrl(API_BASE, `${API_BASE}/models?x=1`),
      (error) => error.status === 400,
    );
  });

  it('rejects an unusable host query', () => {
    assert.throws(() => resolveUpstreamUrl(API_BASE, `${API_BASE}/models`, ''), (error) => error.status === 400);
    assert.throws(() => resolveUpstreamUrl(API_BASE, `${API_BASE}/models`, 'a?b'), (error) => error.status === 400);
  });
});
