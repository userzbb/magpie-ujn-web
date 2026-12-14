# AGENTS.md

本文件记录仓库不变量与验证映射。改动前先读；改动后按最后一节补验证。

## 仓库不变量

1. **零 npm 依赖**：`package.json` 不得出现 `dependencies` / `devDependencies`；不得依赖安装脚本（Magpie 用 `bun add --ignore-scripts` 安装）。
2. **运行时代码只导入 `node:*`**：`index.mjs`、`lib/*`、`scripts/*` 只允许 `node:` 内置模块；不得用 `bun:*`，不得导入任何包。
3. **分层边界**：
   - `index.mjs` 只能从 `lib/` 导入；
   - `lib/*` 只能从 `lib/` 导入，**永不**导入 `index.mjs`、`scripts/`、`test/`；
   - `scripts/*` 可导入 `node:*` 与 `lib/`，**永不**导入 `test/`。
4. **LF 换行**：`index.mjs`、`lib/`、`scripts/`、`.github/workflows/*.yml` 一律 LF。
5. **不监听端口、不派生常驻进程、不做浏览器自动化**：插件在宿主进程内直连校园上游；没有 `bin/`、没有本地服务、没有浏览器驱动。唯一例外：登录开始时用系统默认浏览器打开固定入口页（`lib/open-browser.mjs`，只接受纯 http(s) URL）。
6. **会话凭据不外泄**：Cookie 与令牌不写日志、不进错误文案、不经 `console.*` 输出；除校园 origin 外不向任何主机发请求；不调用校园侧登出接口。
7. **`files` 白名单闭合**：`package.json` 的 `files` 是显式允许清单，新增随包发布的文件必须同时加入清单。

## 子系统 → 验证方式

| 子系统 | 验证目标 | 验证内容 |
|--------|----------|----------|
| `lib/settings.mjs` | `test/hooks.test.mjs`；quickstart §3 | 插件选项白名单、未知键启动即抛错、默认值；`entryURL` 打开的校园入口页面 |
| `lib/i18n.mjs` | `test/i18n.test.mjs`、`test/hooks.test.mjs`；quickstart §3 | `t(en, zh)`、`labelFields`、locale 解析（默认中文，Magpie 明确指定语言时跟随）；登录指引中英双语且非空 |
| `lib/url.mjs` | `test/url.test.mjs`、`test/paste.test.mjs`；quickstart V2、V5 | 从粘贴的请求 URL 取上游（origin + 到 `/api` 的路径 + 唯一 query 标记，其他源 / 非接口 URL 一律拒绝）、**路径在 query 之前**、请求路径白名单（仅 `chat/completions` POST 与 `models` GET） |
| `lib/errors.mjs` | `test/upstream.test.mjs`；quickstart V4–V7 | OpenAI 形状错误合成、`X-Magpie-Sign-In` 头、私有不可达头、失败类别常量 |
| `lib/session.mjs` | `test/paste.test.mjs`、`test/session.test.mjs`；quickstart V2、V3、V12 | 粘贴形态与缺项提示、必需项与字符集校验、会话文件读写（目录 `0700` / 文件 `0600`、原子写、缺失文件行为） |
| `lib/upstream.mjs` | `test/upstream.test.mjs`；quickstart V4–V7 | 请求头重建、请求体白名单（删 `reasoning_effort`）、`redirect: 'manual'`、失败分类（基于**原始响应体**）、图片拒绝、SSE 流式直通 |
| `lib/models.mjs` | `test/models.test.mjs`；quickstart V5、V6、V8 | `data[]` 映射、id 原样保留不加后缀、`max_model_len` 缺失兜底、10 分钟缓存与 `refresh`、失败回退、会话失效抛 `signIn: 'expired'` |
| `lib/usage.mjs` | `test/usage.test.mjs`；quickstart V9 | `windows: []` 且无 `balance`/`credits`、`signIn` 取 `kept`/`expired`、身份探测与回退、探测失败返回 `error` 而不抛错 |
| `lib/cleanup.mjs` | `test/cleanup.test.mjs`；quickstart V10、V11 | 插件不在 `plugins.json` 时删除全部会话文件、30 天未使用修剪、未超期保留、任何路径都不调用校园侧登出 |
| `index.mjs` | `test/hooks.test.mjs`；quickstart V1–V4、V12 | `config` 只做 `??=`、唯一 `oauth` 登录方法形状与 `callback` 成功/失败（失败不写文件）、`loader`（未登录 `{}`、会话缺失抛 `signIn: 'expired'`）、`provider.models`、`auth.usage`、`auth.same`、加载时注册清理 |
| `scripts/check-guardrails.mjs` | `test/guardrails.test.mjs`；`npm run check` | 守卫规则在真实仓库干净，且每条规则都能被临时仓库反例触发 |

quickstart 场景编号见 `specs/001-ujn-web-plugin/quickstart.md` §4（V1–V13）与 §7（故障排查）。

## 版本与发布规范

- `package.json` 的 `version` 是唯一版本来源；插件市场条目（`magpie-community/plugins` 的 `registry.json`）**不含**版本字段，Magpie 取 npm `latest`。
- 发版**必须**用 `npm version patch|minor|major -m "x.y.z"`：它同时改 `package.json`、提交、打 annotated tag `vX.Y.Z`；不要手改 `package.json` 版本号（会漏 tag）。
- 发版流程：`npm run check`、`npm test`、`npm pack --dry-run` 全绿 → `npm version …` → `git push origin main --follow-tags` → `npm publish`。GitHub 的 `main`、tag `vX.Y.Z` 与 npm 上的同版本三者必须同时存在。
- 改动了用户可见行为或规格时，同步 `README.md`/`README.en.md` 与 `specs/001-ujn-web-plugin/`（spec / contracts / data-model / quickstart）。

## 每个 bug 修复的义务

每个 bug 修复**必须**补上以下之一（不接受"修好了"作为终点）：

- 一条 `scripts/check-guardrails.mjs` 的守卫规则（能静态抓住同类问题），**或**
- 一个确定性回归测试（`node --test`，不依赖校园网络，不依赖时间或随机数）。

测试先失败、实现后通过；提交前 `npm run check`、`npm test`、`npm pack --dry-run` 全绿。
