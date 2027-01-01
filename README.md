# AI Wrapped · 我的 AI 年终报告

把分散在本机工具和聊天导出包里的记录，做成一组中文年报。先在独立窗口核对卡片、分享配文和隐私选项，确认后保存 **3–8 张 1080 × 1440 PNG** 和两份配文。默认在本机离线统计、写作和渲染，无需模型密钥，程序不会自动发布。

![内置合成数据生成的八张年报卡片](docs/v2-sample.jpg)

## 先看样例

需要 Node.js 22.16 或更高版本，以及 Chrome、Edge 或 Playwright Chromium。首次安装依赖需要联网或可用的 npm 缓存。在项目目录运行以下命令。

```sh
npm ci
npm run build
npm run doctor
npm run demo -- --year 2026 --tz Asia/Shanghai --preview
```

`doctor` 和 `demo` 只用内置合成数据。去掉 `--preview` 可以直接保存样例。若没有可用浏览器，可在联网时运行 `npx --no-install playwright-core install chromium`。生成报告时不会下载浏览器或字体。

## 选择要统计的来源

**指定客户端**。用逗号选择一个或多个来源。省略 `--sources` 和 `--input` 时，会查找本机 Claude Code、Codex、Gemini CLI、Antigravity 和 Cursor 的默认目录。只想处理一个客户端时，请明确指定。

```sh
node bin/ai-wrapped.mjs generate --caller cli --sources claude-code,codex \
  --year 2026 --tz Asia/Shanghai
```

**指定文件或目录**。可重复传入 `--input`，此时不扫描默认位置，不能同时使用 `--sources`。将下方路径替换为自己的导出包或日志路径。

```sh
node bin/ai-wrapped.mjs generate --caller cli \
  --input "$HOME/Downloads/chatgpt.zip" --input "$HOME/.claude/projects" \
  --year 2026 --hide-exact-dates --hide-late-night-time
```

| 来源 | 读取范围 |
| --- | --- |
| Claude Code | `--sources claude-code`。优先读取 `$CLAUDE_CONFIG_DIR/projects`，否则检查 XDG 配置和历史目录。预览显示清理周期设置或 30 天默认值 |
| Codex | `--sources codex`。会话、归档、Zstandard 和 gzip 压缩日志，按会话去重并扣除可识别的分叉基线 |
| Gemini CLI | `--sources gemini-cli`。JSONL、旧 JSON、补录、回退和嵌套子会话 |
| Antigravity | `--sources antigravity`。读取 `brain` 下的会话日志。可用 `ANTIGRAVITY_APP_DATA_DIR` 指向包含 `brain` 的目录 |
| Cursor（实验性） | `--sources cursor`。通过 SQLite 只读事务读取实时库中可识别的对话，包含已提交的 WAL 记录 |
| ChatGPT、Claude 网页版 | `--input` 导入 ZIP、单个 JSON 或解压目录。按内容识别同名文件，自动合并编号分片。ChatGPT 只统计当前分支的对话 |
| DeepSeek、Kimi、豆包 | 支持 DeepSeek 消息树、带角色和时间的通用 JSON、Markdown、TXT。可在预览中补充一个常用平台，自述单独标注 |
| API 响应 | `--input` 指定原始响应 JSONL，只贡献遥测。不要与记录了同一物理调用的客户端日志重复导入 |

具体格式、归组和限制见[导出与 Antigravity](docs/imports.md)、[客户端与计量](docs/meter.md)。部分输入损坏时，预览会提示缺档。程序无法从首尾日期判断中间是否有遗漏。

## 这份报告里有什么

按目标时区逐条归年。默认使用系统时区，1–2 月回顾上一年，其余月份回顾当年。仅活跃分支上有有效时间的真人提问决定活动天数，工具返回、系统上下文、子代理内部对话和明确标记的重复提问均排除。

至少 **3 个活跃日且 10 次提问**才有完整报告。样本少于该门槛时，`--allow-mini-card` 可单独生成一张轻记录卡。零提问时不出图。

| 卡片 | 解锁条件 |
| --- | --- |
| P1 年度封面、P2 互动账单、P8 人格封底 | 达到基础门槛。无用量时按可见字数统计。人格取自四种气质与八种提问习惯的组合，仅供趣味回顾 |
| P3 日常或深夜陪伴 | ≥7 个活跃日且 ≥20 次提问 |
| P4 人机脾气 | ≥30 次提问。仅展示白名单中出现至少三次的开场白 |
| P5 搭档版图 | ≥2 个模型或平台、≥20 次工具事件、≥50 次可分类提问，满足任意一项 |
| P6 时间演变 | 有效提问跨度 ≥60 天，并有记录落在至少两个季度或三个月份 |
| P7 年度回信 | ≥14 个活跃日且 ≥50 次提问。离线也能生成。可用 `--tone literary`、`playful`、`factual` 选择文艺、调侃、纪实文风 |

账单只合计真实遥测。参考美元费用使用[离线公开价目表](assets/pricing_catalog.json)，按可定价 Token 数计算覆盖率，低于 50% 时隐藏金额。文本字数、自述均不折算成 API 用量。跨来源的模型比较默认分开显示，只有确认了可比的共同区间才会合并。[统计说明](docs/v2.md)包含覆盖清单和本地补充词表示例。

## 分享前确认

- 预览里可以改封面词、改回信结尾、选择隐藏项。编辑后先看新预览，再确认保存。关闭确认窗口即取消。使用 `--keyword 推敲` 可指定封面词，传入 `--hide-exact-dates`、`--hide-late-night-time`、`--hide-topics`、`--hide-catchphrases` 会锁定相应隐藏项。
- `--redact-terms "名称,代号"` 可重复传入。成品文字命中敏感格式或屏蔽词时阻止导出。终端参数可能进入命令历史，请自行检查画面中的日期、身份线索和自定义文字。
- 默认 `--platform xhs` 只留刊号。`--platform clean` 移除项目署名。`--platform wechat --landing-url https://wrapped.example/zh/` 需替换为实际部署的 HTTPS 地址，仅在 P8 嵌入二维码。[中文落地页与发布准备](docs/release.md)说明了部署和扫码验收方式。
- 默认保存到 `~/Downloads/ai-wrapped-YYYY/`，重名另选目录。`--output` 需要空目录或新目录，默认拒绝写入 Git 仓库。独立 CLI 的 `--ui terminal` 可在交互终端查看文字预览，仍需本地浏览器渲染。
- **可选 AI 增强**需显式添加 `--ai-enhanced` 并满足 P7 门槛。单独窗口展示接收方、模型、统计素材和完整请求，批准后才发送。更改素材或目标必须重新确认。拒绝、校验失败或模型不可用时使用本地模板。云端请求可能产生费用，取消最终保存不会撤回请求。详见 [OpenAI 和 Ollama 配置](docs/enhance.md)。

## 作为 Skill 运行

macOS / Linux 使用 `./skills/ai-wrapped/run.sh generate` 或 `./bin/ai-wrapped-host.sh generate`。宿主只收到不透明运行 ID、固定状态和可选错误码。确认和保存位置只在独立窗口展示。宿主禁止自动确认、终端预览或允许写入仓库。其他系统见 [Skill 说明](skills/ai-wrapped/SKILL.md)及[宿主启动细节](docs/phase-1.md#宿主启动)。

查看所有参数可运行 `node bin/ai-wrapped.mjs --help`。清理异常退出的私有运行目录可运行 `node bin/ai-wrapped.mjs clean`。

## 开发与验收

```sh
npm test
npm run test:ccusage
npm run test:pty
```

测试使用合成数据。PTY 测试需要 macOS 或 Linux 和 Python 3。另有可选的大文件测试，详见[验收记录](docs/v2.md)。[V2.2 方案](docs/AI年终报告Skill产品与技术方案.md)保留了完整设计与分阶段验收矩阵。真实用户体验、实际云端及本机模型、移动端分享和公开站点性能需要分别验证。

[MIT](LICENSE) © 2026 fws94 and contributors
