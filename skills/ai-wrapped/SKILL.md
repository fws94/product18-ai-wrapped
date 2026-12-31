---
name: ai-wrapped
description: 从用户本机的 Claude Code 日志生成离线中文 AI 年终报告、分享卡片和配文。用于用户明确要求生成个人年度回顾时。当前仅支持 Claude Code。
---

# AI 年终报告

用户要求生成个人年报时，在本机打开独立预览窗口，由用户调整分享内容并确认保存。仅需要环境检查时把 `generate` 换成 `doctor`。在 macOS 和 Linux 上，从本技能目录运行以下启动脚本。

```sh
./run.sh generate
```

脚本会在 Node 加载模块前清除可能打印本机路径的调试设置。请勿绕过脚本直接启动 Node。其他平台通过宿主进程 API 启动时，先从子进程的环境副本中删除 `NODE_DEBUG`、`NODE_DEBUG_NATIVE` 和 `NODE_OPTIONS`，再启动 `node` 并传入 `run.mjs` 与命令参数。不要读取或打印这些变量的值。

保留用户指定的 `--year YYYY`、`--tz Asia/Shanghai` 等选项。只有用户要求时才传入 `--input`、`--output` 或 `--allow-mini-card`。隐私开关有 `--hide-exact-dates`、`--hide-late-night-time`、`--hide-topics`、`--hide-catchphrases`。不要自动切换到独立 CLI 或替用户确认。

只根据单行 JSON 回执报告结果。不要打开或展示用户的日志、工作目录、预览、配文或成品。不要调用模型分析日志，也不要自动发布内容。

- `ok` 表示当前命令执行成功。生成后提醒用户在本机查看保存目录。
- `cancelled` 表示用户已取消，停止处理。
- `insufficient_data` 表示没有可归入目标年份的有效提问，可提示核对年份、时区和日志保留期。
- `low_sample` 表示未满 3 个活跃日或 10 次提问。可告知用户能单独选择轻记录卡。
- `diagnostics_enabled` 表示 Node 启动时仍启用了子进程调试，程序已提前退出。请核对宿主是否使用了上述启动方式。
- `local_ui_unavailable` 表示本地窗口不可用。请用户在独立终端运行 `node bin/ai-wrapped.mjs generate --caller cli --ui terminal`，保留其指定的年份和隐私选项。
- 其他错误只解释错误码对应的操作，例如检查本机依赖、输入权限、隐私开关或选择仓库外的新目录。不要返回调试转储。
