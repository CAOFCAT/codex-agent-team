# Codex Agent Team

**English** · [简体中文](README.zh-CN.md) · [Install](#install) · [Pricing example](#example-comparing-api-prices) · [Commands](#command-reference) · [Changelog](CHANGELOG.md)

[![CI](https://github.com/CAOFCAT/codex-agent-team/actions/workflows/ci.yml/badge.svg)](https://github.com/CAOFCAT/codex-agent-team/actions/workflows/ci.yml)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Give each part of a Codex project an owner, a way to check the work, and a result you can revisit.**

Start with `$agent-team` and a goal. Your current Codex session acts as Captain. It shows the team, models, dependencies and checks before anyone starts. Revise the assignments, approve the plan, then choose whether to open the live dashboard.

```text
$agent-team Use the current model for three teammates working on CSV export.
Have one implement the export and one independently write tests.
Once both finish, have a reviewer check Chinese text, commas and line breaks.
Show me the files each person owns and how we'll verify the change.
```

## Why use Agent Team?

| When you need to… | How the team works | What you can inspect |
| --- | --- | --- |
| Keep concurrent edits separate | Agree on owners and file boundaries before dispatch | Who writes code, who writes tests and who only reviews |
| Work in parallel without skipping prerequisites | Ready tasks can start independently. Downstream workers receive prerequisite summaries | Which tasks can start and what each is waiting for |
| Check a claim of completion | Review tasks require a verdict and evidence for every acceptance criterion | Commands run, files changed and reasons for requesting changes |
| Recover from a failed step | Resume unfinished work. Each retry gets a fresh attempt ID so stale reports cannot overwrite it | What was retried and which results were preserved |
| Pick up a project later | Keep plans, reports and messages in the workspace | A team's history, including archived results |

**When is it worth it?** A single Codex session is usually enough for a quick lookup, a copy edit or a small calculation. A team helps when you have separate deliverables, a handoff that needs evidence, or a change that deserves a second reviewer. Each worker reads context and produces a report. Coordination consumes tokens, and elapsed time depends on dependencies, available concurrency and rework.

## Example comparing API prices

In a three-member run, each researcher checked one provider's official rates for DeepSeek, Doubao or Kimi. The Captain combined the findings. A later single-session check reproduced **all 12 cost estimates**. The three reports made it easy to trace time windows, length tiers and cache rules back to their sources. The follow-up reused the URLs and assumptions, so the comparison establishes agreement on the arithmetic. It cannot establish speed or token savings.

The [four-member example plan](examples/token-pricing.json) adds an independent reviewer. The reviewer receives all three summaries, reopens the sources and recalculates the costs.

```mermaid
flowchart LR
    P["Approve plan and choose dashboard"] --> D["DeepSeek<br/>Peak hours"]
    P --> B["Doubao<br/>Input length tiers"]
    P --> K["Kimi<br/>Cache reads and writes"]
    D --> R["Independent review<br/>Recalculate totals"]
    B --> R
    K --> R
    R --> F["Captain delivers comparison and sources"]
```

Each of 100 requests uses 10,000 uncached input tokens and 2,000 billable output tokens. That totals one million input and 200,000 output tokens. At illustrative rates of ¥2 per million input and ¥8 per million output, the base cost is `2 + 0.2 × 8 = ¥3.60`. Choose the input length tier using **one request**.

> If the Doubao price page is unavailable, the review waits. Resume after the source becomes available and the team can retry the unfinished task while keeping the other two reports.

## Install

Use Node.js 22 or newer on Windows, macOS or Linux. The runtime uses only built-in Node.js modules.

### Standalone skill

For a first installation on Windows, run these commands in PowerShell.

```powershell
git clone https://github.com/CAOFCAT/codex-agent-team.git
cd codex-agent-team
$skillRoot = Join-Path $HOME ".agents/skills"
New-Item -ItemType Directory -Path $skillRoot -Force | Out-Null
Copy-Item -LiteralPath "skills/agent-team" -Destination $skillRoot -Recurse
```

On macOS or Linux, use the following commands.

```sh
git clone https://github.com/CAOFCAT/codex-agent-team.git
cd codex-agent-team
mkdir -p ~/.agents/skills
cp -R skills/agent-team ~/.agents/skills/
```

Start a new Codex session and enter `$agent-team` followed by your goal. To update, save any local customizations and replace the complete installed `agent-team` directory.

### Plugin and terminal command

For plugin installation, add the cloned repository's `.agents/plugins/marketplace.json` as a local marketplace in the Codex Plugins panel. Install **Codex Agent Team** and restart the session. Choose either the plugin or the standalone skill.

For the short `agent-team` terminal command, run `npm link` from the repository root. Check the version with `agent-team --version`. Before using CLI workers, run `agent-team doctor` to check your environment.

## First run

### Preview without model calls

Run one of the following examples from the cloned repository. Each creates a local draft without starting workers or requiring an API key.

**Windows PowerShell**

```powershell
$draft = node ./src/cli.js create --backend native --goal "Compare text API costs" --plan examples/token-pricing.json --json | ConvertFrom-Json
$teamId = $draft.team.id
node ./src/cli.js status $teamId --json
```

**macOS and Linux**

```sh
node ./src/cli.js create --backend native --goal "Compare text API costs" --plan examples/token-pricing.json --json
```

Expect `staged`, four members and four tasks. The `audit` task depends on all three researchers. The `ready` list stays empty until approval.

### Run from Codex

In the same project, replace `TEAM_ID` with the ID from the preview. You can also describe a new plan in your own words.

```text
$agent-team Inspect the existing team TEAM_ID. Use the current model for every member.
Show how each member will check their figures and wait for my approval.
Return one comparison with costs, sources and any unresolved assumptions.
```

| Mode | Who starts each worker? | When to use it |
| --- | --- | --- |
| Native (`native`) | The Captain uses the current session's subagent tools. Members inherit its model. | Coordinate in Codex without configuring a separate API key per member |
| Terminal (`cli`) | The runtime starts individual `codex exec` processes. Install and authenticate Codex CLI first. | Schedule work from a terminal or specify a configured `model` or `profile` per member |

For native teams, running `approve` in a terminal only updates the team state. The Captain in Codex dispatches the actual workers. The terminal defaults to CLI mode when creating a team.

### Two more prompts

**Engineering** works well for a change that needs reproduction, implementation and independent verification.

```text
$agent-team Use the engineering template to fix duplicate rows on repeated imports.
Find a reproducible input, implement the fix and add a regression test.
Ask the reviewer to verify both repeated imports and empty files.
```

**Research** lets two members investigate independently before a third reconciles their findings.

```text
$agent-team Use the research template to compare two database migration options.
Have one member read official compatibility docs and another independently check downtime
and rollback limits. Have the analyst cite the sources and explain any disagreements.
```

## Dashboard and recovery

- **Choose the dashboard for each run.** The skill asks before every start and resume. The read-only page listens on `127.0.0.1` and refreshes once per second. Select a task to see its acceptance criteria, report and verification commands.
- **Inspect before retrying.** Find a team with `list` and inspect failures with `status`. Stop active native workers in the host first. For CLI teams, wait for `halted` before editing. Both modes accept `--max-workers 1` to run serially and preserve the limit on resume.
- **Require review evidence.** A `kind: "review"` task needs a `pass` verdict and evidence for each criterion. When changes are requested, add a repair task and make it a prerequisite of the next review. The Captain still checks the evidence.
- **Read messages on demand.** Address a teammate, `captain` or `all`. Stored notes do not wake idle workers. Archived teams retain their status, inboxes and dashboard by ID.

## Command reference

These examples assume `npm link`. With the standalone skill, replace `agent-team` with `node "$HOME/.agents/skills/agent-team/scripts/cli.js"`. Run in the target project or specify `--workspace`.

| Action | Command |
| --- | --- |
| Show all commands | `agent-team --help` |
| Stage a built-in plan | `agent-team create --goal "Goal" --template research` or `--template engineering` |
| Replace a draft | `agent-team revise TEAM_ID --plan plan.json` |
| Start or resume a CLI team | `agent-team approve TEAM_ID --dashboard` or `agent-team resume TEAM_ID` |
| Check progress | `agent-team list --json` and `agent-team status TEAM_ID --json` |
| Stop and reassign | `agent-team stop TEAM_ID` and `agent-team reassign TEAM_ID TASK_ID MEMBER` |
| Open a separate dashboard | `agent-team dashboard TEAM_ID` |
| Archive a completed or halted team | `agent-team archive TEAM_ID` |

With CLI teams, `approve` and `resume` start real workers and may incur charges. In a terminal, opt into the panel with `--dashboard` each time. Native teams use a separate `dashboard` command. The [workflow reference](skills/agent-team/references/workflow.md) covers membership changes, new tasks, messages, claims and review reports.

## Permissions and local data

Members share a workspace. File ownership is a coordination agreement, without file-level isolation. The host controls native permissions. CLI workers use `--sandbox workspace-write`. Team state stays in the project's `.codex-team/` directory. The configured Codex service still processes model requests.

Team creation writes a missing `.codex-team/.gitignore`. Keep prompts, paths, messages and command output out of shared commits. The current version does not automate commits, merges or deployments. Remote workers and nested teams are outside its scope.

## Development and contributions

```sh
npm test
node ./src/cli.js doctor --json
```

Offline tests cover dependencies, handoffs, independent review, recovery, dashboard opt-in and standalone installation. The live Codex test runs only when `RUN_CODEX_INTEGRATION_TESTS=1` and `CODEX_AGENT_TEAM_TEST_REPO` points to a trusted Git repository.

Planned work includes finer retry and cancellation controls, dashboard event history, and per-task cost and token reporting when the provider exposes usage.

[Contributing](CONTRIBUTING.md) · [Report an issue](https://github.com/CAOFCAT/codex-agent-team/issues) · [MIT license](LICENSE)

The team workflow draws inspiration from [NanmiCoder's dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams).
