# Contract: 校园上游 HTTP 契约（WebVPN → ChatUJN）

**Feature**: `001-ujn-web-plugin` | **Date**: 2026-12-14

事实来源：`userzbb/UJN_LLM_WebUI_API`（`ujn_webvpn.py`、`build_litellm_config.py`、`run.ps1`、`docs/superpowers/plans/*`、`tests/test_jwt.py`）。上游 = Open WebUI v0.5.16 + vLLM，只提供 OpenAI Chat Completions。

---

## 1. URL

| 项 | 值 |
|----|----|
| Origin | `https://webvpn.ujn.edu.cn` |
| 路径段 `<seg>`（主机 `chat.ujn.edu.cn`） | `77726476706e69737468656265737421f3ff40886925625e300d8db9d6562d`（= `hex("wrdvpnisthebest!" ‖ AES-128-CTR(key=iv=同串, "chat.ujn.edu.cn"))`；非凭据，所有用户相同） |
| 应用入口（登录页） | `https://webvpn.ujn.edu.cn/https/<seg>/`（结尾斜杠必需） |
| api base | `https://webvpn.ujn.edu.cn/https/<seg>/api` |
| 模型列表 | `GET <apiBase>/models?vpn-12-o2-chat.ujn.edu.cn` |
| 对话 | `POST <apiBase>/chat/completions?vpn-12-o2-chat.ujn.edu.cn` |

**硬规则**：路径必须在 query string **之前**（WebVPN 按路径路由；query 在前 → 405，在后 → 200）。query 是裸标记 `vpn-12-o2-chat.ujn.edu.cn`，不含 `?`/`&`/`=`。

## 2. 请求头（插件重建，丢弃 Magpie/SDK 的一切其他头）

```
Cookie: <粘贴的 WebVPN 会话 Cookie 串；必须含 wengine_vpn_ticketwebvpn_ujn_edu_cn；保留 token= 无害>
Authorization: Bearer <ChatUJN 登录令牌>
Origin: https://webvpn.ujn.edu.cn
Referer: https://webvpn.ujn.edu.cn/
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0
Accept: application/json
Accept-Language: zh-CN,zh;q=0.9,en;q=0.8
Content-Type: application/json   (仅 POST)
```

Cookie 与 Bearer **缺一不可**：只给 Cookie → `403 Not authenticated`；只给 Bearer → 302 跳登录。

## 3. `GET /api/models`

- 认证：同 §2。
- 响应：`200 {"data": [ { "id": string, "max_model_len": number | 缺失, … } ]}`，顺序保留。
- 不跟随重定向：登录被弹回时表现为 **302**。

## 4. `POST /api/chat/completions`

**请求体白名单**（其余字段一律删除，**必须删 `reasoning_effort`**）：

`model`, `messages`, `stream`, `max_tokens`, `tools`, `tool_choice`, `temperature`, `stop`, `stream_options`

- `model`：原样透传上游 id（可含 `/`，如 `/models/Qwen3.8-Flash-Next`）；**不得加 `[1M]` 等任何后缀**（非 Claude Code 的后缀 → 400）。
- `messages[].content`：仅文本；出现 `image_url` 等非文本部件 → 插件直接 400（上游 `input_modalities` 只有 `text`）。
- `reasoning_effort` 必删：上游挑食（`deepseek-v41-flash` 拒绝 `medium`，dict 形状直接 400）。
- 工具调用：上游原生返回 `tool_calls`，支持并行与 `tool_choice` 的 `auto`/`any`/指定工具，无需任何改写。

**响应**：SSE 流式（chunked，首字约 1 s）；推理内容在 `reasoning` 或 `reasoning_content` 字段（两种都接受）；工具参数增量分片（`index` 分片）。插件原样透传状态码、头与响应体流，剥离 `content-encoding` / `content-length`。

## 5. 失败分类（必须读**原始响应体**，不能读解析后的文本）

| 上游信号 | 分类 | 插件返回给 Magpie |
|---|---|---|
| `302`（跳登录） | 会话失效 | `401` + `X-Magpie-Sign-In: expired` |
| `401` | 会话失效 | `401` + `X-Magpie-Sign-In: expired` |
| `403` `Not authenticated` | 会话失效 | `401` + `X-Magpie-Sign-In: expired` |
| `5xx` 且原始响应体含 `<!DOCTYPE html` | 会话失效（应用层返回登录页） | `401` + `X-Magpie-Sign-In: expired` |
| `400`（`Model not found`、`System message must be at the beginning.` 等） | 模型/请求问题 | 原样 `400` + 上游错误体，**不**标记失效 |
| `429` | 校园侧限流 | 原样 `429`，不标记失效 |
| 无状态码（连接失败 / 超时） | 无法连接校园服务 | `502`（超时 `504`）+ 私有不可达头，不标记失效 |
| 请求含非文本内容部件 | 不支持 | `400` "该模型不支持图片输入" |

不重试：上游约 3% 间歇性 400，重试只会放大校园侧压力。

## 6. 传输约束

- `redirect: 'manual'`（绝不跟随登录跳转）。
- 超时默认 570 s，与调用方 `signal` 合并；超时 → `504`。
- 校园网直连（教育网 0.2 s）；系统代理需对 `.ujn.edu.cn` 绕过，否则可能 500/连接失败——不可达时提示里要提到检查代理。
- 不监听端口、不派生进程。
