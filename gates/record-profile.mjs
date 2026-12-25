#!/usr/bin/env node
// Record one explorer's profile entries, so a read-only explorer saves them itself and the coordinator never retypes
// them. An explorer has no Write tool, but every role may run the plugin's own scripts (as in record-verdict.mjs).
// Usage: record-profile.mjs --store <dir> --unit <id> --batch <n> --entries '<json array>' [--json]
// The batches come from unit-step.mjs start (or a profile step that was not approved), counted from 1. Accepts only
// exactly one valid entry for each file of that batch, and nothing else:
//   {path, summary, capabilities: [], status: "active|legacy|support"}. Any other key, a sha256 above all, is dropped.
// Writes <store>/profile-<unit>/batch-<n>.json, which unit-step.mjs profile checks again and merges. A second valid
// recording replaces the first. Pass the JSON as one single-quoted argument: the allowlist refuses a heredoc.
// Exit 0 recorded, 1 refused (nothing is written), 2 usage.
import { Gate, main, parseArgs, UsageError } from "./lib/common.mjs";
import { batchFile, entryProblem, readBatches, replaceFile } from "./lib/profile.mjs";
import { pathInside } from "./lib/repo.mjs";

await main(async (argv) => {
  const args = parseArgs(argv, { flags: ["json"], options: ["store", "unit", "batch", "entries"] });
  if (args._.length || !args.store || !args.unit || !/^[1-9]\d*$/.test(args.batch) || !args.entries) {
    throw new UsageError("usage: record-profile.mjs --store <dir> --unit <id> --batch <n> --entries '<json array>'");
  }
  const { worktree, batches } = readBatches(args.store, args.unit);
  const batch = batches[args.batch - 1];
  if (!batch) throw new UsageError(`no batch ${args.batch} for unit ${args.unit} in ${args.store}; it has ${batches.length}`);

  const gate = new Gate("record-profile", { json: args.json });
  let list = null;
  try {
    list = JSON.parse(args.entries);
  } catch (err) {
    gate.fail("json", `the entries do not parse: ${err.message}`);
  }
  if (list !== null && !Array.isArray(list)) gate.fail("json", "the entries must be a JSON array");
  const entries = new Map();
  for (const e of Array.isArray(list) ? list : []) {
    const rel = pathInside(worktree, String(e?.path));
    const problem = entryProblem(e) ?? (!batch.includes(rel) ? `not a file of batch ${args.batch}` : entries.has(rel) ? "described twice" : null);
    if (problem) gate.fail(rel, problem);
    else entries.set(rel, { path: rel, summary: e.summary, capabilities: e.capabilities, status: e.status });
  }
  for (const rel of batch) if (!entries.has(rel)) gate.fail(rel, "no valid entry");
  const file = batchFile(args.store, args.unit, args.batch);
  if (gate.approved) {
    replaceFile(file, `${JSON.stringify([...entries.values()], null, 2)}\n`);
    gate.pass("recorded", `${entries.size} entries in ${file}`);
  }
  return gate.finish({ file });
});
