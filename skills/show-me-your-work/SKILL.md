---
name: show-me-your-work
description: "Use when a cstack run is long, unattended or multi-phase, to keep an append-only decision log. One TSV row per decision (what, why, evidence, result), audited against the transcript and reviewed by a second model before hand-back. Also use when a human reviews the work after stepping away."
---

<!-- Adapted from pstack skills/show-me-your-work/SKILL.md @ 519d36a (MIT, Lauren Tan). scripts/log.mjs (a Node port of pstack's scripts/log.sh) and references/decision-log-template.tsv are adapted from the same directory. -->

# Show me your work

Keep one canonical log.

## The format

A single TSV file, one row per decision. Cells stay single-line. Evidence is a pointer, not prose.

Copy `references/decision-log-template.tsv` (the header row) to start a clean log. Columns:

- **ts.** ISO8601 timestamp in UTC.
- **phase.** The phase or workstream.
- **decision.** What was chosen or done, one line.
- **why.** The reason in plain words. If a principle drove it, say it plainly, not as a jargon tag.
- **evidence.** A link or path that proves it: commit SHA, PR number, `file:line`, or an artifact, trace, or screenshot path. Never a paragraph.
- **result.** The outcome or predicate state: `tests green`, `reverted`, `pixel-diff 0`, `INCONCLUSIVE`, `open`.

An example, plain-spoken so a reviewer reads it at a glance.

```
ts	phase	decision	why	evidence	result
2026-05-24T09:02:00Z	frame	counted the work first, about 100 components and roughly 75 hours	wanted to know the size before starting a long run	commit 3a9f1c2	found 5 things to sort out before starting
2026-05-24T09:40:00Z	baseline	took screenshots of the old version before changing anything	so we can compare old against new and catch any visual change	scripts/snapshot.sh, baseline/	saved 120 reference screenshots
2026-05-24T11:15:00Z	widget	moved the widget styles over without changing how it looks	keep the change small and the result identical	commit 7c21e0a, pixel-diff 0	looks identical, tests pass
2026-05-24T12:30:00Z	widget	threw out a helper's work because its screenshots were blank	checked the real files instead of trusting its summary	worktree reset	reverted, tightened the instructions for next time
```

## Logging a row

Write each entry the way you'd tell a teammate what you did. Plain words, concrete actions, no AI speak or abstract jargon (`cstack:unslop` applies to log text too).

Use the helper `node <base dir>/scripts/log.mjs <logfile> <phase> <decision> <why> <evidence> <result>`, where `<base dir>` is this skill's base directory as an absolute path. Callers run from the target repo, where a relative `scripts/log.mjs` does not exist. It needs only Node, so it runs on Linux, macOS and Windows. It stamps `ts`, writes the header on first use, strips stray tabs, newlines, and carriage returns, and prefixes any cell starting with `=`, `+`, `-`, or `@` with a single quote. A bare `printf` appending a row works too, but mind those same bytes if cells come from generated or user-supplied text.

Log decision points and checkpoints, not every action: a fork chosen, a unit completed with its verification result, a pivot or revert with its trigger, a blocker surfaced, a gate fixed. For loop runs, one row per iteration. Skip the trivial and self-evident.

A run is one agent conversation, including its later turns and any summary of it. A pickup, a replacement agent, or a new chat starts a new run. When a run adds to a log that already has rows, its first row has phase `start`, and so does its first row after another run's `start` row. So a run that comes back to a log in a later turn first reads the log's last rows to see whether another run wrote since. A `start` row names the `ts` range of the rows before it that this run did not write, and its evidence names this run, such as its session id. Use phase `start` for nothing else.

## Where it lives

By default the log is a working artifact, not committed.

- For a cstack run, keep it at `.cstack/runs/<slug>/decisions.tsv`. That directory is gitignored.
- Otherwise, keep it at `.audit/<task-slug>.tsv` and leave it out of git.

Commit it only when the work is ambitious enough that a reviewer needs the trail to trust the result.

## Rules

- Append-only. A wrong call gets a new row that supersedes it. Never edit or delete history.
- Prefer evidence produced by committed scripts over hand-made one-offs. A lesson encoded in a script or a test outlasts a lesson written in a note.

## Audit the log against the transcript

At the end of the run, before handing back, check the log told the truth. Read this run's transcript only through the filter in **Read the transcript**, or give that read to the reviewer subagent. Walk this run's rows against what actually happened. Each stretch of them begins at one of this run's `start` rows, or at the first row if this run created the log, and ends at the next `start` row of another run:

- Check that every row maps to a real decision or action.
- Check that each row's evidence resolves and shows what the row claims.
- A fork, pivot, or abandoned approach that shaped the work but isn't logged is a gap. Add it.

Correct the log, not the story. The audit never edits or removes a row, even an invented one. When a row records neither a real decision nor a real action, or its claim or evidence is wrong, add a row that supersedes it with what actually happened and a pointer that resolves. This audit does not check rows outside this run's stretches. If this run's own work shows one of them is wrong, supersede it like any wrong call.

## Read the transcript

A transcript is one JSON object per line and can be larger than your context. Never open it with Read, `cat` or `head`, and never page through it. That costs more than the rest of the review.

1. Get the path of this session's transcript: `node <base dir>/scripts/transcript.mjs`. Read only that file. Don't glob across all of `~/.claude/projects/`. That reads unrelated private chats.
2. List its tool calls, one short line each, with the end of each result. Write the path in place of `<transcript>` and change nothing else, because a headless session's allowlist refuses shell variables. In Claude Code:

   ```bash
   jq -r '.timestamp + "\t" + (.message.content? | arrays | .[] | if .type == "tool_use" then .name + "\t" + (.input.command // .input.file_path // .input.description // .input.skill // .input | tostring | gsub("\\s+"; " ") | .[0:160]) elif .type == "tool_result" then (if .is_error == true then "error" else "result" end) + "\t" + (.content | tostring | gsub("\\s+"; " ") | .[-120:]) else empty end)' <transcript>
   ```

   In Codex:

   ```bash
   jq -r 'select(.type == "response_item") | .timestamp + "\t" + (.payload | if .type == "function_call" or .type == "custom_tool_call" then .name + "\t" + (.arguments // .input | tostring | gsub("\\s+"; " ") | .[0:160]) elif .type == "function_call_output" or .type == "custom_tool_call_output" then "result\t" + (.output | tostring | gsub("\\s+"; " ") | .[-120:]) else empty end)' <transcript>
   ```

3. If the list is cut off, or one line does not settle a doubt, run the filter again for that stretch only. Put `select(.timestamp >= "<from>" and .timestamp <= "<to>") | ` at the start of the filter, and raise the `160` or `120` to at most `2000`. Do this at most 3 times.

## Cross-model review of the trail

Before handing back, spawn a reviewer subagent with the `Agent` tool. Set its `model` to the `models.review` value from `.cstack/config.json`. Where possible, that model differs from the one that did the work. If `models.review` names the author's model, say so in the Attention section. Self-review is not a substitute. In Claude Code, use `subagent_type: "Explore"`. In a headless session, pass `run_in_background: false`. The subagent reads the audit trail and the run's tool calls, then flags what the user should pay attention to. It does not redo the work. It scans for what is suboptimal or risky. `cstack:cstack` describes the model roles.

The brief bounds what the reviewer reads. Write these limits into it, with absolute paths, and name nothing else to read:

- This run's rows of the log. In a log that several units share, only the rows of the unit that ends.
- The evidence files those rows point to, each at most once. Of a file longer than 200 lines, only the part the row is about. A commit SHA through `git -C <repo> show --stat <sha>`.
- The run's tool calls, through the command of **Read the transcript** step 2 with the path filled in, and step 3 with its limit of 3. Never the raw transcript, and no subagent transcripts.
- No path in `paths_hidden`, also when a row points to one. No test runs, no edits, no subagents.
- In Bash, absolute paths, no shell variables and no heredocs. A refused command is reported, never run another way.

The reviewer looks for these things. Copy the list into the brief:

- Decisions logged with weak or absent evidence.
- Verification steps skipped or claimed without proof in the transcript.
- Choices that look risky in hindsight (premature, scope-creeping, papering over a symptom).
- Gaps the user would otherwise miss on a casual skim.

Every reply for a run that produced a trail ends with an "Attention" section. Lead with the reviewer's model on its own line (`reviewed by <model>`), then list each flag pointing to specific rows or moments. "No flags" is a valid value. The model name is not optional. If no reviewer could run, write `not reviewed: <reason>` in its place.

## Reviewing the trail

Read top to bottom, follow the evidence pointers, spot-check. GitHub renders a committed TSV as a table. `column -s$'\t' -t decisions.tsv` renders it in a terminal.

## Composing this skill

Other skills route their audit trail here instead of inventing one. Reference it as `cstack:show-me-your-work` and let it own the format. Don't restate the columns.
