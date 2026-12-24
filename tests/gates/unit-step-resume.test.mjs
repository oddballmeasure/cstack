// What unit-step.mjs start trusts when a unit may already have run, and isolate.mjs --resume, which it relies on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { commit, existsSync, failChecks, gate, git, makeRepo, path, write } from "./helpers.mjs";
import { BRANCH, setup, shipped, started, TRAILERS, unitDir } from "./unit-step-helpers.mjs";
import { pathInside } from "../../gates/lib/repo.mjs";

const HIDDEN = "tests/acceptance";

test("isolate --resume proves again that an existing worktree holds no hidden file, and removes nothing", () => {
  const { root, base } = makeRepo();
  const wt = path.join(base, "wt");
  const resume = (dir = wt, branch = "cstack/u1") => gate("isolate.mjs", [root, branch, dir, "--resume", "--json"]);
  assert.equal(resume().code, 0, "creates a missing one");
  assert.match(resume().json.passes[0].detail, /existing worktree/);

  // A run that died before the sparse checkout is repaired in place, and unfinished work stays.
  git(wt, "sparse-checkout", "disable");
  assert.ok(existsSync(path.join(wt, HIDDEN)));
  write(wt, "src/app.js", "work in progress\n");
  assert.equal(resume().code, 0);
  assert.ok(!existsSync(path.join(wt, HIDDEN)));
  assert.equal(readFileSync(path.join(wt, "src/app.js"), "utf8"), "work in progress\n");

  // Sparse checkout is on, and a hidden file is there all the same.
  write(wt, `${HIDDEN}/lanes.txt`, "left over\n");
  assert.equal(git(wt, "config", "core.sparseCheckout"), "true");
  const res = resume();
  assert.equal(res.code, 1);
  assert.deepEqual(failChecks(res), ["hidden paths absent"]);
  assert.ok(existsSync(path.join(wt, HIDDEN, "lanes.txt")));

  // Not this branch's worktree, or a checkout that never finished.
  assert.match(resume(base).err, /is not a worktree on cstack\/u1/);
  assert.match(resume(wt, "cstack/none").err, /is not a worktree on cstack\/none/);
  rmSync(git(wt, "rev-parse", "--path-format=absolute", "--git-path", "index"));
  assert.match(resume().err, /never finished/);
});

test("pathInside names a file as git does, whatever the spelling of its directory", () => {
  const { base, root } = makeRepo();
  const link = path.join(base, "link");
  symlinkSync(root, link, "junction");
  const real = realpathSync.native(root);
  for (const [dir, file] of [[link, real], [real, link], [root, root]]) assert.equal(pathInside(dir, path.join(file, "src", "app.js")), "src/app.js");
  assert.equal(pathInside(root, "src\\app.js"), "src/app.js");
  for (const out of [path.join(base, "x.js"), path.join(root, "gone", "x.js")]) assert.equal(pathInside(root, out), out);
});

test("start never skips a worktree that may hold the hidden suite", () => {
  const s = started();
  git(s.wt, "sparse-checkout", "disable");
  let res = s.step("start");
  assert.equal(res.code, 0, res.out + res.err);
  assert.ok(!existsSync(path.join(s.wt, HIDDEN)), "repaired in place");
  write(s.wt, `${HIDDEN}/lanes.txt`, "left over\n");
  res = s.step("start");
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind, res.json.failure.findings[0].check], ["2 Isolate", "git", "hidden paths absent"]);

  // The worktree directory is gone, but git still lists it: isolate.mjs refuses, and that is failure git.
  rmSync(s.wt, { recursive: true, force: true });
  res = s.step("start");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["isolate.mjs", "git"]);
});

test("start leaves a person's worktree on the branch alone, and claims nothing", () => {
  const s = setup();
  const theirs = path.join(s.base, "theirs");
  git(s.root, "worktree", "add", "-q", "-b", BRANCH, theirs);
  const res = s.step("start");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.failure.kind, res.json.failure.findings[0].check, res.json.next.stage], [null, "branch", "2 Isolate"]);
  assert.match(res.json.failure.findings[0].detail, /is checked out in .*theirs/);
  assert.ok(existsSync(path.join(theirs, HIDDEN)));
  assert.ok(!existsSync(unitDir(s)));
  assert.deepEqual(s.issue().labels, ["cstack:ready"]);
  s.orch("unit", "set", "U1", "--branch", BRANCH);
  assert.match(s.step("ship").err, /its branch is checked out in .*theirs/);
});

test("start stops when origin holds commits of the branch that the local one lacks", () => {
  const s = setup();
  const other = path.join(s.base, "other");
  git(s.base, "clone", "-q", s.origin, other);
  git(other, "checkout", "-q", "-b", BRANCH);
  const push = (text) => {
    const sha = commit(other, { "src/theirs.js": text }, "theirs");
    git(other, "push", "-q", "origin", BRANCH);
    return sha;
  };
  push("1\n");
  let res = s.step("start");
  assert.deepEqual([res.json.failure.kind, res.json.next.stage], [null, "2 Isolate"]);
  assert.match(res.json.failure.findings[0].detail, /exists only on origin/);
  assert.equal(git(s.root, "branch", "--list", BRANCH), "", "no fresh branch");
  assert.deepEqual(s.issue().labels, ["cstack:ready"]);

  // The way next gives works: create the local branch from origin's commits.
  git(s.root, "fetch", "-q", "origin", BRANCH);
  git(s.root, "branch", BRANCH, "FETCH_HEAD");
  res = s.step("start", ["--base", "main"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.ok(res.json.warnings.some((w) => /^--base main was not used/.test(w)));

  const newer = push("2\n");
  assert.match(s.step("start").json.failure.findings[0].detail, /local branch does not contain/);
  // Unless this unit published that head itself, and then rewrote the branch.
  s.orch("unit", "set", "U1", "--sha", newer);
  assert.equal(s.step("start").code, 0);
});

test("start finds a merge that was never recorded, and does not claim the issue again", () => {
  const s = shipped();
  const m = gate("check-merge.mjs", [String(s.pr), "--unit", "U1", "--repo-dir", s.wt, "--store", s.store, "--merge", "--json"], { env: s.env });
  assert.ok(m.json.merge_sha, m.out + m.err);
  git(s.root, "fetch", "-q", "origin", "main");
  git(s.root, "merge-base", "--is-ancestor", s.head, "origin/main");
  const rows = s.rows().length;
  const res = s.step("start");
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([res.json.stages, res.json.next.stage], [[], "11 Merge gate"]);
  assert.match(res.json.next.action, /finish/);
  assert.equal(s.rows().length, rows);
  assert.equal(s.orch("unit", "get", "U1").json.state, "pr-open");
  const ship = s.step("ship");
  assert.deepEqual([ship.json.failure.kind, ship.json.next.stage], [null, "11 Merge gate"], "ship pushes nothing after the merge");

  const fin = s.step("finish");
  assert.equal(fin.code, 0, fin.out + fin.err);
  assert.equal(fin.json.merge_sha, m.json.merge_sha);
  assert.equal(s.orch("unit", "get", "U1").json.sha, m.json.merge_sha);
  assert.match(s.rows().findLast((r) => r[0] === "11 Merge gate" && r[4] === "pass")[2], /before this step ran/);
});

test("a resumed unit with a stale profile hears of the batches only while the intake is still ahead", () => {
  const s = started();
  commit(s.wt, { "src/sub.js": "1\n" }, `Add subtract${TRAILERS}`);
  commit(s.wt, { "src/other.js": "1\n" }, "Another run\n\nCstack-Unit: U7\nCstack-Ticket: T9\nRefs: #1");
  let res = s.step("start");
  assert.deepEqual([res.json.resume.tickets, res.json.next.stage], [["T1"], "3 Profile"]);
  assert.match(res.json.next.action, /batch.*already holds resume\.tickets/);
  write(s.store, "intake-U1.json", "{");
  assert.equal(s.step("start").json.resume.intake, false);
  write(s.store, "intake-U1.json", '{"issue": 1}');
  res = s.step("start");
  assert.deepEqual([res.json.resume.intake, res.json.next.stage, res.json.profile.approved], [true, "5 Implement", false]);
});
