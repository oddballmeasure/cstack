// Shared setup for the unit-step tests: a unit on the local forge, taken as far as a test needs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { approve, commit, FAKE_BIN, gate, git, makeRepo, path, write } from "./helpers.mjs";

export const CI = [process.execPath, "-e", "0"];
export const TITLE = "Add subtract(a, b)";
export const BRANCH = "cstack/1-add-subtract-a--b-";

// A repo on the local forge with issue #1 filed, and a HOME of its own for the worktrees.
export function setup({ cfg = {}, base = makeRepo({ forge: "local", ci_command: CI, required_checks: ["ci"], autonomy: "send", ...cfg }), slug = "issue-1" } = {}) {
  // HOME is a link, so git (which prints real paths) and os.homedir() spell the worktree differently, as on macOS
  // (/var) and Windows (RUNNER~1).
  const homes = mkdtempSync(path.join(tmpdir(), "cstack-home-"));
  const home = path.join(homes, "link");
  mkdirSync(path.join(homes, "real"));
  symlinkSync(path.join(homes, "real"), home, "junction");
  // doctor compares this session's PATH with the one a worker gets.
  const env = { HOME: home, USERPROFILE: home, CSTACK_WORKER_PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const file = (name, text) => {
    const f = path.join(base.base, name);
    writeFileSync(f, text);
    return f;
  };
  const forge = (...a) => gate("forge.mjs", [...a, "--repo-dir", base.root, "--json"], { env });
  if (base.config.forge === "local") assert.equal(forge("issue", "create", "--title", TITLE, "--body-file", file("issue.md", "R1\n"), "--label", "cstack:ready").code, 0);
  const store = path.join(base.root, ".cstack/runs", slug);
  const orch = (...a) => gate("orch.mjs", ["--store", store, "--json", ...a]);
  const step = (cmd, args = [], more = {}) => gate("unit-step.mjs", [cmd, "--repo-dir", base.root, "--issue", "1", ...args], { env: { ...env, ...more } });
  const rows = () => readFileSync(path.join(store, "decisions.tsv"), "utf8").trim().split("\n").slice(1).map((l) => l.split("\t").slice(1));
  const issue = () => forge("issue", "view", "1").json;
  return { ...base, env, file, forge, store, orch, step, rows, issue };
}
export const TRAILERS = "\n\nCstack-Unit: U1\nCstack-Ticket: T1\nRefs: #1";
export const unitDir = (s) => path.join(s.env.HOME, ".local/state/cstack/worktrees/o-r", BRANCH.replace("/", "-"));
export const results = (res) => Object.fromEntries(res.json.stages.map((x) => [x.stage.split(" ")[0], x.result]));
export const describe = (p) => ({ path: p, summary: `owns ${p}`, capabilities: ["x"], status: "active", sha256: "made up" });
export const profileOf = (s) => JSON.parse(readFileSync(path.join(s.root, ".cstack/profile.json"), "utf8"));

export function started(opts) {
  const s = setup(opts);
  const res = s.step("start");
  assert.equal(res.code, 0, res.out + res.err);
  return { ...s, res, wt: res.json.names.worktree };
}
// A unit with one approved commit, ready for ship.
export function verified(opts) {
  const s = started(opts);
  const head = commit(s.wt, { "src/sub.js": "1\n" }, `Add subtract${TRAILERS}`);
  approve(s.store, "U1", head);
  return { ...s, head };
}
// A shipped unit with an open PR and a review round, ready for finish.
export function shipped(opts, body = "Closes #1\n\nProof: tests green at that tree\n") {
  const s = verified(opts);
  const res = s.step("ship");
  assert.equal(res.code, 0, res.out + res.err);
  const pr = s.forge("change", "create", "--head", BRANCH, "--base", "main", "--title", "Subtract", "--body-file", s.file("pr.md", body)).json.id;
  assert.equal(s.orch("unit", "set", "U1", "--pr", String(pr), "--state", "pr-open").code, 0);
  write(s.store, "review-U1-rounds.tsv", `round\thead\tmodel\tverdict\tusage\n1\t${s.head}\tsonnet\tAPPROVE\tx\n`);
  return { ...s, pr };
}
