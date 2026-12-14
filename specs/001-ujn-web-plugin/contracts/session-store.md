# Contract: 会话存储与登录输入

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

## 1. 登录输入（三个 `prompt` 字段）

唯一登录方法用三个字段收集数据，`callback` 收到的 `inputs` 为 `{ requestUrl, cookie, token }`，按 `[requestUrl, cookie, token].filter(Boolean).join(' ')` 拼成一行交给 `parsePaste`：

| 字段 | 类型 | 必填 | 内容 |
|---|---|---|---|
| ① `requestUrl` | text | 首次必填；重新登录可留空（沿用已保存的 `baseURL`/`hostQuery`，FR-020） | 一条发往 `.../api/...` 请求的 Request URL |
| ② `cookie` | password | 必填 | 该请求 `Cookie:` 冒号后面的整段值（`name=value; name=value; …`），必须含 `wengine_vpn_ticketwebvpn_ujn_edu_cn` |
| ③ `token` | password | 可留空 | `Authorization: Bearer` 后面那串（JWT，以 `eyJ` 开头）；Cookie 里已有 `token=` 时留空；重新登录时可留空（沿用本机已保存的同账号令牌，FR-020） |

解析器还兼容以下文本形态（旧指引 / 兜底 / 测试用，命中即止）：

| 输入形态 | 处理 |
|---|---|
| 原始 Cookie 头（可带 `cookie:` / `Cookie:` 前缀，可被引号包裹） | 按 `;` 拆分 `name=value`；名字/值字符集校验；重名取第一个 |
| DevTools Application 表格行（制表符分隔：`name  value  domain  path  expires …`） | 只保留 domain 含 `webvpn.ujn.edu.cn` 的行 |
| Cookie-Editor 导出 JSON 数组 `[{name, value, domain, …}]` | 同上按 domain 过滤 |
| `{"url": "…", "cookie": "…", "token": "…"}` JSON | 显式三项（兜底：`token` 不在请求头里、或一段文本里同时给 URL） |
| 额外附带 `Authorization: Bearer <token>` 行 | 令牌取该行 |

校验（任一不满足 → `failed(incomplete | malformed)`，不创建账号）：

1. 请求 URL：属于校园 WebVPN origin、路径含 `/api/`、有且仅有一个不含 `=` 的 query 标记；首次登录必须提供；重新登录且留空时，用本机已保存会话的 `baseURL`/`hostQuery`。
2. 至少含一个 WebVPN 会话 Cookie，且包含 `wengine_vpn_ticketwebvpn_ujn_edu_cn`。
3. 能取得令牌：Cookie `token`，或任意值形如 JWT 的 Cookie，或显式 `Authorization`/`token` 字段；重新登录时令牌可缺省——按最近使用顺序试用本机已保存会话的令牌（每个账号的令牌固定不变），验证通过的那个会话被就地更新（同一 `id`、`identity`）。
4. 名字/值不含 CR、LF、控制字符（防头注入）。
5. 长度上限 64 KiB。

错误文案必须指明**缺哪一部分、怎么重新获取**（FR-004），例如"缺少校园接入会话（wengine_vpn_ticket…），请确认是在已登录的校园页面里复制的请求头"。

## 2. 会话文件

路径：`<input.directory>/ujn-web/sessions/<id>.json`（`UJN_WEB_DATA_DIR` 可覆盖根目录）。目录 `0700`、文件 `0600`，写入用临时文件 + rename。

```json
{
  "id": "9f2c…（32 hex）",
  "cookie": "wengine_vpn_ticketwebvpn_ujn_edu_cn=…; …",
  "token": "eyJhbGciOi…",
  "identity": "6f1d…（令牌载荷 id，或用户信息接口返回的姓名/学工号）",
  "createdAt": 1797000000000,
  "lastUsedAt": 1797000000000,
  "lastVerifiedAt": 1797000000000,
  "baseURL": "https://webvpn.ujn.edu.cn/https/<WebVPN 路径段>/api",
  "hostQuery": "vpn-12-o2-chat.ujn.edu.cn"
}
```

字段与校验见 [../data-model.md](../data-model.md) §1。

## 3. Magpie 认证条目（宿主写入 `plugin-auth.json`，mode 600）

```json
{ "type": "api", "key": "9f2c…（= 会话 id）", "metadata": { "baseURL": "…", "email": "<身份标识>", "hostQuery": "vpn-12-o2-chat.ujn.edu.cn" } }
```

`key` 是不透明本机 id，**不能**用于校园侧认证（FR-006）；会话文件缺失时 `loader` 抛 `{ signIn: 'expired' }`。

## 4. 生命周期

| 事件 | 动作 |
|---|---|
| 登录验证通过 | 写会话文件（仅此一处写入） |
| 每次成功请求 | 更新 `lastUsedAt`（异步、失败不影响请求） |
| 会话判定失效（302/401/403/登录页 HTML） | 保留文件（便于用户对比），账号标记失效 |
| 重新登录（同身份） | 复用原会话 `id`，覆盖该会话文件（更新 `cookie`、`lastVerifiedAt`；`token`/`identity`/`baseURL`/`hostQuery` 沿用已保存值，除非本次粘贴提供了新的）；只粘 Cookie、URL 与令牌留空时按 FR-020 沿用已保存值 |
| 用户登出账号 | 无宿主回调；文件保留，由修剪策略回收 |
| 插件从 `plugins.json` 移除 | 下次加载时删除 `ujn-web/` 下全部会话文件（FR-015） |
| 30 天未使用 | 加载时修剪删除 |
| 进程崩溃/断电 | 临时文件残留不影响读取（读取只认 `<id>.json`） |

## 5. 安全不变量

- 会话内容不写日志、不进错误文案、不随 `console.*` 输出。
- 不上传任何第三方；除校园 origin 外不向任何主机发请求。
- 不调用校园侧登出接口；不修改、轮换或独占会话（FR-013）。
