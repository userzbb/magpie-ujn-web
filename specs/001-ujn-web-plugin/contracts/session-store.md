# Contract: 会话存储与粘贴格式

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

## 1. 粘贴格式（`callback(code)` 的输入）

主格式（指引要求用户复制的就是这一项）：

```
<浏览器 DevTools → Network → 任意一条发往 .../api/... 的请求 → Request Headers → Cookie 的整段值>
例：wengine_vpn_ticketwebvpn_ujn_edu_cn=xxxx; token=eyJhbGciOi...; ...
```

解析规则（按顺序尝试，命中即止）：

| 输入形态 | 处理 |
|---|---|
| 原始 Cookie 头（可带 `cookie:` / `Cookie:` 前缀，可被引号包裹） | 按 `;` 拆分 `name=value`；名字/值字符集校验；重名取第一个 |
| DevTools Application 表格行（制表符分隔：`name  value  domain  path  expires …`） | 只保留 domain 含 `webvpn.ujn.edu.cn` 的行 |
| Cookie-Editor 导出 JSON 数组 `[{name, value, domain, …}]` | 同上按 domain 过滤 |
| `{"cookie": "…", "token": "…"}` JSON | 显式两项（兜底：某版本 `token` 不在请求头里时使用） |
| 额外附带 `Authorization: Bearer <token>` 行 | 令牌取该行 |

校验（任一不满足 → `failed(incomplete | malformed)`，不创建账号）：

1. 至少含一个 WebVPN 会话 Cookie，且包含 `wengine_vpn_ticketwebvpn_ujn_edu_cn`。
2. 能取得令牌：Cookie `token`，或任意值形如 JWT 的 Cookie，或显式 `Authorization`/`token` 字段。
3. 名字/值不含 CR、LF、控制字符（防头注入）。
4. 长度上限 64 KiB。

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
  "baseURL": "https://webvpn.ujn.edu.cn/https/77726476706e69737468656265737421f3ff40886925625e300d8db9d6562d/api",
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
| 重新登录 | 写新的会话文件并返回新 `key`；宿主按 `auth.same`（身份标识）把同身份账号合并为一条，旧会话文件由 30 天修剪回收 |
| 用户登出账号 | 无宿主回调；文件保留，由修剪策略回收 |
| 插件从 `plugins.json` 移除 | 下次加载时删除 `ujn-web/` 下全部会话文件（FR-015） |
| 30 天未使用 | 加载时修剪删除 |
| 进程崩溃/断电 | 临时文件残留不影响读取（读取只认 `<id>.json`） |

## 5. 安全不变量

- 会话内容不写日志、不进错误文案、不随 `console.*` 输出。
- 不上传任何第三方；除校园 origin 外不向任何主机发请求。
- 不调用校园侧登出接口；不修改、轮换或独占会话（FR-013）。
