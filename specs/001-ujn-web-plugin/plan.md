# Implementation Plan: UJN Web 插件（Magpie 校园模型登录）

**Branch**: `001-ujn-web-plugin` | **Date**: 2026-12-14 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-ujn-web-plugin/spec.md`

## Summary

做一个零依赖的 Magpie/OpenCode 提供方插件 `magpie-ujn-web`：用户在 Magpie 里选 "UJN Web" 登录 → 插件打开济南大学 WebVPN 入口 `https://webvpn.ujn.edu.cn/https/77726476706e69737468656265737421f3ff40886925625e300d8db9d6562d/`，给出分步指引 → 用户在自己的 Chrome 完成统一身份认证，从 DevTools 复制一次发往校园 AI 应用的请求头 `Cookie` 整段值粘贴回 Magpie → 插件解析出 WebVPN 会话 Cookie 与 ChatUJN 登录令牌（`token`），用真实 `GET /api/models` 验证通过后建账号。插件**不启动任何本地服务进程、不做浏览器自动化、不保存校园密码**：请求由插件宿主的 `loader.fetch` 直接改写并发往校园上游（OpenAI Chat Completions 协议），会话只存在本机插件自有文件里，Magpie 账号里只存一个不透明本机 id。模型列表实时取自校园 `/api/models`；会话失效（302/401/403/登录页 HTML）统一映射为 Magpie 的"需要重新登录"。代码在用户自己的 GitHub 仓库，发布到 npm 后向 `magpie-community/plugins` 提 `registry.json` 条目 PR 进入插件市场。

## Technical Context

**Language/Version**: JavaScript（ESM，`.mjs`），Node ≥ 22；运行时同时是 Magpie 的 Bun 插件宿主（只用 `node:*` 内置模块，`bun:*` 一律不用）

**Primary Dependencies**: 无（运行时与开发依赖均为零；仅 `node:fs`/`node:path`/`node:crypto`/`node:http`/`node:test` 等内置模块）

**Storage**: 插件自有 JSON 文件，位于 Magpie 配置目录 `input.directory/ujn-web/`（会话文件权限 0600，`UJN_WEB_DATA_DIR` 可覆盖以便测试）；Magpie 认证库 `plugin-auth.json` 里只保存不透明本机 id 与展示用 metadata

**Testing**: `node --test test/*.test.mjs`（单元 + 契约测试，上游用 `node:http` 在 `127.0.0.1:0` 起假校园服务）；`node scripts/check-guardrails.mjs` 静态守卫；真实校园验证走 quickstart 手工场景

**Target Platform**: 安装了 Magpie 的 Windows / macOS / Linux 桌面；用户需有 Chrome 与可访问校园服务的网络

**Project Type**: Magpie / OpenCode 提供方插件（npm 包，入口 `index.mjs`）

**Performance Goals**: 首字延迟不超过校园上游本身（实测约 1 s）；模型列表缓存 10 分钟；登录验证 ≤ 15 s；请求路径只增加一次 URL/头/体改写，流式响应直通不缓冲

**Constraints**: 不做浏览器自动化、不读本地浏览器数据、不保存校园密码；会话凭据不离开本机；**不监听任何端口**（因此无端口冲突、无孤儿进程）；零 npm 依赖；Magpie 安装插件用 `bun add --ignore-scripts`，不得依赖安装脚本；宿主限制：插件加载 ≤ 20 s、`authorize` ≤ 60 s、`callback` ≤ 120 s、整次登录 ≤ 10 min、模型列表 hook ≤ 20 s、回复头 ≤ 64 KiB / 256 项；请求体字段白名单（必须丢弃 `reasoning_effort`）；不声明图片输入能力

**Scale/Scope**: 单用户、1–2 个校园账号；上游 6–8 个模型且频繁变动；1 个提供方（id `ujn-web`）；约 8 个 lib 模块；中英双语文档；1 个市场注册表 PR

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

`.specify/memory/constitution.md` 目前是**未填写的模板**（`[PROJECT_NAME]`、`[PRINCIPLE_1_NAME]`… 全为占位符，版本/日期为空），没有可执行的治理条款。因此：

- **Gate 结果：PASS（无条款可违反）**。本计划不引入任何与模板中示例原则（Library-First、CLI Interface、Test-First、Integration Testing、Observability、Versioning、Simplicity）相冲突的设计；若后续宪法被正式批准，需重新评估"零依赖单包"与"Library-First"是否要求拆包。
- 自定工程约束（来自参考实现 magpie-gemini-web 的仓库不变量，作为本项目的可执行守卫）：零 npm 依赖、运行时代码只允许 `node:*` 导入、`lib/` 不得反向导入 `index.mjs`/`scripts/`/`test/`、`files` 白名单闭合、LF 换行。每个 bug 修复必须补一条守卫规则或一个确定性回归测试。

**Phase 1 设计后复查**：设计未新增端口、未新增依赖、未引入本地进程，符合上述全部自定约束 → 仍为 PASS。

## Project Structure

### Documentation (this feature)

```text
specs/001-ujn-web-plugin/
├── plan.md              # 本文件
├── research.md          # Phase 0 输出
├── data-model.md        # Phase 1 输出
├── quickstart.md        # Phase 1 输出
├── contracts/           # Phase 1 输出
│   ├── plugin-hooks.md      # 插件对 Magpie 暴露的 hook 契约
│   ├── upstream.md          # 校园上游 HTTP 契约（URL/头/体/错误分类）
│   ├── session-store.md     # 本机会话文件与 Magpie 认证条目格式 + 粘贴格式
│   └── registry-entry.json  # 插件市场 registry.json 条目（PR 内容）
└── tasks.md             # Phase 2 输出（/speckit.tasks 生成，本命令不创建）
```

### Source Code (repository root)

```text
index.mjs                   # 插件入口：export default UjnWebPlugin(input, options)
lib/
├── settings.mjs            # 插件选项白名单校验、默认值、常量（上游 origin/host query/入口 URL）
├── i18n.mjs                # t(en, zh)、labelFields/messageFields/hintFields、locale 解析
├── url.mjs                 # WebVPN 路径段（golden 值 + 校验）、上游 URL 构造与改写
├── session.mjs             # 粘贴解析（Cookie 头 / Cookie-Editor JSON）、必需项校验、会话文件读写
├── upstream.mjs            # 上游请求：头重建、体白名单、redirect:manual、错误分类、响应直通
├── models.mjs              # /api/models 映射、10 分钟缓存、模型条目构造
├── usage.mjs               # 账号卡片：身份探测、状态、signIn 状态（无配额窗口）
├── errors.mjs              # OpenAI 形状错误合成、X-Magpie-Sign-In 头、错误类别常量
└── cleanup.mjs             # 插件被移除时的会话清理、过期会话修剪
scripts/
└── check-guardrails.mjs    # 静态守卫（零依赖、导入边界、files 闭合、LF）
test/
├── helpers/host-login-contract.mjs   # 宿主登录管线契约副本
├── helpers/fake-upstream.mjs         # node:http 假校园上游
├── paste.test.mjs
├── url.test.mjs
├── upstream.test.mjs
├── models.test.mjs
├── session.test.mjs
├── usage.test.mjs
├── hooks.test.mjs
└── guardrails.test.mjs
docs/logo.svg
.github/workflows/test.yml  # 3 OS × 2 Node 矩阵：check → test → npm pack --dry-run
README.md                   # 中文
README.en.md                # 英文
AGENTS.md                   # 仓库不变量与验证映射
LICENSE                     # MIT
package.json                # type: module、files 白名单、engines.node>=22、magpie{icon,maxConcurrency}
jsconfig.json
.gitignore
.gitattributes
```

**Structure Decision**: 单项目（Option 1）。插件是一个自包含 npm 包，运行时与开发依赖为零；`lib/` 按职责拆分，入口 `index.mjs` 只做装配。仓库根就是插件根（与 magpie-gemini-web 一致），`specs/` 与插件源码同仓管理。**不引入本地后端进程**（见 research.md D1），因此没有 `bin/`、没有 `patches/`、没有端口配置。

## Complexity Tracking

> 无宪法违规需要辩解。相对参考实现刻意做的简化（降低复杂度，非增加）：

| 简化 | 原因 | 被否掉的更复杂方案 |
|--------|------|--------------------|
| 不下载/不托管任何后端二进制或本地服务 | 会话由用户手动粘贴，插件可直接从宿主发请求；少掉进程管理、端口、孤儿进程、跨主机锁 | 复用现有 UJN_LLM_WebUI_API（需用户装 Python 运行时）或自带本机代理服务（多进程多端口） |
| 不做 OpenCode 2.x 双形状导出 | 市场 CI 只对 `packages/` 下的社区包强制；第三方 npm 包不检查 | 额外维护 `scripts/opencode2.mjs` 字节级副本 |
| 不做用量/配额卡片窗口 | 校园侧无配额数据，规格禁止虚构 | 抓取校园侧页面拼装额度 |
