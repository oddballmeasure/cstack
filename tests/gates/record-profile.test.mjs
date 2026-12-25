// An explorer saves its own entries through record-profile.mjs, and unit-step.mjs profile merges them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { approve, commit, existsSync, gate, git, makeRepo, path, write } from "./helpers.mjs";
import { CI, describe, profileOf, setup, started } from "./unit-step-helpers.mjs";

const recorder = (s) => (n, entries, extra = ["--json"]) => gate("record-profile.mjs", ["--store", s.store, "--unit", "U1", "--batch", String(n), "--entries", typeof entries === "string" ? entries : JSON.stringify(entries), ...extra]);
// A repo with enough files for two batches. They are pushed before start, so the run store is not committed with them.
function twoBatches() {
  const base = makeRepo({ forge: "local", ci_command: CI, required_checks: ["ci"], autonomy: "send" });
  commit(base.root, Object.fromEntries(["a", "b", "c", "d", "e"].map((f) => [`src/${f}.js`, `${f}\n`])), "more files");
  git(base.root, "push", "-q", "origin", "main");
  const s = started({ base });
  const batches = s.res.json.profile.batches;
  assert.equal(batches.length, 2);
  return { ...s, batches, record: recorder(s), file: (n) => path.join(s.store, `profile-U1/batch-${n}.json`) };
}
const details = (res) => res.json.findings.map((f) => `${f.check}: ${f.detail}`).join("\n");

test("explorers record their batches, and profile merges them with no file named", () => {
  const s = twoBatches();
  const [one, two] = s.batches;
  let res = s.record(1, one.map((p, i) => describe(i ? p : path.join(s.wt, p))));
  assert.equal(res.code, 0, res.out + res.err);
  const saved = JSON.parse(readFileSync(res.json.file, "utf8"));
  assert.deepEqual(saved.map((e) => e.path), one, "an absolute worktree path becomes the tracked path");
  assert.equal(saved[0].sha256, undefined);

  // One explorer never recorded: its files come back as a new batch, and the merged ones do not.
  res = s.step("profile");
  assert.equal(res.code, 1);
  assert.deepEqual([res.json.merged, res.json.profile.batches], [one.length, [two]]);
  assert.ok(res.json.failure.findings.some((f) => f.check === "batch 2" && /recorded no entries/.test(f.detail)));
  assert.match(res.json.next.action, /kind setup/);
  assert.ok(!existsSync(s.file(1)), "a new round starts with no entries");

  // The batches are numbered again, and the text form is what an explorer reads.
  res = s.record(1, two.map(describe), []);
  assert.match(res.out, /PASS recorded: \d+ entries in .*batch-1\.json/);
  assert.equal(s.record(1, two.map(describe)).code, 0, "recording again replaces");
  res = s.step("profile");
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.json.next.stage, "4 Intake");
  assert.match(profileOf(s).files[two[0]].sha256, /^[0-9a-f]{64}$/);
  assert.ok(!existsSync(path.join(s.store, "profile-U1")), "nothing is left to merge over a later change");
  const rows = s.rows().length;
  res = s.step("profile");
  assert.deepEqual([res.code, res.json.merged, s.rows().length], [0, 0, rows], "a second run merges and logs nothing");
});

test("a profile run again after its output was lost says so, and asks for the same batches", () => {
  const s = twoBatches();
  const [one, two] = s.batches;
  assert.equal(s.record(1, one.map(describe)).code, 0);
  assert.doesNotMatch(s.step("profile").json.next.action, /output was lost/);
  const again = s.step("profile");
  assert.deepEqual([again.code, again.json.merged, again.json.profile.batches], [1, 0, [two]]);
  assert.match(again.json.next.action, /output was lost: send them now, and count no try\. Otherwise: Send profile\.batches/);
  assert.equal(s.record(1, two.map(describe)).code, 0);
  assert.equal(s.step("profile").code, 0);
});

test("an entry for a file that changed after its batch was cut is not used", () => {
  const s = twoBatches();
  s.batches.forEach((b, i) => assert.equal(s.record(i + 1, b.map(describe)).code, 0));
  write(s.root, "src/a.js", "rewritten\n");
  let res = s.step("profile");
  assert.deepEqual([res.code, res.json.profile.batches], [1, [["src/a.js"]]]);
  assert.ok(res.json.failure.findings.some((f) => f.check === "src/a.js" && /changed after its batch was cut/.test(f.detail)));
  assert.match(res.json.next.action, /kind setup/);
  assert.equal(profileOf(s).files["src/a.js"], undefined);
  assert.equal(s.record(1, [describe("src/a.js")]).code, 0);
  res = s.step("profile");
  assert.equal(res.code, 0, res.out + res.err);
});

test("under orchestrate, entries, the PR and the review round belong to the named unit", () => {
  const s = setup({ slug: "prog" });
  s.orch("init");
  s.orch("unit", "add", "U2", "--track", "core", "--issue", "1", "--state", "ready");
  const step = (cmd, args = []) => s.step(cmd, ["--run", "prog", "--unit", "U2", ...args]);
  const unit = () => s.orch("unit", "get", "U2").json;
  const { batches } = step("start").json.profile;
  batches.forEach((b, i) => assert.equal(gate("record-profile.mjs", ["--store", s.store, "--unit", "U2", "--batch", String(i + 1), "--entries", JSON.stringify(b.map(describe))]).code, 0));
  let res = step("profile");
  assert.equal(res.code, 0, res.out + res.err);
  const wt = res.json.names.worktree;
  const head = commit(wt, { "src/sub.js": "1\n" }, "Add subtract\n\nCstack-Unit: U2\nCstack-Ticket: T1\nRefs: #1");
  approve(s.store, "U2", head);
  res = step("ship");
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.json.pr_text.body_file, path.join(s.store, "pr-body-U2.md"));
  write(s.store, "pr-body-U2.md", `Closes #1\n\nProof: tests green\n\n${res.json.pr_text.footer}\n`);
  res = step("pr", ["--title", "Let callers subtract"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([unit().pr, unit().state], [String(res.json.change.id), "pr-open"]);
  res = step("review", ["--round", "1", "--head", head, "--model", "sonnet", "--verdict", "APPROVE"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(readFileSync(path.join(s.store, "review-U2-rounds.tsv"), "utf8"), new RegExp(`\\n1\\t${head}\\tsonnet\\tAPPROVE\\t`));
  assert.ok(s.rows().filter((r) => ["9 PR", "10b Review"].includes(r[0])).every((r) => r[1].startsWith("U2: ")));
  assert.ok(!existsSync(path.join(s.root, ".cstack/runs/issue-1")), "no standalone store is made");
});

test("a start after a crash cuts new batches and drops entries recorded for old content", () => {
  const s = twoBatches();
  assert.equal(s.record(1, s.batches[0].map(describe)).code, 0);
  assert.equal(s.step("start").code, 0);
  assert.ok(!existsSync(s.file(1)));
  assert.equal(s.record(1, s.batches[0].map(describe)).code, 0);
});

test("record-profile refuses anything but one valid entry for each file of the batch", () => {
  const s = twoBatches();
  const [one, two] = s.batches;
  const good = one.map(describe);
  const rest = good.slice(1);
  const cases = [
    ["{", /json: the entries do not parse/],
    [{}, /must be a JSON array/],
    ["null", /no valid entry/],
    [rest, new RegExp(`${one[0]}: no valid entry`)],
    [[...good, describe(two[0])], /not a file of batch 1/],
    [[...good, describe("tests/acceptance/lanes.txt")], /not a file of batch 1/],
    [[...good, describe("../../outside.txt")], /not a file of batch 1/],
    [[...good, good[0]], /described twice/],
    [[null, ...good], /needs a path/],
    [[{ ...good[0], summary: "" }, ...rest], /summary/],
    [[{ ...good[0], capabilities: [1] }, ...rest], /capabilities/],
    [[{ ...good[0], status: "new" }, ...rest], /status must be/],
  ];
  for (const [entries, want] of cases) {
    const res = s.record(1, entries);
    assert.equal(res.code, 1, res.out + res.err);
    assert.match(details(res), want);
    assert.ok(!existsSync(s.file(1)), "nothing is written");
  }
  assert.match(s.record(3, good).err, /no batch 3 .* it has 2/);
  assert.match(s.record(0, good).err, /^error: usage/);
  for (const args of [[], ["x"], ["--store", s.store], ["--store", s.store, "--unit", "U1"], ["--store", s.store, "--unit", "U1", "--batch", "1"]]) {
    assert.equal(gate("record-profile.mjs", args).code, 2);
  }
  assert.match(gate("record-profile.mjs", ["--store", s.store, "--unit", "U9", "--batch", "1", "--entries", "[]"]).err, /it has 0/);
});

test("profile checks recorded entries again", () => {
  const s = twoBatches();
  write(s.store, "profile-U1/batch-1.json", JSON.stringify([{ ...describe(s.batches[0][0]), status: "new" }]));
  const res = s.step("profile");
  assert.deepEqual([res.code, res.json.merged], [1, 0]);
  assert.match(res.json.next.action, /invalid_output/);
  assert.equal(git(s.wt, "status", "--porcelain"), "");
});
