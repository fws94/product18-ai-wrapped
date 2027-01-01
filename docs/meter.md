# 工具日志与用量折算

## 选择数据源

需要先按[快速开始](../README.md)安装依赖并构建。以下命令只扫描选中的本地客户端。

```sh
node bin/ai-wrapped.mjs generate --caller cli --year 2026 --tz Asia/Shanghai \
  --sources codex,gemini-cli,cursor
```

只处理指定文件时改用 `--input`。可重复传入，支持混合导入。下面的示例需要替换成本机实际文件名。

```sh
node bin/ai-wrapped.mjs generate --caller cli --year 2026 \
  --input ./exports/conversations.json --input ./exports/responses.jsonl
```

| 数据源 | 读取范围 | 统计方式 |
| --- | --- | --- |
| Codex | `$CODEX_HOME`，默认 `~/.codex` 的 `sessions` 和 `archived_sessions` | 递归读取 `rollout-*.jsonl` 及其 `.zst`、`.gz` 压缩版。在同一配置目录内先归并会话副本，再按相邻累计快照的差额归年。相同用量的独立会话分别计入 |
| Gemini CLI | `$GEMINI_CLI_HOME`，默认 `~/.gemini` 下的 `tmp/*/chats` | 支持追加式 JSONL 和不超过 32 MiB 的旧版单体 `session-*.json`。重放同一 ID 的补录和内容修订，回退或移除的消息不计入对话，已发生的调用仍计费。嵌套会话的委派指令不计为用户提问 |
| Cursor（实验性） | 当前系统 Cursor 用户目录下的 `globalStorage` 和 `workspaceStorage` | 用 SQLite 只读事务读取 `state.vscdb` 中 `cursorDiskKV` 的可识别对话。保留同目录 WAL，在事务开始时读取已提交记录，跳过超过 4 MiB 的值。锁等待上限 1.5 秒。取不到一致视图时将该库标为读取失败 |
| API 响应 | 显式指定的 JSONL，每行一条已完成的原始响应 | 通过 OpenAI 的 `object`、Anthropic 的 `type` 和 Gemini 的 `usageMetadata` 区分协议。用非空请求或响应 ID 去重，不按相邻请求差分。仅贡献遥测，单独导入这些响应不会达到有效提问门槛 |

- Codex 有 UI 消息事件时，优先采用该轮的可见事件，旧格式退回 `response_item`。分叉使用显式父引用、已有基线或带时间戳的消息和快照前缀。缺少父日志及分叉信息时无法可靠还原继承量。仅有总量的记录保留在总吞吐中，不拆分输入、输出或费用。计数器回退不产生负数，回到先前累计值以前不增加用量。
- Gemini 的补录、修订和回退规则参考[客户端重放逻辑](https://github.com/google-gemini/gemini-cli/blob/4b0312ccb8e66991d2d927894b1baf2eaf4c3268/packages/core/src/services/chatRecordingService.ts#L304-L413)。父记录用 `includedSubagentSessionIds` 明示汇总子会话时，跳过这些子会话的重复用量。Gemini 统计若无法用总量校验思考或工具输入的归属，就跳过该条异常用量。
- API 时间来自响应的原生时间字段或同层的 `timestamp`。只接受带时区的 ISO 时间、Unix 秒或毫秒。未标时间的响应不计入任何一年的用量。各来源独立去重，避免将同一物理调用同时作为客户端日志和 API 响应导入。
- 对话文件可能经过清理、截断或版本迁移。报告以实际可读记录为准。客户端的私有字段变化、新模型或自定义端点都可能使统计不完整。

## 怎样读参考费用

[离线价格目录](../assets/pricing_catalog.json)保存核对日期、模型别名、分档费率和来源网址。估算统一采用标准文本 API 的美元单价，按每次可识别请求的输入量选取适用的长上下文档。它不还原个人订阅、实际付款、历史调价、加速档、批量折扣、工具费用、缓存存储时长、音视频附加费或税费。不换算人民币，汇率和汇率日期保留为空。

1. [OpenAI](https://developers.openai.com/api/docs/pricing) 输入总数包含缓存读取和写入，输出已包含推理。按[写入时长字段](https://developers.openai.com/api/docs/guides/prompt-caching)分别处理 30 分钟和 12 小时写入。Codex 以[客户端快照字段](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs)为准。
2. [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) 普通输入、缓存读取、5 分钟和 1 小时写入各自计量。[Gemini](https://ai.google.dev/gemini-api/docs/pricing) 只折算已收录模型的可确认文本分量。
3. 价格覆盖率按可定价 Token 占全部遥测 Token 的比例计算。未收录模型、无法归档的多档写入、只有总量而没有分项的快照都留在分母。低于 50% 时隐藏金额。聊天导出字数和使用自述不参与任何费用计算。

## 验证

```sh
npm run build
node --test test/meter.test.mjs test/codex.test.mjs test/editors.test.mjs
node scripts/bench-codex.mjs
```

最后一条命令生成解压后约 500 MiB 的合成 Codex 归档，包含工具结果、提问、回复和计数快照。输出压缩字节数、峰值常驻内存和耗时。内存取决于记录数量及组成，保留的结构化事实越多，内存需求越高。

可另行运行 `node scripts/bench-cursor.mjs` 验证大型 SQLite 库。该命令要求系统临时目录有超过 20 GiB 可用空间，创建约 10 GiB 的临时合成数据库，核对 WAL 已提交行、未提交行、原库完整性和大字段过滤。两个脚本都在退出时清理临时文件，不访问本机客户端日志。
