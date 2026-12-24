// unit-step.mjs drives the real gates. Most tests use the local forge, so a whole unit runs against real git;
// the merge-gate routes use the fake gh, which can show any merge state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { approve, commit, existsSync, FAKE_BIN, gate, git, makeRepo, path, write } from "./helpers.mjs";

const CI = [process.execPath, "-e", "0"];
const TITLE = "Add subtract(a, b)";
const BRANCH = "cstack/1-add-subtract-a--b-";

// A repo on the local forge with issue #1 filed, and a HOME of its own for the worktrees.
function setup({ cfg = {}, base = makeRepo({ forge: "local", ci_command: CI, required_checks: ["ci"], autonomy: "send", ...cfg }), slug = "issue-1" } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "cstack-home-"));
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
const results = (res) => Object.fromEntries(res.json.stages.map((x) => [x.stage.split(" ")[0], x.result]));
const describe = (p) => ({ path: p, summary: `owns ${p}`, capabilities: ["x"], status: "active", sha256: "made up" });
const profileOf = (s) => JSON.parse(readFileSync(path.join(s.root, ".cstack/profile.json"), "utf8"));

function started(opts) {
  const s = setup(opts);
  const res = s.step("start");
  assert.equal(res.code, 0, res.out + res.err);
  return { ...s, res, wt: res.json.names.worktree };
}
// A unit with one approved commit, ready for ship.
function verified(opts) {
  const s = started(opts);
  const head = commit(s.wt, { "src/sub.js": "1\n" }, "Add subtract\n\nCstack-Unit: U1\nCstack-Ticket: T1");
  approve(s.store, "U1", head);
  return { ...s, head };
}
// A shipped unit with an open PR and a review round, ready for finish.
function shipped(opts, body = "Closes #1\n\nProof: tests green at that tree\n") {
  const s = verified(opts);
  const res = s.step("ship");
  assert.equal(res.code, 0, res.out + res.err);
  const pr = s.forge("change", "create", "--head", BRANCH, "--base", "main", "--title", "Subtract", "--body-file", s.file("pr.md", body)).json.id;
  assert.equal(s.orch("unit", "set", "U1", "--pr", String(pr), "--state", "pr-open").code, 0);
  write(s.store, "review-U1-rounds.tsv", `round\thead\tmodel\tverdict\tusage\n1\t${s.head}\tsonnet\tAPPROVE\tx\n`);
  return { ...s, pr };
}

test("a whole unit: start, profile, ship, finish, each repeated without doing anything twice", () => {
  const s = started();
  const first = s.res.json;
  assert.deepEqual(results(s.res), { 0: "pass", 1: "pass", 2: "pass", 3: "skip" });
  assert.deepEqual([first.names.branch, first.names.base, first.names.unit, first.names.store], [BRANCH, "origin/main", "U1", s.store]);
  assert.deepEqual([first.issue.title, first.resume, first.standing, first.next.stage], [TITLE, null, [], "3 Profile"]);
  assert.ok(first.profile.batches.length && first.profile.batches.every((b) => b.length <= 5));
  assert.ok(!existsSync(path.join(s.wt, "tests/acceptance")), "the hidden suite is not on disk");
  assert.deepEqual(s.issue().labels, ["cstack:in-progress"]);
  assert.equal(s.orch("unit", "get", "U1").json.state, "in-progress");

  const again = s.step("start");
  assert.deepEqual(results(again), { 0: "skip", 1: "pass", 2: "skip", 3: "skip" });
  assert.equal(s.rows().length, 3, "no row is written twice");

  // One explorer answered with absolute worktree paths.
  const paths = first.profile.batches.flat();
  const a = s.file("a.json", JSON.stringify(paths.slice(0, 2).map((p) => describe(`${s.wt}/${p}`))));
  const b = s.file("b.json", JSON.stringify(paths.slice(2).map(describe)));
  const prof = s.step("profile", [a, b, "--json"]);
  assert.equal(prof.code, 0, prof.out + prof.err);
  assert.deepEqual([prof.json.merged, prof.json.profile, prof.json.next.stage], [paths.length, { approved: true, batches: [] }, "4 Intake"]);
  assert.match(prof.json.warnings[0], /not covered by \.gitignore/);
  assert.match(profileOf(s).files["src/app.js"].sha256, /^[0-9a-f]{64}$/, "the gate hashes, never the entry");
  assert.equal(s.step("profile", [a, b]).json.merged, 0, "entries that are already current are left alone");
  assert.equal(s.step("start").json.next.stage, "4 Intake");

  const head = commit(s.wt, { "src/sub.js": "1\n" }, "Add subtract\n\nCstack-Unit: U1\nCstack-Ticket: T1");
  let res = s.step("start");
  assert.deepEqual(res.json.resume, { head, tickets: ["T1"], verified: false, published: false, pr: null });
  assert.match(res.json.next.action, /first intake ticket/);

  // ship refuses until the ledger approves this exact head.
  res = s.step("ship");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.failure.kind, res.json.failure.gate, res.json.next.stage], [null, "orch.mjs ledger check", "6 Verify"]);
  assert.equal(git(s.wt, "ls-remote", "origin", `refs/heads/${BRANCH}`), "", "nothing was pushed");
  assert.equal(s.rows().at(-1)[4], "back to 6 Verify");

  approve(s.store, "U1", head);
  assert.match(s.step("start").json.next.action, /ship/);
  res = s.step("ship");
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([res.json.sync, res.json.sha, res.json.change, res.json.next.stage], ["up-to-date", head, null, "9 PR"]);
  assert.equal(s.orch("unit", "get", "U1").json.sha, head);
  assert.match(git(s.wt, "ls-remote", "origin", `refs/heads/${BRANCH}`), new RegExp(head));

  const pr = String(s.forge("change", "create", "--head", BRANCH, "--base", "main", "--title", "Subtract", "--body-file", s.file("pr.md", "Closes #1\n\nProof: npm test green\n")).json.id);
  const count = s.rows().length;
  res = s.step("ship");
  assert.deepEqual([String(res.json.change.id), res.json.next.stage], [pr, "9 PR"]);
  s.orch("unit", "set", "U1", "--pr", pr, "--state", "pr-open");
  assert.equal(s.step("ship").json.next.stage, "10 Babysit");
  assert.equal(s.rows().length, count);
  assert.match(s.step("start").json.next.action, /stage 10/);
  assert.equal(s.orch("unit", "get", "U1").json.state, "pr-open", "a resume does not move the unit back");

  // No review round yet: the merge gate decides, and nothing merges.
  res = s.step("finish");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.failure.kind, res.json.next.stage], [null, "10b Review"]);
  write(s.store, "review-U1-rounds.tsv", `round\thead\tmodel\tverdict\tusage\n1\t${head}\tsonnet\tAPPROVE\tx\n`);
  res = s.step("finish");
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([res.json.verdict, res.json.sha, res.json.ledger.verdict, res.json.ledger_summary], ["Merged", head, "approved", { approved: 1 }]);
  assert.deepEqual(res.json.issue, { number: 1, state: "closed", labels: ["cstack:done"] });
  const u = s.orch("unit", "get", "U1").json;
  assert.deepEqual([u.state, u.sha], ["merged", res.json.merge_sha]);
  assert.match(s.issue().comments[0].body, new RegExp(`^cstack resolved this in #${pr} \\(merge ${res.json.merge_sha.slice(0, 12)}\\)\\.\\n\\nProof: npm test green\\n\\n<sub>.*Made with \\[cstack\\]`));

  const total = s.rows().length;
  const twice = s.step("finish");
  assert.equal(twice.json.merge_sha, res.json.merge_sha);
  assert.equal(s.issue().comments.length, 1);
  assert.equal(s.rows().length, total);
  s.orch("unit", "set", "U1", "--state", "done");
  assert.equal(s.step("finish").code, 0);
  assert.equal(s.orch("unit", "get", "U1").json.state, "done");
  assert.equal(s.step("start").json.next.stage, "12 Settle", "a merged unit is not claimed again");
  assert.deepEqual(s.issue().labels, ["cstack:done"]);
  assert.match(s.step("ship").err, /already done/);
});

test("usage errors exit 2", () => {
  const s = setup();
  for (const args of [[], ["bogus"], ["toString"], ["start"], ["start", "--repo-dir", s.root], ["start", "--repo-dir", s.root, "--issue", "0"], ["start", "--repo-dir", s.root, "--issue", "1", "--run", "p"]]) {
    const res = gate("unit-step.mjs", args);
    assert.equal(res.code, 2, args.join(" "));
    assert.match(res.err, /^error: usage/);
  }
  assert.match(s.step("start", ["x"]).err, /unexpected arguments: x/);
  assert.match(s.step("ship", ["--base", "main"]).err, /--base belongs to start/);
  assert.match(s.step("start", ["--run", "../x", "--unit", "U1"]).err, /run slug/);
  assert.match(s.step("ship").err, /run unit-step\.mjs start first/);
  assert.match(s.step("profile").err, /needs the explorer entries/);
  s.orch("init");
  s.orch("unit", "add", "U1", "--track", "issue");
  assert.match(s.step("start").err, /names issue \(none\), not 1/);
  s.orch("unit", "set", "U1", "--issue", "1");
  assert.match(s.step("ship").err, /has no worktree on disk/);
  assert.match(s.step("finish").err, /no PR recorded/);
});

test("under orchestrate the unit must exist, its standing orders come back, and units share one log", () => {
  const s = setup({ slug: "prog" });
  const run = ["--run", "prog", "--unit", "U2"];
  let res = s.step("start", run);
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.failure.kind, res.json.failure.stage, existsSync(s.store)], ["setup", "1 Claim", false]);
  s.orch("init");
  s.orch("unit", "add", "U2", "--track", "core", "--issue", "1", "--state", "in-progress");
  s.orch("standing", "add", "never touch src/app.js");
  write(s.store, "decisions.tsv", "ts\tphase\tdecision\twhy\tevidence\tresult\nx\t1 Claim\tU1: claimed issue #1\tw\te\tpass\n");
  res = s.step("start", run);
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual(res.json.standing, ["never touch src/app.js"]);
  assert.equal(s.rows().filter((r) => r[0] === "1 Claim").length, 2);
  write(s.store, "preferences.md", "broken\n");
  res = s.step("start", run);
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["orch.mjs standing show", "setup"]);
});

test("start stops at preflight with doctor's failures, and claims nothing", () => {
  const s = setup({ cfg: { test_command: ["no-such-tool"] } });
  const res = s.step("start");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind, res.json.next.stage], ["0 Preflight", "setup", "settle"]);
  assert.match(res.json.failure.findings[0].detail, /no-such-tool/);
  assert.deepEqual(s.issue().labels, ["cstack:ready"]);
  assert.equal(s.rows()[0][4], "fail");
});

test("a store that cannot be used or written stops the step", () => {
  const s = setup();
  write(s.root, ".cstack/runs/issue-1/inbox", "a file, not the inbox directory\n");
  symlinkSync(path.join(s.base, "missing", "log.tsv"), path.join(s.store, "decisions.tsv"));
  const res = s.step("start");
  assert.equal(res.code, 2);
  assert.match(res.err, /cannot write .*decisions\.tsv/);

  // Another live process holds the store lock, so the published sha cannot be recorded.
  const v = verified();
  write(v.store, ".orch.lock", `${process.pid}\n`);
  const ship = v.step("ship", [], { ORCH_LOCK_WAIT_MS: "1" });
  assert.deepEqual([ship.json.failure.gate, ship.json.failure.kind], ["orch.mjs unit set", "setup"]);
  rmSync(path.join(v.store, ".orch.lock"));
  assert.equal(v.step("ship").code, 0, "the next run finds the push done and records it");
});

test("start isolates again when a crash left the worktree without its sparse checkout", () => {
  const s = started();
  git(s.wt, "sparse-checkout", "disable");
  assert.ok(existsSync(path.join(s.wt, "tests/acceptance")));
  write(s.wt, "src/app.js", "work in progress\n");
  let res = s.step("start");
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind], ["2 Isolate", "git"]);
  assert.equal(readFileSync(path.join(s.wt, "src/app.js"), "utf8"), "work in progress\n", "changes are kept");
  git(s.wt, "checkout", "--", "src/app.js");
  res = s.step("start");
  assert.equal(res.code, 0, res.out + res.err);
  assert.ok(!existsSync(path.join(s.wt, "tests/acceptance")));

  // The worktree directory is gone, but git still lists it: isolate.mjs refuses, and that is failure git.
  rmSync(s.wt, { recursive: true, force: true });
  res = s.step("start");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["isolate.mjs", "git"]);
});

test("start without hidden paths or an origin, from another base ref", () => {
  const base = makeRepo({ forge: "local", ci_command: CI, paths_hidden: [] });
  git(base.root, "remote", "remove", "origin");
  git(base.root, "checkout", "-q", "-b", "takeover");
  const head = commit(base.root, { "src/old.js": "1\n" }, "original work");
  git(base.root, "checkout", "-q", "main");
  const s = setup({ base });
  const res = s.step("start", ["--base", "takeover"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.json.names.base, "main");
  assert.equal(git(res.json.names.worktree, "rev-parse", "HEAD"), head);
  assert.equal(results(s.step("start"))[2], "skip");
});

test("profile keeps the good entries, names the bad ones, and returns what is left", () => {
  const s = started();
  const paths = s.res.json.profile.batches.flat();
  write(s.wt, "src/app.js", "edited by an explorer\n");
  const bad = s.file(
    "bad.json",
    JSON.stringify([
      describe(paths[0]),
      describe(paths[0]),
      describe("nope.js"),
      null,
      { ...describe(paths[1]), summary: " " },
      { ...describe(paths[1]), summary: 1 },
      { ...describe(paths[1]), capabilities: "x" },
      { ...describe(paths[1]), capabilities: [1] },
      { ...describe(paths[1]), status: "new" },
    ]),
  );
  let res = s.step("profile", [bad, s.file("text.json", "not json"), s.file("object.json", "{}")]);
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.merged, res.json.failure.kind, res.json.next.stage], [1, null, "3 Profile"]);
  assert.match(res.json.next.action, /invalid_output/);
  assert.ok(!res.json.profile.batches.flat().includes(paths[0]));
  assert.ok(res.json.warnings.some((w) => /worktree has changes.*src\/app\.js/.test(w)));
  const details = res.json.failure.findings.map((f) => f.detail).join("\n");
  for (const re of [/twice/, /not a file the profile needs/, /needs a path/, /summary/, /capabilities/, /status must be/, /cannot read it as JSON/, /JSON array/]) assert.match(details, re);

  res = s.step("profile", [s.file("one.json", JSON.stringify([describe(paths[1])]))]);
  assert.match(res.json.next.action, /kind setup/);

  write(s.root, ".git/info/exclude", ".cstack/profile.json\n");
  res = s.step("profile", [s.file("rest.json", JSON.stringify([...paths.slice(2), "nope.js"].map(describe)))]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.ok(res.json.warnings.some((w) => /^ignored entry nope\.js/.test(w)));
  assert.ok(!res.json.warnings.some((w) => /gitignore/.test(w)));

  // A removed file needs no explorer: start drops its entry.
  const p = profileOf(s);
  write(s.root, ".cstack/profile.json", JSON.stringify({ ...p, files: { ...p.files, "gone.js": describe("gone.js") } }));
  res = s.step("start");
  assert.equal(res.json.profile.approved, true);
  assert.equal(profileOf(s).files["gone.js"], undefined);
  write(s.root, ".cstack/profile.json", "{");
  res = s.step("start");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind, res.json.failure.exit], ["profile-diff.mjs", "setup", 2]);
});

test("ship stops at a merged base and at a conflict, also when the conflict is from an earlier sync", () => {
  const s = verified();
  commit(s.root, { "docs/a.md": "base\n" }, "base moves");
  git(s.root, "push", "-q", "origin", "main");
  let res = s.step("ship");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.sync, res.json.failure, res.json.next.stage], ["merged", null, "5 Implement"]);
  const head = git(s.wt, "rev-parse", "HEAD");
  assert.notEqual(head, s.head);
  assert.equal(res.json.sha, head);
  assert.equal(git(s.wt, "ls-remote", "origin", `refs/heads/${BRANCH}`), "", "an unverified merge is not pushed");
  assert.equal(s.step("ship").json.next.stage, "6 Verify");

  approve(s.store, "U1", head);
  write(s.wt, "src/app.js", "dirty\n");
  res = s.step("ship");
  assert.deepEqual([res.json.failure.kind, res.json.next.stage], [null, "5 Implement"]);
  git(s.wt, "checkout", "--", "src/app.js");

  commit(s.root, { "src/sub.js": "theirs\n" }, "base edits the same file");
  git(s.root, "push", "-q", "origin", "main");
  for (let i = 0; i < 2; i++) {
    res = s.step("ship");
    assert.equal(res.code, 1);
    assert.deepEqual([res.json.sync, res.json.conflicted, res.json.failure.kind, res.json.next.stage], ["conflict", ["src/sub.js"], null, "7 Sync"]);
  }
});

test("ship failures: git, a second owner of the branch, a broken ledger", () => {
  const s = verified();
  s.orch("unit", "add", "U9", "--track", "issue");
  s.orch("unit", "set", "U9", "--branch", BRANCH);
  let res = s.step("ship");
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind, res.json.failure.findings[0].check], ["8 Publish", "git", "unit"]);
  git(s.wt, "remote", "set-url", "origin", "/nonexistent.git");
  res = s.step("ship");
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind, res.json.failure.exit], ["7 Sync", "git", 2]);
  write(s.store, "ledger.tsv", "broken\n");
  res = s.step("ship");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["orch.mjs ledger check", "setup"]);
});

test("finish under autonomy stop judges only, and posts the verdict once per head", () => {
  const s = shipped({ cfg: { autonomy: "stop" } }, "Closes #1\n");
  for (let i = 0; i < 2; i++) {
    const res = s.step("finish");
    assert.equal(res.code, 0, res.out + res.err);
    assert.deepEqual([res.json.verdict, res.json.merge_sha], ["Ready to merge", null]);
  }
  assert.equal(s.forge("change", "view", String(s.pr)).json.state, "open");
  assert.equal(s.orch("unit", "get", "U1").json.state, "pr-open");
  const { comments, labels } = s.issue();
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, new RegExp(`^cstack: ready to merge #${s.pr} at ${s.head.slice(0, 12)}\\.\\n\\nVerdict: Ready to merge\\nProof: verifier approved ${s.head.slice(0, 12)}\\n`));
  assert.deepEqual(labels, ["cstack:in-progress"]);
});

test("run.json lowers autonomy for finish, and finish after a crash between the merge and the record finds the merge", () => {
  const s = shipped();
  write(s.store, "run.json", JSON.stringify({ autonomy: "stop" }));
  assert.equal(s.step("finish").json.verdict, "Ready to merge");
  assert.equal(s.forge("change", "view", String(s.pr)).json.state, "open");
  rmSync(path.join(s.store, "run.json"));
  const m = gate("check-merge.mjs", [String(s.pr), "--unit", "U1", "--repo-dir", s.wt, "--store", s.store, "--merge", "--json"], { env: s.env });
  assert.ok(m.json.merge_sha, m.out + m.err);
  const res = s.step("finish");
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.json.merge_sha, m.json.merge_sha);
  assert.equal(s.orch("unit", "get", "U1").json.sha, m.json.merge_sha);
  assert.match(s.issue().comments.at(-1).body, /^cstack resolved this in/);
});

// ---- the fake gh ----

const OK = { state: "OPEN", isDraft: false, mergeStateStatus: "CLEAN", reviewDecision: "", mergeCommit: null, title: "t", url: "u", author: { login: "a" }, body: "Closes #1\n\nProof: p\n", commits: [], autoMergeRequest: null, headRepository: null, headRepositoryOwner: null };
const ISSUE = { number: 1, title: TITLE, body: "b", state: "OPEN", labels: [{ name: "cstack:in-progress" }], comments: [], author: { login: "a" }, createdAt: "x", url: "u" };

// A published unit on GitHub, built with the gates that need no forge.
function onGitHub(cfg = {}) {
  const base = makeRepo({ required_checks: ["ci"], ...cfg });
  const s = setup({ base });
  const wt = path.join(base.base, "wt");
  s.orch("init");
  s.orch("unit", "add", "U1", "--track", "issue", "--issue", "1");
  s.orch("unit", "set", "U1", "--branch", BRANCH, "--pr", "5", "--state", "pr-open");
  assert.equal(gate("isolate.mjs", [s.root, BRANCH, wt]).code, 0);
  const head = commit(wt, { "src/sub.js": "1\n" }, "Add subtract");
  git(wt, "push", "-q", "origin", BRANCH);
  approve(s.store, "U1", head);
  write(s.store, "review-U1-rounds.tsv", `round\thead\tmodel\tverdict\tusage\n1\t${head}\tsonnet\tAPPROVE\tx\n`);
  const baseSha = git(s.root, "rev-parse", "HEAD");
  // Each call plays one scenario. rules come first; views are the successive answers to `gh pr view`.
  const gh = (cmd, { rules = [], views = [{}], ci = "success" } = {}) => {
    const scenario = path.join(base.base, `gh-${Math.random().toString(36).slice(2)}.json`);
    const view = (v) => ({ json: { ...OK, number: 5, headRefName: BRANCH, headRefOid: head, baseRefName: "main", baseRefOid: baseSha, files: [{ path: "src/sub.js" }], ...v } });
    const all = [
      ...rules,
      { match: "^pr view 5", responses: views.map((v) => (v.code ? v : view(v))) },
      { match: "^api repos/o/r/commits/", responses: [{ json: [{ name: "ci", status: "completed", conclusion: ci, started_at: "2026-10-27T10:00:00Z" }] }] },
      { match: "^issue view 1", responses: [{ json: ISSUE }] },
      { match: "^issue (edit|comment) 1", responses: [{}] },
    ];
    writeFileSync(scenario, JSON.stringify({ rules: all }));
    const res = s.step(cmd, [], { FAKE_GH_SCENARIO: scenario, FAKE_GH_LOG: `${scenario}.log` });
    return { ...res, log: existsSync(`${scenario}.log`) ? readFileSync(`${scenario}.log`, "utf8") : "" };
  };
  return { ...s, wt, head, baseSha, gh };
}
const route = (res) => [res.json.failure.kind, res.json.next.stage];

test("finish routes each merge gate finding, and never merges past one", () => {
  const s = onGitHub({ autonomy: "send" });
  const cases = [
    [{ views: [{ state: "CLOSED" }] }, ["pr_violation", "settle"]],
    [{ views: [{ headRefOid: s.baseSha }] }, [null, "6 Verify"]],
    [{ views: [{ mergeStateStatus: "BEHIND" }] }, [null, "7 Sync"]],
    [{ ci: "failure" }, [null, "10 Babysit"]],
    [{ views: [{ reviewDecision: "CHANGES_REQUESTED" }] }, [null, "10 Babysit"]],
    [{ views: [{ mergeStateStatus: "UNKNOWN" }] }, [null, "11 Merge gate"]],
    [{ views: [{ mergeStateStatus: "BLOCKED" }] }, ["pr_violation", "settle"]],
    [{ views: [{}, { state: "CLOSED" }, { state: "MERGED" }] }, [null, "11 Merge gate"]],
  ];
  for (const [scenario, want] of cases) {
    const res = s.gh("finish", scenario);
    assert.equal(res.code, 1, res.out + res.err);
    assert.deepEqual(route(res), want, JSON.stringify(scenario));
    assert.ok(res.json.failure.findings.length);
    assert.doesNotMatch(res.log, /pr merge|issue (edit|comment)/);
  }
  const waiting = s.gh("finish", { views: [{ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }] });
  assert.deepEqual(route(waiting), [null, "12 Settle"]);
  assert.match(waiting.json.next.action, /needs a decision/);

  // Failures of the forge itself.
  const down = { code: 1, stderr: "HTTP 502" };
  assert.deepEqual(route(s.gh("finish", { views: [down] })), ["github", "settle"]);
  const mid = s.gh("finish", { views: [{}, down] });
  assert.deepEqual([mid.json.failure.gate, mid.json.failure.kind], ["check-merge.mjs", "github"]);
});

test("finish leaves a merge only a person may do, or an approval, to the coordinator", () => {
  const none = onGitHub({ autonomy: "send", required_checks: [] });
  const res = none.gh("finish");
  assert.deepEqual([res.json.failure.findings[0].check, ...route(res)], ["no checks", null, "12 Settle"]);

  const s = onGitHub();
  const waiting = s.gh("finish", { views: [{ mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" }] });
  assert.match(waiting.json.next.action, /Settle as merge-ready/);
  const auto = s.gh("finish", { views: [{ autoMergeRequest: { enabledAt: "x" } }] });
  assert.equal(auto.code, 1);
  assert.deepEqual([auto.json.failure, auto.json.verdict, auto.json.next.stage], [null, "Ready to merge", "12 Settle"]);
  assert.doesNotMatch(auto.log, /issue comment/);

  // The verdict stands when only the closing look at the issue fails.
  const blind = s.gh("finish", { rules: [{ match: "^issue view 1", responses: [{ json: ISSUE }, { code: 1, stderr: "HTTP 502" }] }] });
  assert.deepEqual([blind.code, blind.json.verdict, blind.json.issue], [0, "Ready to merge", null]);
});

test("finish on a PR that is already merged", () => {
  const s = onGitHub({ autonomy: "send" });
  const merged = { state: "MERGED", mergeCommit: { oid: "a".repeat(40) } };
  assert.deepEqual(route(s.gh("finish", { views: [{ state: "MERGED" }] })), [null, "11 Merge gate"]);
  const other = s.gh("finish", { views: [{ ...merged, headRefOid: s.baseSha }] });
  assert.deepEqual(route(other), [null, "12 Settle"]);
  assert.match(other.json.next.action, /never verified/);

  // The merge is recorded even when settling the issue fails, and the next run settles it.
  const broken = s.gh("finish", { views: [merged], rules: [{ match: "^issue comment 1", responses: [{ code: 1, stderr: "HTTP 500" }] }] });
  assert.deepEqual([broken.json.failure.stage, broken.json.failure.kind, broken.json.next.stage], ["12 Settle", "github", "12 Settle"]);
  assert.equal(s.orch("unit", "get", "U1").json.state, "merged");
  assert.equal(s.gh("finish", { views: [merged] }).code, 0);
});

test("start and ship report forge failures as kind github", () => {
  const s = onGitHub();
  let res = s.gh("start", { rules: [{ match: "^issue view 1", responses: [{ code: 1, stderr: "not found" }] }] });
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["forge.mjs issue view", "github"]);
  res = s.gh("start", { rules: [{ match: "^issue view 1", responses: [{ json: { ...ISSUE, labels: [] } }] }, { match: "^issue edit 1", responses: [{ code: 1, stderr: "HTTP 403" }] }] });
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["settle.mjs", "github"]);
  res = s.gh("ship");
  assert.deepEqual([res.json.failure.stage, res.json.failure.kind], ["9 PR", "github"]);
  assert.equal(s.orch("unit", "get", "U1").json.sha, s.head, "the publish is recorded");
});
