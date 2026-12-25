# Claude Code notes

<!-- Adapted from pstack docs/harness/claude-code.md @ 519d36a (MIT, Lauren Tan). -->

cstack skills use Claude Code tool names directly. This file lists the tools and behaviours they rely on. Most facts here were measured on Claude Code 2.1.285.

## Tools

| Tool | Use in cstack |
| --- | --- |
| `Agent` | Spawn a subagent. Fields: `subagent_type`, `model`, `isolation`, `run_in_background`, `prompt`, `description`. |
| `Skill` | Run another cstack skill by name, for example `cstack:unslop`. It works inside subagents. |
| `AskUserQuestion` | Ask the human a decision question. It is absent in `claude -p`. There, take the safe default, log it, and put the question first in the final message. |
| `TodoWrite` | Keep the step list. When the session has no `TodoWrite`, keep the list in the reply and update it at each phase. |
| `Monitor` | Wait on a watcher script. The session ends its turn, stays alive, and wakes on the event. It works in `-p` mode. |
| `Grep`, `Glob` | When the session lacks them, use `Bash` with `rg`. |

## Subagents

- `subagent_type: "general-purpose"` writes code and keeps the session's MCP servers.
- `subagent_type: "Explore"` is for read-only work. It still has `Bash`, so the brief says "do not edit files", and the parent checks `git status` afterward.
- Plugin agents from `agents/<name>.md` take the plugin prefix (`cstack:` plus the file name). Use them where a skill names one.
- `isolation: "worktree"` gives the agent its own git worktree. Name the branch or commit it checks out. Its behaviour inside headless sessions is not measured yet.
- `model` takes only `opus`, `sonnet`, `haiku`, `fable`, or omit it to inherit the session model. cstack picks it from the config `models` role: `code`, `judge`, `review`, `gather`. A role set to `inherit` means omit `model`.
- Subagents run in the background by default and notify the parent when they finish. Do not pass `run_in_background: true`.
- Under `claude -p` the end of the turn ends the process, and every background subagent dies with it. So in a headless session cstack launched (every launch sets `CSTACK_HEADLESS=1`) pass `run_in_background: false`. Interactive sessions keep background agents. The guard refuses an `Agent` call without it there (`headless-foreground-agents`), and the `pending-work` Stop hook blocks a headless unit worker's first stop while its unit is `in-progress` or `verifying`.
- There is no resume field. To continue work, spawn a fresh agent and put the earlier brief, directives, and report in its prompt.
- Attachments are file paths listed in the brief.

## Depth

Subagents nest to depth 3: main, L1, L2, L3. The L3 tool list has no `Agent` tool, so L3 is a leaf. Plan coordinator, sub-coordinator, worker inside that budget.

## Hooks

Plugin `PreToolUse` hooks fire in the main session, in every subagent level, and in `-p` sessions. The hook payload carries `agent_id` for subagent calls. Exit code 2 blocks the call, and the model reports the block.

Hooks must match parsed `tool_input` fields, not the raw input text. Check `file_path` and `path` for Read, Edit, Write, Grep and Glob, and `command` for Bash. Do not match Agent or Skill input against paths, because a brief that only mentions a path is not an access. The guard reads only the Agent call's `run_in_background`. The Bash check is heuristic, so hidden suites also need filesystem isolation.

## Headless workers

- Run `claude -p` through the host supervisor, `node <root>/gates/supervise.mjs` or `gates/worker.mjs`. Under systemd the unit does not inherit the login `PATH`, so the launcher sets `PATH`.
- Unset `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` to run on the subscription. Check `apiKeySource: "none"` in the init event as the billing guard. `total_cost_usd` is an estimate only.
- Launch with `--strict-mcp-config` and an explicit MCP config. Without it, workers inherit user-level MCP servers.
- Give every gate that runs tests (`run-tests.mjs`, `check-commit.mjs`, `check-verdict.mjs`, `run-e2e.mjs`, `scout-check.mjs repro`) the maximum timeout your Bash tool states. Without a `timeout`, a call gets 2 minutes and then moves to the background. The generated settings file raises the maximum with config `limits.test_timeout_seconds`. In an interactive session the maximum is 10 minutes unless the person sets `BASH_MAX_TIMEOUT_MS`.
- Load a local plugin with `--plugin-dir` for tests.
- Never `--dangerously-skip-permissions`. Launch with `--permission-mode dontAsk --settings <file>`, where the file comes from `node <root>/gates/run-settings.mjs --permissions <role>`. dontAsk refuses every call outside the role's allowlist at once, without a prompt, and the `result` event lists each refusal in `permission_denials`.
- Under an allowlist, write commands it can match. Use literal absolute paths in redirect targets (`> /abs/store/x.json`, not `> $S/x.json`, which is refused), and put plugin scripts first in the command (`node <root>/gates/orch.mjs ...`, `node <root>/skills/show-me-your-work/scripts/log.mjs ...`). When a call is refused, use its form from **Refused shapes**, or leave the command out. Do not look for another way to run it. Go on with the other commands, and say what was refused in the final message.
- Run the repo's own tools from the directory that holds them, spelled as the repo's allow rules spell them: `cd <worktree> && uv run ruff check .` can pass where `uv run --directory <worktree> ruff check .` is refused.

### Refused shapes

A refusal is about one command, never about the whole shell. The coordinator and every helper are refused these shapes (measured on Claude Code 2.1.358).

| Refused | Why | Run instead |
| --- | --- | --- |
| `git -C <wt> ls-files`, with or without an exclusion | The guard refuses a listing without directories, and a command that names a hidden path. | For known directories, `git -C <wt> ls-files src test`. For all files, the command below this table. |
| `rg <pattern> <wt> --glob '!<hidden>/**'` | The guard refuses a command that names a hidden path. | `rg -n <pattern> <wt>`. A unit worktree does not hold the hidden suite. In any other checkout, name the directories to search. |
| `cd <wt> && git status` | The allowlist refuses `git` after `cd`. | `git -C <wt> status` |
| `W=<wt>; git -C $W status`, or `<command>; echo "exit $?"` | The allowlist refuses shell variables. | Write the value in full. The Bash result already reports a failed exit code. |
| `for f in a b; do cat $f; done` | The allowlist refuses loops over a variable. | `tail -n +1 <file> <file>`, which prints each file under its name. |
| `git log -1 --format=%H%n%(trailers)` | Unquoted parentheses are shell syntax. | `git -C <wt> log -1 --format='%H%n%(trailers)'` |
| `TAG=v1 node scripts/check.mjs` | The allow rule for `node` does not match behind an assignment. | Nothing, unless `permissions_allow` has a rule for that form. Leave the check to CI, and say so in the report. |

This command lists the tracked files as stage 3 profiled them, without hidden paths and vendor directories:

```sh
jq -r '.files | keys[]' <repo>/.cstack/profile.json
```

Add what the branch changed since then with `git -C <wt> diff --name-only <base>...HEAD`.

## Paths

| Thing | Location |
| --- | --- |
| Project instructions | `CLAUDE.md`, or `AGENTS.md` when no `CLAUDE.md` exists |
| User rules | `~/.claude/rules/*.md`, loaded into each new session |
| Skills | `.claude/skills/`, `~/.claude/skills/`, or a plugin's `skills/` |
| Plugin manifest | `.claude-plugin/plugin.json` |
| Transcripts | `~/.claude/projects/<slug>/<session>.jsonl`. The slug is the workspace path with `/` and `.` changed to `-`, and other punctuation may change too. Match it against `ls ~/.claude/projects/`. Subagent transcripts are in `<session>/subagents/`. |
| cstack config and runs | `.cstack/config.json`, `.cstack/runs/<slug>/` |

## No built-in PR tool

Use `node <plugin root>/gates/forge.mjs` for pull requests, checks, review threads and issues. It works on every forge cstack supports.
