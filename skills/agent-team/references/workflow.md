# Agent Team command reference

Use the linked `agent-team` command or run `node <skill-directory>/scripts/cli.js` with the same arguments. Quote absolute paths that contain spaces. Use Node.js 22 or later. The CLI backend also requires a working, authenticated Codex CLI. Native mode uses the current session's available subagent tools.

## Plan and execute

| Action | Command |
| --- | --- |
| Start a reviewable draft | `agent-team create --backend native --goal "Compare the sources" --template research --json` |
| Stage a custom plan | `agent-team create --backend cli --goal "Verify the change" --plan plan.json --json` |
| Replace a draft before approval | `agent-team revise TEAM_ID --plan revised.json` |
| Approve a draft | `agent-team approve TEAM_ID` |
| Inspect the queue | `agent-team status TEAM_ID --json` |
| Open the local dashboard after opt-in | `agent-team dashboard TEAM_ID` |
| Request a stop | `agent-team stop TEAM_ID` |
| Transfer an unfinished task while staged or halted | `agent-team reassign TEAM_ID TASK_ID MEMBER` |
| Add a teammate | `agent-team add-member TEAM_ID auditor --role "Check source dates"` |
| Retire a member and hand off unfinished work | `agent-team remove-member TEAM_ID researcher --replace-with auditor` |
| Append a task | `agent-team add-task TEAM_ID --task-file task.json` |
| Amend a pending or failed task | `agent-team amend TEAM_ID TASK_ID --task-file patch.json` |
| Resume unfinished work | `agent-team resume TEAM_ID` |
| List teams and archives | `agent-team list --json` |
| Archive a halted or completed team | `agent-team archive TEAM_ID` |

Both backends accept `--max-workers 1` on approve or resume for serial execution. Resume preserves the previous limit unless you pass a new positive integer. Recheck readiness after every claim. The host's own capacity still applies. CLI workers run with `--sandbox workspace-write`. The CLI defaults to the cli backend when `--backend` is omitted.

Ask about the UI again before each execution. In CLI mode `--dashboard` ties the panel to that run. The standalone dashboard command also opens staged plans and archived teams. Its terminal process owns the browser service and can be stopped independently.

## Custom plan

Save a UTF-8 JSON file with `members` and `tasks`. Use unique member names and task IDs. `captain` and `all` are reserved mailbox names. Omit `model` and `profile` to inherit the CLI defaults. For the native backend, omit both fields and inherit the current session model.

```json
{
  "members": [
    { "name": "researcher", "role": "Collect primary sources" },
    { "name": "reviewer", "role": "Verify and synthesize" }
  ],
  "tasks": [
    {
      "id": "research",
      "subject": "Collect reference material",
      "description": "Return the current published figures with source links.",
      "assignee": "researcher",
      "dependencies": [],
      "acceptance": ["Report each figure with its unit and source."],
      "verify": ["Read the official pricing pages."]
    },
    {
      "id": "review",
      "kind": "review",
      "subject": "Synthesize the evidence",
      "description": "Check the research report and produce the comparison.",
      "assignee": "reviewer",
      "dependencies": ["research"],
      "acceptance": ["Explain limitations and reconcile differences."],
      "verify": ["Check figures against their original sources."]
    }
  ]
}
```

## In-flight changes

Use `revise` on a staged plan. Once approved, the four edit commands above work while a native team is running or while either backend is halted. Wait for a CLI team to halt before editing. On `add-member`, only CLI teams accept `--profile NAME` and `--model ID`. Finish or stop active work before removing its owner. Use a replacement for unfinished tasks. Historical reports and inboxes remain readable. Retired names cannot be reused.

`add-task` expects a single task object from the plan format. Use a new ID and an existing owner. Inline `--task JSON` is also supported. Prefer UTF-8 files in PowerShell. For a failed review add a task such as the following, using the actual failure in its description.

```json
{
  "id": "repair",
  "subject": "Correct the unit mismatch",
  "description": "The review found a per-thousand price under a per-million header.",
  "assignee": "researcher",
  "dependencies": ["research"],
  "acceptance": ["Show the conversion."],
  "verify": ["Recalculate from the quoted source."]
}
```

Then amend the review with `{"dependencies":["research","repair"]}` in patch.json. The patch replaces only the supplied fields. Allowed fields are `subject`, `description`, `dependencies`, `acceptance` and `verify`. Preserve previous dependencies and record why the change is needed. The event log keeps the old fields and the patch. Resume after the dashboard choice.

## Native member handoff

Pass the member its own claim result, including the active attempt ID, prerequisite summaries, and mailbox entries. Include the absolute CLI path and workspace if needed. The Captain records the member's result using this format.

```json
{
  "status": "completed",
  "summary": "Findings, evidence, and remaining limitations.",
  "commandsRun": [],
  "changedPaths": []
}
```

Use `failed` and a concrete blocker if a member cannot meet the contract. The state accepts the result only for its current attempt.

For `kind: "review"`, include a verdict and one evidence string per acceptance criterion in order. The built-in engineering plan uses this gate. A `changes_requested` verdict marks the task failed and blocks dependent work. A missing verdict or missing evidence cannot pass. The Captain independently checks the claims.

```json
{
  "status": "completed",
  "verdict": "pass",
  "acceptanceResults": ["Both figures match the published price after converting units."],
  "summary": "Verified the comparison against the two source tables.",
  "commandsRun": [],
  "changedPaths": []
}
```

| Action | Command |
| --- | --- |
| Claim ready work | `agent-team claim TEAM_ID TASK_ID --json` |
| Save a result | `agent-team report TEAM_ID TASK_ID --attempt ATTEMPT_ID --result result.json` |
| Read an inbox | `agent-team inbox TEAM_ID MEMBER --json` |
| Send a note from the Captain | `agent-team message TEAM_ID MEMBER --text "Short note"` |
| Send a note from a worker | `agent-team message TEAM_ID RECIPIENT --task TASK_ID --attempt ATTEMPT_ID --text "Short note"` |

Recipients can be a teammate, `captain`, or `all`. Messages are stored locally and read when a worker claims work or checks its inbox. The next task receives completed prerequisite summaries automatically. A mailbox entry does not wake a host subagent.
