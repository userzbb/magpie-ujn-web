import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePaste, REQUIRED_COOKIE, TOKEN_COOKIE } from '../lib/session.mjs';
import { makeCookie, makeToken, TEST_TOKEN } from './helpers/fake-upstream.mjs';

describe('1. raw Cookie request header', () => {
  it('accepts a header carrying both the campus session and the app token', () => {
    const result = parsePaste(makeCookie());
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=`));
    assert.ok(result.cookie.includes(`${TOKEN_COOKIE}=`));
  });

  it('accepts the cookie: prefix and wrapping quotes', () => {
    const result = parsePaste(`Cookie: "${makeCookie()}"`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('takes the first value when a name repeats', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=first; ${REQUIRED_COOKIE}=second; token=${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.ok(result.cookie.includes(`${REQUIRED_COOKIE}=first`));
  });

  it('finds the token in any cookie whose value looks like one', () => {
    const other = makeToken('987');
    const result = parsePaste(`${REQUIRED_COOKIE}=ticket-value; session_jwt=${other}`);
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
    const result = parsePaste(rows);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(!result.cookie.includes('other-site-value'));
  });

  it('accepts a Cookie-Editor JSON array', () => {
    const result = parsePaste(
      JSON.stringify([
        { name: REQUIRED_COOKIE, value: 'ticket-value', domain: 'webvpn.ujn.edu.cn' },
        { name: TOKEN_COOKIE, value: TEST_TOKEN, domain: '.webvpn.ujn.edu.cn' },
        { name: 'SID', value: 'other-site-value', domain: '.google.com' },
      ]),
    );
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
    assert.ok(!result.cookie.includes('other-site-value'));
  });

  it('accepts an explicit {"cookie","token"} object', () => {
    const result = parsePaste(JSON.stringify({ cookie: `${REQUIRED_COOKIE}=ticket-value`, token: TEST_TOKEN }));
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
  });

  it('accepts an Authorization: Bearer line next to the cookie header', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=ticket-value\nAuthorization: Bearer ${TEST_TOKEN}`);
    assert.equal(result.ok, true);
    assert.equal(result.token, TEST_TOKEN);
  });
});

describe('3. rejection with an actionable reason', () => {
  it('reports the missing campus session', () => {
    const result = parsePaste(`token=${TEST_TOKEN}`);
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'incomplete');
    assert.deepEqual(result.detail.missing, ['webvpn_session']);
  });

  it('reports the missing app token', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=ticket-value`);
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'incomplete');
    assert.deepEqual(result.detail.missing, ['app_token']);
  });

  it('reports both when neither is present', () => {
    const result = parsePaste('unrelated=1');
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['webvpn_session', 'app_token']);
  });

  it('rejects a token that is not shaped like one', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=ticket-value; token=not-a-token`);
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['app_token']);
  });

  it('drops values that cannot go into a header', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=bad value; token=${TEST_TOKEN}`);
    assert.equal(result.ok, false);
    assert.deepEqual(result.detail.missing, ['webvpn_session']);
  });

  it('rejects an empty paste', () => {
    assert.equal(parsePaste('   ').failure, 'malformed');
    assert.equal(parsePaste('').failure, 'malformed');
    assert.equal(parsePaste(undefined).failure, 'malformed');
  });

  it('rejects a paste that is too long', () => {
    const result = parsePaste(`${REQUIRED_COOKIE}=${'x'.repeat(70 * 1024)}`);
    assert.equal(result.failure, 'malformed');
    assert.equal(result.detail.reason, 'too_long');
  });

  it('rejects broken JSON', () => {
    const result = parsePaste('{"cookie": ');
    assert.equal(result.failure, 'malformed');
    assert.equal(result.detail.reason, 'json');
  });
});
