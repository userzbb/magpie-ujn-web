# Phase 0 Research: UJN Web 插件

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

调研来源（本地只读副本）：`yetone/magpie`（Go 源码 + `site/public/docs/plugins.html` + `internal/plugin/host.js`）、`BUKOWSKIREAL/magpie-gemini-web`、`userzbb/UJN_LLM_WebUI_API`、`magpie-community/plugins`。所有 NEEDS CLARIFICATION 已在本文件解决，无遗留项。

---

## D1 · 运行形态：插件宿主直连校园上游，不起本地服务

**Decision**: `auth.loader` 返回 `{ baseURL, apiKey, fetch }`，由插件的 `fetch` 在宿主进程内把 Magpie 的 OpenAI Chat Completions 请求改写后直接发往 `https://webvpn.ujn.edu.cn/https/<seg>/api/...`。不下载二进制、不起本地服务、不监听端口。

**Rationale**:
- 宿主把 `loader.fetch(input, init)` 的返回值流式回传给网关（`host.js:4465-4575`），完全够用；magpie-gemini-web 已有先例：`lib/usage.mjs` 就是用粘贴的 Cookie 从插件宿主直连 `gemini.google.com`（`redirect:'manual'`，3xx/401/403 → "Cookie 已过期"）。
- 校园上游本身就是 OpenAI Chat Completions（Open WebUI v0.5.16 + vLLM），无需协议转换层；现有 UJN_LLM_WebUI_API 里的 LiteLLM "桥接开关"（`use_chat_completions_api`、`use_chat_completions_url_for_anthropic_messages`）都是 LiteLLM 侧问题，直连不涉及。
- 满足 FR-019（用户无需安装/启动额外服务）与"无端口、无孤儿进程"；也避免市场注册表的端口冲突检查（`scripts/registry.mjs` `portProblems`）。

**Alternatives considered**:
- 复用/托管 UJN_LLM_WebUI_API（127.0.0.1:4000）：需要 Python 3.12 + uv + Playwright Chromium，违背"零额外依赖"，且其登录是保存校园密码的自动登录（与规格 FR-003 冲突）。否。
- 插件自带本地代理进程（gemini-web 的 `gemini-web2api-go` 模式）：多进程、多端口、跨主机锁、孤儿进程、清理逻辑——在没有协议转换需求时是纯复杂度。否。

## D2 · 登录方式：oauth 方法 + `method: "code"` 粘贴

**Decision**: `auth.methods = [{ type: 'oauth', label, authorize(inputs, {signal}) → { url, instructions, method: 'code', callback(code, {signal}) } }]`。`url` = 校园入口页面；`instructions` 为中英双语分步指引；`callback` 解析粘贴内容、校验、真实请求验证，成功返回 `{ type:'success', key: <本机不透明 id>, metadata: { baseURL, email: <身份标识>, accountId? } }`，失败返回 `{ type:'failed', error }`（≤500 字符）。

**Rationale**:
- 宿主契约（`host.js:3502-3572`、`pluginsignin.go:148-228`）：`type:'oauth'` + `method:'code'` 时 Magpie 打开 `url`、展示 `instructions`、给出粘贴框，粘贴内容原样交给 `callback(code)`；`callback` 必须返回 `type:'success'` 且含 `refresh` 或 `key` 之一，否则视为失败。
- 与 magpie-gemini-web 的 gemini-web 登录同构（它把 Cookie 当 "code" 粘贴），用户已确认要这种形态。
- 时限：`authorize` ≤ 60 s、`callback` ≤ 120 s、整次登录 ≤ 10 min；手动 DevTools 复制在 10 分钟内可完成，指引里要写明。

**要用户复制什么**（唯一一项）：在校园入口页面登录后，F12 → Network → 筛选 Fetch/XHR → 任意一条发往 `.../api/...` 的请求 → Request Headers → 复制 `Cookie` 整段值。该请求头同时携带 WebVPN 会话 Cookie（含 `wengine_vpn_ticketwebvpn_ujn_edu_cn`）与应用登录令牌 Cookie `token`（JS 写入、`httpOnly=false`，`ujn_webvpn.py:93-102`）。

**Alternatives considered**:
- 插件驱动 Chrome / CDP 读取会话：规格 FR-003 明确排除；宿主也没有此类 API（`internal/plugin` 无浏览器会话接口）。否。
- 保存校园账号密码自动登录：规格排除；验证码/二次验证场景必然失败。否。
- 让用户分别粘贴 Cookie 与 JWT 两项：多一步、易错；单条请求头已同时包含两者（若某版本 `token` 不在请求头里，解析器另接受显式 `Authorization` 行或 `{"cookie":…,"token":…}` JSON 作为兜底）。

## D3 · 会话存放在插件自有文件，Magpie 认证库只存不透明 id

**Decision**: 会话（Cookie 串 + 令牌）写入 `<input.directory>/ujn-web/sessions/<id>.json`（0600）；Magpie 认证条目为 `{ type:'api', key: <32 hex 随机 id>, metadata: { baseURL, email: <身份标识>, label } }`。`loader` 用 `auth.key` 找会话文件；文件缺失 → 视为会话失效并提示重新登录。

**Rationale**:
- 满足 FR-006：Magpie 账号里的凭据不能直接在校园侧认证（它只是个本机文件 id），会话凭据只在本机插件文件里。
- Magpie 的认证库可能被备份/同步/迁移（`internal/plugin/move.go` 把 `cookie`/`token`/`password` 等字段按敏感处理），把校园会话放进去会扩大泄露面。
- 插件对 `input.directory`（= Magpie 配置目录）有完全读写权限（`host.js:1786-1788`），`node:fs` 可用。

**Alternatives considered**:
- 直接把 Cookie + JWT 放进 Magpie 认证条目（`type:'oauth'`, `access`=JWT, 自定义字段 `cookie`）：代码更少，但违背 FR-006 的隔离意图。否。
- 存系统 keychain：需要原生依赖，违背零依赖。否。

**已知限制**：Magpie 没有"登出"回调，插件无法在用户登出时立刻删会话文件。缓解：会话文件记录 `lastUsedAt`，插件加载时修剪超过 30 天未使用的会话；插件从 `plugins.json` 中被移除时删除全部会话（见 D13）。

## D4 · 提供方声明与 URL 改写

**Decision**: `config(cfg)` 里 `cfg.provider['ujn-web'] ??= { name: 'UJN Web', npm: '@ai-sdk/openai-compatible', api: <webvpnOrigin>, models: {} }`；`auth.provider = 'ujn-web'`；`provider.id = 'ujn-web'`。`loader` 返回 `baseURL` = 会话里保存的上游 api base（来自用户粘贴的请求 URL），自定义 `fetch` 只允许 `${baseURL}/chat/completions`(POST) 与 `${baseURL}/models`(GET)，并把最终 URL 改写为 `<base>/chat/completions?<hostQuery>`（**路径必须在 query 之前**，`build_litellm_config.py:238-241`：query 在前会 405）。

**Rationale**:
- 宿主方言映射：`@ai-sdk/openai-compatible`（及其他未列名 npm）→ `/chat/completions`（`provider/plugins.go` `pluginProtocol`）；`@ai-sdk/openai` 会走 `/responses`，校园上游没有该路由，不能用。
- 宿主按 `loader.baseURL → model.api.url → provider.api` 取基址，并剥掉 `/v1` 前缀；我们在 `fetch` 内自己拼最终 URL，因此 query 位置完全可控。
- 上游地址（api base 与 query 标记）**不写进插件**：用户登录时连同 `Cookie` 一起粘贴一条校园应用请求的 URL，插件从中取 origin、到 `/api` 为止的路径与唯一 query 参数，并拒绝任何不属于校园 WebVPN 的 URL（`ujn_webvpn.py:25-37` 说明路径段由网关按主机加密得到，插件既不保存也不推导它）。

**Alternatives considered**: 写死或用 `node:crypto` 复算路径段——已弃用：会把学校的网关地址与加密常量带进仓库；改为让用户粘贴请求 URL，插件零校园地址、零加密常量。

## D5 · 请求改写：头重建 + 体白名单 + 禁图片

**Decision**: `fetch` 重建全部请求头：`Cookie`（粘贴的 WebVPN Cookie 串，保留 `token` 无害）、`Authorization: Bearer <token>`、`Origin: https://webvpn.ujn.edu.cn`、`Referer: https://webvpn.ujn.edu.cn/`、`User-Agent`（Chrome 桌面 UA）、`Accept: application/json`、`Accept-Language: zh-CN,zh;q=0.9,en;q=0.8`、`Content-Type: application/json`；丢弃 Magpie/SDK 的所有其他头。请求体只保留白名单字段 `model, messages, stream, max_tokens, tools, tool_choice, temperature, stop, stream_options`，其余一律删除（**必须删 `reasoning_effort`**）。`messages[].content` 只允许文本；出现 `image_url` 等非文本部件 → 直接 400 "该模型不支持图片输入"。`redirect: 'manual'`。

**Rationale**:
- 校园侧要求 Cookie 与 Bearer 同时存在（README:14）；`Origin`/`Referer`/`UA` 未做 A/B 验证但工作配置一直发送，照发成本为零且可能过 CSRF 校验。
- `reasoning_effort` 上游挑食（`deepseek-v41-flash` 拒绝 `medium`，dict 形状直接 400），现有项目用 `drop_params` 丢弃；直连插件在 `fetch` 里做同样的白名单。
- 上游 `input_modalities` 只有 `text`（plan:1244）；规格 FR-009 要求带图片请求被明确拒绝。
- 模型 id 原样透传（含含 `/` 的 `/models/Qwen3.8-Flash-Next`），**不加 `[1M]` 等后缀**（那是 Claude Code 专用标记，其他后缀会让上游 400）。

**Alternatives considered**: 透传全部字段（依赖上游 `extra="ignore"`）——未验证，且已知 `reasoning_effort` 会 400，必须白名单。

## D6 · 错误分类 → Magpie 登录状态

**Decision**（依据 `run.ps1:112-186` 的看门狗判据 + 宿主契约）：

| 上游信号 | 分类 | 插件动作 |
|---|---|---|
| 302（跳登录） | 会话失效 | 返回 401 + `X-Magpie-Sign-In: expired`，提示"WebVPN 会话已失效，请重新登录并复制" |
| 401 | 会话失效 | 同上（令牌被拒） |
| 403 `Not authenticated` | 会话失效 | 同上（通常是 Bearer 缺失/被拒） |
| 5xx 且**原始响应体含 `<!DOCTYPE html`** | 会话失效 | 同上（应用层会话死，返回登录页） |
| 400 | 模型/请求问题 | 原样透传上游错误体（模型不存在、系统消息位置等），**不**标记登录失效 |
| 429 | 校园侧限流 | 原样透传，账号状态保持已登录 |
| 无 HTTP 状态（连接失败/超时） | 无法连接校园服务 | 502 + 私有不可达标记，提示检查校园网络/代理，**不**标记登录失效 |

**Rationale**: 规格 FR-011/FR-012 要求四类失败可区分；宿主通过响应头 `X-Magpie-Sign-In: expired|kept|renewed`（Go 侧读取后删除，`plugins.go:1042-1120`）或 `throw {signIn:'expired'}` 标记账号。**模型不可用必须用 400/404 而不是 401**，否则宿主会把账号标记为失效（`plugins.html#signin-state`）。判据必须读**原始响应体**而非解析后的文本（`run.ps1:169-185`）。

## D7 · 模型列表：运行时取 `/api/models`，不写死

**Decision**: `provider.models(provider, { auth, signal, refresh })` → `GET <base>/models?vpn-12-o2-chat.ujn.edu.cn`（同 D5 头），`data[]` 映射为模型条目：`{ id, name: id, api: { id, url: base, npm: '@ai-sdk/openai-compatible' }, limit: { context: max_model_len ?? 默认值, output }, capabilities: { toolcall: true, reasoning: true, attachment: false, input: { text: true }, output: { text: true } }, cost: 0, status: 'active' }`；缓存 10 分钟（`refresh` 时强制刷新）；失败返回 `provider.models`（宿主保留旧列表）或抛 `{signIn:'expired'}`。

**Rationale**: 校园模型频繁上下线/改名（`deepseek-v4-flash` → `deepseek-v41-flash`；`Qwen3.8-27B` 曾下线又恢复），规格 FR-008 要求无需更新插件即反映；`max_model_len` 直接来自上游，缺失时（`1.Qwen3.5-27B`）用插件选项 `contextLimit` 兜底。宿主模型条目字段以 `rowOf`（`host.js:3265-3392`）为准；`status: 'deprecated'` 会被过滤，所以只用 `'active'`。

**Alternatives considered**: 内置 `models.yaml` 快照——必然过期，规格禁止。

## D8 · 账号卡片：无配额窗口，只显示可核实信息

**Decision**: `auth.usage(getAuth, provider)` 返回 `{ user: <身份标识>, signIn: 'kept' | 'expired', error?, windows: [] }`，**不返回任何 `windows`/额度字段**（规格 FR-016）。身份标识优先取 Open WebUI 用户信息接口（实现阶段验证 `GET /api/v1/auths/` 是否可用），不可用时回退到令牌载荷里的用户 UUID。

**Rationale**: 校园侧无配额/用量接口；宿主 `usage` 的 `used` 缺省是 `null` 而不是 0（`host.js:4163-4245`），返回空窗口不会显示虚假数字。令牌载荷只有一个用户 UUID 且**无 `exp`**（README:105-112），所以不能用过期时间推断状态（FR-018）。

## D9 · 选项面：布尔开关 + 插件 JSON 选项

**Decision**: `auth.options = [{ key: 'allow-tools', label, description, default: true }]`（宿主只接受布尔开关，`input.magpie.option(provider, key)`）；高级项走 `plugins.json` 的 `options`（插件函数第二参），由 `lib/settings.mjs` 白名单校验、遇到未知键直接抛错：`webvpnOrigin`、`entryURL`、`requestTimeoutMs`（默认 570000）、`contextLimit`（默认 262144，缺失 `max_model_len` 时用）、`outputLimit`（默认 8192）、`modelCacheMs`（默认 600000）。`magpie.maxConcurrency = 2`。

**Rationale**: 与 magpie-gemini-web 的 `settings()` 严格校验一致（`lib/backend.mjs:27-40`）；宿主 `auth.options` 上限 16 个且值为布尔，数值型只能走插件选项。并发 2 与 gemini-web 一致（工具调用会产生并行请求），但不给校园服务太大压力。

## D10 · 发布与进市场：自有仓库 + npm 发布 + PR 到 magpie-community/plugins

**Decision**:
1. 源码在用户自己的 GitHub 仓库（建议 `userzbb/magpie-ujn-web`，仓库名由用户创建）。
2. 包名 `magpie-ujn-web`，发布到 npm（公开）。
3. 向 **`magpie-community/plugins`** 提 PR，在根目录 `registry.json` 的 `plugins[]` 增加条目（见 `contracts/registry-entry.json`），**不带 `community` 字段**（第三方包）。
4. **不需要**向 `yetone/magpie` 提 PR：它的 `internal/plugin/market.json` 是手工维护的过期兜底快照（17 条、无生成器、仅在市场不可达时使用）。

**Rationale（注册表硬规则，`scripts/registry.mjs` + `scripts/listed.mjs`）**：
- `package` 必须是 npm 包名（`/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/`），`github:owner/repo`、git URL、路径一律被拒；magpie 读取时也会静默丢弃这类条目。
- 不在 `packages/` 下的包，**必须已发布到 npm 且有 `latest` dist-tag**，否则 PR 检查失败（"registry.json lists a package from outside packages/ only once it is published"）。
- 字段是闭合集合：`package, name, icon, providers, community, replaces, kind, summary`；其他键（如 `version`）直接报错。`summary.en` 与 `summary.zh` 必填。`icon` 含 `:` 或 `/` 时必须是 `https://` 或 `data:image/`。`kind` 只能取 `middleware|hooks|agent|tools|page`，提供方不写 `kind`。
- `providers` 填插件的 `auth.provider` id（`ujn-web`）。
- 端口检查：我们不监听端口，不触发 `portProblems`。
- 重复频道规则：市场里目前没有 ChatUJN/济南大学相关条目，无冲突。

**Alternatives considered**:
- 把源码放进 `magpie-community/plugins` 的 `packages/ujn-web/`（包名 `@magpie-community/opencode-ujn-web-auth`）：无需先发 npm、能在市场浏览区展示，但源码就不在用户自己的仓库了——与用户"自己 GitHub 远程仓库管理"的要求冲突。否。
- 只做 `github:userzbb/magpie-ujn-web` 本地安装不进市场：用户明确要求提 PR 进市场。否。

## D11 · 工程约定（照搬 magpie-gemini-web 的可复用部分）

**Decision**: `"type":"module"`、`main: "./index.mjs"`、`exports: "./index.mjs"`、`engines.node >= 22`、`license: MIT`、`files` 显式白名单、`keywords` 含 `magpie-plugin`/`opencode-plugin`/`provider`、`magpie: { icon: <data:image/svg+xml;base64,…>, maxConcurrency: 2 }`；零依赖；`npm test = node --test test/*.test.mjs`；`npm run check = node scripts/check-guardrails.mjs`；README.md（中文）+ README.en.md（英文）镜像结构；`LICENSE`（MIT）；`.github/workflows/test.yml` 在 push/PR 上跑 3 OS × 2 Node 的 `check → test → npm pack --dry-run`；`AGENTS.md` 记录不变量与"每个修复补一条守卫或回归测试"。

**Rationale**: 这些是已被市场接受的插件的既有约定（gemini-web 仓库），照搬可让评审与 CI 预期一致；守卫脚本按需裁剪（我们没有进程管理，删掉 `no-raw-kill-zero` 规则）。

## D12 · 超时、缓存与并发

**Decision**: 请求超时默认 570 s（与 gemini-web 一致，校园推理可能很慢），与调用方 `signal` 用 `AbortSignal.any` 合并；超时 → 504；网络失败 → 502。模型列表缓存 10 分钟；登录验证请求 15 s 超时。并发 2。

**Rationale**: 校园模型首字约 1 s 但长推理可达数分钟；上游约 3% 间歇性 400（`docs/客户端配置指南.md`），不重试（重试会放大校园侧压力），直接透传错误让用户/Agent 决策。

## D13 · 清理：插件被移除时删会话

**Decision**: 插件加载时读取 Magpie 配置目录的 `plugins.json`；若本插件 spec 不在其中（用户已 `magpie plugin rm`），删除 `ujn-web/` 下的全部会话文件（沿用 magpie-gemini-web `lib/cleanup.mjs` 的 `registerMagpieCleanup` 思路）。同时修剪 30 天未使用的会话文件。

**Rationale**: 规格 FR-015 要求移除插件后不残留校园会话凭据；宿主没有卸载回调，只能在下次加载时自检。

## D14 · 身份标识

**Decision**: 账号显示名 = 令牌载荷中的用户 UUID（`{"id":"<uuid>"}`，HS256，无 `exp`）；若实现阶段验证到 Open WebUI 用户信息接口可用，则改用其中的姓名/学工号。`auth.same(a, b)` 按身份标识判同一账号，避免重复添加。

**Rationale**: 规格 FR-007 要求卡片显示可辨识身份；UUID 至少能让用户区分不同账号，但可读性差，故优先探测更好的人类可读标识。

## D15 · 登录输入与重新登录（实现期确定）

**Decision**: 唯一登录方法用三个 `prompt` 字段收集数据：① Request URL（text）、② Cookie 整段值（password，必填）、③ 令牌（password，可留空）；`authorize().url` 由宿主自动打开固定的校园门户应用列表（`entryURL`，默认 `http://one.ujn.edu.cn/up/view?m=up#act=up/appstore/applist`），用户在那里点 ChatUJN。

重新登录（FR-020）：ChatUJN 上游地址对所有人固定（路径段由主机推导）；JWT 令牌对每个账号固定唯一。因此① 与 ③ 均可留空：插件按最近使用顺序尝试本机已保存会话的令牌，① 留空时用该已保存会话的 `baseURL`/`hostQuery`；验证通过后就地覆盖同一会话（复用 `id` 与 `identity`），不为同一账号新增会话文件。

**Rationale**: 用户只需在重新登录时粘贴新的 Cookie；避免重复账号；不再依赖把 ChatUJN 地址/WebVPN key 写进插件。

**Alternatives considered**: ① 浏览器自动化（Playwright）登录 —— 需额外依赖与校园密码，且验证码无法自动处理，规格 FR-003 明确不做；② 每次重新登录都要求三项全填 —— 冗余且易错。

---

## 遗留风险（进入实现阶段验证，不阻塞计划）

1. 校园入口页面在用户 Chrome 中发出的 `Cookie` 请求头是否始终同时含 `wengine_*` 与 `token`（`token` 的 `Path` 属性未在任何代码中记录）。兜底：解析器另接受显式 `Authorization:` 行与 `{"cookie":…,"token":…}` JSON。
2. Open WebUI 用户信息接口路径与返回字段（用于人类可读身份）。
3. 上游流式帧的推理字段名是 `reasoning` 还是 `reasoning_content`（两种都接受）。
4. 上游是否发送终止帧 `data: [DONE]`（两种都兼容）。
5. 校园侧是否会因并发请求踢掉同账号的其他会话（并发先设 2，若实测会互踢则降为 1）。
