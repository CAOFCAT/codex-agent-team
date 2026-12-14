# Codex Agent Team

**简体中文** · [English](README.md) · [安装](#安装) · [计费调研示例](#实战对比三家-api-的-token-费用) · [命令参考](#命令参考) · [更新日志](CHANGELOG.md)

[![CI](https://github.com/CAOFCAT/codex-agent-team/actions/workflows/ci.yml/badge.svg)](https://github.com/CAOFCAT/codex-agent-team/actions/workflows/ci.yml)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**把一个复杂任务交给多位 Codex 成员，让每一步都有负责人、验收标准和可查的结果。**

在 Codex 中输入 `$agent-team` 和你的目标。当前会话担任队长，先列出成员、模型、任务依赖和检查方法。你可以改分工，批准后再决定本次是否打开实时看板。

```text
$agent-team 为 CSV 导出功能组建三人团队，全部使用当前模型。
一人实现导出，一人独立编写测试，第三人等两项完成后检查中文、逗号和换行。
先给我看每个人负责的文件和验收条件。
```

## 为什么使用 Agent Team

| 工作中常见的问题 | Agent Team 的做法 | 你能检查什么 |
| --- | --- | --- |
| 多人同时改一个模块，容易互相覆盖 | 先划分任务与文件范围，确认后派工 | 谁负责代码，谁负责测试，谁只读审查 |
| 有些任务能并行，有些必须等结果 | 根据依赖判断哪些任务已就绪，再把前置报告摘要交给下一位成员 | 哪些工作可以先做，哪一步还缺资料 |
| 成员说“已完成”，但缺少验证依据 | 对审查任务要求明确结论和逐条验收依据 | 测试命令、变更文件、未通过的原因 |
| 某一步失败，担心整队重来 | 保留已完成任务，只重试未完成部分，每次尝试都有独立编号 | 哪一步重试了，旧结果是否还有效 |
| 回到项目时，忘了上次进度 | 本地保存计划、报告和消息，可随时查看状态或归档 | 上次的分工、结论和遗留问题 |

**怎样选用？** 查一个数字、改一处文案或做一次简单计算，通常直接问 Codex 就够了。如果任务可以拆成几份独立交付物，或需要另一位成员把关，组队更有价值。成员会分别读取材料、生成报告，协调也会消耗 Token。实际耗时和费用取决于任务划分、并发额度与返工次数。

## 实战对比三家 API 的 Token 费用

一次实际调研中，三位成员分别核对 DeepSeek、豆包和 Kimi 的官方价格，队长汇总。随后单独复算，**12 组费用全部一致**。团队留下了三份可分别追溯的报告，便于回查时段、阶梯和缓存规则。复算沿用了已知网址和用量假设，因此这次结果只能说明计算一致，无法据此判断组队能节省多少时间或 Token。

仓库提供了一个 [增加独立审查的四人计划](examples/token-pricing.json)。三位成员可并行收集证据，第四位收到三份摘要后，重新打开来源并复算。

```mermaid
flowchart LR
    P["批准计划并选择是否开看板"] --> D["DeepSeek<br/>核对峰谷时段"]
    P --> B["豆包<br/>核对单次输入分档"]
    P --> K["Kimi<br/>核对缓存读写"]
    D --> R["独立审查<br/>逐项复算"]
    B --> R
    K --> R
    R --> F["队长交付对比表和来源"]
```

示例按 100 次调用计算，每次输入 10,000 个未命中缓存的 Token，计费输出 2,000 个 Token。合计输入 100 万、输出 20 万。若每百万输入和输出分别为 2 元和 8 元，基础费用就是 `2 + 0.2 × 8 = 3.60 元`。这里用的是演示单价。选择价格档位时，要看**单次**输入长度。

> 假设豆包的价目表暂时打不开，审查任务就会等待。等来源可访问后，恢复团队即可重试未完成的任务。已完成的另外两份报告会保留。

## 安装

需要 Node.js 22 或更高版本。支持 Windows、macOS 和 Linux，无需额外安装 npm 运行时依赖。

### 独立 Skill

在 PowerShell 中首次安装可运行以下命令。

```powershell
git clone https://github.com/CAOFCAT/codex-agent-team.git
cd codex-agent-team
$skillRoot = Join-Path $HOME ".agents/skills"
New-Item -ItemType Directory -Path $skillRoot -Force | Out-Null
Copy-Item -LiteralPath "skills/agent-team" -Destination $skillRoot -Recurse
```

macOS 和 Linux 用户可用以下命令。

```sh
git clone https://github.com/CAOFCAT/codex-agent-team.git
cd codex-agent-team
mkdir -p ~/.agents/skills
cp -R skills/agent-team ~/.agents/skills/
```

打开新的 Codex 会话，输入 `$agent-team` 和任务描述。更新时，先保留自己的修改，再用新版替换已安装的整个 `agent-team` 文件夹。

### 插件与终端命令

也可以在 Codex 的 Plugins 面板中将仓库内的 `.agents/plugins/marketplace.json` 添加为本地 Marketplace，安装 **Codex Agent Team** 后重启会话。插件和独立 Skill 任选一种即可。

如果想直接在终端使用 `agent-team` 命令，在克隆的仓库根目录执行 `npm link`，再用 `agent-team --version` 检查版本。使用 CLI 成员前可运行 `agent-team doctor` 检查环境。

## 第一次试用

### 只预览计划

在仓库根目录运行以下命令。它会在本地创建草稿，无需 API Key，不会启动成员，也不会调用模型。

**Windows PowerShell**

```powershell
$draft = node ./src/cli.js create --backend native --goal "比较三家文本 API 费用" --plan examples/token-pricing.json --json | ConvertFrom-Json
$teamId = $draft.team.id
node ./src/cli.js status $teamId --json
```

**macOS 和 Linux**

```sh
node ./src/cli.js create --backend native --goal "比较三家文本 API 费用" --plan examples/token-pricing.json --json
```

草稿状态为 `staged`。你会看到 4 位成员和 4 个任务，`audit` 依赖另外 3 项。批准前 `ready` 为空。

### 在 Codex 中执行

在同一项目中，将下面的 `TEAM_ID` 替换为上一步的团队编号。也可以直接用自然语言创建新计划。

```text
$agent-team 请检查已有团队 TEAM_ID 的计划，所有成员继承当前模型。
先解释每位成员如何验证数据，等我批准后执行。最后用中文列出费用、来源和不确定项。
```

| 运行方式 | 成员从哪里来 | 适用场景 |
| --- | --- | --- |
| 原生模式 `native` | 队长通过当前 Codex 会话提供的子代理工具派工，成员继承当前模型 | 希望直接在对话中协作，无需为每位成员单独配置 API Key |
| 命令行模式 `cli` | 运行时调度独立的 `codex exec` 进程，需已安装并登录 Codex CLI | 需要终端自动调度，或为不同成员指定已配置的 `model`、`profile` |

单独在终端执行原生模式的 `approve` 只会更新团队状态，实际派工由 Codex 会话中的队长完成。直接使用终端创建团队时，默认使用 CLI 模式。

### 更多可复制的用法

**工程开发**适合先检查现状，再实现，最后由另一位成员验证。

```text
$agent-team 用工程模板修复批量导入时重复写入的问题。
先找到可复现的输入，再修复并补回归测试。审查员要核实重复导入和空文件两种情况。
```

**调研与核对**适合让两位成员分别查找证据，第三位整理分歧。

```text
$agent-team 用调研模板比较两个数据库的迁移方案。
一人查官方兼容性文档，一人独立核对停机和回滚限制，第三人汇总分歧并附来源。
```

## 看板与恢复

- **看板每次单独选择。** Skill 在每次启动和恢复前都会询问。面板仅监听 `127.0.0.1`，每秒刷新，点击任务可查看验收条件、成员报告和验证命令。网页只读。
- **先看状态，再决定如何继续。** 使用 `list` 找回编号，`status` 查看失败原因。原生成员需要先在宿主中停止，CLI 团队要等到 `halted` 再调整。两种模式都支持 `--max-workers 1` 串行执行，恢复时默认保留并发上限。
- **复审有明确条件。** `kind: "review"` 任务只有在结果为 `pass` 且每条验收项都有依据时才能完成。若要求修改，可添加修复任务，再把它加入原审查的依赖。队长仍需核对证据。
- **消息按需读取。** 可以发给具体成员、`captain` 或 `all`。本地信箱不会自动唤醒成员。团队归档后仍可按编号查看状态、信箱和看板。

## 命令参考

以下命令假设已运行 `npm link`。只安装 Skill 时，可把 `agent-team` 换成 `node "$HOME/.agents/skills/agent-team/scripts/cli.js"`。请在目标项目目录执行，或加上 `--workspace` 指定目录。

| 操作 | 命令 |
| --- | --- |
| 查看所有命令 | `agent-team --help` |
| 创建内置计划 | `agent-team create --goal "目标" --template research` 或 `--template engineering` |
| 修改草稿 | `agent-team revise TEAM_ID --plan plan.json` |
| 开始或恢复 CLI 团队 | `agent-team approve TEAM_ID --dashboard` 或 `agent-team resume TEAM_ID` |
| 查看进度 | `agent-team list --json`、`agent-team status TEAM_ID --json` |
| 停止与转派 | `agent-team stop TEAM_ID`、`agent-team reassign TEAM_ID TASK_ID MEMBER` |
| 打开独立看板 | `agent-team dashboard TEAM_ID` |
| 归档已完成或已暂停的团队 | `agent-team archive TEAM_ID` |

终端执行 CLI 团队时，`approve` 和 `resume` 会启动真实成员，可能产生费用。选择看板需显式传入 `--dashboard`。原生团队使用单独的 `dashboard` 命令。更多示例见 [完整工作流参考](skills/agent-team/references/workflow.md)，包括成员增减、追加任务、消息、领取任务和提交审查结果。

## 权限与本地数据

成员共享工作区。计划中的文件分工需要成员遵守，不提供文件级隔离。原生模式遵循宿主的权限。CLI 成员使用 `--sandbox workspace-write`。团队记录保存在项目的 `.codex-team/` 中，模型请求仍由所选的 Codex 服务处理。

创建团队时会补建缺失的 `.codex-team/.gitignore`。运行记录可能包含提示词、路径、消息与命令输出，请勿提交。当前版本不自动提交、合并或部署，不支持远程成员和嵌套团队。

## 开发与贡献

```sh
npm test
node ./src/cli.js doctor --json
```

离线测试覆盖任务依赖、报告交接、独立审查、暂停恢复、看板选择及独立安装。真实 Codex 调用测试默认跳过，仅在设置 `RUN_CODEX_INTEGRATION_TESTS=1` 和指向可信 Git 仓库的 `CODEX_AGENT_TEAM_TEST_REPO` 后运行。

后续计划包括更细的重试与取消控制、看板事件历史，以及在服务商提供用量时展示任务级 Token 和成本。

[参与贡献](CONTRIBUTING.md) · [提交问题](https://github.com/CAOFCAT/codex-agent-team/issues) · [MIT 许可证](LICENSE)

团队协作流程参考了 [NanmiCoder 的 dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams)。
