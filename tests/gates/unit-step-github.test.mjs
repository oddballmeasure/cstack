// unit-step.mjs on GitHub and GitLab, through the fake gh and glab, which can show any merge state and any failure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { approve, commit, existsSync, gate, git, makeRepo, path, write } from "./helpers.mjs";
import { BRANCH, setup, TITLE, unitDir } from "./unit-step-helpers.mjs";

const OK = { state: "OPEN", isDraft: false, mergeStateStatus: "CLEAN", reviewDecision: "", mergeCommit: null, title: "t", url: "u", author: { login: "a" }, body: "Closes #1\n\nProof: p\n", commits: [], autoMergeRequest: null, headRepository: null, headRepositoryOwner: null };
const ISSUE = { number: 1, title: TITLE, body: "b", state: "OPEN", labels: [{ name: "cstack:in-progress" }], comments: [], author: { login: "a" }, createdAt: "x", url: "u" };

const LABELS = ["ready", "in-progress", "done", "error", "needs-human", "investigate", "proposed"].map((l) => `cstack:${l}\n`).join("");

// A published unit on GitHub, built with the gates that need no forge.
function onGitHub(cfg = {}) {
  const base = makeRepo({ required_checks: ["ci"], ...cfg });
  const s = setup({ base });
  const wt = unitDir(s);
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
  const gh = (cmd, { rules = [], views = [{}], ci = "success", env = {} } = {}) => {
    const scenario = path.join(base.base, `gh-${Math.random().toString(36).slice(2)}.json`);
    const view = (v) => ({ json: { ...OK, number: 5, headRefName: BRANCH, headRefOid: head, baseRefName: "main", baseRefOid: baseSha, files: [{ path: "src/sub.js" }], ...v } });
    const all = [
      ...rules,
      // What doctor asks.
      { match: "^(auth status|repo view|api repos/o/r/branches/main)", responses: [{}] },
      { match: "^pr (view --json|checks --help)", responses: [{ stdout: "baseRefOid --json\n" }] },
      { match: "^label list", responses: [{ stdout: LABELS }] },
      { match: "^pr view 5", responses: views.map((v) => (v.code ? v : view(v))) },
      { match: "^api repos/o/r/commits/", responses: [{ json: [{ name: "ci", status: "completed", conclusion: ci, started_at: "2026-10-27T10:00:00Z" }] }] },
      { match: "^issue view 1", responses: [{ json: ISSUE }] },
      { match: "^issue (edit|comment) 1", responses: [{}] },
    ];
    writeFileSync(scenario, JSON.stringify({ rules: all }));
    const res = s.step(cmd, [], { FAKE_GH_SCENARIO: scenario, FAKE_GH_LOG: `${scenario}.log`, ...env });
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

  // No answer from the forge never fails the unit: the PR may have merged.
  const down = { code: 1, stderr: "HTTP 502" };
  for (const views of [[down], [{}, down]]) {
    const res = s.gh("finish", { views });
    assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change view", null, "11 Merge gate"]);
    assert.match(res.json.next.action, /nobody knows whether PR #5 merged.*report the error/);
    assert.doesNotMatch(res.json.next.action, /failure github/);
  }
  // The gate died without a report: the forge says whether it had merged.
  const open = s.gh("finish", { views: [{}, down, {}] });
  assert.deepEqual([open.json.failure.gate, ...route(open)], ["check-merge.mjs", "github", "settle"]);
  const merged = s.gh("finish", { views: [{}, down, { state: "MERGED", mergeCommit: { oid: "a".repeat(40) } }] });
  assert.deepEqual([merged.json.failure.gate, ...route(merged)], ["check-merge.mjs", null, "11 Merge gate"]);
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
  const nowhere = s.gh("finish", { views: [{ state: "MERGED", baseRefName: "gone" }] });
  assert.deepEqual(route(nowhere), [null, "11 Merge gate"]);
  assert.match(nowhere.json.failure.error, /gone/, "a base that cannot be fetched proves nothing");
  // start asks for the issue after a merge, and no answer never fails the unit.
  const blind = s.gh("start", { views: [merged], rules: [{ match: "^issue view 1", responses: [{ code: 1, stderr: "HTTP 502" }] }] });
  assert.deepEqual([...route(blind), blind.json.failure.gate], [null, "1 Claim", "forge.mjs issue view"]);
  const other = s.gh("finish", { views: [{ ...merged, headRefOid: s.baseSha }] });
  assert.deepEqual(route(other), [null, "12 Settle"]);
  assert.match(other.json.next.action, /never verified/);

  // Nothing after the merge fails the unit: a held store lock, a file that cannot be written, a broken ledger.
  write(s.store, ".orch.lock", `${process.pid}\n`);
  const held = s.gh("finish", { views: [merged], env: { ORCH_LOCK_WAIT_MS: "1" } });
  assert.deepEqual([held.json.failure.gate, ...route(held)], ["orch.mjs unit set", null, "12 Settle"]);
  assert.match(held.json.next.action, /Never settle a merged unit as failed/);
  rmSync(path.join(s.store, ".orch.lock"));
  mkdirSync(path.join(s.store, "comment-U1-merged.md"));
  const crash = s.gh("finish", { views: [merged] });
  assert.equal(crash.code, 1, crash.err);
  assert.deepEqual([crash.json.failure.gate, ...route(crash)], ["unit-step.mjs", null, "12 Settle"]);
  rmSync(path.join(s.store, "comment-U1-merged.md"), { recursive: true });
  const ledger = readFileSync(path.join(s.store, "ledger.tsv"), "utf8");
  write(s.store, "ledger.tsv", "broken\n");
  assert.deepEqual(route(s.gh("finish", { views: [merged] })), [null, "12 Settle"]);
  write(s.store, "ledger.tsv", ledger);

  // The merge is recorded even when settling the issue fails, and the next run settles it.
  const broken = s.gh("finish", { views: [merged], rules: [{ match: "^issue comment 1", responses: [{ code: 1, stderr: "HTTP 500" }] }] });
  assert.deepEqual([broken.json.failure.stage, broken.json.failure.kind, broken.json.next.stage], ["12 Settle", null, "12 Settle"]);
  assert.equal(s.orch("unit", "get", "U1").json.state, "merged");
  assert.equal(s.gh("finish", { views: [merged] }).code, 0);
});

// The PR merged and nobody recorded it, on a forge that names no merge commit.
test("finish settles a fast-forward merge once the fetched base holds the head", () => {
  const s = onGitHub({ autonomy: "send", forge: "gitlab" });
  const scenario = path.join(s.base, "glab.json");
  const mr = { iid: 5, web_url: "u", state: "merged", draft: false, sha: s.head, source_branch: BRANCH, target_branch: "main", detailed_merge_status: "not_open", merge_commit_sha: null, squash_commit_sha: null, title: "t", description: "Closes #1\n\nProof: p\n", author: { username: "a" } };
  const issue = { iid: 1, title: TITLE, description: "b", state: "closed", labels: ["cstack:in-progress"], web_url: "u", author: { username: "a" }, created_at: "x" };
  writeFileSync(scenario, JSON.stringify({ rules: [
    { match: "GET projects/o%2Fr/merge_requests/5/changes", responses: [{ json: { changes: [{ new_path: "src/sub.js" }] } }] },
    { match: "GET projects/o%2Fr/merge_requests/5/commits", responses: [{ json: [{}] }] },
    { match: "GET projects/o%2Fr/merge_requests/5/approvals", responses: [{ json: { approvals_left: 0 } }] },
    { match: "GET projects/o%2Fr/merge_requests/5", responses: [{ json: mr }] },
    { match: "GET projects/o%2Fr/issues/1/notes", responses: [{ json: [] }] },
    { match: "GET projects/o%2Fr/issues/1", responses: [{ json: issue }] },
    { match: "(PUT|POST) projects/o%2Fr/issues/1", responses: [{ json: {} }] },
  ] }));
  const finish = () => s.step("finish", [], { FAKE_GLAB_SCENARIO: scenario, FAKE_GLAB_LOG: `${scenario}.log` });

  // Not on the base yet, or a squash: a retry with a limit, and nothing is recorded.
  const early = finish();
  assert.deepEqual([early.code, ...route(early), early.json.failure.findings[0].check], [1, null, "11 Merge gate", "merge sha"]);
  assert.match(early.json.next.action, /at most twice, then report the error/);
  assert.equal(s.orch("unit", "get", "U1").json.state, "pr-open");
  assert.doesNotMatch(readFileSync(`${scenario}.log`, "utf8"), /PUT|POST/);

  git(s.wt, "push", "-q", "origin", `${s.head}:refs/heads/main`);
  const res = finish();
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([res.json.verdict, res.json.merge_sha, res.json.sha], ["Merged", s.head, s.head]);
  const unit = s.orch("unit", "get", "U1").json;
  assert.deepEqual([unit.state, unit.sha], ["merged", s.head]);
  assert.match(readFileSync(`${scenario}.log`, "utf8"), /POST projects\/o%2Fr\/issues\/1\/notes/);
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
  res = s.gh("ship", { views: [{ state: "CLOSED" }], rules: [{ match: "^api repos/o/r/pulls", responses: [{ json: [] }] }] });
  assert.equal(res.json.next.stage, "9 PR");
  assert.match(res.json.next.action, /PR #5 is closed/);
  git(s.root, "remote", "set-url", "origin", "/nonexistent.git");
  res = s.gh("start");
  assert.deepEqual([res.json.failure.gate, res.json.failure.kind], ["git ls-remote", "git"]);
});
