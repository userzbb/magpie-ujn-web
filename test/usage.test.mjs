import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { CATEGORY } from '../lib/errors.mjs';
import { readIdentity, usageFor } from '../lib/usage.mjs';
import { fakeSession, sendJson, sendRedirect, sendText, startFakeUpstream } from './helpers/fake-upstream.mjs';

const upstreams = [];
async function upstream(handler) {
  const server = await startFakeUpstream(handler);
  upstreams.push(server);
  return server;
}
after(async () => {
  for (const server of upstreams) await server.close();
});

describe('1. identity', () => {
  it('prefers a readable identity from the campus app', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { name: '张三', email: 'zhangsan@ujn.edu.cn', id: 'uuid' }));
    const probe = await readIdentity(fakeSession(`${server.url}/api`));
    assert.equal(probe.identity, '张三');
    assert.equal(probe.category, null);
    assert.equal(server.requests[0].url, '/api/v1/auths/?vpn-12-o2-chat.ujn.edu.cn');
  });

  it('falls back to the token id when the campus app has no such endpoint', async () => {
    const server = await upstream((record, res) => sendText(res, 404, 'Not Found'));
    const probe = await readIdentity(fakeSession(`${server.url}/api`));
    assert.equal(probe.identity, '');
    assert.equal(probe.category, CATEGORY.MODEL);
  });
});

describe('2. account card', () => {
  it('shows the identity and never a quota number', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { name: '张三' }));
    const card = await usageFor(fakeSession(`${server.url}/api`));
    assert.equal(card.user, '张三');
    assert.equal(card.signIn, 'kept');
    assert.equal(card.error, '');
    assert.deepEqual(card.windows, []);
    for (const key of ['balance', 'credits', 'plan', 'until', 'resets']) {
      assert.equal(Object.hasOwn(card, key), false, `${key} must not appear`);
    }
  });

  it('falls back to the token identity', async () => {
    const server = await upstream((record, res) => sendText(res, 404, 'Not Found'));
    const card = await usageFor(fakeSession(`${server.url}/api`, { identity: 'token-abc' }));
    assert.equal(card.user, 'token-abc');
    assert.equal(card.signIn, 'kept');
  });

  it('marks a dead session as needing a new sign-in', async () => {
    const server = await upstream((record, res) => sendRedirect(res, '/login'));
    const card = await usageFor(fakeSession(`${server.url}/api`));
    assert.equal(card.signIn, 'expired');
    assert.ok(card.error.length > 0);
    assert.deepEqual(card.windows, []);
  });

  it('reports an unreachable campus service without blaming the sign-in', async () => {
    const card = await usageFor(fakeSession('http://127.0.0.1:1/api'));
    assert.equal(card.signIn, 'kept');
    assert.ok(card.error.length > 0);
    assert.deepEqual(card.windows, []);
  });
});
