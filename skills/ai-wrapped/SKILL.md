---
name: ai-wrapped
description: 从用户指定的本机工具日志或聊天导出包生成中文 AI 年终报告、分享卡片和配文。用户明确要求生成个人回顾时使用，默认在本机离线完成。
---

# AI 年终报告

用户要求生成个人年报时，在本机打开独立预览窗口，由用户自己核对内容、调整隐私选项并确认保存。需要已安装依赖并构建项目。仅检查运行环境时，把 `generate` 换成 `doctor`。

在 macOS 和 Linux 上，从本技能目录运行以下脚本。

```sh
./run.sh generate
```

脚本在 Node 加载模块前清除可能打印本机路径的调试设置。其他平台通过进程 API 启动时，先从子进程的环境副本中删除 `NODE_DEBUG`、`NODE_DEBUG_NATIVE`、`NODE_OPTIONS`，再启动 `node` 并逐项传入 `run.mjs` 和命令参数。不要读取或打印这些变量的值。

- 默认检查 Claude Code、Codex、Gemini CLI、Antigravity 和 Cursor。用户指定客户端时保留范围，例如 `--sources claude-code,codex`。仅导入指定的聊天导出、日志或目录时改用 `--input`，可重复传入。两组参数互斥。不要自行浏览或解压对话。
- 保留用户指定的 `--year`、`--tz`、`--tone`、`--output` 和隐私选项。可用 `--hide-exact-dates`、`--hide-late-night-time`、`--hide-topics`、`--hide-catchphrases`。仅在用户选择时启用 `--allow-mini-card`。默认小红书版，`--platform clean` 移除署名。朋友圈版需用户指定实际部署的公开落地页 `--platform wechat --landing-url HTTPS地址`。
- 默认使用本地模板。仅在用户明确要求 AI 增强时传入 `--ai-enhanced` 及其选择的 `--provider` 和 `--model`。不要索取、读取或传递密钥。由用户在独立窗口确认接收方和冻结请求，随后另行确认成品。不要用宿主模型代替增强请求。
- 只根据单行 JSON 回执报告结果。不要打开或展示日志、运行目录、预览、配文或成品。不要替用户确认、切换至独立 CLI、绕过预览或自动发布。

`ok` 表示命令成功。生成后提醒用户在本机查看保存目录。`cancelled` 表示取消，停止处理。`insufficient_data` 提示核对年份、时区、日志保留期或导出格式。`low_sample` 表示未满 3 个活跃日或 10 次提问，可告知用户有轻记录卡选项。

`diagnostics_enabled` 提示核对启动脚本或子进程环境。`local_ui_unavailable` 时提示用户在独立终端运行 `node bin/ai-wrapped.mjs generate --caller cli --ui terminal`，保留其输入范围、年份和隐私选项。终端模式仅支持本地模板。其他错误只解释固定错误码对应的操作，不展示调试信息。
