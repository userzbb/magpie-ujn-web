import assert from 'node:assert/strict';
import http from 'node:http';
import { after, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { CATEGORY, SIGN_IN_HEADER, UNREACHABLE_HEADER } from '../lib/errors.mjs';
import { fetchModels, forward, sanitizeBody, upstreamHeaders, verifySession } from '../lib/upstream.mjs';
import {
  fakeSession,
  MODELS_PAYLOAD,
  sendJson,
  sendRedirect,
  sendText,
  startFakeUpstream,
  TEST_TOKEN,
} from './helpers/fake-upstream.mjs';

const upstreams = [];
async function upstream(handler) {
  const server = await startFakeUpstream(handler);
  upstreams.push(server);
  return server;
}
after(async () => {
  for (const server of upstreams) await server.close();
});

const CHAT_PATH = '/chat/completions';
const CHAT_URL = `/api${CHAT_PATH}`;

function chatRequest(baseURL, body, init = {}) {
  return [`${baseURL}${CHAT_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...init }];
}

const minimalBody = (extra = {}) => ({ model: 'deepseek-v41-flash', messages: [{ role: 'user', content: 'hi' }], ...extra });

async function closedPort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe('1. request headers', () => {
  it('rebuilds the campus headers and drops everything Magpie added', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    const [url, init] = chatRequest(session.baseURL, minimalBody(), {
      headers: { 'content-type': 'application/json', 'x-api-key': 'must-not-leak', 'x-goog-api-key': 'must-not-leak' },
    });
    await forward(url, init, session);

    const sent = server.requests[0];
    assert.equal(sent.headers.cookie, session.cookie);
    assert.equal(sent.headers.authorization, `Bearer ${TEST_TOKEN}`);
    assert.equal(sent.headers.origin, 'https://webvpn.ujn.edu.cn');
    assert.equal(sent.headers.referer, 'https://webvpn.ujn.edu.cn/');
    assert.match(sent.headers['user-agent'], /Chrome\//);
    assert.equal(sent.headers['x-api-key'], undefined);
    assert.equal(sent.headers['x-goog-api-key'], undefined);
  });

  it('adds the content type only for a chat request', () => {
    const session = fakeSession('https://webvpn.ujn.edu.cn/https/seg/api');
    assert.equal(upstreamHeaders(session)['content-type'], undefined);
    assert.equal(upstreamHeaders(session, { json: true })['content-type'], 'application/json');
  });
});

describe('2. URL and body rewriting', () => {
  it('keeps the path before the query and sends the host marker', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    await forward(...chatRequest(session.baseURL, minimalBody()), session);
    assert.equal(server.requests[0].url, `${CHAT_URL}?vpn-12-o2-chat.ujn.edu.cn`);
  });

  it('drops reasoning_effort and any unknown field, keeps the supported ones', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    await forward(
      ...chatRequest(
        session.baseURL,
        minimalBody({
          stream: true,
          max_tokens: 64,
          temperature: 0.2,
          tools: [{ type: 'function', function: { name: 'lookup' } }],
          tool_choice: 'auto',
          reasoning_effort: 'medium',
          unknown_field: 'dropped',
        }),
      ),
      session,
    );
    const sent = JSON.parse(server.requests[0].body);
    assert.equal(sent.reasoning_effort, undefined);
    assert.equal(sent.unknown_field, undefined);
    assert.deepEqual(Object.keys(sent).sort(), ['max_tokens', 'messages', 'model', 'stream', 'temperature', 'tool_choice', 'tools']);
  });

  it('keeps a model id that contains a slash, untouched', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    await forward(...chatRequest(session.baseURL, minimalBody({ model: '/models/Qwen3.8-Flash-Next' })), session);
    assert.equal(JSON.parse(server.requests[0].body).model, '/models/Qwen3.8-Flash-Next');
  });

  it('rejects a body without a model or messages', () => {
    assert.equal(sanitizeBody({ messages: [] }).ok, false);
    assert.equal(sanitizeBody({ model: 'x' }).ok, false);
    assert.equal(sanitizeBody('nope').ok, false);
    assert.equal(sanitizeBody(minimalBody()).ok, true);
  });

  it('refuses images and other attachments without touching the campus service', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(
      ...chatRequest(session.baseURL, {
        model: 'deepseek-v41-flash',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: 'https://x/y.png' } }] }],
      }),
      session,
    );
    assert.equal(response.status, 400);
    assert.equal(server.requests.length, 0);
    const body = await response.json();
    assert.match(body.error.message, /text only|仅支持文本/);
  });

  it('refuses tools when allowTools is off', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(
      ...chatRequest(session.baseURL, minimalBody({ tools: [{ type: 'function' }] })),
      session,
      { allowTools: false },
    );
    assert.equal(response.status, 400);
    assert.equal(server.requests.length, 0);
  });

  it('answers 405 and 404 for the wrong method or path', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, { ok: true }));
    const session = fakeSession(`${server.url}/api`);
    const wrongMethod = await forward(`${session.baseURL}${CHAT_PATH}`, { method: 'GET' }, session);
    assert.equal(wrongMethod.status, 405);
    const wrongPath = await forward(`${session.baseURL}/v1/messages`, { method: 'POST', body: '{}' }, session);
    assert.equal(wrongPath.status, 404);
    assert.equal(server.requests.length, 0);
  });
});

describe('3. streaming', () => {
  it('passes the SSE stream through and strips the encoding headers', async () => {
    const server = await upstream((record, res) => {
      const payload = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'he' } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'thinking' } }] })}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      const gzipped = gzipSync(Buffer.from(payload, 'utf8'));
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'content-encoding': 'gzip',
        'content-length': String(gzipped.length),
      });
      res.end(gzipped);
    });
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody({ stream: true })), session);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(response.headers.get('content-length'), null);
    const text = await response.text();
    assert.match(text, /"content":"he"/);
    assert.match(text, /"reasoning":"thinking"/);
    assert.match(text, /\[DONE\]/);
  });
});

describe('4. failure classification', () => {
  const cases = [
    ['a redirect to the login page', (res) => sendRedirect(res, '/login'), 401],
    ['401', (res) => sendJson(res, 401, { detail: 'Unauthorized' }), 401],
    ['403 Not authenticated', (res) => sendText(res, 403, 'Not authenticated'), 401],
    ['a 500 that is really the login page', (res) => sendText(res, 500, '<!DOCTYPE html><html>login</html>'), 401],
  ];
  for (const [name, handler, expected] of cases) {
    it(`maps ${name} to a sign-in that must be redone`, async () => {
      const server = await upstream((record, res) => handler(res));
      const session = fakeSession(`${server.url}/api`);
      const response = await forward(...chatRequest(session.baseURL, minimalBody()), session);
      assert.equal(response.status, expected);
      assert.equal(response.headers.get(SIGN_IN_HEADER), 'expired');
      assert.equal(server.requests.length, 1, 'the redirect must not be followed');
    });
  }

  it('keeps a model error as a model error', async () => {
    const server = await upstream((record, res) => sendJson(res, 400, { detail: 'Model not found' }));
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody()), session);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get(SIGN_IN_HEADER), null);
    assert.match(await response.text(), /Model not found/);
  });

  it('keeps a rate limit as a rate limit', async () => {
    const server = await upstream((record, res) => sendJson(res, 429, { detail: 'slow down' }));
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody()), session);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get(SIGN_IN_HEADER), null);
  });

  it('keeps a genuine 500 as an upstream error', async () => {
    const server = await upstream((record, res) => sendJson(res, 500, { detail: 'boom' }));
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody()), session);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get(SIGN_IN_HEADER), null);
    assert.match(await response.text(), /boom/);
  });

  it('reports an unreachable campus service without blaming the sign-in', async () => {
    const port = await closedPort();
    const session = fakeSession(`http://127.0.0.1:${port}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody()), session);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get(UNREACHABLE_HEADER), 'unreachable');
    assert.equal(response.headers.get(SIGN_IN_HEADER), null);
  });

  it('reports a timeout as a gateway timeout', async () => {
    const server = await upstream(() => {
      /* never answers */
    });
    const session = fakeSession(`${server.url}/api`);
    const response = await forward(...chatRequest(session.baseURL, minimalBody()), session, { requestTimeoutMs: 60 });
    assert.equal(response.status, 504);
    assert.equal(response.headers.get(UNREACHABLE_HEADER), 'unreachable');
    assert.equal(response.headers.get(SIGN_IN_HEADER), null);
  });
});

describe('5. model listing and sign-in check', () => {
  it('lists models with the campus headers', async () => {
    const server = await upstream((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    const session = fakeSession(`${server.url}/api`);
    const result = await fetchModels(session);
    assert.equal(result.ok, true);
    assert.equal(result.models.length, 3);
    assert.equal(server.requests[0].url, '/api/models?vpn-12-o2-chat.ujn.edu.cn');
    assert.equal(server.requests[0].headers.authorization, `Bearer ${TEST_TOKEN}`);
  });

  it('classifies a dead session', async () => {
    const server = await upstream((record, res) => sendRedirect(res, '/login'));
    const session = fakeSession(`${server.url}/api`);
    const result = await fetchModels(session);
    assert.equal(result.ok, false);
    assert.equal(result.category, CATEGORY.EXPIRED);
  });

  it('classifies an unreachable campus service', async () => {
    const port = await closedPort();
    const result = await fetchModels(fakeSession(`http://127.0.0.1:${port}/api`));
    assert.equal(result.ok, false);
    assert.equal(result.category, CATEGORY.UNREACHABLE);
  });

  it('accepts a sign-in only when a real listing comes back with models', async () => {
    const good = await upstream((record, res) => sendJson(res, 200, MODELS_PAYLOAD));
    assert.equal((await verifySession(fakeSession(`${good.url}/api`))).ok, true);

    const empty = await upstream((record, res) => sendJson(res, 200, { data: [] }));
    const emptyResult = await verifySession(fakeSession(`${empty.url}/api`));
    assert.equal(emptyResult.ok, false);
    assert.equal(emptyResult.category, CATEGORY.OTHER);

    const broken = await upstream((record, res) => sendText(res, 200, 'not json'));
    assert.equal((await verifySession(fakeSession(`${broken.url}/api`))).ok, false);
  });

  it('never follows a login redirect while checking', async () => {
    const server = await upstream((record, res) => sendRedirect(res, 'https://webvpn.ujn.edu.cn/login'));
    await verifySession(fakeSession(`${server.url}/api`));
    assert.equal(server.requests.length, 1);
  });
});

