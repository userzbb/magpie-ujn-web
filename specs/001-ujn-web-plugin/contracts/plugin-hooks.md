# Contract: 插件对 Magpie 暴露的 hook

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

入口：`index.mjs` 的 `export default async function UjnWebPlugin(input, options = {})`（OpenCode v1 形状；`input` = 宿主上下文，`options` = `plugins.json` 里该插件的 `options`）。入口不得导出其他函数（宿主会把每个导出函数都当插件调用）。

宿主事实来源：`internal/plugin/host.js`、`internal/provider/pluginsignin.go`、`site/public/docs/plugins.html`。

---

## 1. `config(cfg)`

```js
cfg.provider ??= {};
cfg.provider['ujn-web'] ??= {
  name: 'UJN Web',
  npm: '@ai-sdk/openai-compatible',   // → /chat/completions 方言；绝不能用 @ai-sdk/openai（会走 /responses，上游没有该路由）
  api: <上游 api base>,               // https://webvpn.ujn.edu.cn/https/<seg>/api
  models: {}
};
```

只做 `??=`，不覆盖用户已有配置。`config` 抛错只会被记录日志，不影响其他插件。

## 2. `auth`

```js
auth: {
  provider: 'ujn-web',
  icon: PLUGIN_ICON,              // 与 package.json magpie.icon 相同的 data:image/svg+xml;base64 URI（≤1 MB）
  maxConcurrency: 2,
  options: [ { key: 'allow-tools', label, description, default: true, labels, descriptions } ],   // key 必须是 [a-z0-9_-]{1,40}，否则宿主会丢弃这个开关
  methods: [ /* §2.1 */ ],
  async loader(getAuth, provider) { /* §2.2 */ },
  async usage(getAuth, provider, options) { /* §2.3 */ },
  same(a, b) { /* §2.4 */ }
}
```

### 2.1 登录方法（唯一）

```js
{
  type: 'oauth',
  label: 'Sign in with your campus account in Chrome',
  labels: { zh: '用 Chrome 登录校园账号' },
  prompts: [
    { type: 'text',     key: 'requestUrl', message, messages: { zh }, placeholder, validate },  // ① 请求 URL（重新登录可留空）
    { type: 'password', key: 'cookie',     message, messages: { zh }, validate },               // ② Cookie 整段值
    { type: 'password', key: 'token',      optional: true, message, messages: { zh } },         // ③ 令牌，可留空
  ],
  ask(inputs) {
    // 宿主先逐个问 prompts、最后才调 authorize 并打开其 url；所以在点击登录、
    // 问第一个字段时就调用系统默认浏览器打开 entryURL（每次登录只开一次）
    if (Object.keys(inputs).length === 0) openEntryPage(ENTRY_URL);
    return prompts.find((p) => !(p.key in inputs)) ?? null;
  },
  async authorize(inputs = {}, { signal }) {
    return {
      url: ENTRY_URL,             // 校园门户应用列表（固定地址）
      instructions: '',
      method: 'auto',             // 没有粘贴框；宿主直接调用 callback
      opened: true,               // ask() 已用系统默认浏览器打开过，宿主不再重复打开
      async callback(_code, { signal }) {
        // {requestUrl, cookie, token} → 校验 → 真实请求验证 → 写会话文件；同一身份复用原会话 id
        return { type: 'success', key: sessionId, metadata: { baseURL, email: identity, hostQuery } };
        // 或 { type: 'failed', error: '≤500 字符的中/英文原因' }
      }
    };
  }
}
```

约束：
- `authorize` ≤ 60 s；`callback` ≤ 120 s；整次登录 ≤ 10 min（超时后宿主放弃，`signal` abort，插件不得留下半成品）。
- `callback` 返回值必须含 `key`（保存为 `type:'api'`）或 `refresh`（保存为 `type:'oauth'`）；两者皆无 → 宿主报 "gave nothing to keep"。
- 三个 `prompts` 各带中英 `message`/`messages`；`requestUrl` 留空也通过（重新登录沿用已保存地址），非空时当场校验（校园 WebVPN 源、路径含 `/api/`、唯一 query 标记）；`cookie` 必须非空。Cookie 与令牌是 `password` 字段，宿主不把它们写进 metadata。
- 重新登录（FR-020）：令牌栏留空时按最近使用顺序尝试本机已保存会话的令牌；URL 栏留空时用该会话已保存的 `baseURL`/`hostQuery`；identity 命中已保存会话则复用其 `id`（覆盖同一会话文件）。
- 打开入口页：`ask()` 首次被调用（用户点登录）时经 `lib/open-browser.mjs` 用系统默认浏览器打开 `entryURL`（Windows `cmd /c start ""`、macOS `open`、Linux `xdg-open`；只接受纯 http(s) URL），每次登录只开一次；成功打开时 `authorize` 返回 `opened: true`，宿主不再重复打开。
- 字段内容格式见 [session-store.md](./session-store.md)。

### 2.2 `loader(getAuth, provider)`

```js
const auth = await getAuth();            // { type:'api', key, metadata } | null
if (!auth || auth.type !== 'api') return {};           // 已登出
const session = await readSession(auth.key);            // 文件缺失 → throw Object.assign(new Error(msg), { signIn: 'expired' })
return {
  apiKey: auth.key,
  baseURL: session.baseURL,
  fetch: (input, init) => forward(input, init, session) // 见 upstream.md
};
```

约束：宿主每个账号每次登录变更调用一次并缓存；`fetch` 抛出的错误若带 `signIn: 'expired'` 会触发账号失效事件。

### 2.3 `usage(getAuth, provider, options)`

```js
return {
  user: identity,          // 身份标识
  signIn: 'kept' | 'expired',
  error: '' | '<原因>',
  windows: []              // 永远为空：校园侧无配额数据（FR-016）
};
```

约束：不得返回任何 `windows`/`balance`/`credits` 数值；宿主把缺省的 `used` 当 `null`（不显示），空数组即"无额度信息"。探测失败不抛错（卡片显示 `error`），会话失效时返回 `signIn: 'expired'`。

### 2.4 `same(a, b)`

两个认证条目身份标识相同 → `true`（宿主据此合并重复账号）。实现：比较 `metadata.email`。

## 3. `provider`

```js
provider: {
  id: 'ujn-web',
  async models(provider, { auth, signal, refresh } = {}) {
    // 未登录 → return provider.models
    // GET <base>/models?<hostQuery>（头见 upstream.md），10 分钟缓存，refresh 时强制刷新
    // 成功 → { [id]: modelEntry }（字段见 data-model.md §3）
    // 会话失效 → throw Object.assign(new Error(msg), { signIn: 'expired' })
    // 其他失败 → return provider.models（宿主保留旧列表）
  }
}
```

约束：hook ≤ 20 s（自带 `signal`）；返回值键即模型 id；抛错时宿主记录 `listError` 并回退旧列表。

## 4. 插件选项（`plugins.json` → 插件函数第二参）

| 键 | 类型 | 默认 | 说明 |
|----|------|--------|------|
| `webvpnOrigin` | string | `https://webvpn.ujn.edu.cn` | 允许粘贴的请求 URL 所属的 WebVPN 源 |
| `entryURL` | string | `https://webvpn.ujn.edu.cn/` | 登录指引打开的页面 |
| `requestTimeoutMs` | number | `570000` | 单次上游请求超时 |
| `contextLimit` | number | `262144` | 上游未给 `max_model_len` 时的上下文长度 |
| `outputLimit` | number | `8192` | 输出上限 |
| `modelCacheMs` | number | `600000` | 模型列表缓存时长 |

未知键 → 启动即抛错（与 magpie-gemini-web 的 `settings()` 一致）。

## 5. `package.json` → `magpie` 块

```json
{ "magpie": { "icon": "data:image/svg+xml;base64,…", "maxConcurrency": 2 } }
```

宿主校验：`icon` 必须以 `https://` 或 `data:image/` 开头且 ≤ 1 MB；`maxConcurrency` 必须是正整数（上限 1000）。

## 6. 生命周期与副作用

- 加载时：读取 `plugins.json` 判断本插件是否仍被安装 → 未安装则删除全部会话文件（FR-015）；修剪 30 天未使用的会话文件。
- 不监听端口、不派生进程、不写 Magpie 配置目录以外的文件（会话目录 `<input.directory>/ujn-web/`）。
- 所有 `console.*` 输出会进 Magpie 日志；不得打印 Cookie/令牌。
