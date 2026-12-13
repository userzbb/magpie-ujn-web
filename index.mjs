import { PROVIDER_ID, PROVIDER_NAME, pluginIcon, resolveDataDir, settings } from './lib/settings.mjs';
import { labelFields, setHostLocale, t } from './lib/i18n.mjs';
import {
  REQUIRED_COOKIE,
  TOKEN_COOKIE,
  buildSession,
  identityFromToken,
  parsePaste,
  readSession,
  touchSession,
  writeSession,
} from './lib/session.mjs';
import { forward, verifySession } from './lib/upstream.mjs';
import { listModels } from './lib/models.mjs';
import { usageFor } from './lib/usage.mjs';
import { cleanupSessions, pluginInstalled } from './lib/cleanup.mjs';
import { CATEGORY, expiredError } from './lib/errors.mjs';

const NPM = '@ai-sdk/openai-compatible';
const MAX_CONCURRENCY = 2;

function instructions(entryURL) {
  const lines = [
    t(
      `1. Sign in on the WebVPN page that just opened, the way you normally do (captcha and second factor included): ${entryURL} — then open the ChatUJN app from the portal and stay on its chat page.`,
      `1. 在刚打开的 WebVPN 页面照常完成登录（含验证码 / 二次验证）：${entryURL}；登录后从门户里打开 ChatUJN（校园对话应用），停在它的聊天页面。`,
    ),
    t(
      '2. Press F12 (⌥⌘I on macOS) to open developer tools, switch to the Network panel, filter Fetch/XHR and reload the page. If no /api/ request shows up, send a message on the page first.',
      '2. 按 F12（macOS 按 ⌥⌘I）打开开发者工具，切到 Network（网络）面板，筛选 Fetch/XHR，然后刷新页面；列表里没有 /api/ 请求时，先在页面里发一条消息。',
    ),
    t(
      '3. Click any request whose URL starts with https://webvpn.ujn.edu.cn/https/…/api/ (for example …/api/models or …/api/chat/completions) → Headers → Request Headers.',
      '3. 点任意一条 URL 以 https://webvpn.ujn.edu.cn/https/…/api/ 开头的请求（例如 …/api/models 或 …/api/chat/completions）→ Headers（标头）→ Request Headers（请求标头）。',
    ),
    t(
      `4. Under Request Headers find the Cookie: line and copy everything after the colon — the whole value, not one cookie of it and not the Set-Cookie response header — then paste it below. It is one long line of name=value; name=value; … and must contain both ${REQUIRED_COOKIE}= and ${TOKEN_COOKIE}= (a long token starting with eyJ). If one is missing, the plugin says which.`,
      `4. 在 Request Headers（请求标头）里找到 Cookie: 这一行，复制冒号后面的整段值（不是其中某一个 Cookie，也不是响应头里的 Set-Cookie），粘贴到下面。这是一整行 name=value; name=value; …，必须同时包含 ${REQUIRED_COOKIE}= 和 ${TOKEN_COOKIE}=（一串以 eyJ 开头的长令牌）；缺哪个，插件会告诉你。`,
    ),
    t(
      `5. If that Cookie line has no ${TOKEN_COOKIE}=, paste {"cookie":"<the Cookie value>","token":"<the token>"} instead.`,
      `5. 如果 Cookie 这一行里没有 ${TOKEN_COOKIE}=，改粘 {"cookie":"<Cookie 的值>","token":"<token 的值>"}。`,
    ),
    t(
      'Copy it from a request of the campus page only, not from another site, and do not sign out on the campus page afterwards: signing out invalidates this sign-in. It stays on this computer and is used only against the campus endpoint. You have 10 minutes.',
      '只复制校园页面的请求，不要复制其他网站的 Cookie；复制后不要在校园页面退出登录，退出会让这份登录失效。登录状态只保存在本机，只用于访问校园接口。整次登录限时 10 分钟。',
    ),
  ];
  return lines.join('\n');
}

function pasteError(parsed) {
  if (parsed.failure === 'incomplete') {
    const missing = parsed.detail?.missing ?? [];
    const parts = [];
    if (missing.includes('webvpn_session')) {
      parts.push(
        t(
          'the campus access session (wengine_vpn_ticket…) is missing — copy the Cookie header from a request of the campus page while signed in',
          '缺少校园接入会话（wengine_vpn_ticket…）——请在已登录的校园页面里，从一条请求复制 Cookie 请求头',
        ),
      );
    }
    if (missing.includes('app_token')) {
      parts.push(
        t(
          'the app sign-in token (token) is missing — finish signing in first, or paste {"cookie":"…","token":"…"}',
          '缺少应用登录令牌（token）——请先完成页面登录，或改用 {"cookie":"…","token":"…"} 形式粘贴',
        ),
      );
    }
    return t(`This sign-in data is incomplete: ${parts.join('; ')}.`, `这份登录数据不完整：${parts.join('；')}。`);
  }
  return t(
    'This paste was not recognised. Copy the whole value of the Cookie request header (name=value; name=value).',
    '无法识别粘贴的内容。请复制 Cookie 请求头的整段值（形如 name=value; name=value）。',
  );
}

function verifyError(result) {
  if (result.category === CATEGORY.EXPIRED) {
    return t(
      'This sign-in data is no longer valid. Sign in again in your browser and copy a fresh Cookie header.',
      '这份登录数据已失效。请在浏览器中重新登录后，重新复制 Cookie 请求头。',
    );
  }
  if (result.category === CATEGORY.UNREACHABLE) {
    return t(
      'Could not reach the campus service to check this sign-in. Check the campus network and proxy, then try again.',
      '无法连接校园服务来验证登录。请检查校园网络与代理后重试。',
    );
  }
  return t(
    `The campus service refused this sign-in data (HTTP ${result.status}). Sign in again and copy a fresh Cookie header.`,
    `校园服务拒绝了这份登录数据（HTTP ${result.status}）。请重新登录后复制新的 Cookie 请求头。`,
  );
}

const missingSessionMessage = () =>
  t(
    'The campus sign-in for this account is not on this computer. Sign in again.',
    '本机上没有该账号的校园登录状态，请重新登录。',
  );

const expiredMessage = () =>
  t(
    'The campus sign-in is no longer valid. Sign in again in your browser and paste a fresh Cookie header.',
    '校园登录状态已失效。请在浏览器中重新登录后，粘贴新的 Cookie 请求头。',
  );

export default async function UjnWebPlugin(input = {}, options = {}) {
  const opts = settings(options);
  const directory = input.directory || process.cwd();
  const dataDir = resolveDataDir(directory);
  setHostLocale(directory);

  const allowTools = () => {
    const value = input?.magpie?.option?.(PROVIDER_ID, 'allowTools');
    return value === undefined ? true : value === true;
  };

  try {
    cleanupSessions(dataDir, { installed: pluginInstalled(directory) });
  } catch {
    /* a cleanup problem must never stop the plugin from loading */
  }

  const sessionFor = (auth) => {
    if (!auth || auth.type !== 'api' || typeof auth.key !== 'string' || auth.key === '') return null;
    return readSession(dataDir, auth.key);
  };

  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= { name: PROVIDER_NAME, npm: NPM, api: opts.apiBase, models: {} };
    },

    auth: {
      provider: PROVIDER_ID,
      icon: pluginIcon(),
      maxConcurrency: MAX_CONCURRENCY,
      options: [
        {
          key: 'allowTools',
          ...labelFields('Allow tool calling', '允许工具调用'),
          description: t(
            'Send the client tools to the campus model. Turn off to reject tool requests with an error.',
            '把客户端的工具发给校园模型。关闭后，带工具的请求会返回错误。',
          ),
          descriptions: {
            zh: '把客户端的工具发给校园模型。关闭后，带工具的请求会返回错误。',
          },
          default: true,
        },
      ],
      methods: [
        {
          type: 'oauth',
          ...labelFields('Sign in with your campus account in Chrome', '用 Chrome 登录校园账号'),
          async authorize() {
            return {
              url: opts.openBrowser ? opts.entryURL : '',
              instructions: instructions(opts.entryURL),
              method: 'code',
              opened: false,
              async callback(code, { signal } = {}) {
                const parsed = parsePaste(code);
                if (!parsed.ok) return { type: 'failed', error: pasteError(parsed) };
                if (signal?.aborted) return { type: 'failed', error: t('Sign-in cancelled.', '登录已取消。') };

                const { cookie, token } = parsed;
                const session = buildSession({
                  cookie,
                  token,
                  identity: identityFromToken(token),
                  baseURL: opts.apiBase,
                  hostQuery: opts.hostQuery,
                });

                let verified;
                try {
                  verified = await verifySession(session, { signal });
                } catch {
                  return { type: 'failed', error: t('Sign-in cancelled.', '登录已取消。') };
                }
                if (!verified.ok) return { type: 'failed', error: verifyError(verified) };
                if (signal?.aborted) return { type: 'failed', error: t('Sign-in cancelled.', '登录已取消。') };

                try {
                  writeSession(dataDir, session);
                } catch {
                  return {
                    type: 'failed',
                    error: t('Could not store the sign-in on this computer.', '无法在本机保存登录状态。'),
                  };
                }
                return {
                  type: 'success',
                  key: session.id,
                  metadata: { baseURL: session.baseURL, email: session.identity, hostQuery: session.hostQuery },
                };
              },
            };
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth();
        const session = sessionFor(auth);
        if (!session) {
          if (!auth || auth.type !== 'api') return {};
          throw expiredError(missingSessionMessage());
        }
        return {
          apiKey: auth.key,
          baseURL: session.baseURL,
          async fetch(request, init) {
            const response = await forward(request, init, session, {
              requestTimeoutMs: opts.requestTimeoutMs,
              allowTools: allowTools(),
            });
            if (response.ok) touchSession(dataDir, session.id);
            return response;
          },
        };
      },

      async usage(getAuth) {
        const auth = await getAuth();
        const session = sessionFor(auth);
        if (!session) return { signIn: 'expired', error: missingSessionMessage(), windows: [] };
        return usageFor(session);
      },

      same(a, b) {
        const left = a?.metadata?.email;
        return typeof left === 'string' && left !== '' && left === b?.metadata?.email;
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth, signal, refresh } = {}) {
        const session = sessionFor(auth);
        if (!session) return provider?.models;
        const listed = await listModels(session, {
          contextLimit: opts.contextLimit,
          outputLimit: opts.outputLimit,
          ttlMs: opts.modelCacheMs,
          refresh,
          signal,
        });
        if (listed.ok) return listed.entries;
        if (listed.category === CATEGORY.EXPIRED) throw expiredError(expiredMessage());
        return provider?.models;
      },
    },
  };
}
