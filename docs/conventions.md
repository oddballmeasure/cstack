# cstack authoring conventions

Every skill, agent, hook and script in this repo follows these rules. The L0 lint (`tests/lint/lint.mjs`) enforces the ones marked **[lint]**.

## Layout

- One flat directory per skill: `skills/<name>/SKILL.md`, plus optional `references/*.md` and `scripts/*`. **[lint]**
- `name` in the frontmatter equals the directory name. **[lint]**
- Subagents live in `agents/<name>.md`. Each file is a complete role card: it states the rules its role needs and never sends the agent to the mode skill or its notes. Hooks live in `hooks/hooks.json` and `hooks/scripts/`.

## Frontmatter

- Required: `name` and `description`. **[lint]**
- A description is at most 200 characters, or up to 260 where two skills would otherwise be confused. The lint fails above 260. **[lint]**
- A description starts with its trigger: "Use when …", or "Use for /cstack:<name>" for a user-only skill. It keeps the words a person would really type. What the skill does inside (stages, file names, gates) belongs in the body. Claude Code gives the whole skill list one size budget, and a description that gets cut off triggers less well.
- User-only entry skills (`program`, `full-send`, `full-stop`, `setup-cstack`, `scout`, `daemon`, `reflect`, `correct`, `eval-skill`) set `disable-model-invocation: true`.
- Chainable skills keep model invocation on. Their trigger is narrow, for example "Use when a cstack unit needs to …".
- No Cursor-only keys (`icon`, `color`). **[lint]**
- An agent's `effort` is `low`, `medium`, `high`, `xhigh` or `max`. **[lint]** The unit's subagents set it: `medium` for the worker, verifier and reviewer, `low` for the explorer. So a session at a higher level does not raise the cost of its helpers. In Claude Code, `CLAUDE_CODE_EFFORT_LEVEL` still overrides it.

## References between skills

- Name another skill as `cstack:<name>`. Every such name must exist in `skills/`. **[lint]**
- Relative markdown links must resolve. **[lint]**
- A skill's own references are linked as `references/<file>.md`.

- A skill that keeps an audit trail names `cstack:show-me-your-work` and does not restate the log's columns.

## Hooks

- A hook matches parsed `tool_input` fields, not the raw input text: `file_path` and `path` for Read, Edit, Write, Grep and Glob, and `command` for Bash. In a `PreToolUse` hook, exit code 2 blocks the call. The payload carries `agent_id` for subagent calls.
- A hook does not match Agent or Skill input against paths, because a brief that only mentions a path is not an access. The guard reads only the Agent call's `run_in_background`.
- The guard's Bash check is heuristic, so hidden suites also need filesystem isolation.

## Adapted material

- A file adapted from pstack or tstack carries an attribution comment right after the frontmatter:
  `<!-- Adapted from pstack skills/<name>/SKILL.md @ 519d36a (MIT, Lauren Tan). -->`
  or `<!-- Adapted from tstack skills/<name>/SKILL.md @ 92e38e2 (MIT, Theo Browne). -->`
- Add the file to `NOTICE.md`.

## Banned content **[lint]**

- Cursor-only names: `poteto`, `pstack:`, `AskQuestion`, `generalPurpose`, `readonly: true`, `.cursor/`, `cursor-team-kit`, `Bugbot`, `cloud agent`, `/setup-pstack`, `grok`.
- The em dash character (U+2014) in skills and agents. Use a period or a comma (unslop rule 13).
- A `gh` or `glab` command in skills and agents. Call `node <root>/gates/forge.mjs <verb>` instead. Exempt: `skills/cstack/references/` and lines that are prohibitions (they contain "Never" or "blocks").

## Prose

- Procedures (numbered steps, runbooks, command instructions) follow ASD-STE100: one instruction per sentence, short, active, imperative.
- Reports, PR text, issue comments, explanations and ADRs use plain, natural sentences.
- Run new prose through `cstack:unslop`.

## Config

The per-repo config is `.cstack/config.json` (see `templates/config.json`). Scripts read it with `jq` or Node. They never parse it with grep.

Model roles map to the `Agent` tool `model` values: `code`, `judge`, `review`, `gather`. Each role takes `opus`, `sonnet`, `haiku`, `fable` or `inherit`.

## Labels

One state axis, prefix from `label_prefix` (default `cstack`): `ready`, `in-progress`, `done`, `error`, `needs-human`, `investigate`, plus `proposed` (scout) off the axis.
