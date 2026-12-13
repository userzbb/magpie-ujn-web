import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePaste, REQUIRED_COOKIE, TOKEN_COOKIE } from '../lib/session.mjs';
import { makeCookie, makeToken, TEST_TOKEN } from './helpers/fake-upstream.mjs';

const ORIGIN = 'https://webvpn.ujn.edu.cn';
const HOST_QUERY = 'vpn-12-o2-chat.ujn.edu.cn';
const BASE = `${ORIGIN}/https/0123456789abcdef/api`;
const REQUEST_URL = `${BASE}/models?${HOST_QUERY}`;

const parse = (text, origin = ORIGIN) => parsePaste(text, { origin });

describe('1. request URL and Cookie header on one line', () => {
  it('reads the upstream from the URL and the session from the Cookie, separated by a space', () => {
    const result = parse(`${REQUEST_URL} ${makeCookie()}`);
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.hostQuery, HOST_QUERY);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=`));
    assert.ok(result.cookie.includes(`${TOKEN_COOKIE}=`));
  });

  it('accepts two lines, a Request URL label and a cookie: prefix', () => {
    const result = parse(`Cookie: "${makeCookie()}"\nRequest URL: ${REQUEST_URL}`);
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('accepts the two glued together with nothing between them', () => {
    const result = parse(`${REQUEST_URL}${makeCookie()}`);
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('accepts the Cookie first, glued to the URL', () => {
    const result = parse(`${makeCookie()}${REQUEST_URL}`);
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('accepts a bare token pasted after the Cookie', () => {
    const result = parse(`${REQUEST_URL} ${makeCookie({ token: '' })} ${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('takes the token from an Authorization: Bearer line pasted on the same line', () => {
    const result = parse(`${REQUEST_URL} ${makeCookie({ token: '' })} Authorization: Bearer ${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=`));
  });

  it('takes a bare Bearer token before the Cookie, from a URL deeper than /api', () => {
    const deep = `${BASE}/v1/tasks/auto/completions?${HOST_QUERY}`;
    const result = parse(`${deep} Bearer ${TEST_TOKEN} show_vpn=0; ${makeCookie({ token: '' })}; refresh=1`);
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.hostQuery, HOST_QUERY);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(result.cookie.includes('show_vpn=0'));
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=`));
  });

  it('keeps the other cookies of the header', () => {
    const result = parse(`${REQUEST_URL} show_vpn=0; heartbeat=1; ${makeCookie()}; refresh=1`);
    assert.equal(result.ok, true);
    assert.ok(result.cookie.includes('show_vpn=0'));
    assert.ok(result.cookie.includes('refresh=1'));
  });

  it('takes the first value when a name repeats', () => {
    const result = parse(`${REQUEST_URL} ${REQUIRED_COOKIE}=first; ${REQUIRED_COOKIE}=second; token=${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=first`));
  });

  it('finds the token in any cookie whose value looks like one', () => {
    const other = makeToken('987');
    const result = parse(`${REQUEST_URL} ${REQUIRED_COOKIE}=ticket-value; session_jwt=${other}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, other);
  });
});

describe('2. other paste shapes', () => {
  it('accepts DevTools cookie-table rows and drops other domains', () => {
    const rows = [
      `${REQUIRED_COOKIE}\tticket-value\t.webvpn.ujn.edu.cn\t/\tSession`,
      `${TOKEN_COOKIE}\t${TEST_TOKEN}\twebvpn.ujn.edu.cn\t/\tSession`,
      'SID\tother-site-value\t.google.com\t/\tSession',
    ].join('\n');
    const result = parse(`${REQUEST_URL}\n${rows}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(!result.cookie.includes('other-site-value'));
  });

  it('accepts a Cookie-Editor JSON array next to the URL', () => {
    const result = parse(
      `${REQUEST_URL} ${JSON.stringify([
        { name: REQUIRED_COOKIE, value: 'ticket-value', domain: 'webvpn.ujn.edu.cn' },
        { name: TOKEN_COOKIE, value: TEST_TOKEN, domain: '.webvpn.ujn.edu.cn' },
        { name: 'SID', value: 'other-site-value', domain: '.google.com' },
      ])}`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(!result.cookie.includes('other-site-value'));
  });

  it('accepts an explicit {"url","cookie","token"} object', () => {
    const result = parse(JSON.stringify({ url: REQUEST_URL, cookie: `${REQUIRED_COOKIE}=ticket-value`, token: TEST_TOKEN }));
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, BASE);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('accepts an Authorization: Bearer line next to the cookie header', () => {
    const result = parse(`${REQUEST_URL}\n${REQUIRED_COOKIE}=ticket-value\nAuthorization: Bearer ${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
  });
});

describe('3. the request URL is required and checked', () => {
  it('reports a paste without a URL', () => {
    const result = parse(makeCookie());
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'url');
    assert.equal(result.detail.reason, 'missing');
  });

  it('refuses a URL on another origin', () => {
    const result = parse(`https://evil.example.com/api/models?m ${makeCookie()}`);
    assert.equal(result.failure, 'url');
    assert.equal(result.detail.reason, 'origin');
  });

  it('refuses a URL that is not an API request', () => {
    assert.equal(parse(`${ORIGIN}/https/abc/ ${makeCookie()}`).detail.reason, 'path');
  });

  it('refuses a URL whose query it cannot reproduce', () => {
    assert.equal(parse(`${BASE}/models ${makeCookie()}`).detail.reason, 'query');
    assert.equal(parse(`${BASE}/models?a=1&b=2 ${makeCookie()}`).detail.reason, 'query');
  });

  it('refuses a plain http URL', () => {
    assert.equal(parse(`http://webvpn.ujn.edu.cn/https/x/api/models?m ${makeCookie()}`).detail.reason, 'scheme');
  });

  it('asks for a space when the URL and the Cookie ran together', () => {
    const glued = `${BASE}/models?${HOST_QUERY}other=1; ${REQUIRED_COOKIE}=ticket-value; token=${TEST_TOKEN}`;
    const result = parse(glued);
    assert.equal(result.failure, 'url');
    assert.equal(result.detail.reason, 'glued');
  });

  it('allows loopback http for a test stand-in', () => {
    const result = parse(`http://127.0.0.1:4321/api/models?m ${makeCookie()}`, 'http://127.0.0.1:4321');
    assert.equal(result.ok, true);
    assert.equal(result.baseURL, 'http://127.0.0.1:4321/api');
    assert.equal(result.hostQuery, 'm');
  });
});

describe('4. rejection with an actionable reason', () => {
  it('reports the missing campus session', () => {
    const result = parse(`${REQUEST_URL} token=${TEST_TOKEN}`);
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'incomplete');
    assert.deepEqual(result.detail.missing, ['webvpn_session']);
  });

  it('reports the missing app token', () => {
    const result = parse(`${REQUEST_URL} ${REQUIRED_COOKIE}=ticket-value`);
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'incomplete');
    assert.deepEqual(result.detail.missing, ['app_token']);
  });

  it('reports both when neither is present', () => {
    const result = parse(`${REQUEST_URL} unrelated=1`);
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['webvpn_session', 'app_token']);
  });

  it('rejects a token that is not shaped like one', () => {
    const result = parse(`${REQUEST_URL} ${REQUIRED_COOKIE}=ticket-value; token=not-a-token`);
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['app_token']);
  });

  it('drops values that cannot go into a header', () => {
    const result = parse(`${REQUEST_URL} ${REQUIRED_COOKIE}=bad value; token=${TEST_TOKEN}`);
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['webvpn_session']);
  });

  it('rejects an empty paste', () => {
    assert.equal(parse('   ').failure, 'malformed');
    assert.equal(parse('').failure, 'malformed');
    assert.equal(parse(undefined).failure, 'malformed');
  });

  it('rejects a paste that is too long', () => {
    const result = parse(`${REQUIRED_COOKIE}=${'x'.repeat(70 * 1024)}`);
    assert.equal(result.failure, 'malformed');
    assert.equal(result.detail.reason, 'too_long');
  });

  it('rejects broken JSON', () => {
    const result = parse('{"cookie": ');
    assert.equal(result.failure, 'malformed');
    assert.equal(result.detail.reason, 'json');
  });
});
