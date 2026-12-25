# Skills

Every cstack skill, by stage. **User** skills are started only by a person (`/cstack:<name>`). **Chained** skills are also run by other skills when their trigger matches. Each description is the one in the skill's own `SKILL.md`.

## Entry points

| Skill | Started by | When it runs |
|---|---|---|
| [`program`](../skills/program/SKILL.md) | User | Use for /cstack:program with a guideline, or with --resume \<slug>. Takes an idea from spec to a verified, merged SHA on the base branch. |
| [`unit`](../skills/unit/SKILL.md) | Chained | Use when the user asks cstack to work one GitHub issue end to end (/cstack:unit \<issue-number>), or when the cstack orchestrator hands it a unit. |
| [`full-send`](../skills/full-send/SKILL.md) | User | Use for /cstack:full-send with an issue number or a guideline. Runs one unit or a whole program unattended to a merged result. |
| [`full-stop`](../skills/full-stop/SKILL.md) | User | Use for /cstack:full-stop with an issue number or a guideline. Does the work of cstack:full-send, but never merges. |
| [`setup-cstack`](../skills/setup-cstack/SKILL.md) | User | Use for /cstack:setup-cstack, or "set up cstack in this repo", on GitHub, GitLab or plain git. |
| [`doctor`](../skills/doctor/SKILL.md) | Chained | Use when a cstack skill or the user needs to know whether a repo is ready for cstack, or when cstack, a hook or a gate misbehaves. Read-only health check. |
| [`cstack-help`](../skills/cstack-help/SKILL.md) | Chained | Use when the user asks how cstack works: which skill fits, how to set it up, how full-send and full-stop differ, what the principles are, how it is tested. For questions, not for work. |
| [`cstack`](../skills/cstack/SKILL.md) | Chained | Use for /cstack, or when a cstack skill says to read the mode skill first. cstack's working rules, and the router to its other skills. |

## Frame and specify

| Skill | Started by | When it runs |
|---|---|---|
| [`spec`](../skills/spec/SKILL.md) | Chained | Use when cstack needs a spec from a guideline prompt (text or a file path), for example at step 1 of a program run. |
| [`sharpen`](../skills/sharpen/SKILL.md) | Chained | Use when a guideline, prompt or task is thin and should get deeper, not bigger, or when the user asks to sharpen a prompt. |
| [`e2e-plan`](../skills/e2e-plan/SKILL.md) | Chained | Use when a cstack spec needs its hidden end-to-end test suite, for example at step 3 of a program run. |
| [`intake`](../skills/intake/SKILL.md) | Chained | Use when a cstack unit must classify a GitHub issue and split it into tickets (unit stage 4). |

## Understand

| Skill | Started by | When it runs |
|---|---|---|
| [`profile-repo`](../skills/profile-repo/SKILL.md) | Chained | Use when a cstack unit or plan needs the repo profile (unit stage 3), or when .cstack/profile.json is missing or stale. |
| [`how`](../skills/how/SKILL.md) | Chained | Use when someone asks how code works ("how does X work", "where should this live", "which module owns this", "is this the right layer") or wants a walkthrough before a change. |

## Plan and design

| Skill | Started by | When it runs |
|---|---|---|
| [`plan`](../skills/plan/SKILL.md) | Chained | Use when cstack must turn a spec and its e2e plan into units, issues and an order, for example at step 4 of a program run. |
| [`architect`](../skills/architect/SKILL.md) | Chained | Use when cstack must design a one-way door before code: a public interface, an on-disk format, or a module boundary that several units build on. |
| [`arena`](../skills/arena/SKILL.md) | Chained | Use when one attempt at a non-trivial cstack artifact could lock in the wrong shape, for example a one-way-door design or a contested unit split. Compares parallel candidates. |
| [`prototype`](../skills/prototype/SKILL.md) | Chained | Use when cstack hits a factual fork that running something can settle (behaviour, timing, an API's output, a layout), instead of asking the user. |

## Execute

| Skill | Started by | When it runs |
|---|---|---|
| [`orchestrate`](../skills/orchestrate/SKILL.md) | Chained | Use when cstack must run a planned program of units to the end, for example at step 5 of a program run, after cstack:plan. |
| [`implement-ticket`](../skills/implement-ticket/SKILL.md) | Chained | Use when a cstack unit needs one ticket implemented in its worktree (T1, REPAIR-1, CI-REPAIR-1, SYNC-1). |
| [`tdd`](../skills/tdd/SKILL.md) | Chained | Use when a cstack ticket fixes a bug or adds behaviour with a clear, cheap local test path, or when the user asks for TDD, a failing test or a regression test. |
| [`repair`](../skills/repair/SKILL.md) | Chained | Use when a cstack unit failed a gate, a review or a CI check, or hit a merge conflict, and the implementer must try again. |

## Verify and review

| Skill | Started by | When it runs |
|---|---|---|
| [`verify-head`](../skills/verify-head/SKILL.md) | Chained | Use when a cstack unit passed check-commit and needs an independent verdict at its exact HEAD (unit stage 6). |
| [`prove`](../skills/prove/SKILL.md) | Chained | Use when a cstack ticket, repair or PR is about to be called done, or anyone is about to claim that a change works. |
| [`review-loop`](../skills/review-loop/SKILL.md) | Chained | Use when a branch, a PR or a pasted diff needs an independent review before it ships ("review loop", "review this until it is clean"), or at unit stage 10. An adversarial review goes to cstack:interrogate. |
| [`council`](../skills/council/SKILL.md) | Chained | Use when a change or a design needs three independent, scored opinions: a "council", "three reviewers", the final review of a cstack program, or a contested design. |
| [`interrogate`](../skills/interrogate/SKILL.md) | Chained | Use when the user asks to tear apart, stress-test, challenge, grill, poke holes in, find blind spots in, interrogate or adversarially review code, a diff or a branch, also pasted, or wants a multi-model review. A plain review goes to cstack:review-loop. |
| [`blast-radius`](../skills/blast-radius/SKILL.md) | Chained | Use when the user asks what a change could break, its blast radius, or whether a rename or small diff is really safe, or does not trust a small change. Also for a pasted diff. |
| [`create-verification-skill`](../skills/create-verification-skill/SKILL.md) | Chained | Use when a repo has no scripted way to drive its app as a user does (UI, CLI, service, library), or cstack needs a driver and no .claude/skills/verify-\<app>/ exists. |
| [`maintain-verification-skill`](../skills/maintain-verification-skill/SKILL.md) | Chained | Use when a project's .claude/skills/verify-\<app>/ skill or its feature map needs an audit, or when the app changed under them. |

## Ship

| Skill | Started by | When it runs |
|---|---|---|
| [`sync-base`](../skills/sync-base/SKILL.md) | Chained | Use when a cstack unit must bring its branch up to date with the base branch (unit stage 7), or when its PR is DIRTY or BEHIND or the base changed its files. |
| [`file-pr`](../skills/file-pr/SKILL.md) | Chained | Use when a cstack unit has a published, verified branch and needs its pull request (unit stage 9). |
| [`babysit-pr`](../skills/babysit-pr/SKILL.md) | Chained | Use when a cstack unit has an open PR to drive to green: failed CI, review threads, conflicts (unit stage 10). For the unit coordinator only, never a subagent. |
| [`merge-gate`](../skills/merge-gate/SKILL.md) | Chained | Use when a cstack unit's PR is green and must be judged for merge (unit stage 11). The only way cstack merges. |
| [`post-merge-ci`](../skills/post-merge-ci/SKILL.md) | Chained | Use when a cstack run merged a unit and the base branch's CI on the merge commit must be judged. |
| [`settle`](../skills/settle/SKILL.md) | Chained | Use when a cstack unit claims its issue, or reaches an outcome (merged, merge-ready, needs a decision, not taken, failed) that the issue's label and comment must show. |
| [`deploy`](../skills/deploy/SKILL.md) | Chained | Use when a merged cstack revision should be deployed with the repo's committed deploy.sh, or when the user asks to deploy a merge commit. |
| [`takeover`](../skills/takeover/SKILL.md) | Chained | Use when the user asks to take over a PR, a branch or another agent's unfinished thread ("takeover"). A paused or dead cstack run goes to cstack:resume-run. |
| [`modernize`](../skills/modernize/SKILL.md) | Chained | Use when asked to rebase, refresh, revive or "modernize" an old pull request, or when an inherited branch has fallen behind its base. |
| [`leaving-pr-comments`](../skills/leaving-pr-comments/SKILL.md) | Chained | Use when you write a PR or MR comment on the user's behalf, on any forge: a reply to a reviewer or bot, an inline or top-level comment, or the reason for resolving or dismissing a thread. |

## Continuity

| Skill | Started by | When it runs |
|---|---|---|
| [`show-me-your-work`](../skills/show-me-your-work/SKILL.md) | Chained | Use when a cstack run is long, unattended or multi-phase, or when a person reviews the work after stepping away, to keep an evidence-backed decision log. |
| [`resume-run`](../skills/resume-run/SKILL.md) | Chained | Use when a cstack run must continue after its coordinator died, was compacted or was paused, or when the user asks to pick up a run. |
| [`pause-safely`](../skills/pause-safely/SKILL.md) | Chained | Use only when the user explicitly asks a cstack session to pause or stop for now, or before a known compaction. Never for "keep going". |
| [`status`](../skills/status/SKILL.md) | Chained | Use when the user asks how a cstack run is going, or when cstack:orchestrate closes a run. |

## Unattended and self-improvement

| Skill | Started by | When it runs |
|---|---|---|
| [`scout`](../skills/scout/SKILL.md) | User | Use for /cstack:scout, to find small, verifiable work in this repo and propose it as GitHub issues. |
| [`daemon`](../skills/daemon/SKILL.md) | User | Use for /cstack:daemon, or when the cstack host service starts a tick. Works the repo's ready issues unattended, one polling tick per run. |
| [`reflect`](../skills/reflect/SKILL.md) | User | Use for /cstack:reflect, or when the user says "reflect". Turns what this session taught into skill edits that the user approves. |
| [`correct`](../skills/correct/SKILL.md) | User | Use for /cstack:correct, when agents keep repeating the same mistakes in this repo. Makes each mistake impossible with structure, types, lints or tests. |
| [`eval-skill`](../skills/eval-skill/SKILL.md) | User | Use for /cstack:eval-skill, to measure whether a skill change makes agents behave better. Spends real usage. |

## Writing

| Skill | Started by | When it runs |
|---|---|---|
| [`unslop`](../skills/unslop/SKILL.md) | Chained | Use when editing or reviewing prose that will be published or committed, or when the user asks to de-slop text. Removes AI-sounding patterns. |
| [`technical-writing`](../skills/technical-writing/SKILL.md) | Chained | Use when writing or reviewing docs, ADRs, READMEs, PR descriptions, commit messages or skill files. |
| [`no-comments`](../skills/no-comments/SKILL.md) | Chained | Use when the user asks to strip, cut, clean up or remove comments from code or a diff, also pasted code, or says that comments should be rare. |
