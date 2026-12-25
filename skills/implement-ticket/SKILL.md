---
name: implement-ticket
description: "Use when a cstack unit needs one ticket implemented in its worktree (T1, REPAIR-1, CI-REPAIR-1, SYNC-1). The unit coordinator spawns one worker subagent, then decides the attempt with check-commit.mjs. The worker's own account never counts. On FAIL it routes the findings to cstack:repair."
---

<!-- Adapted from pstack skills/poteto-mode/playbooks/feature.md and playbooks/bug-fix.md @ 519d36a (MIT, Lauren Tan). -->
<!-- Based on Cardinal's coder/verifier roles. -->

# Implement one ticket

The unit coordinator runs this skill. The coordinator never edits product code. One worker subagent writes the code. The `check-commit.mjs` gate decides whether the attempt counts.

[The unit flow](../../docs/unit-flow.md) is the contract. When this skill and that file disagree, the contract wins.

## Inputs

| Input | Where it comes from |
|---|---|
| Plugin root | Two directories up from this skill's base directory |
| Repo root, store, unit id, issue `N` | The caller (`cstack:unit`) |
| Worktree | The path `gates/isolate.mjs` printed. Never create a worktree any other way. |
| Ticket id | The caller. `T<n>` comes from `<store>/intake-<unit>.json`. `REPAIR-n`, `CI-REPAIR-n` and `SYNC-n` come from the latest section of the feedback file. |
| Feedback file | `<store>/feedback-<unit>.md` |
| Config | `<worktree>/.cstack/config.json`, read with `jq` or Node. Defaults are in `templates/config.json`. |

## Steps

### 1. Skip a ticket that is already done

Progress lives in git. List the ticket trailers on the branch:

```sh
git -C <worktree> log --format=%B origin/<base>..HEAD | grep '^Cstack-Ticket:'
```

If the ticket id is in the list, run the gate in step 4. If the gate passes, the ticket is done. Return PASS without spawning a worker. If the gate fails, the last attempt failed before a crash. Continue at step 5 with those findings.

### 2. Read the ticket

- For `T<n>`, read the ticket from `<store>/intake-<unit>.json`: title, requirement ids, `depends_on`, `target_files`. Take the requirement text from the same file.
- For a repair ticket, read the latest feedback section whose heading starts with the ticket id. It holds the task, the findings and the acceptance criteria.
- Read the classification from `<store>/intake-<unit>.json` (`feature`, `bug` or `chore`). It picks the method line in the brief.
- Read the unit's lane ids with `node <root>/gates/orch.mjs --store <store> unit get <unit>`. Standalone units with no lanes have none.
- Count earlier attempts at this ticket: the feedback sections headed `## <ticket> attempt <k>`. This attempt is the highest `k`, or 1 when there is none.

Record the pre-attempt head: `git -C <worktree> rev-parse HEAD`.

Find the lint and format commands for the brief, once per unit. When the repo documents none, the brief says `none`. Otherwise print the allow rules of this session's role. The role is `coordinator` when `CSTACK_COORDINATOR` is 1, else `worker`:

```sh
node <root>/gates/run-settings.mjs --permissions <role> --repo-dir <repo> | jq -r '.permissions.allow[]'
```

- Name a command in the brief only when a `Bash(...)` rule matches it from its first word. A `*` in a rule stands for any text. A `cd <dir> &&` in front of the command does not count. Spell the command as the rule spells it.
- Leave every other command out of the brief. Log one row for it: `left out <command>`, with the reason `no allow rule for <role>`.
- Codex has no allowlist. There, name every documented command.

### 3. Spawn one worker

Spawn exactly one `Agent`:

- `subagent_type`: `cstack-worker`, the plugin's worker agent. Claude Code lists it with the plugin prefix.
- `model`: config `models.code`. If it is `inherit`, omit `model`.
- No `isolation`. The unit worktree already isolates the work, and the worker must commit there.
- `run_in_background: false`, per the mode skill's **Background** rule: the next gate needs the result.

Write the brief with these headings. Give paths, not pasted bulk.

```
GOAL
Implement ticket <id> of issue #<N> in unit <unit>: <title>.

SCOPE
Worktree: <worktree>. Work and commit only there.
Ticket: <id>. Requirements: <R1: text>, <R2: text>.
Target files (a starting point, not a limit): <target_files>.
Lanes (graded later by a hidden suite you never see): <ids or none>.

CONTEXT
Intake: <store>/intake-<unit>.json
Feedback: <store>/feedback-<unit>.md. Act on the latest section for <id>. <"none yet" on attempt 1>
Tracked files, without hidden paths: jq -r '.files | keys[]' <repo>/.cstack/profile.json
Attempt: <k> of <limits.coder_attempts>.
Method: <one line, see below>

ACCEPTANCE
- The ticket is implemented. Behaviour outside it is unchanged.
- Code changes come with tests in the repo's own suite that drive the app's boundary (for a library, its public API).
- `node <plugin root>/gates/run-tests.mjs <worktree>` passes at your final commit. It runs config test_command in the worktree. Run other repo tools from the directory that holds them, spelled as the allow rule spells them: `cd <worktree>/frontend && npm ci` passes where `npm ci --prefix <worktree>/frontend` is refused.
- Lint and format: <the permitted commands, or none>. Run no others.
- Every commit carries the three trailers.

VERIFY
The coordinator runs this gate after you finish. Your report does not replace it.
node <plugin root>/gates/check-commit.mjs <worktree> --base origin/<base> --unit <unit> --issue <N>

FORBIDDEN
Hidden paths (never read, list or edit): <paths_hidden>.
Off-limits paths (never edit): <paths_off_limits>.
No push, no PR, no merge of a PR, no rebase, no amend of earlier commits, no reset.

REPORT
Commits made (sha, subject). What changed and why, in three lines or fewer.
The last test command output you observed (tail only). Anything you could not do.
Each refused command, word for word. One refusal does not mean that Bash is denied: go on with your other commands first.
```

Method line by classification:

- **feature.** Name the data shape first. Choose a structure that makes invalid states impossible, instead of one more branch or flag. Make the smallest change that delivers the ticket. Commit in small steps, and check each one before the next.
- **bug.** Reproduce the bug first with a failing boundary test. Run it before the fix, and see it fail for the reason the issue gives. Every shipped line traces to that evidence. Fix the root cause, not the symptom. The repro must pass after the fix.
- **chore.** Make the change. Documentation-only work needs no tests. Do not add tests that only assert document strings.
- **repair tickets.** Resolve every finding in the latest feedback section without regressing earlier work.

### 4. Run the gate yourself

The worker's claims never count (non-negotiable 1). Run the gate on the worktree:

```sh
node <root>/gates/check-commit.mjs <worktree> --base origin/<base> --unit <unit> --issue <N> [--inherited <sha>] --json
```

Only this run decides. A worker that runs `check-commit.mjs` itself decides nothing. On a takeover branch, add `--inherited <sha>`. Take `<sha>` only from the forge (`forge.mjs change view <taken-over pr> --json`, field `head`), or after a modernize rebase from the patch-id match the coordinator computes itself (`cstack:takeover`, step 2). Never take it from a file in the store or the worktree, or from a worker's report.

Then apply two checks the gate cannot make, because it sees the whole branch and not this ticket:

- HEAD moved since the pre-attempt head. If not, add the finding `no change: the attempt made no commit`.
- A commit after the pre-attempt head carries `Cstack-Ticket: <id>`. If not, add the finding `trailers: no commit carries Cstack-Ticket: <id>`.

The attempt passes only when the gate exits 0 and both checks hold. Exit 2 is a usage error in your call. Fix the call and rerun. It is not an attempt.

### 5. Record and route

Log one row per gate result with `cstack:show-me-your-work` in `<store>/decisions.tsv`. Evidence is the HEAD SHA and the gate name.

- **PASS.** Return PASS with the HEAD SHA to the caller. The caller takes the next ticket in dependency order, or moves to verify.
- **FAIL, and the worker reports refused commands or says that Bash is denied.** Do **Refused commands** below first.
- **FAIL.** Run `cstack:repair` with source `check-commit`, the ticket id, the attempt number and the gate's findings (`check: detail` each). Repair appends the feedback section and returns one of two answers:
  - `retry`. Go back to step 2 for the same ticket with a fresh worker. The brief carries the new feedback section.
  - `exhausted <kind>`. Return the failure kind to the caller (`tests_failed`, `no_change` or `base_conflict`). Keep the worktree as it is.

## Refused commands

"Bash is denied" in a worker's report is a claim, and it never settles the unit. When the gate passed, log the refused commands and go on. When the gate failed for a cause that no refusal explains, such as a wrong change, run `cstack:repair` as usual. When the worker stopped early or left work undone because of a refusal:

1. Read in the report which commands were refused. When it names none, go on with step 2.
2. Run `git -C <worktree> status --short` and `node <root>/gates/run-tests.mjs <worktree>` yourself, each as its own call. The worker has your session's allowlist, so your result holds for the worker too. Only a refusal matters here. A failing test is not a refusal.
3. When both ran, the shell works. Log one row, `refused <ticket>`, with the commands as evidence. Spawn a fresh worker for the same attempt, with the same brief. Add one CONTEXT line per refused command: `Refused earlier: <command>. Use <form>.` or `Refused earlier: <command>. Leave it out.` Take the form from **Refused shapes** in the [harness notes](../cstack/references/claude-code-notes.md). If step 2 showed uncommitted changes, tell the worker to review them and continue from them. Then run step 4 of **Steps** again.
4. Respawn this way once per ticket. When the log already has a `refused <ticket>` row, run `cstack:repair` with the gate's findings, as for any other failure.

Return `exhausted setup` only when both of these hold:

- The ticket cannot be done without the command. `git commit`, `run-tests.mjs` and an install that the ticket needs are such commands. A lint check, a search or a file listing never is.
- The command was refused again, to the fresh worker or to you, in the form an allow rule names.

Name the command in the return value, and the `permissions_allow` rule that a person can add. Never add the rule yourself.

## Rules

- One worker per attempt, plus the one respawn in **Refused commands**. Never two writers in one worktree.
- Never fix the code yourself to make the gate pass. Route every finding through `cstack:repair`.
- Review the worker's diff (`git -C <worktree> diff <pre-attempt head>..HEAD --stat`) before you summarize it. Write your own summary.
- A new commit voids any earlier verdict for this unit. Verify runs again before publish.
