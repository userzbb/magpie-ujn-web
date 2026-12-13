---
description: "Task list for the UJN Web Magpie plugin"
---

# Tasks: UJN Web 插件（Magpie 校园模型登录）

**Input**: Design documents from `/specs/001-ujn-web-plugin/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: 包含测试任务。依据：plan.md「Testing」与 quickstart.md §5 明确要求 `node --test` 套件 + 静态守卫，且 research.md D11 把"每个修复补一条守卫或回归测试"定为仓库不变量。

**Organization**: 按用户故事分组，每个故事可独立实现与验证。仓库根 = 插件根（单项目，见 plan.md「Structure Decision」）。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件、无未完成依赖）
- **[Story]**: 所属用户故事（US1…US5）
- 每条任务都带确切文件路径

## Path Conventions

单项目：仓库根下 `index.mjs`、`lib/`、`scripts/`、`test/`、`docs/`、`.github/workflows/`。

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 仓库与包骨架初始化

- [x] T001 按 plan.md「Source Code」创建目录骨架：`index.mjs`、`lib/`、`scripts/`、`test/helpers/`、`docs/`、`.github/workflows/`
- [x] T002 创建 `package.json`：`"type":"module"`、`main: "./index.mjs"`、`exports: "./index.mjs"`、`engines.node >= 22`、`license: MIT`、`files` 显式白名单（`index.mjs`、`lib/`、`scripts/check-guardrails.mjs`、`README.md`、`README.en.md`、`docs/logo.svg`、`LICENSE`）、`keywords` 含 `magpie-plugin`/`opencode-plugin`/`provider`、`scripts.test = node --test test/*.test.mjs`、`scripts.check = node scripts/check-guardrails.mjs`、**无 `dependencies`/`devDependencies`**、`magpie: { icon, maxConcurrency: 2 }`（契约见 contracts/plugin-hooks.md §5）
- [x] T003 [P] 创建 `.gitignore`（`node_modules/`、`*.tgz`、`.env*`、`*.db*`、`.runtime/`）与 `.gitattributes`（`*.mjs text eol=lf`、`*.yml text eol=lf`）
- [x] T004 [P] 创建 `jsconfig.json`（仅用于 IDE 导航，不做 TS 编译，`checkJs` 关闭）
- [x] T005 [P] 创建 `docs/logo.svg`，并把其 base64 data URI 写入 `package.json` 的 `magpie.icon`（必须以 `data:image/` 开头且 ≤ 1 MB）
- [x] T006 [P] 创建 `.github/workflows/test.yml`：`push`(main) + `pull_request`；矩阵 `os: [ubuntu-24.04, macos-15, windows-2025]` × `node: ['22', '24']`；步骤 `npm run check` → `npm test` → `npm pack --dry-run`；`git config --global core.autocrlf false`
- [x] T007 初始化 git 仓库并关联用户在自己 GitHub 创建的远程仓库（`https://github.com/userzbb/magpie-ujn-web`，包名 `magpie-ujn-web`；`package.json` 的 `repository` 与 `contracts/registry-entry.json` 的 `icon` 已指向该仓库）

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 所有用户故事共用的基础设施

**⚠️ CRITICAL**: 本阶段未完成前不得开始任何用户故事

- [x] T008 实现 `lib/settings.mjs`：插件选项白名单与默认值（`apiBase`、`hostQuery`、`entryURL`、`requestTimeoutMs`=570000、`contextLimit`=262144、`outputLimit`=8192、`modelCacheMs`=600000、`openBrowser`=true），未知键直接抛错；导出上游常量与校园入口 URL（契约见 contracts/plugin-hooks.md §4、contracts/upstream.md §1）
- [x] T009 [P] 实现 `lib/i18n.mjs`：`t(en, zh)`、`labelFields`/`messageFields`/`hintFields`、locale 解析（Magpie `settings.json` 的 `lang` → 环境变量 `MAGPIE_PLUGIN_LOCALE` → 系统 locale；测试运行器下固定 `zh`）
- [x] T010 [P] 实现 `lib/url.mjs`：路径段金标准常量 `77726476706e69737468656265737421f3ff40886925625e300d8db9d6562d` 及其 AES-128-CTR 复算校验、上游 URL 构造（**路径必须在 query 之前**）、请求路径白名单（仅 `${baseURL}/chat/completions` POST 与 `${baseURL}/models` GET，其余 404）（契约见 contracts/upstream.md §1）
- [x] T011 [P] 实现 `lib/errors.mjs`：OpenAI 形状错误合成（`{error:{message,type,param,code}}`）、`X-Magpie-Sign-In` 头常量、私有"不可达"标记头、失败类别常量（契约见 contracts/upstream.md §5、data-model.md `FailureCategory`）
- [x] T012 [P] 实现 `test/helpers/fake-upstream.mjs`：用 `node:http` 在 `127.0.0.1:0` 起假校园上游，可脚本化返回 200/302/401/403/400/429/500+登录页 HTML/流式 SSE，并记录收到的请求头与请求体
- [x] T013 [P] 实现 `test/helpers/host-login-contract.mjs`：宿主登录管线契约副本（`magpiePassesInputs`、`resolvePrompts`、`retainAnswered`、`emptyStaticSelects`），用于断言登录方法能通过真实宿主管线
- [x] T014 实现 `scripts/check-guardrails.mjs`：零外部导入（仅 `node:*`）、`lib/` 不得导入 `index.mjs`/`scripts/`/`test/`、`package.json` 依赖为空、`files` 条目存在且相对导入闭合、运行时代码 LF 换行；`--json` 输出、违规退出码 1
- [x] T015 实现 `test/guardrails.test.mjs`：断言真实仓库干净，并用临时仓库夹具证明每条规则都会触发（依赖 T014）

**Checkpoint**: 基础设施就绪，可以开始用户故事

---

## Phase 3: User Story 1 - 用自己的 Chrome 登录校园账号并在 Magpie 里对话 (Priority: P1) 🎯 MVP

**Goal**: 用户在 Magpie 选 UJN Web 登录 → 浏览器打开校园入口 → 自己完成认证 → 复制一条请求的 `Cookie` 请求头粘贴回来 → 插件校验并真实验证 → 账号出现 → 选中校园模型完成流式对话。

**Independent Test**: 在装有 Magpie + Chrome、校园网络可用的机器上，从零添加登录并发起一次对话（quickstart.md V1）；无需任何其他故事即可交付。

### Tests for User Story 1

> 先写测试，确认失败后再实现

- [x] T016 [P] [US1] 写 `test/paste.test.mjs`：原始 Cookie 头（带/不带 `cookie:` 前缀、引号包裹）、DevTools 表格行、Cookie-Editor JSON 数组、`{"cookie":…,"token":…}`、附带 `Authorization: Bearer` 行；缺 WebVPN 会话、缺令牌、含 CR/LF、超 64 KiB 各自的失败分类与文案（约束见 data-model.md `CampusSession.cookie`、`CampusSession.token`，格式见 contracts/session-store.md §1）
- [x] T017 [P] [US1] 写 `test/session.test.mjs`：会话文件写入/读取、目录 `0700` 文件 `0600`、原子写（临时文件 + rename）、id 生成与唯一性、缺失文件读取行为（约束见 data-model.md `CampusSession.id`、`CampusSession.createdAt`、`CampusSession.lastUsedAt`、`CampusSession.lastVerifiedAt`、`CampusSession.baseURL`、`CampusSession.hostQuery`）
- [x] T018 [P] [US1] 写 `test/upstream.test.mjs`（US1 范围）：请求头重建（Cookie/Bearer/Origin/Referer/UA/Accept/Accept-Language）、请求体白名单且 `reasoning_effort` 被删、最终 URL 路径在 query 之前、`redirect:'manual'`、SSE 流式响应直通且剥离 `content-encoding`/`content-length`、路径白名单外的 404（用 T012 的假上游）
- [x] T019 [P] [US1] 写 `test/hooks.test.mjs`（US1 范围）：`config` 只做 `??=`、登录方法形状（`type:'oauth'`、`url`、`instructions` 非空、`method:'code'`、`callback`）、`callback` 成功返回 `{type:'success', key, metadata}` 且写入会话文件、失败返回 `{type:'failed', error}` 且**不写任何文件**、`loader` 未登录返回 `{}`（用 T013 的宿主契约副本）

### Implementation for User Story 1

- [x] T020 [US1] 实现 `lib/session.mjs` 的粘贴解析与校验：`parsePaste(text)` → `{cookie, token}`，覆盖 T016 全部形态；必需项与字符集校验，失败返回可定位的失败类别（约束见 data-model.md `CampusSession.cookie`、`CampusSession.token`；粘贴格式见 contracts/session-store.md §1）
- [x] T021 [US1] 实现 `lib/session.mjs` 的会话存储：`createSession`/`readSession`/`touchSession`/`writeSessionAtomic`，数据目录 `<input.directory>/ujn-web/sessions/`（`UJN_WEB_DATA_DIR` 可覆盖）；从令牌载荷解出身份标识（约束见 data-model.md `CampusSession.id`、`CampusSession.identity`、`CampusSession.createdAt`、`CampusSession.lastUsedAt`、`CampusSession.lastVerifiedAt`、`CampusSession.baseURL`、`CampusSession.hostQuery`；存储约定见 contracts/session-store.md §2）
- [x] T022 [US1] 实现 `lib/upstream.mjs` 的 `forward(input, init, session)` 与 `verifySession(session)`：头重建、体白名单、超时与 `AbortSignal.any`、`redirect:'manual'`、流式直通；`verifySession` 用 `GET <base>/models?<hostQuery>`、15 s 超时（契约见 contracts/upstream.md §2–§4、§6）
- [x] T023 [US1] 实现 `index.mjs` 装配：`config(cfg)` 声明提供方 `ujn-web`（`npm: '@ai-sdk/openai-compatible'`）、`auth.provider`/`icon`/`maxConcurrency`、唯一 `oauth` 登录方法（`url` = 校园入口、中英双语 `instructions` 含 DevTools 复制步骤、`method:'code'`、`callback`）与 `auth.loader`（读会话 → 返回 `{apiKey, baseURL, fetch}`）（契约见 contracts/plugin-hooks.md §1–§2；认证条目字段见 data-model.md `MagpieSignIn.key`、`MagpieSignIn.metadata.baseURL`、`MagpieSignIn.metadata.email`、`MagpieSignIn.metadata.hostQuery`）
- [x] T024 [US1] 实现 `callback` 的验证与收尾：解析 → 校验 → `verifySession` → 成功才写会话文件并返回 success；失败/取消/`signal` abort 一律不写文件并返回 `failed` + 中英文原因（状态迁移与文案上限见 data-model.md `SignInAttempt.state`、`SignInAttempt.failure`、`SignInAttempt.message`）

**Checkpoint**: US1 可独立运行 —— 用户能登录并与校园模型对话

---

## Phase 4: User Story 2 - 会话失效时明确提示并重新登录 (Priority: P1)

**Goal**: 校园侧拒绝会话时账号被标记"需要重新登录"、请求不再路由到该账号、重新登录只替换失效账号；模型不可用/限流/网络不可达不得被误报为登录失效。

**Independent Test**: 登录成功后人为使校园会话失效（在浏览器登出校园账号）再发起对话，观察账号状态、提示与重登恢复（quickstart.md V4）。

### Tests for User Story 2

- [x] T025 [P] [US2] 扩充 `test/upstream.test.mjs`：302 / 401 / 403 / 5xx+原始响应体含 `<!DOCTYPE html` → 401 + `X-Magpie-Sign-In: expired`；400 原样透传且不带失效头；429 原样透传；连接失败 → 502、超时 → 504，均带私有不可达头且不标记失效；判据必须基于**原始响应体**（映射见 data-model.md `FailureCategory`）
- [x] T026 [P] [US2] 扩充 `test/hooks.test.mjs`：`loader` 遇会话文件缺失抛 `signIn:'expired'`；重新登录覆盖同 id 会话文件；存在第二个账号时重登不影响它；`auth.same` 按身份标识判同一账号

### Implementation for User Story 2

- [x] T027 [US2] 在 `lib/upstream.mjs` 实现失败分类：读取原始响应体判定登录页 HTML、区分会话失效 / 模型问题 / 限流 / 不可达，绝不跟随重定向（契约见 contracts/upstream.md §5、data-model.md `FailureCategory`）
- [x] T028 [US2] 在 `lib/errors.mjs` 实现分类到 Magpie 的映射：会话失效 → 401 + `X-Magpie-Sign-In: expired`；不可达 → 502/504 + 私有头；其余原样透传上游状态码与错误体（契约见 contracts/plugin-hooks.md §2.2、contracts/upstream.md §5）
- [x] T029 [US2] 在 `index.mjs` 实现失效与重登路径：`loader` 会话缺失即抛 `{signIn:'expired'}`、`auth.same(a,b)` 按身份标识（宿主据此合并同身份账号，重登写新会话文件、旧文件由修剪回收）、成功请求后 `touchSession` 更新 `lastUsedAt`（约束见 data-model.md `CampusSession.lastUsedAt`、`MagpieSignIn.metadata.email`）

**Checkpoint**: US1 + US2 均可独立验证

---

## Phase 5: User Story 3 - 模型列表与校园侧保持一致 (Priority: P2)

**Goal**: 模型选择器实时反映校园侧模型（上下线、改名、上下文长度），无需更新插件；不支持图片输入的模型被明确拒绝。

**Independent Test**: 登录后对比模型选择器与校园侧清单；构造一次模型下线与一次带图片请求（quickstart.md V5、V6、V8）。

### Tests for User Story 3

- [x] T030 [P] [US3] 写 `test/models.test.mjs`：`data[]` 映射、含 `/` 的 id 原样保留且不加后缀、`max_model_len` 缺失时用 `contextLimit` 兜底、10 分钟缓存与 `refresh` 强制刷新、请求失败回退 `provider.models`、会话失效抛 `signIn:'expired'`（字段见 data-model.md `CampusModel.id`、`CampusModel.name`、`CampusModel.context`、`CampusModel.output`、`CampusModel.toolcall`、`CampusModel.reasoning`、`CampusModel.attachment`、`CampusModel.inputModalities`、`CampusModel.outputModalities`、`CampusModel.cost`、`CampusModel.status`）
- [x] T031 [P] [US3] 扩充 `test/upstream.test.mjs`：`messages[].content` 含 `image_url` 等非文本部件 → 400 明确拒绝，不发往上游（映射见 data-model.md `FailureCategory` 的 `unsupported`）

### Implementation for User Story 3

- [x] T032 [US3] 实现 `lib/models.mjs`：`listModels(session, {signal, refresh})` + `mapModel` + 内存缓存（`modelCacheMs`），构造宿主模型条目（字段与兜底规则见 data-model.md `CampusModel.id`、`CampusModel.name`、`CampusModel.context`、`CampusModel.output`、`CampusModel.toolcall`、`CampusModel.reasoning`、`CampusModel.attachment`、`CampusModel.inputModalities`、`CampusModel.outputModalities`、`CampusModel.cost`、`CampusModel.status`；契约见 contracts/plugin-hooks.md §3）
- [x] T033 [US3] 在 `lib/upstream.mjs` 实现非文本内容部件的本地拒绝（上游 `input_modalities` 只有 `text`；契约见 contracts/upstream.md §4）
- [x] T034 [US3] 在 `index.mjs` 实现 `provider.models` hook（未登录返回 `provider.models`、成功返回映射表、失效抛 `signIn:'expired'`、其他失败回退）与 `auth.options` 的 `allowTools` 开关（`tools`/`functions` 被关闭时返回 400）（契约见 contracts/plugin-hooks.md §2、§3）

**Checkpoint**: US1–US3 均可独立验证

---

## Phase 6: User Story 4 - 账号状态可见且不虚构数据 (Priority: P2)

**Goal**: 账号卡片显示校园身份与连接状态（正常 / 需要重新登录 / 限流 / 不可达），不显示任何额度或用量数字。

**Independent Test**: 在正常、需重登、限流、网络不可达四种状态下查看账号卡片（quickstart.md V9）。

### Tests for User Story 4

- [x] T035 [P] [US4] 写 `test/usage.test.mjs`：`usage` 返回 `windows: []` 且不含 `balance`/`credits`；`signIn` 取 `kept`/`expired`；身份优先取用户信息接口、失败回退令牌载荷 id；探测失败返回 `error` 而不抛异常（约束见 data-model.md `CampusSession.identity`）

### Implementation for User Story 4

- [x] T036 [US4] 实现 `lib/usage.mjs`：身份探测（先试 Open WebUI 用户信息接口，失败回退令牌载荷 `id`）+ 状态判定（最近一次请求结果或一次轻量探测），**永不返回窗口/额度字段**（约束见 data-model.md `CampusSession.identity`、契约见 contracts/plugin-hooks.md §2.3）
- [x] T037 [US4] 在 `index.mjs` 接入 `auth.usage` hook（未登录不调用；会话失效返回 `signIn:'expired'`）

**Checkpoint**: US1–US4 均可独立验证

---

## Phase 7: User Story 5 - 登出与卸载清理 (Priority: P3)

**Goal**: 插件被移除或会话长期不用时，本机校园会话凭据被删除，不留后台进程与残留文件；浏览器里的校园会话始终不受影响。

**Independent Test**: 登录后执行 `magpie plugin rm` 再重新加载，检查会话目录与进程（quickstart.md V10、V11）。

### Tests for User Story 5

- [x] T038 [P] [US5] 写 `test/cleanup.test.mjs`：插件 spec 不在 `plugins.json` 时删除 `ujn-web/` 下全部会话文件；30 天未使用的会话被修剪；未超期的会话保留；任何路径都不调用校园侧登出接口

### Implementation for User Story 5

- [x] T039 [US5] 实现 `lib/cleanup.mjs`：读取 Magpie 配置目录的 `plugins.json` 判断本插件是否仍被安装、删除会话目录、按 `lastUsedAt` 修剪 30 天未使用会话（约束见 data-model.md `CampusSession.lastUsedAt`；生命周期见 contracts/session-store.md §4）
- [x] T040 [US5] 在 `index.mjs` 加载时注册清理（不监听端口、不派生进程；契约见 contracts/plugin-hooks.md §6）

**Checkpoint**: 全部用户故事可独立验证

---

## Phase 8: Polish & Cross-Cutting Concerns

- [x] T041 [P] 写 `README.md`（中文）：简介、安装、登录步骤（DevTools 复制 Cookie 请求头）、模型、插件选项、故障排查表、安全说明（会话只存本机、不存密码、不做浏览器自动化）、许可证
- [x] T042 [P] 写 `README.en.md`（英文，与中文镜像结构）
- [x] T043 [P] 写 `AGENTS.md`：仓库不变量（零依赖、只允许 `node:*` 导入、分层边界、LF、每个修复补守卫或回归测试）与"子系统 → 验证方式"映射表
- [x] T044 [P] 添加 `LICENSE`（MIT）并确认已列入 `package.json` 的 `files`
- [ ] T045 实测 research.md 的三项遗留风险并回写结论：① 校园页面 XHR 的 `Cookie` 请求头是否始终同时含 `wengine_*` 与 `token`（否则启用显式 `{"cookie":…,"token":…}` 兜底并更新指引文案）；② Open WebUI 用户信息接口是否可给出可读身份；③ 并发 2 是否会互踢同账号会话（会则把 `magpie.maxConcurrency` 降为 1）
- [x] T046 全量校验：`npm run check`、`npm test`、`npm pack --dry-run` 全绿
- [ ] T047 按 quickstart.md §4 跑 V1–V12 真实校园手工验证并记录结果
- [ ] T048 发布与进市场：`npm publish --access public`（包名必须先在 npm 存在且有 `latest`），fork `magpie-community/plugins`，在根目录 `registry.json` 的 `plugins[]` 追加 `specs/001-ujn-web-plugin/contracts/registry-entry.json` 的条目后提 PR；**不向 `yetone/magpie` 提 PR**（其 `market.json` 只是过期兜底快照）

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖，可立即开始
- **Foundational (Phase 2)**: 依赖 Setup 完成；**阻塞所有用户故事**
- **User Stories (Phase 3–7)**: 依赖 Foundational 完成
- **Polish (Phase 8)**: 依赖需要交付的用户故事完成（T048 依赖 T041–T047）

### User Story Dependencies

- **US1 (P1)**: Foundational 之后即可开始，无故事间依赖
- **US2 (P1)**: 复用 US1 的 `lib/upstream.mjs`、`lib/errors.mjs`、`index.mjs`（同文件增量），在 US1 之后进行
- **US3 (P2)**: 复用 US1 的 `lib/upstream.mjs`（同文件增量）与 `index.mjs`；与 US2 改动同一批文件，**US2 与 US3 之间串行**
- **US4 (P2)**: 依赖 US1 的会话存储与 US2 的失效判定；改 `index.mjs` 与新增 `lib/usage.mjs`
- **US5 (P3)**: 依赖 US1 的会话存储；新增 `lib/cleanup.mjs` 与 `index.mjs` 一处注册

> 说明：US2–US5 都在 `index.mjs` 与 `lib/upstream.mjs` 上做增量，**跨故事并行价值有限**；故事内部的 `[P]` 任务（测试与独立模块）可并行。

### Within Each User Story

- 测试先写并确认失败，再实现
- 解析/存储 → 上游请求 → 入口装配
- 核心实现先于集成

### Parallel Opportunities

- Phase 1 的 T003–T006 可并行
- Phase 2 的 T009–T013 可并行（T014/T015 串行其后）
- 每个故事内标记 `[P]` 的测试任务可并行
- US1 的 T016–T019（四个测试文件）可并行
- Polish 的 T041–T044 可并行

---

## Parallel Example: User Story 1

```bash
# 四个测试文件同时写：
Task: "写 test/paste.test.mjs（粘贴形态与缺项提示）"
Task: "写 test/session.test.mjs（会话存储与权限）"
Task: "写 test/upstream.test.mjs（US1 范围：头重建/体白名单/流式直通）"
Task: "写 test/hooks.test.mjs（US1 范围：登录方法契约）"

# 实现按依赖串行：T020 → T021 → T022 → T023 → T024
```

## Parallel Example: Phase 2

```bash
Task: "实现 lib/i18n.mjs"
Task: "实现 lib/url.mjs"
Task: "实现 lib/errors.mjs"
Task: "实现 test/helpers/fake-upstream.mjs"
Task: "实现 test/helpers/host-login-contract.mjs"
# 之后：scripts/check-guardrails.mjs → test/guardrails.test.mjs
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 Setup
2. Phase 2 Foundational（阻塞项）
3. Phase 3 US1
4. **停下验证**：quickstart.md V1（真实校园登录 + 一次对话）+ `npm test`
5. 可交付/演示

### Incremental Delivery

1. Setup + Foundational → 基础设施就绪
2. US1 → 独立验证 → MVP
3. US2 → 独立验证（会话失效与重登）
4. US3 → 独立验证（模型同步与图片拒绝）
5. US4 → 独立验证（状态卡片）
6. US5 → 独立验证（清理）
7. Polish → 文档、实测、发布、市场 PR

### Parallel Team Strategy

- 团队共同完成 Setup + Foundational
- 之后建议单人按 P1 → P1 → P2 → P2 → P3 顺序推进（故事共享 `index.mjs` 与 `lib/upstream.mjs`，并行会产生同文件冲突）；如需并行，可把 US3 的 `lib/models.mjs` 与 US4 的 `lib/usage.mjs` 交给不同人先行实现，最后统一接线 `index.mjs`

---

## Notes

- `[P]` = 不同文件、无未完成依赖
- `[Story]` 标签把任务映射到具体用户故事，便于追溯
- 每个故事都应可独立完成与验证
- 实现前确认对应测试失败
- 每完成一个任务或逻辑组就提交
- 可在任意 Checkpoint 停下独立验证
- 避免：含糊任务、同文件冲突、破坏故事独立性的跨故事依赖
- 约束引用规则：字段约束以 `data-model.md` 的 `Entity.field` 为准，任务描述里只引用、不复述；任务特有的新增或收窄必须写明且不得与规范定义冲突
