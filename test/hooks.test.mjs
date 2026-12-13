import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import UjnWebPlugin from '../index.mjs';
import { SIGN_IN_HEADER } from '../lib/errors.mjs';
import { REQUIRED_COOKIE, listSessions, readSession } from '../lib/session.mjs';
import {
  emptyStaticSelects,
  magpiePassesInputs,
  passwordPrompts,
  plainAnswers,
  resolvePrompts,
  storedSignIn,
} from './helpers/host-login-contract.mjs';
import {
  makeCookie,
  makeToken,
  MODELS_PAYLOAD,
  sendJson,
  sendRedirect,
  startFakeUpstream,
} from './helpers/fake-upstream.mjs';

const upstreams = [];
const dirs = [];
after(async () => {
  for (const server of upstreams) await server.close();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const HOST_QUERY = 'vpn-12-o2-chat.ujn.edu.cn';
const UNREACHABLE_ORIGIN = 'http://127.0.0.1:1';

async function makePlugin(handler, options = {}, input = {}) {
  const server = handler ? await startFakeUpstream(handler) : null;
  if (server) upstreams.push(server);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ujn-web-hooks-'));
  dirs.push(directory);
  const origin = server ? server.url : UNREACHABLE_ORIGIN;
  const plugin = await UjnWebPlugin({ directory, ...input }, { webvpnOrigin: origin, ...options });
  return { plugin, server, directory, origin };
}

const sessionsPath = (directory) => path.join(directory, 'ujn-web', 'sessions');

/** What a user pastes into the host's one-line box: the request URL, a space, that request's Cookie header. */
const paste = (origin, cookie = makeCookie({ token: makeToken('student-1') })) =>
  `${origin}/api/models?${HOST_QUERY} ${cookie}`;

const stepMethod = (plugin) => plugin.auth.methods[0];
const pasteMethod = (plugin) => plugin.auth.methods[1];

async function signIn(plugin, code, signal) {
  const authorized = await pasteMethod(plugin).authorize();
  return authorized.callback(code, signal ? { signal } : {});
}

async function signInWithFields(plugin, inputs) {
  const authorized = await stepMethod(plugin).authorize(inputs);
  return authorized.callback();
}

describe('1. plugin options and provider declaration', () => {
  it('refuses an unknown option', async () => {
    await assert.rejects(() => UjnWebPlugin({}, { nope: 1 }), /Unknown plugin option: nope/);
  });

  it('declares the provider without overwriting a user entry', async () => {
    const { plugin, origin } = await makePlugin();
    const cfg = {};
    await plugin.config(cfg);
    assert.deepEqual(cfg.provider['ujn-web'], {
      name: 'UJN Web',
      npm: '@ai-sdk/openai-compatible',
      api: origin,
      models: {},
    });

    const mine = { name: 'Mine', npm: '@ai-sdk/openai-compatible', api: 'http://127.0.0.1:9/v1', models: {} };
    const kept = { provider: { 'ujn-web': mine } };
    await plugin.config(kept);
    assert.equal(kept.provider['ujn-web'], mine);
  });

  it('carries the package icon and concurrency onto the auth hook', async () => {
    const { plugin } = await makePlugin();
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(plugin.auth.icon, pkg.magpie.icon);
    assert.equal(plugin.auth.maxConcurrency, pkg.magpie.maxConcurrency);
    assert.equal(plugin.auth.provider, 'ujn-web');
    assert.equal(plugin.provider.id, 'ujn-web');
  });
});

describe('2. sign-in methods', () => {
  it('offers a step-by-step sign-in and a one-line paste', async () => {
    const { plugin } = await makePlugin();
    assert.equal(plugin.auth.methods.length, 2);
    for (const method of plugin.auth.methods) {
      assert.equal(method.type, 'oauth');
      assert.equal(typeof method.label, 'string');
      assert.equal(typeof method.labels.zh, 'string');
    }
    assert.deepEqual(emptyStaticSelects(plugin.auth.methods), []);
  });

  it('asks for the URL, the Cookie and the token in three fields of their own', async () => {
    const { plugin } = await makePlugin();
    const method = stepMethod(plugin);
    assert.equal(magpiePassesInputs(method), true);
    assert.deepEqual(
      method.prompts.map((prompt) => [prompt.key, prompt.type]),
      [
        ['requestUrl', 'text'],
        ['cookie', 'password'],
        ['token', 'password'],
      ],
    );
    assert.equal(method.prompts[2].optional, true);
    for (const prompt of method.prompts) {
      assert.equal(typeof prompt.message, 'string');
      assert.equal(typeof prompt.messages.zh, 'string');
    }
    assert.equal(passwordPrompts(method).length, 2, 'the Cookie and the token are secret fields');
    assert.equal(resolvePrompts(method, {}).length, 3);
    assert.deepEqual(plainAnswers(method, {}), {});

    const authorized = await method.authorize({});
    assert.equal(authorized.url, '');
    assert.equal(authorized.instructions, '');
    assert.equal(authorized.method, 'auto');
    assert.equal(typeof authorized.callback, 'function');
  });

  it('checks each field before the sign-in starts', async () => {
    const { plugin, origin } = await makePlugin();
    const [url, cookie, token] = stepMethod(plugin).prompts;
    const urlOf = `${origin}/api/models?${HOST_QUERY}`;

    assert.equal(url.validate(urlOf), undefined);
    assert.equal(url.validate(` ${urlOf} `), undefined);
    assert.match(url.validate(''), /Request URL/);
    assert.match(url.validate('https://evil.example.com/api/models?m'), /WebVPN/);
    assert.match(url.validate(`${origin}/https/abc/`), /\/api\//);
    assert.match(url.validate(`${origin}/api/models`), /gateway marker|网关标记/);

    assert.equal(cookie.validate(makeCookie()), undefined);
    assert.match(cookie.validate('  '), /Cookie/);
    assert.equal(token.validate, undefined);
  });

  it('keeps the one-line paste method, which opens the WebVPN portal', async () => {
    const { plugin } = await makePlugin();
    const method = pasteMethod(plugin);
    assert.equal(magpiePassesInputs(method), false);
    assert.deepEqual(passwordPrompts(method), []);

    const authorized = await method.authorize();
    assert.equal(authorized.url, 'https://webvpn.ujn.edu.cn/');
    assert.equal(authorized.method, 'code');
    assert.equal(authorized.opened, false);
    assert.equal(typeof authorized.callback, 'function');
    assert.match(authorized.instructions, /Cookie/);
    assert.match(authorized.instructions, /Network/);
    assert.match(authorized.instructions, /10 分钟|10 minutes/);
    assert.ok(authorized.instructions.includes(REQUIRED_COOKIE), 'names the campus session cookie to look for');
    assert.match(authorized.instructions, /token=/);
    assert.match(authorized.instructions, /\/api\/models/);
    assert.match(authorized.instructions, /Request URL/);
    assert.match(authorized.instructions, /\{"url":/);
    assert.match(authorized.instructions, /Set-Cookie/);
    assert.match(authorized.instructions, /退出|sign out/i);
    assert.match(authorized.instructions, /ChatUJN/);
  });

  it('keeps the browser closed when openBrowser is off', async () => {
    const { plugin } = await makePlugin(null, { openBrowser: false });
    assert.equal((await pasteMethod(plugin).authorize()).url, '');
  });
});

describe('3. signing in', () => {
  it('stores the session and hands Magpie an opaque local key', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, paste(server.url));

    assert.equal(result.type, 'success');
    const stored = storedSignIn(result);
    assert.equal(stored.type, 'api');
    assert.match(stored.key, /^[0-9a-f]{32}$/);
    assert.equal(stored.metadata.baseURL, `${server.url}/api`);
    assert.equal(stored.metadata.email, 'student-1');
    assert.equal(stored.metadata.hostQuery, HOST_QUERY);

    const session = readSession(path.join(directory, 'ujn-web'), stored.key);
    assert.equal(session.identity, 'student-1');
    assert.equal(session.baseURL, `${server.url}/api`);
    assert.equal(session.hostQuery, HOST_QUERY);
    assert.equal(server.requests[0].url, `/api/models?${HOST_QUERY}`);
    assert.equal(server.requests[0].headers.authorization, `Bearer ${makeToken('student-1')}`);
  });

  it('signs in from the three fields, in any order the user filled them', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signInWithFields(plugin, {
      token: makeToken('student-1'),
      cookie: makeCookie({ token: '' }),
      requestUrl: `${server.url}/api/v1/tasks/auto/completions?${HOST_QUERY}`,
    });

    assert.equal(result.type, 'success');
    const stored = storedSignIn(result);
    assert.equal(stored.metadata.baseURL, `${server.url}/api`);
    assert.equal(stored.metadata.hostQuery, HOST_QUERY);
    const session = readSession(path.join(directory, 'ujn-web'), stored.key);
    assert.equal(session.token, makeToken('student-1'));
    assert.equal(server.requests[0].url, `/api/models?${HOST_QUERY}`);
  });

  it('signs in from the fields without a token when the Cookie carries it', async () => {
    const { plugin, server } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signInWithFields(plugin, {
      requestUrl: `${server.url}/api/models?${HOST_QUERY}`,
      cookie: makeCookie({ token: makeToken('student-1') }),
      token: '',
    });
    assert.equal(result.type, 'success');
  });

  it('refuses fields without a URL or without a Cookie', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const noUrl = await signInWithFields(plugin, { requestUrl: '', cookie: makeCookie({ token: '' }), token: '' });
    assert.equal(noUrl.type, 'failed');
    assert.match(noUrl.error, /URL/);

    const noCookie = await signInWithFields(plugin, {
      requestUrl: `${server.url}/api/models?${HOST_QUERY}`,
      cookie: '',
      token: makeToken('student-1'),
    });
    assert.equal(noCookie.type, 'failed');
    assert.match(noCookie.error, /wengine_vpn_ticket/);

    assert.equal(server.requests.length, 0);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('signs in from a paste glued on one line', async () => {
    const { plugin, server } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const glued = `${server.url}/api/models?${HOST_QUERY}${makeCookie({ token: makeToken('student-1') })}`;
    const result = await signIn(plugin, glued);
    assert.equal(result.type, 'success');
    assert.equal(storedSignIn(result).metadata.baseURL, `${server.url}/api`);
  });

  it('refuses incomplete data without storing anything', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, paste(server.url, `token=${makeToken('student-1')}`));
    assert.equal(result.type, 'failed');
    assert.match(result.error, /wengine_vpn_ticket/);
    assert.equal(server.requests.length, 0);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('refuses a paste without the request URL', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, makeCookie({ token: makeToken('student-1') }));
    assert.equal(result.type, 'failed');
    assert.match(result.error, /URL/);
    assert.equal(server.requests.length, 0);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('refuses a URL that is not on the campus WebVPN', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, paste('https://evil.example.com'));
    assert.equal(result.type, 'failed');
    assert.match(result.error, /WebVPN/);
    assert.equal(server.requests.length, 0);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('refuses data the campus side has already invalidated', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendRedirect(res, '/login'));
    const result = await signIn(plugin, paste(server.url));
    assert.equal(result.type, 'failed');
    assert.match(result.error, /失效|no longer valid/);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('refuses to sign in when the campus service cannot be reached', async () => {
    const { plugin, directory, origin } = await makePlugin();
    const result = await signIn(plugin, paste(origin));
    assert.equal(result.type, 'failed');
    assert.match(result.error, /无法连接|Could not reach/);
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });

  it('writes nothing when the user cancels', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, paste(server.url), AbortSignal.abort());
    assert.equal(result.type, 'failed');
    assert.equal(fs.existsSync(sessionsPath(directory)), false);
  });
});

describe('4. loader', () => {
  it('returns nothing when the account is not signed in', async () => {
    const { plugin } = await makePlugin();
    assert.deepEqual(await plugin.auth.loader(async () => null), {});
    assert.deepEqual(await plugin.auth.loader(async () => ({ type: 'oauth', refresh: 'x' })), {});
  });

  it('marks the account expired when its session is not on this computer', async () => {
    const { plugin } = await makePlugin();
    await assert.rejects(
      () => plugin.auth.loader(async () => ({ type: 'api', key: 'f'.repeat(32), metadata: {} })),
      (error) => error.signIn === 'expired',
    );
  });

  it('serves a signed-in account and forwards through the campus endpoint', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => {
      if (record.url.startsWith('/api/models')) return sendJson(res, 200, MODELS_PAYLOAD);
      return sendJson(res, 200, { choices: [{ message: { content: 'hello' } }] });
    });
    const result = await signIn(plugin, paste(server.url));
    const loaded = await plugin.auth.loader(async () => ({ type: 'api', key: result.key, metadata: result.metadata }));

    assert.equal(loaded.apiKey, result.key);
    assert.equal(loaded.baseURL, `${server.url}/api`);
    assert.equal(typeof loaded.fetch, 'function');

    const before = readSession(path.join(directory, 'ujn-web'), result.key).lastUsedAt;
    const response = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v41-flash', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /hello/);
    assert.equal(server.requests.at(-1).url, `/api/chat/completions?${HOST_QUERY}`);
    assert.ok(readSession(path.join(directory, 'ujn-web'), result.key).lastUsedAt >= before);
  });

  it('honours the allowTools switch', async () => {
    const { plugin, server } = await makePlugin(
      (record, res) => sendJson(res, 200, MODELS_PAYLOAD),
      {},
      { magpie: { option: (_provider, key) => (key === 'allowTools' ? false : undefined) } },
    );
    const result = await signIn(plugin, paste(server.url));
    const loaded = await plugin.auth.loader(async () => ({ type: 'api', key: result.key, metadata: result.metadata }));
    const response = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v41-flash', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function' }] }),
    });
    assert.equal(response.status, 400);
    assert.equal(server.requests.filter((request) => request.url.startsWith('/api/chat')).length, 0);
  });

  it('turns a dead session into a sign-in the host can see', async () => {
    const { plugin, server } = await makePlugin((record, res) => {
      if (record.url.startsWith('/api/models')) return sendJson(res, 200, MODELS_PAYLOAD);
      return sendRedirect(res, '/login');
    });
    const result = await signIn(plugin, paste(server.url));
    const loaded = await plugin.auth.loader(async () => ({ type: 'api', key: result.key, metadata: result.metadata }));
    const response = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-v41-flash', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get(SIGN_IN_HEADER), 'expired');
  });
});

describe('5. models, usage and account identity', () => {
  it('lists models for a signed-in account and keeps the old list otherwise', async () => {
    const { plugin, server } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const result = await signIn(plugin, paste(server.url));
    const auth = { type: 'api', key: result.key, metadata: result.metadata };

    const listed = await plugin.provider.models({ models: { old: { id: 'old' } } }, { auth });
    assert.deepEqual(Object.keys(listed), ['deepseek-v41-flash', '/models/Qwen3.8-Flash-Next', '1.Qwen3.5-27B']);

    const previous = { models: { old: { id: 'old' } } };
    assert.equal(await plugin.provider.models(previous, {}), previous.models);
    assert.equal(await plugin.provider.models(previous, { auth: { type: 'api', key: 'e'.repeat(32) } }), previous.models);
    assert.equal(server.requests.filter((request) => request.url.startsWith('/api/models')).length, 2);
  });

  it('marks the account expired when the listing is refused', async () => {
    const { plugin, server } = await makePlugin((record, res, requests) => {
      if (requests.length === 1) return sendJson(res, 200, MODELS_PAYLOAD);
      return sendRedirect(res, '/login');
    });
    const result = await signIn(plugin, paste(server.url));
    await assert.rejects(
      () => plugin.provider.models({ models: {} }, { auth: { type: 'api', key: result.key }, refresh: true }),
      (error) => error.signIn === 'expired',
    );
  });

  it('shows an account card without any quota', async () => {
    const { plugin, server } = await makePlugin((record, res) => {
      if (record.url.startsWith('/api/models')) return sendJson(res, 200, MODELS_PAYLOAD);
      return sendJson(res, 200, { name: '张三' });
    });
    const result = await signIn(plugin, paste(server.url));
    const card = await plugin.auth.usage(async () => ({ type: 'api', key: result.key, metadata: result.metadata }));
    assert.equal(card.user, '张三');
    assert.equal(card.signIn, 'kept');
    assert.deepEqual(card.windows, []);

    const missing = await plugin.auth.usage(async () => ({ type: 'api', key: 'd'.repeat(32) }));
    assert.equal(missing.signIn, 'expired');
  });

  it('treats two sign-ins of the same campus identity as one account', async () => {
    const { plugin } = await makePlugin();
    const a = { type: 'api', key: 'a'.repeat(32), metadata: { email: 'student-1' } };
    const b = { type: 'api', key: 'b'.repeat(32), metadata: { email: 'student-1' } };
    const c = { type: 'api', key: 'c'.repeat(32), metadata: { email: 'student-2' } };
    assert.equal(plugin.auth.same(a, b), true);
    assert.equal(plugin.auth.same(a, c), false);
    assert.equal(plugin.auth.same(a, {}), false);
  });

  it('keeps a second account untouched when another one signs in again', async () => {
    const { plugin, server, directory } = await makePlugin((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const first = await signIn(plugin, paste(server.url));
    const second = await signIn(plugin, paste(server.url, makeCookie({ token: makeToken('student-2') })));
    assert.notEqual(first.key, second.key);
    const stored = listSessions(path.join(directory, 'ujn-web'));
    assert.equal(stored.length, 2);
    assert.deepEqual(stored.map((session) => session.identity).sort(), ['student-1', 'student-2']);
  });
});
