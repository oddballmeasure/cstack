---
name: unit
description: "Use when the user asks cstack to work one GitHub issue end to end, or when the cstack orchestrator hands it a unit. Coordinates the 13 unit stages from preflight to settle: claim, isolate, profile, intake, implement, verify, sync, publish, PR, babysit, merge gate. Subagents write and verify the code. Gates decide every stage. Invoke as /cstack:unit <issue-number>, or with --run <slug> --unit <id> under orchestrate."
argument-hint: "<issue-number> [--run <slug> --unit <id>]"
---

<!-- Stay-active rule and final report adapted from tstack skills/full-send/SKILL.md @ 92e38e2 (MIT, Theo Browne). -->

# Unit

A unit is one piece of work that ends as one PR. This skill is its coordinator. It follows `docs/unit-flow.md` in the plugin root. When this file and that contract disagree, the contract wins.

Read the cstack mode skill first: `<root>/skills/cstack/SKILL.md`, in one message with the first set of **Read together**.

## Rules

- **You never edit product code.** Implementers and verifiers are subagents. You run gates, write briefs, feedback, PR bodies and comments, and keep the run store.
- **Gates decide.** A subagent's report is a model claim. Move to the next stage only on a gate's exit code and output that you observed.
- **Do not end your turn while work is pending.** Spawn every subagent with `run_in_background: false` and wait for its result in the foreground. While the PR is pending, stay on the Monitor until pr-wait exits. If you end the turn early, nobody wakes you and the unit stops. Under `claude -p` the end of the turn also ends the process, and every subagent it started dies with it.
- **Gates that run tests or git need time.** Run `check-commit.mjs`, `check-verdict.mjs`, `run-e2e.mjs` and `<step>` in the foreground with the maximum timeout your Bash tool states.
- **A new commit voids the verdict.** Stage 6 runs again on the new HEAD before stage 8.
- **Bound every loop** with config `limits`. Hitting a limit is a classified failure.
- **Few requests.** Every request reads the whole conversation again. Put calls that do not need each other's results in one message: reads, spawns, a log row with the next stage's first call. A gate's result is still read before anything that depends on it.
- **Commands the allowlist accepts.** One command per Bash call, with literal absolute paths. No shell variable, no `$?`, no loop, no heredoc, no `cd <dir> && ...`. Never name a hidden path. Write files with the Write tool. **Refused shapes** in the harness notes gives the form to run instead, and the command that lists the tracked files.
- **A refused command is one refused command.** Yours or a helper's, it never fails the unit by itself. The stage skill says what to do.
- **Hard stops** from the mode skill apply. Never force-push a branch other than this unit's branch, never close a PR, never merge outside `cstack:merge-gate`.

## Names

Shell variables do not persist between Bash calls. Resolve each name once, then write the absolute value into every command.

| Name | Value |
|---|---|
| `<root>` | The plugin root: two directories up from this skill's base directory. |
| `<repo>` | The target repo root: `git rev-parse --show-toplevel`. |
| `<N>` | The issue number. |
| `<slug>` | Standalone: `issue-<N>`. Under orchestrate: the `--run` slug. |
| `<unit>` | Standalone: `U1`. Under orchestrate: the `--unit` id. |
| `<store>` | `<repo>/.cstack/runs/<slug>` (absolute). |
| `<orch>` | `node <root>/gates/orch.mjs --store <store>` |
| `<log>` | `node <root>/skills/show-me-your-work/scripts/log.mjs <store>/decisions.tsv` |
| `<step> <cmd>` | `node <root>/gates/unit-step.mjs <cmd> --repo-dir <repo> --issue <N>`. Under orchestrate, add `--run <slug> --unit <unit>`. |
| `<branch>`, `<wt>` | `names.branch` and `names.worktree` from `<step> start`. |
| `<base>` | `names.base` from `<step> start`: `origin/<base_branch>`, or the local base branch with no `origin` remote. |

Read config with `jq` from `<repo>/.cstack/config.json`. Without a config, stop. Ask the human to run `/cstack:setup-cstack`.

## Read together

Read the stage skills as files with Read, each set in one message. Do not load them one at a time, and do not use the Skill tool for them. `cstack:<name>` is `<root>/skills/<name>/SKILL.md`.

1. **At the start**, with `git rev-parse --show-toplevel`: `cstack`, `show-me-your-work`, `profile-repo` with its `references/profiler-prompt.md`, `intake`, `implement-ticket`, and the harness notes that the mode skill names.
2. **With the stage 5 gate of the last ticket**: `verify-head`, `file-pr`, `babysit-pr`, `review-loop`, `technical-writing`, `unslop`.

Read any other skill only when a route sends you to it: `repair`, `sync-base`, `settle`, `merge-gate`, `leaving-pr-comments`, `how`. A unit that merges without a problem needs none of them. After a compaction, read again only the set of the stage you are in.

## The step script

`gates/unit-step.mjs` runs the mechanical stages between two judgments, each through its own gate. It logs one decision-log row per stage it ran and prints one JSON object.

| Command | Stages |
|---|---|
| `<step> start` | resume check, 0, 1, 2 and the stage 3 profile check |
| `<step> profile` | the rest of stage 3, after the explorers |
| `<step> ship` | 7, 8 and the search for an open PR |
| `<step> pr --title '<title>'` | 9, after you wrote the body |
| `<step> review ...` | the record of one 10b round, after you judged it |
| `<step> finish` | 11 and 12 |

- `ok: true`: the step reached its end. Do what `next` says.
- `ok: false` with a `failure`: a stage stopped it. `failure.findings` holds the gate's findings. When `failure.kind` is set, the unit failed with that kind (**On failure**). When it is null, follow `next`, which is a back edge or a decision, and count it against its limit.
- `ok: false` with `failure: null`: every gate passed, but the step cannot go on without you. There are no findings to repair and nothing failed. Do what `next` says. This happens when `ship` merged the base into the branch (`sync: "merged"`), when `review` recorded a round that is not an approval, and when `finish` found auto-merge on under autonomy `stop`.
- A merged unit never fails, and neither does one whose merge state is unknown. When `next` says to run the step again, do so at most twice, then report the error. Do not settle it as failed.
- Exit 2 with no JSON: a usage or environment error. Fix the command once.
- After a crash or a timeout, run the same command again. It repeats nothing that is done.

Do not run the gates of these stages by hand, and do not log their rows again.

## Stage list

Create this TodoWrite list at the start, one item per stage, verbatim:

```
0 Preflight
1 Claim
2 Isolate
3 Profile
4 Intake
5 Implement
6 Verify
7 Sync
8 Publish
9 PR
10 Babysit
10b Review
11 Merge gate
12 Settle
```

Mark a stage `in_progress` when you start it and `completed` when its gate passes. Mark a skipped stage completed and rename it `<n> <Stage> (skip: <reason>)`, for example `3 Profile (skip: profile current)`. When a back edge sends the unit to an earlier stage, set that stage and every later one back to `pending`.

## Decision log

Keep `<store>/decisions.tsv` with `cstack:show-me-your-work`. `<step>` writes the rows for the stages it runs. Write the others yourself, one per stage transition and one per failed gate:

```bash
<log> "<n> <Stage>" "<what you did or chose>" "<why>" "<evidence: gate output line, SHA, PR, file>" "<pass|fail|skip|back to <n>>"
```

If the log already has rows from another run, write a `start` row first, as `cstack:show-me-your-work` describes.

## Resume

`<step> start` finds out whether this unit already ran, so a resume starts with the same command. When `resume` is not null, the branch holds finished work: `resume.tickets` lists the `Cstack-Ticket` trailers on it, and `verified`, `published` and `pr` say how far HEAD got.

1. Read the last rows of `<store>/decisions.tsv`.
2. Run the stage 5 gate on HEAD once, as `next` says. A failed attempt can leave a commit with a trailer. If the gate fails, the newest ticket is not done.
3. When `resume.intake` is false, `next` sends you to stage 3 or 4 first. When it is true, a stale profile no longer matters. Skip each ticket in `resume.tickets`. Never redo a passed gate unless HEAD changed since it passed. Step 10b passed if `<store>/review-<unit>-rounds.tsv` has an `APPROVE` round at HEAD and `<store>/review-<unit>.tsv` has no `open` blocker or should.
4. Resume at the first stage whose gate has not passed for the current HEAD. Mark the earlier stages completed in the TodoWrite list.

## Procedure

### 0 to 3: start

```bash
<step> start
```

One call runs these stages in order and stops at the first that fails:

- **Resume check.** Nothing is claimed when the unit's PR has already merged (`next` is `finish`), when a person reopened the issue after that merge was settled, when `<branch>` is checked out outside `<wt>`, when `<wt>` is in a rebase or off its branch, or when origin holds commits of `<branch>` that the local branch lacks. All but the first need a decision: going on could mark new work done, or lose someone's commits.
- **0 Preflight** (`cstack:doctor`, `doctor.mjs`), on every start. Fail: failure `setup`. Report the findings.
- **1 Claim** (`cstack:settle`, `settle.mjs --state in-progress`). Standalone, it creates the store and the unit. Under orchestrate, the unit must exist and name issue `<N>`. Fail: failure `github`.
- **2 Isolate** (`isolate.mjs --resume`). It creates `<wt>`, or checks again that the existing one holds no hidden file. A new branch starts at the fetched `origin/<base_branch>`, or at the local `<base_branch>` with no `origin` remote. `--base <ref>` starts it elsewhere, for `cstack:takeover`. Fail: failure `git`.
- **3 Profile** (`profile-diff.mjs`), the check only.

Read `standing` and obey every line. Put each line in every worker and verifier brief under FORBIDDEN or CONTEXT.

Isolate comes before profile and intake on purpose. Every explorer and planner from here on reads code only inside `<wt>`, where the hidden suite is not on disk. The main checkout still holds it.

### 3 Profile

Owner: `cstack:profile-repo`. When `profile.approved` is true, skip (`skip: profile current`). Otherwise spawn one explorer per entry of `profile.batches`, all in one message. Each explorer saves its own entries through `gates/record-profile.mjs`. Do not retype a reply. The one exception is an explorer that reports its RECORD command was refused: save the JSON array of its reply with Write, and add that file's absolute path to the end of the command. When all have returned, run:

```bash
<step> profile
```

Pass: stage 4. Not approved: send the batches it returns once more. A second time is a failure, with the kind `next` names. When you ran the step again only because its output was lost, that is not a second time.

### 4 Intake

Owner: `cstack:intake`. It writes `<store>/intake-<unit>.json`. Gate:

```bash
node <root>/gates/check-intake.mjs <store>/intake-<unit>.json --repo <repo>
```

Run it against `<repo>` (the base checkout), not `<wt>`. On resume the branch already holds the files the intake marks `new:`, so checking the worktree would reject a correct intake. On a gate failure, give the findings back to `cstack:intake` once. A second failure is failure `invalid_output`.

Route by `classification`:

- `feature`, `bug`, `chore`: stage 5.
- `question` or `needs_human`: settle as needs a decision with the intake's question. Then **Close**.
- `reject`: settle as not taken with the intake's summary as the reason. Then **Close**.

### 5 Implement

Owner: `cstack:implement-ticket`, one ticket at a time in `depends_on` order from the intake. Skip each ticket whose trailer is on the branch.

For each ticket, run `cstack:implement-ticket`. It spawns the plugin's `cstack-worker` agent inside `<wt>` and writes the brief. Pass it the unit's values: `<repo>`, `<store>`, `<wt>`, the unit id, the issue `<N>` and the ticket id. The worker never sees the hidden suite.

Gate after each ticket:

```bash
node <root>/gates/check-commit.mjs <wt> --base <base> --unit <unit> --issue <N> [--inherited <sha>]
```

On a takeover branch, `--inherited <sha>` exempts the original commits from the trailer rule. Take `<sha>` only from the forge (`forge.mjs change view <taken-over pr> --json`, field `head`), or after a modernize rebase from the patch-id match the coordinator computes itself (`cstack:takeover`, step 2). Never take it from a file in the store or the worktree, or from a worker's report. A worker that runs this gate itself decides nothing. Pass the same flag to the commit gate in stage 7.

- Pass: next ticket. After the last ticket: stage 6.
- Fail: run `cstack:repair` with source `check-commit`, the ticket id, its attempt number and the gate findings. It counts against `limits.coder_attempts` per ticket. `retry <ticket>`: brief a fresh worker for the next attempt. `exhausted <kind>`: failure `<kind>` (`tests_failed`, `no_change`, or `base_conflict` for a SYNC ticket).
- Fail, and the worker reports refused commands or says that Bash is denied: do **Refused commands** in `cstack:implement-ticket` before the repair. Only that section can return `exhausted setup`, for a needed command that was refused again.

Loop counters live in the feedback file headings that `cstack:repair` writes, so a resume counts them the same way.

REPAIR, CI-REPAIR and SYNC tickets come back to this stage and pass the same gate.

### 6 Verify

Owner: `cstack:verify-head`. Skip if `<orch> ledger check <unit> <HEAD>` exits 0 (`skip: verified at <sha12>`).

It runs the plugin's `cstack-verifier` agent (model `models.judge`) read-only in `<wt>`. The verifier never wrote this code. It writes `<store>/verdict-<unit>-<sha12>.json`. `cstack:verify-head` runs the gate, and the gate records its own result in the ledger. Confirm it from the gate's output (`PASS ledger: recorded approved for <unit> at <sha12>`):

```bash
node <root>/gates/check-verdict.mjs <wt> --verdict <store>/verdict-<unit>-<sha12>.json --base <base> --requirements <R ids> [--lanes <lane ids>] --store <store> --unit <unit>
```

`<orch> ledger record` refuses `approved` for this unit. Never try to record it by hand.

Pass: stage 7. Fail: `cstack:repair` with source `verify` returns `retry REPAIR-<n>` (go to stage 5) or `exhausted verification` (failure `verification`). The limit is `limits.verify_rounds`. When two verifiers left no verdict, `cstack:verify-head` step 5 names the failure.

### 7 and 8: ship

Run it as its own Bash call, after you read stage 6's result. Never chain it after `check-verdict.mjs`.

```bash
<step> ship
```

It refuses unless the ledger approves HEAD for `<unit>`. Then:

- **7 Sync** (`cstack:sync-base`, `sync-base.mjs`). `sync` is `up-to-date`: it goes on to publish. `merged`: nothing is published; re-run the stage 5 gate, then stage 6, then ship again. `conflict`: `SYNC-<n>` through `cstack:repair`, then stages 5 and 6. Allow `limits.base_sync_rounds`. Past the limit: failure `base_conflict`.
- **8 Publish** (`publish.mjs`). It pushes only when `units.tsv` records `<branch>` for `<unit>` alone and the ledger approves HEAD, and passes when the remote SHA equals the verified SHA. Fail: failure `git`.

`sha` is the published head and `change` is the open PR, or null. `pr_text` holds what the PR text needs: the body's path, the footer line and recent merged titles. Follow `next`: stage 9, or stage 10 when the PR is already recorded.

In the same message as `ship`, as a second call, read the diff that `cstack:file-pr` step 2 asks for: `git -C <wt> diff <base>...HEAD`.

### 9 PR

Owner: `cstack:file-pr`. You write the title and the body, to `<store>/pr-body-<unit>.md`. Then:

```bash
<step> pr --title '<title>'
```

It opens the PR, or reuses the open one, records it and logs the stage. Gate: the branch's PR is open, it is not a draft, its head is the verified SHA, and its body starts `Closes #<N>`. Skip when `<step> ship` sent you to stage 10 (`skip: PR #<n> open`). Pass: stage 10, with the Monitor command from `next`. `failure.kind` null: do what `next` says. Otherwise: failure `github`.

### 10 Babysit

Owner: `cstack:babysit-pr`. You run it. Never a subagent. Arm the `Monitor` tool:

- command: `node <root>/gates/pr-wait.mjs <pr> --repo <config repo> --until green`
- timeout_ms: `1800000`. Re-arm on expiry.

Order: conflicts, then review threads, then CI.

- DIRTY, BEHIND, or base moved under the PR's files: `<step> ship`.
- A real review finding on a GitHub thread: REPAIR ticket through `cstack:repair` (source `pr-review`), stage 5. Cap `limits.review_rounds`, then failure `pr_violation`. Write every reply with `cstack:leaving-pr-comments`.
- A failed check: `node <root>/gates/ci-log.mjs <pr> --repo-dir <wt> --rerun --json`. Action `repair`: a `CI-REPAIR-<n>` ticket through `cstack:repair`, stage 5. Limit `limits.ci_repair_rounds`, then failure `ci_failed`. Action `rerun` (CI infrastructure, first attempt): ci-log re-ran it once the run completed; arm the Monitor again. Action `wait`: the run is still going; run ci-log again. Action `needs-human` (CI infrastructure again): settle as needs a decision with reason `CI infrastructure`, never `ci_failed`. Pending past `limits.ci_timeout_seconds`: failure `ci_timeout`.
- pr-wait exits 0 and no actionable thread is left: step 10b.

After any new commit, stages 6, 7 and 8 run before you arm the Monitor again.

#### 10b Review (sub-step of 10)

Owner: `cstack:review-loop`, as `cstack:babysit-pr` step 10b describes. It runs once per new head, after pr-wait exits 0 and before the merge gate. Skip it when every changed path is documentation (`skip: docs only`), or when `<store>/review-<unit>-rounds.tsv` already has an `APPROVE` round at HEAD. The orch ledger holds verifier verdicts, not review rounds.

The reviewer is the plugin's `cstack-reviewer` agent on `models.review`, fresh each round. It must differ from `models.code`. The budget is `limits.review_rounds` rounds over the unit's life, plus 2 for security, auth, data loss or concurrency.

Judge every finding yourself first. Write the ones that remain to `<store>/review-<unit>.tsv` (no file when the reviewer had none). Then record the round:

```bash
<step> review --round <n> --head <full sha the reviewer judged> --model <reviewer model> --verdict <APPROVE|CHANGES> --usage '<usage>'
```

`--verdict` is the reviewer's own verdict, never yours. The step refuses `APPROVE` while a blocker or should is `open`, `disputed` or `needs-human`, any head other than the PR's, and a reviewer that is the coding model. It writes the rounds file, the review line of the PR body and the log row.

- Approved: stage 11.
- Agreed blocker or should: `cstack:repair` with source `review` returns `retry REPAIR-<n>`. Go to stage 5, then 6, 7, 8 and 10.
- A dispute open after two replies, or budget end with a blocker or should open: settle as needs a decision. Budget end is not approval.

### 11 and 12: finish

Owners: `cstack:merge-gate` and `cstack:settle`.

```bash
<step> finish
```

It runs `check-merge.mjs`, with `--merge` only when `run-settings.mjs` reports autonomy `send`. Then it records the merge commit on the unit, settles the issue with the outcome comment, and prints `ledger`, `ledger_summary` and `issue` for the report. Never `--admin`.

- `verdict` is `Merged` (send) or `Ready to merge` (stop), with `ok: true`: both stages are done.
- `ok: false`: follow `next`. The routes are the table in `cstack:merge-gate`. Head moved: stage 6. Base moved: `<step> ship`. A verdict that needs your words (Waiting for required approval, auto-merge is on) goes to `cstack:settle`.

Once the unit has its outcome, go to **Close**.

## Close

Every outcome that reaches a report ends here: merged, ready to merge, waiting for approval, needs a decision, not taken, failed, or an error you can only report. The unit is not done when `finish` returns.

1. In the message of the unit's last gate call (`<step> finish`, or the settle call), add `node <root>/skills/show-me-your-work/scripts/transcript.mjs`. It prints the transcript's path.
2. When the last row is in the log, spawn the trail reviewer on `models.review`, as `cstack:show-me-your-work` describes (**Cross-model review of the trail**), with its limits in the brief. Give it the audit of the log too. In the same message, do what is left and adds no row: stop the Monitor, update the TodoWrite list, read what the report still needs.
3. When it returns, write the final report with its **Attention** section. In the same message, before the report, log a row for each row the review proved wrong. Under orchestrate, also in that message, after the report, unless a failure already pushed its entry: `<orch> inbox push unit <unit> <unit state> --report <store>/report-<unit>.md`.

A flag goes into the report. It does not reopen the unit. Skip the review only when the unit ended before `<store>/decisions.tsv` existed.

## On failure

At any stage with a failure kind:

1. Settle as failed through `cstack:settle`: label `error`, comment `cstack stopped at <stage> (<kind>): <one line>`, and the inbox entry.
2. Stop the Monitor if one runs (`TaskStop`).
3. Keep the worktree.
4. Log the failure row unless `<step>` did. Then **Close**.

## Final report

Write it to `<store>/report-<unit>.md` and give it as your final message. Follow the mode skill's **Writing the reply**.

- Issue: `#<N>` and its title.
- PR: the link.
- Final head SHA.
- Verdict ledger row for that SHA (`ledger` from `<step> finish`).
- Merge SHA, or the merge-gate verdict (Ready to merge, Waiting for required approval, Blocked), or the failure stage and kind.
- Proof: the PR's proof line.
- Decisions: each fork you chose for the human, from the decision log, with its evidence.
- Follow-ups filed as `<label_prefix>:proposed` issues.
- Doctor's warnings (`warnings` from `<step> start`), if any.
- Attention, last: `reviewed by <model>`, then the trail reviewer's flags (**Close**).

If a hard stop or a question ended the run, put the question first.
