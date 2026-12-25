---
name: verify-head
description: "Use when a cstack unit passed check-commit and needs an independent verdict at its exact HEAD (unit stage 6)."
---

<!-- Adapted from pstack skills/principle-prove-it-works/SKILL.md @ 519d36a (MIT, Lauren Tan). -->
<!-- Based on Cardinal's coder/verifier roles. -->

# Verify the head

This is stage 6 of [the unit flow](../../docs/unit-flow.md). A verifier that never wrote the code checks the real artifact at one exact commit. The `check-verdict.mjs` gate decides. The ledger records what the gate decided, never what the verifier said.

## Inputs

- Plugin root (two directories up from this skill's base directory), repo root, store, unit id, issue `N`, base branch, worktree.
- Requirement ids for the unit. Standalone: every id in `<store>/intake-<unit>.json`. Under orchestrate: the ids in the unit's brief.
- Lane ids from `node <root>/gates/orch.mjs --store <store> unit get <unit>`. Empty means no e2e lanes.
- PR number from the same `unit get`, if one exists.

## Steps

### 1. Pin the head

```sh
git -C <worktree> rev-parse HEAD
```

This is `<sha>`. Write its full value into every command below. The tree must be clean (`git status --porcelain` prints nothing). If it is not, stop. check-commit should have caught it. Run `cstack:implement-ticket` again for the last ticket.

The verdict path is `<store>/verdict-<unit>-<sha12>.json`, where `sha12` is the first 12 characters of `sha`.

### 2. Pick the judge model

Read config `models.judge` and `models.code`. The verifier must not share the coder's model where another is available. If they are equal, or both are `inherit`, use the first of `fable`, `opus`, `sonnet` that differs from the coder's model. Log the substitution with `cstack:show-me-your-work`. If `judge` is `inherit` and `code` is not, omit `model`.

### 3. Spawn one verifier

Spawn exactly one `Agent`:

- `subagent_type`: `cstack-verifier`, the plugin's verifier agent. Claude Code lists it with the plugin prefix.
- `model`: from step 2.
- No `isolation`. It reads the unit worktree at `sha`.
- `run_in_background: false`, per the mode skill's **Background** rule: the next gate needs the result.

Brief:

```
GOAL
Judge whether unit <unit> at HEAD <sha> delivers every requirement of issue #<N>.

SCOPE
Worktree: <worktree> at <sha>. Read-only.
Diff: git -C <worktree> diff origin/<base>...<sha>
Requirements: <R1: text>, <R2: text>.
Lanes: <ids or none>.

CONTEXT
Intake: <store>/intake-<unit>.json
Earlier feedback (what was already found and fixed): <store>/feedback-<unit>.md
Tests: <`<test_command>` passed at tree <tree>, run by the check-commit gate> or <no gate result>
Verdict format: the header of <plugin root>/gates/check-verdict.mjs
Tracked files, without hidden paths: jq -r '.files | keys[]' <repo>/.cstack/profile.json

ACCEPTANCE
Record exactly one verdict, as one single-quoted argument, never a heredoc: node <plugin root>/gates/record-verdict.mjs --store <store> --unit <unit> --sha <sha> --by <judge model> --verdict '<json>'. It writes <verdict path>. Nothing else changes.
Keep apostrophes and backslashes out of the JSON: reword the text instead.
head_sha is <sha>. Every requirement id above is assessed.
findings lists only unresolved problems that block approval, each specific enough to fix.

VERIFY
<With a gate result:> Do not run the full suite again. Where you doubt something, run a single test or file: node <plugin root>/gates/run-tests.mjs <worktree> -- <test arguments>
<With no gate result:> Run the full suite: node <plugin root>/gates/run-tests.mjs <worktree>
If lanes are given: node <plugin root>/gates/run-e2e.mjs <worktree> --sha <sha> --lanes <ids>
The coordinator then runs check-verdict.mjs on your file. It rejects unless the full suite passes at <sha>.

FORBIDDEN
Hidden paths (never read or list): <paths_hidden>.
No edits, no commits, no checkout, no stash, no push.

REPORT
The verdict path, the approve-or-reject call, and one line per finding.
Each refused command, word for word. A refused command is never a finding.
```

Fill the `Tests` line from your own `check-commit.mjs` run in this session, only if it was approved and its `head` is `<sha>`. Otherwise write `no gate result`. A worker's report is not a gate result.

### 4. Check the verifier left the tree alone

After it finishes:

- HEAD still equals `sha`. If not, the run is broken. Discard the verdict and start this skill again from step 1, once. A second move is failure `verification`.
- `git -C <worktree> status --porcelain` prints nothing. If it prints anything, the verifier edited files. Discard the verdict, record `verifier-failed`, and spawn a fresh verifier once.
- A verifier that has finished is not waiting on anything, whatever its report says. If it left no verdict, go to step 5, whose gate reports the missing file.
- The verdict file exists and carries `by`, which `record-verdict.mjs` adds. Never write, copy or edit a verdict file yourself, even to save a verdict the verifier reported in its reply: a verdict on disk must come from the verifier through the gate.

### 5. Gate the verdict

```sh
node <root>/gates/check-verdict.mjs <worktree> --verdict <verdict path> --base origin/<base> --requirements <R1,R2> [--lanes <ids>] --store <store> --unit <unit> [--tests-proof <tests_proof>] --json
```

`<tests_proof>` comes from your last approved `check-commit.mjs` run (`cstack:implement-ticket`, step 4). It lets the gate reuse that test run at the same tree with the same `test_command`. If it does not hold, or you leave the option out, the gate runs the tests.

With `--store` and `--unit`, the gate writes the ledger row itself, keyed by (unit, HEAD), before it exits: `approved` on exit 0, `rejected` on exit 1. The row names the verdict path as evidence and the verdict's `by` as the verifier.

- Exit 0. The verdict is `approved`.
- Exit 1. The verdict is `rejected`.
- Exit 2 (the file is missing or does not parse). The gate records nothing. Spawn one fresh verifier with the gate's error in the brief. A second exit 2 is `verifier-failed`, and the unit stops with failure `invalid_output`.
  - When the first verifier reported refused commands, or that Bash is denied, add one CONTEXT line per command to the fresh brief: `Refused earlier: <command>. Use <form>.` or `Refused earlier: <command>. Leave it out.` Take the form from **Refused shapes** in the [harness notes](../cstack/references/claude-code-notes.md).
  - The failure is `setup` instead of `invalid_output` only when a command the verdict cannot do without, such as `run-e2e.mjs` for given lanes, or `run-tests.mjs` with no gate result, was refused to both verifiers. Name that command.

Run the gate as its own Bash call. Read its result before the next command. Never chain it with a ledger write or a publish.

### 6. Record a failure the gate could not judge

The gate already recorded `approved` or `rejected`. Record by hand only `verifier-failed` (step 4, or a second exit 2):

```sh
node <root>/gates/orch.mjs --store <store> ledger record <unit> <sha> verifier-failed --evidence <verdict path> [--pr <n>] --verifier <model used>
```

`orch ledger record` refuses a passing verdict for every unit except the suite units `E2E` and `E2E-<name>` (registered with track `e2e`) and `program-final`, so an approval can come only from the gate. Log one row with `cstack:show-me-your-work`: the verdict, the SHA, the verdict path.

### 7. Route

- **approved.** Return to the caller. Next is `cstack:sync-base`.
- **rejected.** Run `cstack:repair` with source `verify` and the gate's findings (`check: detail` each). It returns `retry REPAIR-<n>` or `exhausted verification`.

## The verdict is void after any new commit

The ledger key is `(unit, sha)`. Any later commit (a repair, a SYNC merge, a CI fix) leaves the new HEAD with no verdict. `gates/publish.mjs <wt> --store <store> --unit <unit>` refuses to push a HEAD the ledger does not approve, and `check-merge.mjs` refuses to merge one. A `ledger` finding from either means run this skill again.
