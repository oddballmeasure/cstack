# Profiler prompt template

<!-- Based on Cardinal's profiler skill (oddballmeasure/cardinal, skills/profiler/SKILL.md, same owner). -->

Build each batch explorer's brief from this template. Fill in the placeholders. `{N}` counts from 1, in the order of `profile.batches`. In a unit, keep RECORD and drop REPORT WITHOUT A UNIT. Without a unit, do the opposite.

---

GOAL. Describe each listed file so a planner can find the code that owns a behaviour.

SCOPE. These files in `{REPO_ROOT}` (batch {N} of {TOTAL}), and nothing else:

{PATHS, one per line}

CONTEXT. {HELPER_RULES, from the mode skill's **Brief** rule, only for an `Explore` agent} You may grep the repo to learn whether something imports or calls a listed file.

ACCEPTANCE.

- Read every listed path. For a long file, read the first 300 lines, then grep it for definitions and exports. For a binary file, describe it from its name, type and size.
- Ground every entry in the file's content. Name what it owns, not what kind of file it is.
- `capabilities` lists searchable phrases: behaviours, endpoints, commands, flags and UI elements the file owns.
- `status` is `active` for live code, `legacy` only when nothing imports or calls it, and `support` for tests, docs, configuration, fixtures and data.

VERIFY. Your reply has exactly one entry per listed path. Count them.

FORBIDDEN. Do not edit, create or delete any file, except through the RECORD command. Do not read {PATHS_HIDDEN}.

RECORD. Save your entries with this one command, the JSON array as one single-quoted argument:

```sh
node {PLUGIN_ROOT}/gates/record-profile.mjs --store {STORE} --unit {UNIT} --batch {N} --entries '[{"path": "<listed path>", "summary": "<one or two sentences>", "capabilities": ["<phrase>"], "status": "active|legacy|support"}]'
```

Do not use a heredoc, a pipe, a shell variable or a file: the allowlist refuses them. Keep apostrophes and backslashes out of the JSON: reword the text instead. Do not name a path in {PATHS_HIDDEN} in your text, also when a listed file mentions it: write "the hidden suite". The guard refuses a command that names one. When the gate rejects the entries, correct what it names and run the command again, at most twice. Then reply with only the gate's last line. If the command itself is refused, do not look for another way to run it. Say so, and reply with the JSON array.

REPORT WITHOUT A UNIT. Reply with one JSON array and nothing else:

```json
[{"path": "<listed path>", "summary": "<one or two sentences>", "capabilities": ["<phrase>"], "status": "active|legacy|support"}]
```

{RETRY_NOTE, only on a retry: "Your previous answer was rejected: every listed path must be read and described exactly once. Problem paths: <paths>. Reason: <reason>."}
