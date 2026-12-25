// The explorer half of stage 3: the batches unit-step.mjs cut, and the entries record-profile.mjs saved for them.
// <store>/profile-<unit>/batches.json  {worktree, batches: [[path, ...], ...], hashes: {path: hash when it was cut}}
// <store>/profile-<unit>/batch-<n>.json  the entries of batch n, counted from 1
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const STATUSES = ["active", "legacy", "support"];

// What is wrong with one profile entry, or null.
export function entryProblem(e) {
  if (typeof e?.path !== "string") return "an entry needs a path";
  if (typeof e.summary !== "string" || !e.summary.trim()) return "summary must be a non-empty string";
  if (!Array.isArray(e.capabilities) || !e.capabilities.every((c) => typeof c === "string")) return "capabilities must be an array of strings";
  return STATUSES.includes(e.status) ? null : `status must be ${STATUSES.join(", ")}`;
}

// The hash the profile keeps for a file (header of profile-diff.mjs), or null when it is gone.
export function fileHash(root, rel) {
  const p = path.join(root, rel);
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st) return null;
  const h = createHash("sha256");
  if (st.isSymbolicLink()) h.update("link:" + readlinkSync(p));
  else if (st.isDirectory()) h.update("dir:" + rel);
  else h.update(readFileSync(p));
  return h.digest("hex");
}

const batchDir = (store, unit) => path.join(store, `profile-${unit}`);
export const batchFile = (store, unit, n) => path.join(batchDir(store, unit), `batch-${n}.json`);

// Replace a file in one step, so a crash leaves the old one or the new one.
export function replaceFile(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

// Start a new round of batches. The entries of the last round go: their files may have changed since.
export function saveBatches(store, unit, { root, worktree, batches }) {
  const dir = batchDir(store, unit);
  rmSync(dir, { recursive: true, force: true });
  if (!batches.length) return;
  mkdirSync(dir, { recursive: true });
  replaceFile(path.join(dir, "batches.json"), JSON.stringify({ worktree, batches, hashes: Object.fromEntries(batches.flat().map((rel) => [rel, fileHash(root, rel)])) }));
}

export function readBatches(store, unit) {
  const file = path.join(batchDir(store, unit), "batches.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { worktree: null, batches: [], hashes: {} };
}
