// unit-step.mjs drives the real gates on the local forge, so a whole unit runs against real git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { approve, commit, existsSync, gate, git, makeRepo, path, write } from "./helpers.mjs";
import { BRANCH, CI, describe, profileOf, results, setup, started, shipped, TITLE, TRAILERS, verified } from "./unit-step-helpers.mjs";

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
  assert.deepEqual(results(again), { 0: "pass", 1: "pass", 2: "pass", 3: "skip" });
  assert.equal(s.rows().length, 3, "no row is written twice");

  // One explorer answered with absolute worktree paths, in two spellings.
  const real = realpathSync.native(s.wt);
  assert.notEqual(real, path.resolve(s.wt));
  const paths = first.profile.batches.flat();
  const a = s.file("a.json", JSON.stringify([describe(`${s.wt}/${paths[0]}`), describe(path.join(real, paths[1]))]));
  const b = s.file("b.json", JSON.stringify(paths.slice(2).map(describe)));
  const prof = s.step("profile", [a, b, "--json"]);
  assert.equal(prof.code, 0, prof.out + prof.err);
  assert.deepEqual([prof.json.merged, prof.json.profile, prof.json.next.stage], [paths.length, { approved: true, batches: [] }, "4 Intake"]);
  assert.match(prof.json.warnings[0], /not covered by \.gitignore/);
  assert.match(profileOf(s).files["src/app.js"].sha256, /^[0-9a-f]{64}$/, "the gate hashes, never the entry");
  assert.equal(s.step("profile", [a, b]).json.merged, 0, "entries that are already current are left alone");
  assert.equal(s.step("start").json.next.stage, "4 Intake");

  const head = commit(s.wt, { "src/sub.js": "1\n" }, `Add subtract${TRAILERS}`);
  let res = s.step("start");
  assert.deepEqual(res.json.resume, { head, tickets: ["T1"], intake: false, verified: false, published: false, pr: null, pr_state: null });
  assert.equal(res.json.next.stage, "4 Intake");
  assert.match(res.json.next.action, /already holds resume\.tickets/);
  write(s.store, "intake-U1.json", '{"issue": 1}');
  res = s.step("start");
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
  assert.match(s.step("ship", ["--title", "x"]).err, /--title belongs to pr/);
  assert.match(s.step("finish", ["--verdict", "APPROVE"]).err, /--verdict belongs to review/);
  assert.match(s.step("profile").err, /run unit-step\.mjs start first/);
  s.orch("init");
  s.orch("unit", "add", "U1", "--track", "issue");
  assert.match(s.step("start").err, /names issue \(none\), not 1/);
  s.orch("unit", "set", "U1", "--issue", "1");
  assert.match(s.step("ship").err, /has no worktree of its own on disk; run/);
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
  assert.equal(results(s.step("start"))[2], "pass");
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

test("finish obeys run.json, and stops when the settings cannot be read", () => {
  const s = shipped();
  write(s.store, ".cstack/config.json", "{");
  const res = s.step("finish");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["run-settings.mjs", "setup"]);
  assert.match(res.json.failure.error, /does not parse/);
  assert.equal(s.issue().comments.length, 0);
  rmSync(path.join(s.store, ".cstack"), { recursive: true });
  write(s.store, "run.json", JSON.stringify({ autonomy: "stop" }));
  assert.equal(s.step("finish").json.verdict, "Ready to merge");
  assert.equal(s.forge("change", "view", String(s.pr)).json.state, "open");
});

test("ship goes back to verify when the ledger changes before publish", () => {
  const s = verified();
  // The fetch in sync-base runs this instead of git-upload-pack: a rejected verdict lands between the two checks.
  const row = ["U1", "", s.head, "rejected", "late", "", "2026-12-24T00:00:00.000Z"].join("\t");
  const hook = s.file("upload.sh", `printf '%s\\n' '${row}' >> '${path.join(s.store, "ledger.tsv").replaceAll("\\", "/")}'\nexec git upload-pack "$@"\n`);
  git(s.wt, "config", "remote.origin.uploadpack", `sh '${hook.replaceAll("\\", "/")}'`);
  const res = s.step("ship");
  assert.equal(res.code, 1, res.out + res.err);
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind, res.json.next.stage], ["publish.mjs", null, "6 Verify"]);
});
