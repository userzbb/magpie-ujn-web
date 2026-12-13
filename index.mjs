import { PROVIDER_ID, PROVIDER_NAME, pluginIcon, resolveDataDir, settings } from './lib/settings.mjs';
import { labelFields, t } from './lib/i18n.mjs';
import { buildSession, identityFromToken, parsePaste, readSession, touchSession, writeSession } from './lib/session.mjs';
import { forward, verifySession } from './lib/upstream.mjs';
import { listModels } from './lib/models.mjs';
import { usageFor } from './lib/usage.mjs';
import { cleanupSessions, pluginInstalled } from './lib/cleanup.mjs';
import { CATEGORY, expiredError } from './lib/errors.mjs';

const NPM = '@ai-sdk/openai-compatible';
const MAX_CONCURRENCY = 2;

function instructions(entryURL) {
  const steps = [
    t(`1. Sign in on the campus page that just opened: ${entryURL}`, `1. 在刚打开的校园页面完成登录：${entryURL}`),
    t(
      '2. Press F12 (⌥⌘I on macOS) to open developer tools, switch to the Network panel, filter Fetch/XHR and reload the page.',
      '2. 按 F12（macOS 为 ⌥⌘I）打开开发者工具，切到 Network 面板，筛选 Fetch/XHR，然后刷新页面。',
    ),
    t(
      '3. Click any request whose URL contains /api/ → Headers → Request Headers → copy the whole value of the Cookie line.',
      '3. 点任意一条 URL 含 /api/ 的请求 → Headers → Request Headers → 复制 Cookie 这一行的整段值。',
    ),
    t(
      '4. Paste it below. Copy it from a request of the campus page only, not from another site.',
      '4. 把它粘贴到下面的输入框。只复制校园页面的请求，不要复制其他站点的 Cookie。',
    ),
    t(
      'The sign-in stays on this computer and is used only against the campus endpoint. You have 10 minutes.',
      '登录状态只保存在本机，只用于访问校园接口。整次登录限时 10 分钟。',
    ),
  ];
  return steps.join('\n');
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
