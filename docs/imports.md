# 网页导出与 Antigravity 导入

在独立终端使用 `--input` 明确选择一个或多个导出包、目录或文件。示例中的路径和年份请换成自己的值。指定输入后，不再查找默认客户端目录。

```sh
node bin/ai-wrapped.mjs generate --caller cli --year 2026 --tz Asia/Shanghai \
  --input "$HOME/Downloads/chatgpt.zip" --input "$HOME/Downloads/claude/conversations.json"
```

## ChatGPT 与 Claude 网页版

- 可以直接给 ZIP、解压目录或 JSON。只传入一个 `conversations-000.json` 分片时，同目录所有三位编号分片会按顺序一起读取。单独给出 `conversations.json` 时，只读这个会话文件。账号归组优先参考同目录或 ZIP 内的 `user.json` / `users.json` 单用户 ID，缺少标识时按选中的输入目录归组。多次导出的备份如果没有账号元数据，建议将同一账号的 ZIP 放在同一个目录下导入。
- 两个平台的导出文件可能同名。ChatGPT 按 `mapping` 和会话时间或当前节点识别，沿 `current_node` 回溯到根。缺少当前节点时，只接受有唯一叶子的树。遇到重复导出且分支发生变化，优先使用更新时间较新的版本。循环或无法确定当前分支的记录会提示格式问题。
- Claude 网页版按 `uuid`、`created_at` 和 `chat_messages` 中的人类或助手消息识别。普通网页导出只按可见文字和提问次数统计。工具返回、明确标记为隐藏的消息和模型内部推理不计入可见字数。
- 相同账号下的会话、消息、父节点、时间和内容指纹共同参与去重。连续两次发送“继续”会保留两次。文件缺少会话或消息标识时，修改过的备份可能无法与旧版完整对齐。

## DeepSeek、Kimi、豆包与通用格式

支持 [DeepSeek 导出示例](https://github.com/Tsunamistr/deepseek-viewer)中的 `mapping` 树与 `message.fragments` 中的 `REQUEST`、`RESPONSE`，跳过 `THINK`。ZIP 内可识别 `chat_sessions/*.json`。其他格式可以在本机整理为以下 UTF-8 JSON，一个文件可包含多组会话。平台名支持 `DeepSeek`、`Kimi`、`豆包` 或 `Doubao`，没有匹配的平台名时归入「对话导出」。不同应用版本的私有格式未逐一验证。

```json
[
  {
    "platform": "Kimi",
    "id": "example-1",
    "messages": [
      {"role": "user", "id": "u1", "timestamp": "2026-05-04T13:00:00+08:00", "content": "请帮我梳理计划"},
      {"role": "assistant", "id": "a1", "timestamp": "2026-05-04T13:00:01+08:00", "content": "先列出目标。"}
    ]
  }
]
```

也可以导入带角色的 TXT 或 Markdown，一份文件视作一次会话。每条消息开始时用方括号标出时间，换行可接着写正文。此类输入会标记为低可信度。重复导入字节完全相同的文件只统计一次。

```text
平台：豆包
[2026-05-04T13:00:00+08:00] 用户：请帮我梳理计划
[2026-05-04T13:00:01+08:00] 助手：先列出目标。
```

按消息本身的时间归年，建议使用带时区的 ISO 8601 时间。JSON 也接受 Unix 秒或毫秒时间戳。无有效时间的消息只计入缺失提示，不能用会话创建时间推断所有消息的年份。

## Antigravity

可使用 `--sources antigravity` 扫描默认位置，或用 `--input` 指定自己的 `brain` 目录或单份 `transcript.jsonl`。支持 [Antigravity 文档](https://antigravity.google/docs/hooks/)中的 `<会话>/.system_generated/logs/transcript.jsonl` 结构。记录标记了 `truncated_fields` 时，按物理行号检查同目录的 `transcript_full.jsonl`，仅在步骤类型和编号匹配时补全。完整行缺失或错位时保留短版并记录缺档。优先从 `USER_INPUT` 的 `<USER_REQUEST>` 提取问题，`PLANNER_RESPONSE` 的工具调用单独计数。仅在能够识别协议和用量语义时纳入真实遥测。不同版本的字段可参考[社区日志样例](https://jazzyalex.github.io/agent-sessions/guides/antigravity-cli-local-history.html)。

## 读取边界与复现

ZIP 只流式读取匹配的 JSON 成员和少量账号元数据，不解压落盘。单个 ZIP 最多处理 4,096 个对话成员，声明的未压缩对话数据合计上限为 4 GiB。单条 JSON 会话上限为 16 Mi 个 UTF-16 代码单元，嵌套深度上限为 512。文件损坏、加密、无法识别或超限时，其他可识别的输入仍可生成报告，请核对本地预览中的读取提示。

```sh
npm run build
node --test test/exports.test.mjs
node scripts/bench-exports.mjs
```

性能脚本在临时目录生成 64 个分片、约 517 MiB 未压缩数据，使用独立进程核对 131,072 条合成消息与解析峰值 RSS，结束后移除测试 ZIP。测试覆盖这组消息长度和条数，实际内存随消息数量及单条长度变化。
