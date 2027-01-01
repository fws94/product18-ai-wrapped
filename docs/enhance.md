# 可选的 AI 润色

默认使用本地模板。回信需要至少 14 个活跃日、50 次有效提问。选择 AI 润色时请使用独立窗口。下面的命令需要先按[快速开始](../README.md)构建项目。

## 选择接收方

**OpenAI 云端**使用专用环境变量 `AI_WRAPPED_OPENAI_API_KEY`，不会读取通用的 `OPENAI_API_KEY`。请在受信任的终端或密钥管理工具中配置，避免在命令、聊天框和预览素材中粘贴密钥。

```sh
node bin/ai-wrapped.mjs generate --caller cli --ai-enhanced --provider openai --model gpt-4o-mini
```

确认后，程序向 [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 官方端点发送一次请求，可能产生费用。密钥仅放在该请求的认证头中。只接受普通 GPT-4o、GPT-4.1、GPT-5 系列文本模型名，可带 mini、nano 或日期版本。排除[专用搜索模型](https://developers.openai.com/api/docs/guides/tools-web-search)。服务不支持空工具列表、JSON 回复或其他必需参数时，程序会使用本地模板，不会自动改写请求重试。

**本机 Ollama** 需要先安装并运行已关闭云功能的服务，准备好本机权重。按 [Ollama 说明](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) 设置服务端 `OLLAMA_NO_CLOUD=1` 或 `disable_ollama_cloud` 后重启服务。下面的示例假设本机已有对应的模型。

```sh
node bin/ai-wrapped.mjs generate --caller cli --ai-enhanced --provider ollama --model qwen3:8b
```

程序只访问 `127.0.0.1:11434`。在展示请求前和批准后，程序分别通过 [Ollama 的状态接口](https://github.com/ollama/ollama/blob/main/server/routes.go)核对 `/api/status` 中的 `cloud.disabled`，通过 [模型清单](https://docs.ollama.com/api/tags)和[模型信息](https://docs.ollama.com/api/show)核对名称、摘要、权重信息、文本能力、远程标记和预置消息。校验请求只涉及服务状态和模型元数据，不含报告素材。程序不会拉取模型，也不会通过试发提问来判断是否离线。

若版本缺少这些字段、含云模型标记、内置历史消息，或审批期间模型摘要发生变化，程序不会向该模型发送素材。校验依赖本机服务如实返回信息，请仅连接自己信任的 Ollama 服务。

## 先确认发送，再确认保存

1. **核对发送内容**。第一扇窗口列出接收方、完整地址、模型、本机校验结果、固定指令、可编辑素材、请求体 SHA-256 和可展开的完整 JSON。修改素材、模型或提供方后，先更新请求，再确认发送。点击「不发送，用本地模板」或在确认前关闭窗口，仍可在下一步审阅本地年报。
2. **核对成品**。第二扇窗口用于检查卡片、配文和隐私选项。取消保存不会撤回已经发出的请求。即使请求失败、回复格式不符或内容校验未通过而使用了模板，已发出的请求仍可能产生费用。

固定指令和一次性随机标记包围的统计素材构成全部两条消息，`tools` 为空。每次更新都会重新生成标记和摘要。发送前对照用户刚确认的内容及私有运行目录中的 `frozen_request.json`，原样使用同一份序列化数据。文件在本次交互后删除，异常退出后可使用 `clean` 清理。请求体上限为 3,000 个 UTF-8 字节，最多请求 800 个输出 Token。实际分词与服务端开销因模型而异。

隐私检查会拦截常见凭据、路径、链接、联系方式和 `--redact-terms` 命中的词。它不能识别所有身份线索或验证每句话的语义。请在发送前核对素材，在保存前核对事实。

## 本地验证

```sh
npm run build
node --test test/enhance.test.mjs
```

测试通过离线浏览器操作两次确认，用本机临时 HTTP 接收器捕获合成请求。它检查取消、直接批准、编辑和切换接收方、云模型拒发、摘要变化、敏感信息拦截、异常响应和拒绝润色后导出。测试不使用真实模型或个人日志。
