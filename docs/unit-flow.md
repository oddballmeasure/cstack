# Unit flow (contract for Phase 3 skills)

A **unit** is one piece of work that ends as one PR. `cstack:unit` drives it. This file is the contract every unit-path skill follows. When a skill and this file disagree, this file wins. Fix the skill.

## Names and places

| Thing | Value |
|---|---|
| Plugin root | Two directories up from any skill's base directory. Gates are `<plugin root>/gates/*.mjs`. Run them with `node`. |
| Run slug | Standalone issue: `issue-<N>`. Under orchestrate: the program slug. |
| Run store | `<repo root>/.cstack/runs/<slug>/` (gitignored). Use `node <root>/gates/orch.mjs --store <repo root>/.cstack/runs/<slug> ...`. Always pass `--store` with an absolute path. |
| Unit id | Standalone: `U1`. Under orchestrate: the id in `units.tsv`. |
| Branch | `cstack/<N>-<slug>`, where `<slug>` is the issue title lowercased, non-alphanumerics to `-`, at most 40 chars. |
| Worktree | `~/.local/state/cstack/worktrees/<owner>-<repo>/<branch with / replaced by ->`. Create it only with `gates/isolate.mjs`; `--resume` checks an existing one again. A checkout of the branch anywhere else is not the unit's, and `unit-step.mjs` never adopts or removes it. A new branch starts at the fetched `origin/<base_branch>`, or at the local base branch when there is no `origin` remote. |
| Intake | `<store>/intake-<unit>.json` (one per unit, so a program store can hold many). Format: header of `gates/check-intake.mjs`, example in `templates/intake.json`. |
| Verdict | `<store>/verdict-<unit>-<sha12>.json`. Format: header of `gates/check-verdict.mjs`. |
| Profile entries | `<store>/profile-<unit>/batch-<n>.json`, each saved by its explorer through `gates/record-profile.mjs`. Every new cut of the batches, and an approved profile, removes them. |
| Review ledger | `<store>/review-<unit>-rounds.tsv`, written by `unit-step.mjs review`, and `<store>/review-<unit>.tsv`, the findings as the coordinator graded them (`cstack:review-loop`). |
| PR body | `<store>/pr-body-<unit>.md`, written by the coordinator before `unit-step.mjs pr`. |
| Feedback | `<store>/feedback-<unit>.md`. Append-only. The latest section is what the implementer must act on. |
| Decision log | `<store>/decisions.tsv` via `cstack:show-me-your-work`. One row per stage transition and per failed gate. |
| Run record | `<store>/run.json`, written by `cstack:program`, `cstack:full-send` or `cstack:full-stop`. Per-run `autonomy` and `parallel`. Read them with `gates/run-settings.mjs --store <store>`. |

## Commit trailers

Every implementer commit carries:

```
Cstack-Unit: <unit id>
Cstack-Ticket: <ticket id>        (T1, REPAIR-1, CI-REPAIR-1, SYNC-1)
Refs: #<issue>
```

`check-commit.mjs --unit <id> --issue <N>` enforces `Cstack-Unit` and `Refs`. A ticket is done when its `Cstack-Ticket` trailer is on the branch AND `check-commit.mjs` passes at HEAD. A failed attempt also leaves its trailer behind, so the trailer alone is not enough. On resume, always run `check-commit.mjs` at HEAD first, then skip the tickets that are done. Progress lives in git.

`check-commit.mjs` and `check-verdict.mjs` both need a pass of `test_command` at HEAD's tree. The first stores its test run in the git directory, where a helper can write too, so the stored pass counts only with a proof. An approved `check-commit.mjs` prints the proof as `tests_proof`, the sha256 of the stored record, and the coordinator passes it to `check-verdict.mjs --tests-proof`. If the hash, the tree or `test_command` differs, or there is no proof, the gate runs the tests.

## Stages

Each stage names the skill that owns it, the gate that decides it, and where it goes next. Limits come from config `limits`.

| # | Stage | Owner skill | Gate | Pass → | Fail → |
|---|---|---|---|---|---|
| 0 | Preflight | `cstack:doctor` | `doctor.mjs` | 1 | stop, failure `setup` |
| 1 | Claim | `cstack:settle` | `gates/settle.mjs --state in-progress` | 2 | stop, failure `github` |
| 2 | Isolate | `cstack:unit` | `isolate.mjs` | 3 | failure `git` |
| 3 | Profile | `cstack:profile-repo` | profile covers all tracked files | 4 | stop, failure `setup` |
| 4 | Intake | `cstack:intake` | `check-intake.mjs` (one corrective retry) | 5 if feature/bug/chore | settle `needs-human` (question, needs_human, reject) or failure `invalid_output` |
| 5 | Implement | `cstack:implement-ticket`, one ticket at a time in dependency order | `check-commit.mjs`, run by the coordinator (on a takeover, `--inherited <sha>` from the forge exempts the original commits from trailers) | next ticket, then 6 | `cstack:repair` up to `coder_attempts` per ticket, then failure `tests_failed` or `no_change`. Failure `setup` only when a command the ticket needs was refused again after a respawn or a corrected call |
| 6 | Verify | `cstack:verify-head` | `check-verdict.mjs --store --unit`, which records its own result in the ledger | 7 | REPAIR ticket → 5, up to `verify_rounds`, then failure `verification` |
| 7 | Sync | `cstack:sync-base` | `gates/sync-base.mjs` | 8 (unchanged), or re-run 5's gate then 6 (merged) | conflict → SYNC ticket → 5, up to `base_sync_rounds`, then failure `base_conflict` |
| 8 | Publish | `cstack:unit` | `gates/publish.mjs` (ledger approves HEAD; remote SHA equals verified SHA) | 9 | `ledger` finding → 6; else failure `git` |
| 9 | PR | `cstack:file-pr` | PR exists for the branch, body starts `Closes #N` (`Takes over #<pr>` for a takeover with no issue) | 10 | failure `github` |
| 10 | Babysit | `cstack:babysit-pr` | `pr-wait.mjs --until green` under Monitor | 10b | failed check → `gates/ci-log.mjs` → CI-REPAIR ticket → 5, up to `ci_repair_rounds`, then failure `ci_failed`. A check that failed before the repo's own steps ran (CI infrastructure) → one re-run, then needs a decision, never a repair. Verified PR review finding → REPAIR ticket (`cstack:repair` source `pr-review`) → 5, up to `review_rounds`, then failure `pr_violation`. DIRTY → 7. |
| 10b | Review (sub-step of 10, once per new head; skipped for docs-only diffs) | `cstack:review-loop` | ledger: an `APPROVE` round at HEAD, no open blocker or should | 11 | agreed finding → REPAIR ticket (`cstack:repair` source `review`) → 5, up to `review_rounds` rounds (5 for security, auth, data loss, concurrency). Dispute after two replies or budget end → settle `needs-human`. |
| 11 | Merge gate | `cstack:merge-gate` | `check-merge.mjs` (`--merge` merges only under the run's effective autonomy `send`, from config and `<store>/run.json`; also requires a review-loop APPROVE round at HEAD and no open blocker or should, unless the local diff from the merge base (renames split) is docs-only (config `docs_paths` when set), or a suite unit, `E2E` or `E2E-<name>` on track `e2e`, touches only the merge base's `paths_hidden` and the config's `e2e_command`) | 12 | head moved → 6, base moved → 7, else failure `pr_violation` |
| 12 | Settle | `cstack:settle` | `gates/settle.mjs` | done | |

Every outcome, failures included, closes with the cross-model review of the decision log (`cstack:show-me-your-work`) before the final report. The report carries its Attention section.

After any new commit, the old verdict is void. Stage 6 must run again before 8.

Isolate runs before profile and intake, so explorers and planners read code only in the sparse worktree, where the hidden suite is not on disk.

### Mechanical stages

`gates/unit-step.mjs` runs the stages that need no judgment, so the coordinator makes one call for each group:

| Command | Stages | Stops when |
|---|---|---|
| `start` | resume check, 0, 1, 2, the check of 3 | the PR already merged, the issue was reopened after that, the branch is someone else's, the worktree is in a rebase or off its branch, a gate fails, or the profile check is done |
| `profile` | the merge of the recorded entries, the hashes and the gate of 3 | the profile is not complete |
| `ship` | 7, 8, the search for an open PR | the ledger does not approve HEAD, the sync made a new HEAD or conflicts, or publish fails |
| `pr` | 9, with the title and body the coordinator wrote | the ledger does not approve HEAD, HEAD is not published, the body lacks a required line, a person closed the recorded PR, or the forge does not then show that PR open at the verified head |
| `review` | the record of one 10b round the coordinator has judged | the head is not the PR's, the round is not the next one, or the verdict is `APPROVE` while a blocker or should is open, disputed or needs-human |
| `finish` | 11, 12 (outcomes merged and merge-ready) | the merge gate does not pass, or auto-merge is on under `stop` |

Each stage still runs its own gate as its own process, and the gate decides. The script writes no ledger row, and it merges only through `check-merge.mjs`, with `--merge` only when `run-settings.mjs` reports `send`. `ship` never follows stage 6 by itself: the coordinator reads the verdict first. `review` records what a reviewer said and never approves by itself: `check-merge.mjs` still reads the ledger files and decides. The script logs a row for each stage and is safe to run again after a crash. The header of the file gives the JSON it prints.

## Subagents

| Role | Agent | Model (config `models`) | Where |
|---|---|---|---|
| Implementer | `cstack-worker` | `code` | inside the unit worktree; it never sees the hidden suite |
| Verifier | `cstack-verifier` | `judge` | same worktree, read-only; it never wrote this code |
| Explorer | `cstack-explorer` | `gather` | read-only, for profile and how; saves profile entries through `record-profile.mjs` |
| Reviewer | `cstack-reviewer` | `review`, never the same model as `code` | read-only, fresh per round, step 10b (`cstack:review-loop`) and `cstack:council` |

The unit skill is the coordinator. It never edits product code itself. Each agent file is a complete role card, so no brief sends a helper to the `cstack` mode skill. Every implementer and verifier brief includes: the worktree path, the ticket or unit, requirement ids and text, lane ids, the feedback file path, and the exact gate the work must pass.

## Failure kinds

`invalid_output`, `tests_failed`, `no_change`, `verification`, `ci_failed`, `ci_timeout`, `base_conflict`, `pr_violation`, `git`, `github`, `setup`, `usage_limit`, `crash`, `deploy` (`cstack:deploy` only).

On failure: settle `error` with the comment `cstack stopped at <stage> (<kind>): <one line>`. Write the line to `<store>/failure-<unit>.txt` and push it: `node gates/orch.mjs --store <store> inbox push unit <id> error --report <store>/failure-<unit>.txt`. Keep the worktree for inspection.

## Outcomes

| Outcome | Label | Comment prefix |
|---|---|---|
| merged | `done` | `cstack resolved this in` |
| merge-ready (autonomy stop) | `in-progress` (unchanged) | `cstack: ready to merge`, or `cstack: waiting for required approval` |
| needs a decision | `needs-human` | `cstack needs a decision before continuing` |
| not taken | `needs-human` | `cstack is not taking this issue:` |
| failed | `error` | `cstack stopped at` |

Every comment and PR body ends with the badge line from `templates/footer.md`. Replies on PR threads also start with the callout header from `cstack:leaving-pr-comments`.

## Scripts this flow adds (Phase 3)

| Script | Purpose |
|---|---|
| `gates/settle.mjs <issue> --state <state> [--comment-file f]` | One state label on the issue. Posts the comment unless a comment with the same first line already exists. |
| `gates/sync-base.mjs <worktree>` | Fetch, then merge `origin/<base>` with `--no-ff`. Reports `up-to-date`, `merged`, or `conflict` with the conflicted files. Conflict markers stay in the tree for the SYNC ticket. |
| `gates/publish.mjs <worktree> --store <dir> --unit <id>` | Refuse unless `units.tsv` records the branch for the unit and for no other unit, and the ledger approves HEAD. A suite unit (`E2E` or `E2E-<name>`) must have track `e2e`. `program-final` is never published. Then push with `--force-with-lease` pinned to the observed remote head, and confirm the remote SHA equals local HEAD. |
| `gates/ci-log.mjs <pr> [--rerun]` | Failed required or other checks on the PR head with a bounded log tail each (Actions job logs, else the check's output summary). Marks each `project` or `infra` (`gates/lib/ci-infra.mjs`) and names the action: `repair`, `rerun` (re-run once with `--rerun`, after the failed run completes), `wait` (the run is still going) or `needs-human` (reason `CI infrastructure`). The local forge's failures are always `project`. |
| `gates/profile-diff.mjs <repo> [--write]` | Tracked files whose sha256 changed against `.cstack/profile.json`. |
| `gates/record-profile.mjs --store <dir> --unit <id> --batch <n> --entries '<json>'` | Save one explorer's profile entries. Accepts exactly one valid entry for each file of that batch. |
| `gates/unit-step.mjs start\|profile\|ship\|pr\|review\|finish` | Run consecutive mechanical stages through their gates and return where judgment starts (**Mechanical stages**). |

## Under orchestrate (Phase 5)

`cstack:orchestrate` runs many units from one store. Level A runs `cstack:unit` in the coordinator session. Level B runs each unit as a detached worker, `gates/worker.mjs launch`, under the host supervisor as `cstack-<repo name>-<slug>-<unit>`.

| Thing | Contract |
|---|---|
| Worker prompt | `/cstack:unit <N> --run <slug> --unit <id>`, with `CSTACK_RUN`, `CSTACK_UNIT` and `CSTACK_HEADLESS=1` set, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CSTACK_COORDINATOR` unset, an explicit PATH, `--strict-mcp-config`. |
| Worker files | `<store>/workers/<unit>.{jsonl,stderr.log,launches,exit.txt,not-before}` (header of `gates/lib/workers.mjs`). |
| Exit entry | systemd `ExecStopPost` runs `worker.mjs exit`, which pushes one inbox entry from agent `worker` with status `setup`, the unit's settled state, `usage_limit`, `denied` (the session stopped right after a call the allowlist refused; `workers/<unit>.denied.txt` lists every refusal), or `crash` (anything else; the detail names the last call and the text after it). It runs after SIGKILL too. |
| Usage limit | `worker.mjs exit` sets the unit back to `ready` and writes `not-before` from "resets <time>" in the output (else one hour). `worker.mjs next` defers the unit until then. |
| Standing orders | The unit reads the standing orders at stage 1 (`standing` from `unit-step.mjs start`) and carries each line into its briefs. |
| Merge SHA | After a merge, stage 12 sets the unit's `sha` column to the merge commit. `gates/post-merge.mjs` judges that commit's checks. |
| Waiting | The coordinator waits under the Monitor tool on `gates/inbox-wait.mjs`, which holds `<store>/watchers/<pid>`. The `pending-work` Stop hook blocks a coordinator (`CSTACK_COORDINATOR=1`, `CSTACK_RUN=<slug>`) from ending its turn while units are in flight and no watcher is alive. It also blocks a headless worker (`CSTACK_UNIT`, `CSTACK_HEADLESS=1`) from ending its turn while its own unit is `in-progress` or `verifying`, and the guard makes every headless session's subagents run in the foreground: under `claude -p` the end of the turn ends the session. Codex's `spawn_agent` is always asynchronous and never reaches the guard, so under `codex exec` the Stop hook also blocks a headless session's first stop while its rollout shows a child still running. |
