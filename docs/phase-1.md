# Phase 1 使用与验收

> 本文记录 Phase 1 的历史行为。当前多来源扫描范围与导出选项见 [使用说明](../README.md)。

## 独立 CLI

支持本机窗口预览，也支持在独立交互终端查看文字预览。需要安装依赖和构建项目，见 [快速开始](../README.md)。示例只扫描指定目录，预先锁定四个隐藏项。

```sh
node bin/ai-wrapped.mjs generate --caller cli \
  --input "$HOME/.claude/projects" --year 2026 --tz Asia/Shanghai \
  --hide-exact-dates --hide-late-night-time --hide-topics --hide-catchphrases
```

- 可多次指定 `--input`。目录、子目录、单个文件或显式指定的符号链接指向同一份日志时，只读取一次。缺少显式输入时，优先读取 `$CLAUDE_CONFIG_DIR/projects`。没有该配置时，同时检查 `$XDG_CONFIG_HOME/claude/projects`（默认 `~/.config/claude/projects`）和 `~/.claude/projects`。不会跟随目录树里的符号链接。
- `--keyword 推敲` 可以替换封面词。预览页也能编辑一至两个汉字。`--redact-terms "公司名,项目代号"` 可以重复传入。程序合并所有词表，成品命中任何一词都会阻止保存。敏感词作为命令行参数可能出现在本机命令历史中，请在可信的独立终端使用。
- `--browser auto` 按顺序尝试已安装的 Playwright Chromium、Chrome、Edge。可显式指定 `chromium`、`chrome` 或 `msedge`。生成命令不会下载浏览器或字体。
- `--ui terminal` 仅适用于有交互终端的独立 CLI。取消或直接关窗不会写成品。在窗口加载或刷新期间修改隐私选项或关键词，需先查看更新后的预览，再确认保存。
- `--output` 指定自己的新目录或空目录。只有独立 CLI 可以显式指定 `--allow-in-repo`，启用后请自行避免提交私人报告。
- `demo` 只用程序生成的合成记录，直接出图。卡片和两份配文均标明「合成样例」。`demo --preview` 可练习修改和确认。两者都拒绝混入 `--input`。

## 宿主启动

可把 [skills/ai-wrapped](../skills/ai-wrapped/SKILL.md) 目录以符号链接方式接入本机技能目录，保留与已构建仓库的相对位置。无需全局安装 CLI。macOS 和 Linux 从项目根目录运行以下命令。

```sh
./skills/ai-wrapped/run.sh doctor
./skills/ai-wrapped/run.sh generate --year 2026 --tz Asia/Shanghai
```

CLI 宿主也可用 `./bin/ai-wrapped-host.sh generate --year 2026 --tz Asia/Shanghai`，脚本已指定 `--caller host-agent`。两个入口都在启动 Node 之前清除 `NODE_DEBUG`、`NODE_DEBUG_NATIVE` 和 `NODE_OPTIONS`，不修改调用方的环境。直接用 Node 启动 `.mjs` 时，模块诊断可能在执行应用代码前就将安装路径写到标准错误。

其他平台或自定义宿主通过进程 API 调用时，先从传给 Node 的环境副本中删除以上三项，再以 `skills/ai-wrapped/run.mjs` 或 `bin/ai-wrapped.mjs` 为入口，后者需显式传入 `--caller host-agent`。参数逐项传递，保留调用方的工作目录。不要记录环境变量或命令参数。

宿主进程与解析、渲染进程分离，子进程不继承宿主标准流和控制终端。宿主只收到随机 `run_id`、固定 `status` 和可选的 `error_code`。独立窗口由 Playwright 管道驱动，无本地 HTTP 服务。宿主不可改用终端模式、自动确认或允许写入仓库。

| 回执 | 含义 |
| --- | --- |
| `ok` | 当前命令成功。生成命令只保存文件，未发布 |
| `cancelled` | 用户取消或在确认前关闭预览 |
| `insufficient_data` | 没有带有效时间的人类提问 |
| `low_sample` | 低于 3 个活跃日或 10 次提问。用户可选择轻记录卡 |
| `error` + `diagnostics_enabled` | Node 启动时仍启用了子进程调试。程序在创建子进程前退出。请核对宿主启动脚本或子进程环境 |
| `error` | 查看固定错误码。`local_ui_unavailable` 时可改用独立 CLI，`parse_failed` 时检查 JSONL，`unsafe_output` 时选择仓库外目录 |

## 统计口径

- 逐行读取 Claude Code JSONL。每个文件按最近的 `projects` 祖先目录划分账号。同一备份中的不同配置目录分别统计。没有 `projects` 时，按涵盖该文件的最外层输入目录归组，单独传入的文件按所在目录归组。逐条按目标时区归年，无法归年的记录单独计数。超过 16 Mi 个 UTF-16 代码单元的单行、损坏行及异常用量会跳过并计入提示。
- 只统计可见的人类输入和助手回复，字数按非空白 Unicode 码点计算。IDE 选区、打开文件等成对上下文标签按范围剔除。标签和正文同块、上下文跨块或标签本身被拆分时，都只统计标签外的提问。工具返回、思考块、系统上下文、子代理内部往返和明确的重试提问不进入用户统计。最长对话按同一会话的有效提问数计算。
- 日志中相同请求的多行用量只取一份完整记录，没有请求 ID 时使用会话及消息 ID。总吞吐量等于普通输入、缓存读取、缓存写入和输出之和。缓存命中率的分母是前三项之和。子代理用量计一次。同一账号内相同 ID 的工具调用只计一次，按最早的有效时间归年，缺时间的副本不覆盖有效时间。未读到可用遥测时只展示文字账单，不推算费用。
- 依靠固定中英文词表识别礼貌和纠错信号，每条提问每类最多计一次。只有至少出现 3 次的固定开场短语才可能上卡。自由文本、文件名、工具参数和模型返回原文均不会直接成为分享文案。
- 人格图展示个人样本内的比例。活跃度为活跃日占记录跨度的比例，礼貌度和夜行度分别为礼貌提问、23 点至次日 5 点前提问的占比。追问度为扣除各会话首次提问后的比例，扩写度为可见回复字数占双方字数的比例。缺少回复时省略扩写度。称号来自本地规则，仅供趣味回顾。
- 时间范围只说明本机实际可读记录的首尾。程序在预览中显示 Claude Code 清理周期设置或 30 天默认值，不能由首尾日期推断中间无缺档。样本不包含已清理或未导入的数据。

## 本地文件与隐私边界

运行态目录默认为 `~/.local/state/ai-wrapped/runs/<run_id>`，支持 `XDG_STATE_HOME`。Windows 使用 `LOCALAPPDATA`。POSIX 运行目录和成品目录为 `0700`，成品文件为 `0600`。过程不写原始日志副本。正常、错误和取消退出都清理临时目录。异常中断后可运行 `node bin/ai-wrapped.mjs clean`，只清理有程序标识且进程已退出的运行目录。

预览与出图均使用本地字体和离线浏览器上下文。动态文本转义，页面 CSP 禁止脚本和外链，另有请求路由拦截。写出前复核卡片文字与配文。检测规则不能推断所有语境中的身份线索，分享前请核对预览，尤其留意日期、次数和封面词。

## 可复现验证

```sh
npm test
npm run test:ccusage
npm run test:pty
```

| 项目 | 核验内容 |
| --- | --- |
| T01 | `test:pty` 需 macOS 或 Linux 和 Python 3。对保存、解析失败、取消、窗口不可用、关窗分别捕获标准流与控制终端，再合并捕获。另在合成环境中从两个启动脚本测试 `NODE_DEBUG` 的 `esm`、`esm,child_process`、`*`、`child_process`，以及 `NODE_DEBUG_NATIVE` 和 `NODE_OPTIONS` 组合。检查回执、退出码和零额外输出。保留对底层入口启用子进程调试时提前退出的检查。默认使用真实无头浏览器自动操作预览。设置 `TEST_HEADED=1` 可用可见窗口跑同一流程 |
| T03a | 正常路径严格转义。独立原始标签对照验证 CSP 拦截原因、零脚本弹窗和零网络响应 |
| T04 | Git 目录、工作树文件、符号链接、导出前复查和已有文件保护 |
| T10a/b/c | 零样本、轻记录、文字账单、3 卡及 4 卡解锁条件 |
| T11 | 四项隐藏、多组屏蔽词、成品敏感字段扫描、首次加载及刷新期间修改预览后重新确认 |
| T12a/b | 跨年毫秒边界、分记录归年、连续两年的 PNG 尺寸和次年祝语 |
| Claude Code | 在独立临时目录运行锁定版本的 `ccusage claude daily --offline`。120 次请求含 30 条额外工具块，比较输入、输出、缓存读写与总量，再重复导入整个文件核对一次 |

本轮测试使用合成记录，未接触私人日志。已在 macOS 上验证，Windows、Linux、真实用户历史与社交平台的实际展示效果仍需另行验证。
