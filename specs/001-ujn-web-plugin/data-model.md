# Data Model: UJN Web 插件

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

实体来自 [spec.md](./spec.md) 的 Key Entities，落成可实现的结构。所有持久化数据只在本机。

---

## 1. CampusSession（校园账号会话）

用户在 Chrome 完成校园统一身份认证后手动粘贴给插件的会话数据，解析并验证通过后写入本机会话文件。

| 字段 | 类型 | 说明 | 校验规则 |
|------|------|------|----------|
| `id` | string | 会话 id = Magpie 认证条目里的 `key`（32 位十六进制随机） | `/^[0-9a-f]{32}$/`；文件内唯一 |
| `cookie` | string | WebVPN 会话 Cookie 串（`name=value; name=value`） | 非空；必须包含 `wengine_vpn_ticketwebvpn_ujn_edu_cn`；不得含 CR/LF |
| `token` | string | ChatUJN 登录令牌（来自 Cookie `token`、令牌栏或 `Authorization` 行；每个账号固定不变，重新登录时可沿用本机已保存的同账号令牌） | 非空；JWT 形状 `/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/`；不得含 CR/LF |
| `identity` | string | 身份标识（令牌载荷 `id`，或用户信息接口返回的姓名/学工号） | 非空；长度 ≤ 200；无控制字符 |
| `createdAt` | number | 写入时间（epoch ms） | 正整数 |
| `lastUsedAt` | number | 最近一次成功使用时间（epoch ms） | 正整数；≥ `createdAt` |
| `lastVerifiedAt` | number | 最近一次真实请求验证时间（epoch ms） | 正整数 |
| `baseURL` | string | 上游 api base，取自用户粘贴的请求 URL（origin + 到 `/api` 为止的路径）；重新登录且 URL 栏留空时沿用已保存值 | `https://` 开头（回环 `http` 仅测试）；不含 query |
| `hostQuery` | string | 上游 query 里的主机标记，取自同一条 URL 的唯一 query 参数；重新登录且 URL 栏留空时沿用已保存值 | 非空；不含 `?`/`&`/`=` |

**状态**（不落盘，由请求结果实时推导 —— FR-018）：

```
待验证 ──(GET /api/models 200 且 data[] 非空)──▶ 有效
有效   ──(302 | 401 | 403 | 5xx 且响应体含 "<!DOCTYPE html")──▶ 失效
有效   ──(连接失败/超时)──▶ 不可达（仍视为已登录，不要求重登）
有效   ──(429)──▶ 限流（仍视为已登录）
任意   ──(用户登出 / 会话文件被删 / 30 天未使用被修剪)──▶ 不存在
```

**存储**：`<input.directory>/ujn-web/sessions/<id>.json`，单文件单会话，权限 `0600`，目录 `0700`；写入用"临时文件 + rename"保证原子性。环境变量 `UJN_WEB_DATA_DIR` 覆盖根目录（测试用）。

---

## 2. MagpieSignIn（Magpie 认证条目）

由 `callback` 返回 `{ type:'success', key, metadata }` 后由宿主保存（`plugin-auth.json`，mode 600）。

| 字段 | 类型 | 说明 |
|------|------|------|
| `type` | `"api"` | 宿主固定写入 |
| `key` | string | = `CampusSession.id`（不透明本机 id，**不能**用于校园侧认证） |
| `metadata.baseURL` | string | 上游 api base |
| `metadata.email` | string | 身份标识（宿主用 `accountId ?? metadata.email ?? email` 作为卡片显示名） |
| `metadata.hostQuery` | string | 上游 query 主机标记 |

**关系**：`MagpieSignIn.key` → `CampusSession.id`（1:1）。会话文件缺失时 `loader` 抛 `{ signIn: 'expired' }` 并提示重新登录（账号被同步到另一台机器、或文件被删的情况）。

---

## 3. CampusModel（校园模型）

来自 `GET <base>/models?<hostQuery>` 的 `data[]`，运行时获取，不落盘（仅 10 分钟内存缓存）。

| 字段 | 类型 | 来源 | 说明 |
|------|------|------|------|
| `id` | string | `data[i].id` | 原样透传，可含 `/`（如 `/models/Qwen3.8-Flash-Next`）；**不加任何后缀** |
| `name` | string | `id` | 校园侧不提供显示名 |
| `context` | number | `data[i].max_model_len` ?? 插件选项 `contextLimit` | 上下文长度 |
| `output` | number | 插件选项 `outputLimit` | 输出上限 |
| `toolcall` | boolean | 固定 `true` | 上游原生返回 `tool_calls`（含并行） |
| `reasoning` | boolean | 固定 `true` | 流式帧含 `reasoning` / `reasoning_content` |
| `attachment` | boolean | 固定 `false` | 上游 `input_modalities` 只有 `text` |
| `inputModalities` | `{ text: true }` | 固定 | 无 `image` |
| `outputModalities` | `{ text: true }` | 固定 | — |
| `cost` | `{ input: 0, output: 0, cache: { read: 0, write: 0 } }` | 固定 | 校园服务不计费 |
| `status` | `"active"` | 固定 | 宿主会过滤 `deprecated` |

**映射到宿主模型条目**：`{ id, name, api: { id, url: baseURL, npm: '@ai-sdk/openai-compatible' }, limit: { context, output }, capabilities: { toolcall, reasoning, attachment, input: inputModalities, output: outputModalities }, cost, status }`。

---

## 4. SignInAttempt（登录尝试）

一次 `authorize` → `callback` 的过程，不落盘（宿主单次会话，10 分钟超时）。

| 字段 | 类型 | 说明 |
|------|------|------|
| `startedAt` | number | `authorize` 调用时间 |
| `state` | `"awaiting_paste" \| "parsing" \| "verifying" \| "succeeded" \| "failed" \| "cancelled"` | 状态 |
| `failure` | `"incomplete" \| "malformed" \| "expired" \| "unreachable" \| "rejected" \| "cancelled" \| null` | 失败分类（FR-004/FR-005/FR-017） |
| `message` | string | 给用户的中/英文提示，≤ 500 字符（宿主上限） |

**状态迁移**：

```
awaiting_paste ──(callback 收到文本)──▶ parsing
parsing ──(缺必需项 / 格式不符)──▶ failed(incomplete | malformed)
parsing ──(通过)──▶ verifying
verifying ──(200 + data[])──▶ succeeded（写会话文件 → 返回 success）
verifying ──(302/401/403/登录页 HTML)──▶ failed(expired)
verifying ──(无状态码/超时)──▶ failed(unreachable)
verifying ──(其他 4xx)──▶ failed(rejected)
任意 ──(signal abort / 用户取消 / 10 分钟超时)──▶ cancelled（不写任何文件）
```

**不变量**：只有 `succeeded` 会写会话文件；`failed`/`cancelled` 不留任何半成品（FR-017）。

---

## 5. FailureCategory（失败分类，贯穿请求与卡片）

| 类别 | 触发信号 | Magpie 侧表现 | 卡片 `signIn` |
|------|----------|----------------|---------------|
| `expired` | 302 / 401 / 403 / 5xx + 响应体含 `<!DOCTYPE html` | 401 + `X-Magpie-Sign-In: expired` | `expired` |
| `model_unavailable` | 400（模型不存在、系统消息位置等） | 原样透传 400，**不**标记失效 | `kept` |
| `rate_limited` | 429 | 原样透传 429 | `kept` |
| `unreachable` | 连接失败 / 超时 | 502 + 私有不可达头 | `kept` |
| `unsupported` | 请求含非文本内容部件 | 400 "该模型不支持图片输入" | `kept` |
