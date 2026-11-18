# 模型接入 / Model connections

0.3.5 支持三个独立协议，配置会用于连接检查和实际 DSH 任务。配置入口为“设置 → 模型”；支持中英文。

| 界面选项                       | DSH API              | 原生生成端点        | 常用基础地址                |
| ------------------------------ | -------------------- | ------------------- | --------------------------- |
| OpenAI 兼容 · Chat Completions | `openai-completions` | `/chat/completions` | `https://api.openai.com/v1` |
| OpenAI Responses               | `openai-responses`   | `/responses`        | `https://api.openai.com/v1` |
| Claude · Messages              | `anthropic-messages` | `/v1/messages`      | `https://api.anthropic.com` |

OpenAI、Claude、Ollama 和 LM Studio 提供地址快捷选择，所有基础地址均可编辑。保留网关路径前缀；允许完整生成端点作为输入，保存时归一到基础地址。地址栏不接受内嵌用户名、密码或查询参数；认证填写在密钥／请求头中。本版不提供 OAuth、Gemini 协议或任意 JavaScript 请求转换。

## 配置与识别

- API Key 可以留空，用于无需认证的本地服务；每条自定义请求头可独立启用或移除，最多 20 条。自定义头覆盖同名的自动认证头，可供网关认证使用。重复名称按大小写不敏感校验，禁止换行与传输层管理字段。
- “识别模型”通过当前协议的 `/models` 端点，携带当前密钥和启用的请求头。支持 Claude 分页。列表不支持或不完整时可手动输入模型 ID。
- 只有接口明确返回时才采用图片和上下文能力，不根据模型名称猜测。缺少元数据时保留人工设置。可设置上下文长度和最大输出 token。
- “检查连接”请求一条具有随机参数的合成请求，分别解析三个协议的原生返回。连接通过时提示可用；图片输入另行确认。检查不会操作手机。修改协议、地址、模型或认证后，原检查结果失效。

## 密钥、存储与运行

使用现有系统加密库保存 API Key 和所有请求头值。渲染器只收到已保存标记，编辑时留空保留、填写新值替换；清除已有密钥有独立选项，移除请求头会删除该条密文。保存失败会回滚模型与默认选择。任务的公开快照和导出不含密文或请求头值。

任务提交会冻结模型配置。运行时启动随机令牌认证的 `127.0.0.1` HTTP 转发器，将真实认证留在宿主内存。DSH 补丁和子进程仅收到临时本地令牌。转发器保留协议、SSE 字节和 SDK 查询参数，不转换消息；原生 DSH／pi-ai 适配器处理图片、流式响应和工具循环。停止时终止转发连接。

重定向不会自动携带凭据到另一地址；请填写最终服务地址。HTTP 错误显示状态及恢复建议，不透传可能包含认证信息的上游错误正文。

## 参考与采用范围

2026-11-05 查阅的主要材料：

- [OpenCode providers](https://opencode.ai/docs/providers)：采用分离协议、地址、凭据、请求头与模型属性的组织方式，保留兼容服务的手动入口。未引入 OpenCode 运行时。
- [Mika](https://github.com/wangzan101/Mika) 的模型接入文档：参考自定义协议、认证后拉取列表、手动 ID 回退及能力显式配置。上游代码和归档不随本仓库分发。
- [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) 与 [流式响应](https://developers.openai.com/api/docs/guides/streaming-responses)：直接使用原生 Responses 结构与 SSE，通过现有 DSH 适配器执行。
- [Claude Messages](https://platform.claude.com/docs/en/api/messages/create) 与 [Models](https://platform.claude.com/docs/en/api/models/list)：使用原生工具 schema、认证和模型分页。版本默认沿用已安装 SDK 的兼容值，网关可用自定义头覆盖。
- 固定安装的 `@deepseek-ai/dsh-llm-pi-ai` 0.2.1-rc.5 与 `@earendil-works/pi-ai` 类型／实现：确认本项目实际可用的三个 API、能力和流式适配方式。

## 原文件媒体读取

模型编辑器中的“原始音视频输入”默认未配置；不按模型名推断能力。`openai-audio` 使用 Chat Completions 的 `input_audio`，只发送 WAV／MP3 原件。`gemini` 在同一服务地址去掉末尾 `/openai`，调用 `/models/<原模型 ID>:generateContent`，将完整音视频原件放入 `inlineData`；标准密钥使用 `x-goog-api-key`，用户自定义认证头仍保留。主任务的模型 ID、配置和密文凭据在提交时固定，不调用替代 OCR、ASR 或其他模型。

三种既有协议都支持视觉模型原图读取；大图由同一主模型的独立原件请求读取，普通图片直接进入现有 DSH 对话。音视频原件请求的结果经 MCP 返回执行中的主模型；主模型可以继续针对原件追问。每次结果包含源文件 ID、SHA256、完整提交的字节数、处理结果是否截断及来源。完整提交不证明供应商没有内部采样或模型已识别全部信息。结果被截断时不会作为完整结果缓存。

服务请求使用现有认证解析、手动重定向策略、响应大小限制与任务取消信号。凭据不进入 DSH 补丁、媒体文件元数据或结果。单文件沿用 32 MB 上限；不支持格式、超限、大图自动附加受限时均明确提示，不静默改变原件。Gemini 兼容网关必须在同域同时提供原生接口；此设置不会猜测另一个域名或转发凭据到重定向地址。

接口依据：[OpenAI 音频输入](https://developers.openai.com/api/docs/guides/audio-chat-completions)、[Gemini OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai)、[Gemini 原生视频输入](https://ai.google.dev/gemini-api/docs/generate-content/video-understanding)。本地合成接口验收不代表真实云账号或模型识别质量通过。

## 既有协议验证

`tests/unit/model-profiles.test.mjs` 覆盖协议结构、认证、多个请求头、保留与清除、密文边界、分页、重定向、运行时标识和保存回滚。`tests/acceptance/harness/providers.mjs` 用实际 DSH SDK 对本地三个协议服务完成两次请求、一次连接检查及图片传输，不使用真实云账号或手机。

`KAKA_TEST_MODELS=1` 可在 `tests/acceptance/ui/run.mjs` 中开启独立模型窗口验收，使用真实打包程序、IPC、系统加密和本地 HTTP；覆盖两种语言、深浅色、1440×900／1080×720／860×640、存储保留、异步过期结果和错误状态。协议 fixture 不代表真实 OpenAI／Claude 账号、网关额度或各模型能力已验收。真实模型检查仅使用明确记录的合成 Skill／会话流程，不扩大为手机业务验收。

English usage is included in the app's [English help](help.en.md). Protocol fixtures validate the installed native SDK, renderer, IPC and encrypted storage; they are not cloud-account or phone acceptance.
