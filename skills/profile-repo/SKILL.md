---
name: profile-repo
description: "Use when a cstack unit or plan needs the repo profile (stage 3), or the profile at .cstack/profile.json is missing or stale. Describes each tracked file (summary, capabilities, active/legacy/support) so planning can find the code that owns a behaviour. Re-describes only new and changed files, in batches of 5 per read-only explorer."
---

<!-- Based on Cardinal's profiler (oddballmeasure/cardinal, roles/profiler.py, same owner). -->

# Profile repo

The profile tells later stages which file owns which behaviour. `cstack:intake` picks `target_files` from it. Hashes come from a script, never from a model.

This skill works in bounded batches, writes one entry per path, and re-profiles only files whose content changed.

## The profile

The file is `<repo root>/.cstack/profile.json`. It is local state. Do not commit it. The repo's `.gitignore` must cover it. Setup owns that line. If `git check-ignore -q .cstack/profile.json` fails, say so in your report and change nothing.

```json
{
  "version": 1,
  "files": {
    "src/store.mjs": {
      "sha256": "<hex>",
      "summary": "Note store: loads, appends and lists notes in notes.json.",
      "capabilities": ["list notes", "add note", "notes.json persistence"],
      "status": "active"
    }
  }
}
```

- `summary`: one or two specific sentences grounded in the file's content. Name what it owns, not what kind of file it is.
- `capabilities`: searchable phrases for the behaviours, endpoints, commands, flags and UI elements the file owns.
- `status`: `active` for live code. `legacy` only when nothing imports or calls it. `support` for tests, docs, configuration, fixtures and data.

Profilable files are the tracked files (`git ls-files`), minus vendor directories and config `paths_hidden`. `gates/profile-diff.mjs` owns that list.

## Procedure

`<root>` is the plugin root (two directories up from this skill's base directory). `<repo>` is the repo root, absolute. `<wt>` is the unit worktree when a unit calls this skill. Explorers read files only from `<wt>`, where the hidden suite is not on disk. Pass `<wt>` paths in their briefs. Without a unit, use `<repo>` and remind each explorer that paths_hidden are off limits.

1. Read the [cstack mode skill](../cstack/SKILL.md). Read config `models.gather` and `paths_hidden` with `jq`.
2. In a unit, take `profile` from `unit-step.mjs start`: it has already run the gate and cut the batches, so go to step 4. Otherwise run `node <root>/gates/profile-diff.mjs <repo> --json`. If `approved` is true, the profile is current. Stop and reuse it.
3. Take the stale list: `new` plus `changed`, in that order. Split it into batches of 5 paths. Do nothing yet about `removed`. The hash step drops those entries.
4. Spawn one explorer per batch. Use the plugin agent `cstack-explorer` (with the plugin prefix, see the Claude Code notes in the mode skill) when the `Agent` tool lists it. Else use `Explore`. Set `model` to `models.gather` (omit it for `inherit`). Send up to 8 spawns in one message. Build each brief from [the profiler prompt](references/profiler-prompt.md).
5. In a unit, each explorer saves its entries itself with the RECORD command of the profiler prompt, `gates/record-profile.mjs`. The gate accepts exactly one valid entry for each file of the batch and nothing else. Do not retype a reply, except as the end of this step says. When every explorer has returned, run:
   ```sh
   node <root>/gates/unit-step.mjs profile --repo-dir <repo> --issue <N> [--run <slug> --unit <unit>]
   ```
   It reads the recorded entries, checks every entry again, drops any `sha256`, merges the good ones, writes the hashes and runs the gate again. `ok: true`: the stage-3 gate passed. Otherwise send the `profile.batches` it returns to fresh explorers once, with `failure.findings` in the brief, and run it again. The batches are numbered from 1 again. A second failure has the kind `next` names. Skip steps 6 to 9.
   When an explorer could not record (a file name with an apostrophe, a refused call), save the JSON array of its reply with the Write tool and add that file's path to the end of the command.
6. Without a unit, check each reply yourself. It must be a JSON array with exactly one entry per listed path, no other paths, a non-empty `summary`, a `capabilities` array, and a valid `status`. On a bad reply, send that batch once more to a fresh explorer. Add the rejected reply's problem paths and the reason to its brief. A second bad reply for the same batch is failure `invalid_output`.
7. Merge the entries into the profile **without** a `sha256` key. Replace each whole entry, so an old hash cannot survive. Write the replies to `/tmp/cstack-profile-<slug>/chunk.json` as one array, where `<slug>` is the run slug. Use literal absolute paths and one command per call. A headless worker is refused jq's file-reading flags, so pass both files as arguments with `-s`. If the profile does not exist yet, create it first:
   ```sh
   printf '{"version":1,"files":{}}' > <repo>/.cstack/profile.json
   ```
   Then merge:
   ```sh
   jq -s '.[0].files += (.[1] | map({key: .path, value: (del(.path, .sha256))}) | from_entries) | .[0]' <repo>/.cstack/profile.json /tmp/cstack-profile-<slug>/chunk.json > /tmp/cstack-profile-<slug>/profile.tmp
   mv /tmp/cstack-profile-<slug>/profile.tmp <repo>/.cstack/profile.json
   ```
8. Run `node <root>/gates/profile-diff.mjs <repo> --write-hashes --json`. It drops removed entries and hashes the entries you just wrote. Hashes already present stay as they are, so a changed file you skipped stays `changed`.
9. Read `approved`. True means the stage-3 gate passed. If it is false, a file changed while you profiled it, or a batch was lost. Repeat from step 2 once for the remaining stale files. A second false is failure `setup`.

Do not edit any repo file other than the profile. Run `git status --porcelain` after the explorers return. A change to a tracked file is a finding. Report it.

## Report

Give the counts from the last profile-diff run (new, changed, removed, same), the number of batches, any retried batch, and the ignore warning if it applies.
