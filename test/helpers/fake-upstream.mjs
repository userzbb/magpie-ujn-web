import http from 'node:http';

/**
 * A stand-in for the campus endpoint: a real HTTP server on 127.0.0.1 whose
 * answers each test scripts, so no test needs the campus network.
 */
export async function startFakeUpstream(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const record = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(record);
      handler(record, res, requests);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(body);
}

export function sendText(res, status, text, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(text);
}

export function sendRedirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}

export function sendSse(res, frames) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

export const MODELS_PAYLOAD = {
  data: [
    { id: 'deepseek-v41-flash', max_model_len: 1048576 },
    { id: '/models/Qwen3.8-Flash-Next', max_model_len: 262144 },
    { id: '1.Qwen3.5-27B' },
  ],
};

const b64 = (value) => Buffer.from(value, 'utf8').toString('base64url');

/** A token shaped like the campus one, built in code so no fixture looks like a real secret. */
export function makeToken(id = '123456789') {
  return `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ id }))}.testsig`;
}

export const TEST_TOKEN = makeToken();

export function makeCookie({ token = TEST_TOKEN, ticket = 'ticket-value' } = {}) {
  const parts = [`wengine_vpn_ticketwebvpn_ujn_edu_cn=${ticket}`];
  if (token) parts.push(`token=${token}`);
  return parts.join('; ');
}

export const TEST_COOKIE = makeCookie();

/** Fields every stored session needs, so tests never spell a session out by hand. */
export function sessionInput(overrides = {}) {
  return {
    cookie: TEST_COOKIE,
    token: TEST_TOKEN,
    identity: '123456789',
    baseURL: 'https://webvpn.ujn.edu.cn/https/seg/api',
    hostQuery: 'vpn-12-o2-chat.ujn.edu.cn',
    ...overrides,
  };
}

/** A session good enough for the upstream helpers, pointed at the fake server. */
export function fakeSession(baseURL, overrides = {}) {
  return {
    id: 'a'.repeat(32),
    cookie: TEST_COOKIE,
    token: TEST_TOKEN,
    identity: '123456789',
    createdAt: 1,
    lastUsedAt: 1,
    lastVerifiedAt: 1,
    baseURL,
    hostQuery: 'vpn-12-o2-chat.ujn.edu.cn',
    ...overrides,
  };
}
