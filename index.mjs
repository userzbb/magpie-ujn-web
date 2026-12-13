import { PROVIDER_ID, PROVIDER_NAME, pluginIcon, resolveDataDir, settings } from './lib/settings.mjs';
import { labelFields, messageFields, setHostLocale, t } from './lib/i18n.mjs';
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

function instructions(entryURL, origin) {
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
      `3. Click a request whose URL starts with ${origin}/https/…/api/ (for example …/api/models or …/api/chat/completions), then open Headers → Request Headers.`,
      `3. 点一条 URL 以 ${origin}/https/…/api/ 开头的请求（例如 …/api/models 或 …/api/chat/completions），再打开 Headers（标头）→ Request Headers（请求标头）。`,
    ),
    t(
      `4. From that one request copy these into the box below, on one line, a single space between them: its URL (Request URL at the top of Headers, or right-click the request → Copy → Copy URL); everything after "Cookie: " in Request Headers — the whole value, not one cookie of it and not the Set-Cookie response header; and the Authorization: Bearer … line when the request has one.`,
      `4. 从这一条请求里复制下面几样，写进输入框，合成一行，中间各敲一个空格：它的 URL（Headers 最上方的 Request URL，或右键该请求 → Copy → Copy URL）；Request Headers 里 Cookie: 这一行冒号后面的整段值（不是其中某一个 Cookie，也不是响应头里的 Set-Cookie）；以及这条请求有 Authorization: Bearer … 那一行时，把那一行也粘上。`,
    ),
    t(
      `5. The Cookie value must contain ${REQUIRED_COOKIE}= (the campus session). The sign-in token is a long string starting with eyJ, sent either as ${TOKEN_COOKIE}= in the Cookie or as the request header Authorization: Bearer …; one of the two is enough, and the plugin says when neither is there. When it is not in the Cookie, paste that Authorization line too, or just the string after Bearer, or {"url":"<the URL>","cookie":"<the Cookie value>","token":"<the token>"}.`,
      `5. Cookie 的值必须包含 ${REQUIRED_COOKIE}=（校园接入会话）。登录令牌是一串以 eyJ 开头的长串，要么是 Cookie 里的 ${TOKEN_COOKIE}=，要么是请求头 Authorization: Bearer …，两处有一处即可；两处都没有时插件会告诉你。令牌不在 Cookie 里时，把那一行 Authorization 也粘上，或只粘 Bearer 后面那串，或改粘 {"url":"<URL>","cookie":"<Cookie 的值>","token":"<令牌>"}。`,
    ),
    t(
      'Copy it from a request of the campus page only, not from another site, and do not sign out on the campus page afterwards: signing out invalidates this sign-in. It stays on this computer and is used only against the campus endpoint. You have 10 minutes.',
      '只复制校园页面的请求，不要复制其他网站的 Cookie；复制后不要在校园页面退出登录，退出会让这份登录失效。登录状态只保存在本机，只用于访问校园接口。整次登录限时 10 分钟。',
    ),
  ];
  return lines.join('\n');
}

/** The three fields of the step-by-step sign-in: one per thing the user copies. */
function signInPrompts(opts) {
  return [
    {
      type: 'text',
      key: 'requestUrl',
      ...messageFields(
        `1. In your own Chrome open ${opts.entryURL}, sign in, open the ChatUJN app, press F12 (⌥⌘I on macOS) → Network → Fetch/XHR → reload, click a request whose URL contains /api/ (…/api/models or …/api/chat/completions) and paste its Request URL here.`,
        `1. 在自己的 Chrome 打开 ${opts.entryURL} 登录并进入 ChatUJN 应用，按 F12（macOS 按 ⌥⌘I）→ Network → Fetch/XHR → 刷新，点一条 URL 含 /api/ 的请求（…/api/models 或 …/api/chat/completions），把它的 Request URL 粘到这里。`,
      ),
      placeholder: `${opts.webvpnOrigin}/https/…/api/models?vpn-…`,
      validate: (value) => {
        const text = String(value ?? '').trim();
        if (!text) return t('Paste the Request URL of that request.', '请粘贴那条请求的 Request URL。');
        const parsed = parsePaste(text, { origin: opts.webvpnOrigin });
        return parsed.failure === 'url' ? pasteError(parsed) : undefined;
      },
    },
    {
      type: 'password',
      key: 'cookie',
      ...messageFields(
        '2. From that same request: Headers → Request Headers → everything after "Cookie: " — the whole value, not one cookie of it and not the Set-Cookie response header.',
        '2. 同一条请求：Headers → Request Headers → Cookie: 冒号后面的整段值——不是其中某一个 Cookie，也不是响应头里的 Set-Cookie。',
      ),
      validate: (value) =>
        String(value ?? '').trim() === '' ? t('Paste the Cookie value.', '请粘贴 Cookie 的值。') : undefined,
    },
    {
      type: 'password',
      key: 'token',
      optional: true,
      ...messageFields(
        '3. From that same request: the string after "Authorization: Bearer" (a long value starting with eyJ). Leave blank when the Cookie already has token=.',
        '3. 同一条请求：Authorization: Bearer 后面的那串（以 eyJ 开头的长串）。Cookie 里已有 token= 时留空。',
      ),
    },
  ];
}

function pasteError(parsed) {
  if (parsed.failure === 'url') {
    const reason = parsed.detail?.reason;
    if (reason === 'missing') {
      return t(
        'The request URL is missing. Paste the URL of the request you copied the Cookie from, then a space, then the Cookie value.',
        '缺少请求的 URL。请先粘复制 Cookie 的那条请求的 URL，敲一个空格，再粘 Cookie 的值。',
      );
    }
    if (reason === 'glued') {
      return t(
        'The URL and the Cookie ran together with nothing between them. Type a space after the URL, then paste the Cookie (or paste {"url":"…","cookie":"…"}).',
        'URL 和 Cookie 粘在一起了，中间没有空格。请在 URL 后面敲一个空格再粘 Cookie（或改粘 {"url":"…","cookie":"…"}）。',
      );
    }
    if (reason === 'origin') {
      return t(
        'That URL is not on the campus WebVPN. Copy the URL of a request of the campus page, the one that starts with the WebVPN address.',
        '这个 URL 不是校园 WebVPN 的地址。请复制校园页面里一条请求的 URL（以 WebVPN 地址开头的那条）。',
      );
    }
    if (reason === 'path') {
      return t(
        'That URL is not an API request of the app. Pick a request whose URL contains /api/ (for example …/api/models).',
        '这个 URL 不是应用的接口请求。请点一条 URL 含 /api/ 的请求（例如 …/api/models）。',
      );
    }
    if (reason === 'query') {
      return t(
        'That URL has no gateway marker the plugin can reuse. Pick a request to …/api/models or …/api/chat/completions.',
        '这个 URL 没有插件能复用的网关标记。请换一条 …/api/models 或 …/api/chat/completions 的请求。',
      );
    }
    return t(
      'That request URL could not be read. Copy it again from the Network panel.',
      '无法读取这个请求 URL。请从 Network 面板重新复制。',
    );
  }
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
          'the app sign-in token (token) is missing — copy a request to …/api/models or …/api/chat/completions, or copy the token from DevTools › Application › Cookies and paste {"url":"…","cookie":"…","token":"…"}',
          '缺少应用登录令牌（token）——请换一条 …/api/models 或 …/api/chat/completions 的请求，或在 DevTools › Application › Cookies 里复制 token 的值，改粘 {"url":"…","cookie":"…","token":"…"}',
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

  /** One sign-in from what the user gave: parse, check against the campus, store. */
  const signIn = async (text, signal) => {
    const parsed = parsePaste(text, { origin: opts.webvpnOrigin });
    if (!parsed.ok) return { type: 'failed', error: pasteError(parsed) };
    if (signal?.aborted) return { type: 'failed', error: t('Sign-in cancelled.', '登录已取消。') };

    const { cookie, token, baseURL, hostQuery } = parsed;
    const session = buildSession({ cookie, token, identity: identityFromToken(token), baseURL, hostQuery });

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
  };

  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= { name: PROVIDER_NAME, npm: NPM, api: opts.webvpnOrigin, models: {} };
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
          ...labelFields('Sign in step by step: URL, Cookie, token', '分步填写：URL、Cookie、令牌'),
          prompts: signInPrompts(opts),
          async authorize(inputs = {}) {
            return {
              url: '',
              instructions: '',
              method: 'auto',
              opened: false,
              async callback(_code, { signal } = {}) {
                const given = [inputs.requestUrl, inputs.cookie, inputs.token].filter(Boolean).join(' ');
                return signIn(given, signal);
              },
            };
          },
        },
        {
          type: 'oauth',
          ...labelFields('Sign in with one pasted line (opens the campus page)', '粘贴一行登录（自动打开校园页面）'),
          async authorize() {
            return {
              url: opts.openBrowser ? opts.entryURL : '',
              instructions: instructions(opts.entryURL, opts.webvpnOrigin),
              method: 'code',
              opened: false,
              async callback(code, { signal } = {}) {
                return signIn(code, signal);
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
