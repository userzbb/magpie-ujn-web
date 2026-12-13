# Quickstart: UJN Web 插件验证指南

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

本指南是**验证/运行手册**，不是实现说明。契约细节见 [contracts/](./contracts/)，数据结构见 [data-model.md](./data-model.md)。

---

## 1. 前置条件

- 已安装 Magpie（支持第三方插件），Node ≥ 22（本地跑测试用；插件运行时是 Magpie 的 Bun 宿主）
- Chrome（登录用），可访问校园服务的网络（校园网或可连 WebVPN）
- 一个有效的校园统一身份账号（智慧计大）

## 2. 本地安装（开发期）

```bash
# 仓库根 = 插件根
npm test            # node --test test/*.test.mjs
npm run check       # node scripts/check-guardrails.mjs
npm pack --dry-run  # 确认 files 白名单闭合

# 让 Magpie 从本地目录加载
magpie plugin add ./            # 或绝对路径
magpie plugin list
```

发布后用户侧安装：

```bash
magpie plugin add github:userzbb/magpie-ujn-web     # 自有仓库（开发期）
magpie plugin add magpie-ujn-web                    # npm 发布后
```

## 3. 登录（用户视角，逐步）

1. Magpie → Providers → UJN Web → 选 "用 Chrome 登录校园账号 / Sign in with your campus account in Chrome"。
2. 浏览器自动打开 `https://webvpn.ujn.edu.cn/`；按平时方式完成校园统一身份认证（含验证码/二次验证），然后从门户打开 ChatUJN 应用页面。
3. 在该页面按 F12 → **Network** → 筛选 **Fetch/XHR** → 刷新或随便发一条消息 → 点一条发往 `.../api/models` 或 `.../api/chat/completions` 的请求（其他 `/api/` 请求的 Cookie 里可能没有 `token`）→ 复制两样：**Request URL**（或右键 → Copy → Copy URL）与 **Headers → Request Headers → Cookie** 的整段值。
4. 粘成一行：`<URL> <空格> <Cookie 的值>`（或 `{"url":"…","cookie":"…"}`；Cookie 里没有 `token=` 时在 DevTools › Application › Cookies 里取 token，用 `{"url":"…","cookie":"…","token":"…"}`）→ 完成（整次登录限时 10 分钟）。

**预期**：账号卡片出现，显示身份标识，状态正常；模型选择器里出现校园当前模型。

## 4. 验证场景（逐条跑，对应规格验收）

| # | 场景 | 操作 | 预期结果 |
|---|------|------|----------|
| V1 | 首次登录 + 对话 | §3 后选任一模型发一句"你好" | 流式回复；卡片显示身份；无额外服务被启动 |
| V2 | 粘贴不完整 | 粘贴时删掉 `wengine_vpn_ticket…`、`token`，或不粘 URL、粘成非校园地址 | 不创建账号；提示缺哪一部分、如何重新获取 |
| V3 | 粘贴已失效数据 | 在浏览器里登出校园账号后再复制粘贴 | 提示"这份数据已失效，请重新登录后复制"；不创建账号 |
| V4 | 会话中途失效 | 登录成功后，在浏览器里登出校园账号，再在 Magpie 发起对话 | 账号标记"需要重新登录"；不误报为模型/网络错误；重新走 §3 后恢复 |
| V5 | 模型下线 | 选一个校园侧已下线的模型 id（必要时直接发请求） | 400 透传"模型不存在"，账号**不**被标记失效 |
| V6 | 图片输入 | 向校园模型发送带图片的消息 | 明确拒绝："该模型不支持图片输入" |
| V7 | 网络不可达 | 断开校园网络后发起对话 | 提示"无法连接校园服务"（含检查代理提示），**不**要求重新登录 |
| V8 | 模型列表同步 | 校园侧上下线模型后，在 Magpie 里刷新模型 | 列表与校园侧一致，无需更新插件 |
| V9 | 账号状态 | 查看卡片 | 只显示身份与状态；**无**任何额度/用量数字 |
| V10 | 不踢浏览器会话 | 完成 V1–V4 后回到 Chrome 刷新校园页面 | 浏览器里的校园会话仍然有效 |
| V11 | 清理 | `magpie plugin rm` 后重新加载插件 | `<magpie 配置目录>/ujn-web/` 下会话文件被删除；无残留进程 |
| V12 | 另一台机器/同步 | 把认证条目同步到没有会话文件的机器 | 提示需要重新登录（会话不在本机） |

## 5. 自动化测试（秒级，不依赖校园网络）

```bash
npm test
```

覆盖：`paste`（各粘贴形态、请求 URL 校验与缺项提示）、`url`（从粘贴的请求 URL 取上游、路径在 query 之前）、`upstream`（头重建、体白名单含删 `reasoning_effort`、图片拒绝、302/401/403/登录页 HTML/400/429/不可达 分类，用 `test/helpers/fake-upstream.mjs` 起 `node:http` 假上游）、`models`（映射、缓存、回退）、`session`（读写、权限、原子写、修剪）、`usage`（空窗口、signIn）、`hooks`（宿主登录管线契约副本）、`guardrails`（守卫规则与临时仓库反例）。

## 6. 发布与进插件市场

1. 用户在自己的 GitHub 创建远程仓库（建议 `userzbb/magpie-ujn-web`），推送本仓库。
2. `npm publish --access public`（包名 `magpie-ujn-web` 必须先在 npm 上存在且有 `latest` dist-tag，否则市场 PR 检查会失败）。
3. Fork `magpie-community/plugins`，在根目录 `registry.json` 的 `plugins[]` 追加 [contracts/registry-entry.json](./contracts/registry-entry.json) 的条目（字段闭合集合；`summary.en` 与 `summary.zh` 必填；不带 `community`；不带 `version`；`icon` 用 `https://` 或 `data:image/`）。
4. 提 PR，等待 CI：`bun test`、`bun scripts/check.mjs`（字段校验 + 端口检查）、`bun scripts/listed.mjs`（包已在 npm）。
5. **不需要**向 `yetone/magpie` 提 PR（其 `internal/plugin/market.json` 只是过期兜底快照）。

## 7. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 登录后立刻失效 | 复制的是未登录窗口的请求头 | 重新登录后复制；确认请求来自 `.../api/...` |
| 一直 403 `Not authenticated` | 令牌缺失/被拒 | 确认粘贴内容含 `token=`；必要时用 `{"cookie":…,"token":…}` 显式提供 |
| 302 跳登录 | WebVPN 会话 Cookie 缺失/过期 | 重新登录校园页面后复制 |
| 500 + 登录页 HTML | 应用层会话死 | 同上，重新登录 |
| 400 `Model not found` | 模型已下线/改名 | 刷新模型列表 |
| 400 `System message must be at the beginning.` | Qwen 系模型 + 非首位 system 消息 | 换 deepseek/GLM 模型，或调整客户端 |
| 无法连接 / 500 | 系统代理拦截 `.ujn.edu.cn` | 把 `.ujn.edu.cn` 加入 `NO_PROXY` |
