import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { CATEGORY } from '../lib/errors.mjs';
import { createModelCache, listModels, mapModel, modelsMap } from '../lib/models.mjs';
import { fakeSession, MODELS_PAYLOAD, sendJson, sendRedirect, sendText, startFakeUpstream } from './helpers/fake-upstream.mjs';

const upstreams = [];
async function upstream(handler) {
  const server = await startFakeUpstream(handler);
  upstreams.push(server);
  return server;
}
after(async () => {
  for (const server of upstreams) await server.close();
});

const BASE = 'https://webvpn.ujn.edu.cn/https/seg/api';
const limits = { baseURL: BASE, contextLimit: 262144, outputLimit: 8192 };

describe('1. model mapping', () => {
  it('maps a campus model onto a Magpie model entry', () => {
    const model = mapModel({ id: 'deepseek-v41-flash', max_model_len: 1048576 }, limits);
    assert.equal(model.id, 'deepseek-v41-flash');
    assert.equal(model.name, 'deepseek-v41-flash');
    assert.deepEqual(model.api, { id: 'deepseek-v41-flash', url: BASE, npm: '@ai-sdk/openai-compatible' });
    assert.deepEqual(model.limit, { context: 1048576, output: 8192 });
    assert.deepEqual(model.capabilities, {
      toolcall: true,
      reasoning: true,
      attachment: false,
      input: { text: true },
      output: { text: true },
    });
    assert.deepEqual(model.cost, { input: 0, output: 0, cache: { read: 0, write: 0 } });
    assert.equal(model.status, 'active');
  });

  it('falls back to the plugin context limit when the campus side omits it', () => {
    assert.equal(mapModel({ id: '1.Qwen3.5-27B' }, limits).limit.context, 262144);
    assert.equal(mapModel({ id: 'x', max_model_len: 0 }, limits).limit.context, 262144);
  });

  it('keeps an id that contains a slash and adds no suffix', () => {
    const model = mapModel({ id: '/models/Qwen3.8-Flash-Next' }, limits);
    assert.equal(model.id, '/models/Qwen3.8-Flash-Next');
    assert.equal(model.api.id, '/models/Qwen3.8-Flash-Next');
  });

  it('never advertises image input', () => {
    const model = mapModel({ id: 'x' }, limits);
    assert.equal(model.capabilities.attachment, false);
    assert.equal(model.capabilities.input.image, undefined);
  });

  it('skips entries without an id', () => {
    const entries = modelsMap([{ id: 'a' }, {}, { id: '' }], limits);
    assert.deepEqual(Object.keys(entries), ['a']);
  });
});

describe('2. cache', () => {
  it('expires an entry after the ttl', () => {
    const cache = createModelCache(1000);
    cache.set('k', { a: 1 }, 0);
    assert.deepEqual(cache.get('k', 500), { a: 1 });
    assert.equal(cache.get('k', 1000), null);
  });
});

describe('3. listing', () => {
  it('lists the campus models and serves the next call from the cache', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const session = fakeSession(`${server.url}/api`);
    const cache = createModelCache(600000);

    const first = await listModels(session, { ...limits, baseURL: session.baseURL, cache, now: 0 });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.deepEqual(Object.keys(first.entries), ['deepseek-v41-flash', '/models/Qwen3.8-Flash-Next', '1.Qwen3.5-27B']);
    assert.equal(first.entries['deepseek-v41-flash'].limit.context, 1048576);
    assert.equal(first.entries['1.Qwen3.5-27B'].limit.context, 262144);

    const second = await listModels(session, { ...limits, baseURL: session.baseURL, cache, now: 1000 });
    assert.equal(second.cached, true);
    assert.equal(server.requests.length, 1);
  });

  it('refetches when the user asks for a refresh', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const session = fakeSession(`${server.url}/api`);
    const cache = createModelCache(600000);
    await listModels(session, { ...limits, baseURL: session.baseURL, cache, now: 0 });
    await listModels(session, { ...limits, baseURL: session.baseURL, cache, refresh: true, now: 10 });
    assert.equal(server.requests.length, 2);
  });

  it('refetches after the ttl', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const session = fakeSession(`${server.url}/api`);
    const cache = createModelCache(1000);
    await listModels(session, { ...limits, baseURL: session.baseURL, cache, now: 0 });
    await listModels(session, { ...limits, baseURL: session.baseURL, cache, now: 2000 });
    assert.equal(server.requests.length, 2);
  });

  it('reports a dead session instead of an empty list', async () => {
    const server = await upstream((record, res) => sendRedirect(res, '/login'));
    const result = await listModels(fakeSession(`${server.url}/api`), { ...limits, cache: createModelCache(1) });
    assert.equal(result.ok, false);
    assert.equal(result.category, CATEGORY.EXPIRED);
    assert.equal(result.entries, null);
  });

  it('reports a broken answer instead of guessing', async () => {
    const server = await upstream((record, res) => sendText(res, 200, 'not json'));
    const result = await listModels(fakeSession(`${server.url}/api`), { ...limits, cache: createModelCache(1) });
    assert.equal(result.ok, false);
    assert.equal(result.category, CATEGORY.OTHER);
  });
});
