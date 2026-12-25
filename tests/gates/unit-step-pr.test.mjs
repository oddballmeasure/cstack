// unit-step.mjs pr (stage 9) and review (step 10b).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { approve, commit, git, makeRepo, path, ROOT, write } from "./helpers.mjs";
import { codeModel } from "../../gates/lib/harness.mjs";
import { BRANCH, setup, TRAILERS, unitDir, verified } from "./unit-step-helpers.mjs";

const FOOTER = readFileSync(path.join(ROOT, "templates/footer.md"), "utf8").trim();
const body = (more = "") => `Closes #1\n\nNo way to subtract.\n\nProof: tests green\n\n${more}Created with opus in cstack.\n\n${FOOTER}\n`;
const TITLE = ["--title", "Let callers subtract"];

function published(opts) {
  const s = verified(opts);
  const ship = s.step("ship");
  assert.equal(ship.code, 0, ship.out + ship.err);
  return { ...s, ship: ship.json, text: (t) => write(s.store, "pr-body-U1.md", t), change: (n) => s.forge("change", "view", String(n)).json };
}
function filed(opts) {
  const s = published(opts);
  s.text(body());
  const res = s.step("pr", TITLE);
  assert.equal(res.code, 0, res.out + res.err);
  const id = res.json.change.id;
  const review = (round, verdict, more = {}) => s.step("review", ["--round", String(round), "--head", more.head ?? s.head, "--model", more.model ?? "sonnet", "--verdict", verdict, ...(more.usage ? ["--usage", more.usage] : [])]);
  const ledger = () => (existsSync(path.join(s.store, "review-U1-rounds.tsv")) ? readFileSync(path.join(s.store, "review-U1-rounds.tsv"), "utf8") : null);
  const findings = (...rows) => write(s.store, "review-U1.tsv", `id\tround\tseverity\tlocation\tclaim\toutcome\treplies\tevidence\n${rows.map(([key, sev, out]) => `${key}\t1\t${sev}\tsrc/sub.js:1\tclaim ${key}\t${out}\t0\tx\n`).join("")}`);
  return { ...s, res, id, review, ledger, findings, body: () => s.change(id).body };
}
const route = (res) => [res.code, res.json.failure?.kind, res.json.next.stage];

test("ship gives what the title and body need, and pr opens and records the PR once", () => {
  const s = published();
  assert.deepEqual(s.ship.pr_text, { body_file: path.join(s.store, "pr-body-U1.md"), footer: FOOTER, titles: [] });
  assert.match(s.step("pr", TITLE).err, /write the PR body to .*pr-body-U1\.md first/);
  s.text(body());
  assert.match(s.step("pr").err, /needs --title/);

  for (const [text, want] of [
    [`Fixes things\n${body()}`, /first line must be exactly "Closes #1"/],
    [body().replace("Closes #1", "Closes #12"), /first line/],
    [body().replace("Proof: tests green", "Proof:"), /Proof:/],
    [`${body()}\nmore\n`, /last line/],
  ]) {
    s.text(text);
    const res = s.step("pr", TITLE);
    assert.deepEqual(route(res), [1, null, "9 PR"]);
    assert.match(res.json.failure.findings[0].detail, want);
  }
  assert.deepEqual(s.forge("change", "find", "--head", BRANCH).json, [], "no refusal opened a PR");

  s.text(body());
  const res = s.step("pr", TITLE);
  assert.equal(res.code, 0, res.out + res.err);
  const { change } = res.json;
  assert.deepEqual([change.head, change.draft, res.json.next.stage], [s.head, false, "10 Babysit"]);
  assert.match(res.json.next.action, new RegExp(`pr-wait\\.mjs ${change.id} --repo o/r --until green`));
  const unit = s.orch("unit", "get", "U1").json;
  assert.deepEqual([unit.pr, unit.state], [String(change.id), "pr-open"]);
  assert.equal(s.change(change.id).body.trim(), body().trim());
  assert.deepEqual(s.rows().at(-1).slice(0, 2), ["9 PR", `U1: PR #${change.id} is open at ${s.head.slice(0, 12)}`]);

  const count = s.rows().length;
  rmSync(path.join(s.store, "pr-body-U1.md"));
  assert.equal(s.step("pr").code, 0, "a repeat needs neither the title nor the body file");
  assert.equal(s.forge("change", "find", "--head", BRANCH, "--state", "all").json.length, 1);
  assert.equal(s.rows().length, count);
});

test("a PR that a crash left unrecorded is found and recorded, not opened again", () => {
  const s = published();
  const id = s.forge("change", "create", "--head", BRANCH, "--base", "main", "--title", "Subtract", "--body-file", s.file("open.md", body())).json.id;
  assert.equal(s.orch("unit", "get", "U1").json.pr, "");
  assert.match(s.step("ship").json.next.action, new RegExp(`reuses PR #${id}\\. Its body needs no change`));
  const res = s.step("pr");
  assert.deepEqual([res.code, res.json.change.id], [0, id], res.out + res.err);
  assert.equal(s.orch("unit", "get", "U1").json.pr, String(id));
  assert.equal(s.forge("change", "find", "--head", BRANCH, "--state", "all").json.length, 1);
});

test("pr refuses a head that is not approved, or approved and not published", () => {
  const s = verified();
  write(s.store, "pr-body-U1.md", body());
  let res = s.step("pr", TITLE);
  assert.deepEqual(route(res), [1, null, "8 Publish"]);
  assert.match(res.json.failure.findings[0].detail, /last published head is none/);
  assert.equal(s.step("ship").code, 0);
  const head = commit(s.wt, { "src/more.js": "1\n" }, `More${TRAILERS}`);
  assert.deepEqual(route(s.step("pr", TITLE)), [1, null, "6 Verify"]);
  approve(s.store, "U1", head);
  res = s.step("pr", TITLE);
  assert.deepEqual(route(res), [1, null, "8 Publish"]);
  assert.match(res.json.failure.findings[0].detail, new RegExp(`last published head is ${s.head.slice(0, 12)}`));
  assert.deepEqual(s.forge("change", "find", "--head", BRANCH).json, []);
});

test("pr rewrites the body of a reused PR only when it does not close the issue", () => {
  const s = published();
  const id = s.forge("change", "create", "--head", BRANCH, "--base", "main", "--title", "By hand", "--body-file", s.file("hand.md", "my notes\n")).json.id;
  const ship = s.step("ship").json;
  assert.match(ship.next.action, /does not start with "Closes #1"/);
  s.text(body());
  assert.equal(s.step("pr").code, 0);
  assert.equal(s.change(id).body.trim(), body().trim());
  s.forge("change", "edit", String(id), "--body-file", s.file("hand.md", "Closes #1\n\na person's words\n"));
  assert.equal(s.step("pr").code, 0);
  assert.match(s.change(id).body, /a person's words/);
});

test("review records a round, marks the PR once, and leads to a merge", () => {
  const s = filed();
  const res = s.review(1, "APPROVE", { usage: "900 tokens\tand\n3 tools" });
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.json.next.stage, "11 Merge gate");
  assert.equal(s.ledger(), `round\thead\tmodel\tverdict\tusage\n1\t${s.head}\tsonnet\tAPPROVE\t900 tokens and 3 tools\n`);
  const line = "Reviewed with review-loop: 1 rounds with sonnet. Verdict: approved";
  assert.equal(s.body().trim(), body(`${line}\n\n`).trim(), "above the attribution line");
  const count = s.rows().length;

  // A crash after the round and before the body: the same command finishes it, and repeats nothing.
  s.forge("change", "edit", String(s.id), "--body-file", s.file("old.md", body()));
  assert.equal(s.review(1, "APPROVE").code, 0);
  assert.equal(s.review(1, "APPROVE").code, 0);
  assert.equal(s.body().split(line).length, 2);
  assert.equal(s.ledger().trim().split("\n").length, 2);
  assert.equal(s.rows().length, count);

  const done = s.step("finish");
  assert.deepEqual([done.code, done.json.verdict], [0, "Merged"], done.out + done.err);
  assert.deepEqual(route(s.review(1, "APPROVE")), [1, null, "11 Merge gate"]);
  assert.match(s.step("pr").err, /already merged/);
});

test("review never turns findings into an approval", () => {
  const s = filed();
  for (const severity of ["blocker", "should"]) {
    for (const outcome of ["open", "disputed", "needs-human"]) {
      s.findings(["S1", severity, outcome], ["S2", "nit", "open"]);
      const res = s.review(1, "APPROVE");
      assert.deepEqual(route(res), [1, null, "10b Review"]);
      assert.deepEqual(res.json.failure.findings, [{ check: "finding S1", detail: `${severity} is ${outcome}: claim S1` }]);
    }
  }
  // A cell the merge gate would not recognise is refused, not skipped.
  for (const row of [["S1", "Blocker", "open"], ["S1", "should", "Open"], ["S1", "should", ""]]) {
    s.findings(row);
    assert.match(s.review(1, "APPROVE").json.failure.findings[0].detail, /severity must be/);
  }
  write(s.store, "review-U1.tsv", "S1 1 blocker src/sub.js:1 spaces open 0 x\n");
  assert.deepEqual(route(s.review(1, "APPROVE")), [1, null, "10b Review"]);
  rmSync(path.join(s.store, "review-U1.tsv"));
  assert.match(s.review(2, "APPROVE").json.failure.findings[0].detail, /last recorded round is none/);
  assert.equal(s.ledger(), null, "no refusal recorded a round");
  assert.doesNotMatch(s.body(), /Reviewed with/);

  s.findings(["S1", "should", "open"]);
  let res = s.review(1, "CHANGES");
  assert.deepEqual([res.code, res.json.failure, res.json.next.stage, res.json.review.open], [1, null, "5 Implement", ["S1"]]);
  assert.match(res.json.next.action, /cstack:repair with source review .*S1/);
  const count = s.rows().length;
  assert.equal(s.rows().at(-1)[4], "back to 5 Implement");
  s.review(1, "CHANGES");
  assert.equal(s.rows().length, count);

  // The recorded round stands: it cannot become an approval, whatever the findings file says now.
  s.findings(["S1", "should", "declined"]);
  for (const [round, more] of [[1, {}], [3, {}], [1, { model: "fable" }]]) {
    res = s.review(round, "APPROVE", more);
    assert.deepEqual(route(res), [1, null, "10b Review"]);
    assert.match(res.json.failure.findings[0].detail, /last recorded round is 1 .* CHANGES/);
  }
  res = s.review(2, "CHANGES");
  assert.deepEqual([res.json.next.stage, res.json.review.open], ["10b Review", []]);
  assert.match(res.json.next.action, /one more round/);
  assert.equal(s.review(3, "APPROVE").code, 0);

  // A later head that is not approved takes the old line out of the body.
  const head = commit(s.wt, { "src/more.js": "1\n" }, `More${TRAILERS}`);
  assert.match(s.review(4, "APPROVE").json.failure.findings[0].detail, /the review judged/);
  assert.match(s.review(4, "APPROVE", { head }).json.failure.findings[0].detail, /the review judged/, "the PR is not at that head yet");
  approve(s.store, "U1", head);
  assert.equal(s.step("ship").code, 0);
  assert.match(s.body(), /Reviewed with/);
  s.findings(["S2", "blocker", "open"]);
  assert.equal(s.review(4, "CHANGES", { head }).code, 1);
  assert.equal(s.body().trim(), body().trim());
});

test("a CHANGES round after an approval at the same head takes the approval back", () => {
  const s = filed();
  assert.equal(s.review(1, "APPROVE").code, 0);
  s.findings(["S1", "blocker", "open"]);
  const res = s.review(2, "CHANGES");
  assert.deepEqual([res.code, res.json.next.stage, res.json.review], [1, "5 Implement", { round: 2, verdict: "CHANGES", open: ["S1"], file: path.join(s.store, "review-U1-rounds.tsv") }]);
  assert.deepEqual(s.ledger().trim().split("\n").slice(1).map((l) => l.split("\t")[3]), ["APPROVE", "CHANGES"]);
  assert.doesNotMatch(s.body(), /Reviewed with/);
  assert.deepEqual(route(s.step("finish")), [1, null, "10b Review"]);
});

test("the model that wrote the code cannot review it", () => {
  const s = filed({ cfg: { models_codex: { code: "gpt-6-astra" } } });
  const as = (model, env) => s.step("review", ["--round", "1", "--head", s.head, "--model", model, "--verdict", "APPROVE"], { CSTACK_HARNESS: "claude", ...env });
  const codex = { CSTACK_HARNESS: "codex" };
  for (const [model, env] of [["opus", {}], ["Opus", {}], ["claude-opus-5-6", {}], ["gpt-6-astra", codex]]) {
    const res = as(model, env);
    assert.deepEqual(route(res), [1, null, "10b Review"], model);
    assert.match(res.json.failure.findings[0].detail, /is the coding model/);
  }
  assert.equal(s.ledger(), null);
  assert.equal(as("opus", codex).code, 0, "only the model of this harness counts");

  assert.equal(codeModel({ harness: "codex", models_codex: { code: "inherit" } }), "inherit");
});

test("a new round never starts above a rounds file it cannot read", () => {
  const s = filed();
  write(s.store, "review-U1-rounds.tsv", "x\tnot a round\n");
  const res = s.review(1, "APPROVE");
  assert.deepEqual(route(res), [1, null, "10b Review"]);
  assert.equal(s.ledger(), "x\tnot a round\n");
});

test("the review line goes above the footer, or last, when the body has no attribution line", () => {
  const s = filed();
  const line = "Reviewed with review-loop: 1 rounds with sonnet. Verdict: approved";
  for (const [text, want] of [[`Closes #1\r\n\r\n${FOOTER}\r\n`, `Closes #1\n\n${line}\n\n${FOOTER}`], ["Closes #1\n", `Closes #1\n\n${line}`]]) {
    s.forge("change", "edit", String(s.id), "--body-file", s.file("b.md", text));
    assert.equal(s.review(1, "APPROVE").code, 0);
    assert.equal(s.body().trim(), want);
  }
});

test("review usage errors exit 2", () => {
  const s = published();
  const good = { round: "1", head: s.head, model: "sonnet", verdict: "APPROVE" };
  const args = (o) => Object.entries({ ...good, ...o }).flatMap(([k, v]) => (v === null ? [] : [`--${k}`, v]));
  for (const o of [{ round: "0" }, { round: null }, { head: "abc" }, { model: null }, { model: "a b" }, { verdict: "approve" }, { verdict: null }]) {
    const res = s.step("review", args(o));
    assert.equal(res.code, 2, JSON.stringify(o));
    assert.match(res.err, /usage: unit-step\.mjs review/);
  }
  assert.match(s.step("review", args({})).err, /no PR recorded/);
});

// The fake gh shows drafts, slow forges and failures.
function onGitHub() {
  const base = makeRepo({ required_checks: ["ci"] });
  const s = setup({ base });
  const wt = unitDir(s);
  s.orch("init");
  s.orch("unit", "add", "U1", "--track", "issue", "--issue", "1");
  s.orch("unit", "set", "U1", "--branch", BRANCH);
  git(s.root, "worktree", "add", "-q", "-b", BRANCH, wt);
  const head = commit(wt, { "src/sub.js": "1\n" }, "Add subtract");
  approve(s.store, "U1", head);
  s.orch("unit", "set", "U1", "--sha", head);
  write(s.store, "pr-body-U1.md", body());
  const pull = (o = {}) => ({ number: 5, html_url: "u", state: "open", draft: false, body: body(), title: "t", user: { login: "a" }, head: { ref: BRANCH, sha: head, repo: { full_name: "o/r" } }, base: { ref: "main", sha: head }, merged_at: null, ...o });
  // finds: the successive answers to the search for an open PR.
  const gh = (cmd, args, { finds = [[]], rules = [] }) => {
    const scenario = path.join(base.base, `gh-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(scenario, JSON.stringify({ rules: [...rules, { match: "^api repos/o/r/pulls\\?", responses: finds.map((json) => ({ json })) }] }));
    const res = s.step(cmd, args, { FAKE_GH_SCENARIO: scenario, FAKE_GH_LOG: `${scenario}.log` });
    return { ...res, log: readFileSync(`${scenario}.log`, "utf8") };
  };
  return { ...s, head, pull, gh };
}
const VIEW = (o) => ({ match: "^pr view 5", responses: [{ json: { number: 5, state: "OPEN", isDraft: false, mergeStateStatus: "CLEAN", reviewDecision: "", mergeCommit: null, title: "t", url: "u", author: { login: "a" }, body: body(), commits: [], autoMergeRequest: null, headRepository: null, headRepositoryOwner: null, headRefName: BRANCH, baseRefName: "main", baseRefOid: "b", files: [], ...o } }] });
const DOWN = { code: 1, stderr: "HTTP 502" };

test("pr on GitHub: a draft is made ready, and only what the forge then shows counts", () => {
  const s = onGitHub();
  const ready = { match: "^pr ready 5", responses: [{}] };
  const view = (o = {}) => VIEW({ headRefOid: s.head, ...o });
  let res = s.gh("pr", [], { finds: [[s.pull({ draft: true })]], rules: [ready, view({ isDraft: true })] });
  assert.deepEqual(route(res), [1, null, "9 PR"]);
  assert.match(res.json.failure.findings[0].detail, /draft/);
  for (const [shown, want] of [[{ state: "CLOSED" }, /it is closed/], [{ headRefOid: "c".repeat(40) }, /its head is cccccccccccc/], [{ body: "" }, /does not start with/]]) {
    res = s.gh("pr", [], { finds: [[s.pull()]], rules: [view(shown)] });
    assert.deepEqual(route(res), [1, null, "9 PR"]);
    assert.match(res.json.failure.findings[0].detail, want);
  }
  res = s.gh("pr", [], { finds: [[s.pull({ draft: true })]], rules: [{ match: "^pr ready 5", responses: [DOWN] }, view()] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change ready", 1, "github", "settle"]);
  assert.equal(s.orch("unit", "get", "U1").json.pr, "", "nothing was recorded");
  res = s.gh("pr", [], { finds: [[s.pull({ draft: true })]], rules: [ready, view()] });
  assert.equal(res.code, 0, res.out + res.err);
  assert.doesNotMatch(res.log, /pr (create|edit)/);
});

test("pr on GitHub: a list that does not show the new PR yet costs nothing", () => {
  const s = onGitHub();
  const create = { match: "^pr create", responses: [{ stdout: "https://github.com/o/r/pull/5\n" }] };
  const view = VIEW({ headRefOid: s.head });
  let res = s.gh("pr", TITLE, { rules: [create, { match: "^pr view 5", responses: [DOWN] }] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change view", 1, null, "9 PR"]);
  const { pr, state } = s.orch("unit", "get", "U1").json;
  assert.deepEqual([pr, state], ["5", "pr-open"], "recorded as soon as it was opened");
  // The list is still empty. The repeat goes by the recorded id, and so does ship.
  res = s.gh("pr", TITLE, { rules: [view] });
  assert.deepEqual([res.code, res.json.change.id], [0, 5], res.out + res.err);
  assert.doesNotMatch(res.log, /pr (create|edit)/);
  assert.equal(s.gh("ship", [], { rules: [view] }).json.next.stage, "10 Babysit");

  const t = onGitHub();
  res = t.gh("pr", TITLE, { rules: [create, VIEW({ headRefOid: t.head })] });
  assert.deepEqual([res.code, res.json.change.id], [0, 5], "no second look at the list");
});

test("pr on GitHub: a PR that a crash left unrecorded and the list does not show is found by the refusal", () => {
  const s = onGitHub();
  const exists = (url) => ({ match: "^pr create", responses: [{ code: 1, stderr: `a pull request for branch "${BRANCH}" into branch "main" already exists:${url}\n` }] });
  const url = "\nhttps://github.com/o/r/pull/5";
  let res = s.gh("pr", TITLE, { rules: [exists("")] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change create", 1, null, "9 PR"]);
  for (const other of [{ headRefName: "someone-else" }, { baseRefName: "release" }]) {
    res = s.gh("pr", TITLE, { rules: [exists(url), VIEW({ headRefOid: s.head, body: "x", ...other })] });
    assert.deepEqual(route(res), [1, "github", "settle"]);
    assert.match(res.json.failure.findings[0].detail, /not this unit's/);
    assert.doesNotMatch(res.log, /pr edit/);
  }
  assert.equal(s.orch("unit", "get", "U1").json.pr, "");
  res = s.gh("pr", TITLE, { rules: [exists(url), VIEW({ headRefOid: s.head })] });
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(s.orch("unit", "get", "U1").json.pr, "5");
});

test("ship on GitHub lists recent titles, and does without them when the forge will not", () => {
  const s = onGitHub();
  let res = s.gh("ship", [], { rules: [{ match: "^pr list", responses: [{ json: [{ number: 4, title: "Let callers add", url: "u", mergedAt: "x" }] }] }] });
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual([res.json.pr_text.titles, res.json.next.stage], [["Let callers add"], "9 PR"]);
  res = s.gh("ship", [], { rules: [{ match: "^pr list", responses: [DOWN] }] });
  assert.deepEqual([res.code, res.json.pr_text.titles], [0, []]);
});

test("pr and review on GitHub: forge failures and a PR a person closed or merged", () => {
  const s = onGitHub();
  let res = s.gh("pr", TITLE, { rules: [{ match: "^pr create", responses: [DOWN] }] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change create", 1, "github", "settle"]);
  res = s.gh("pr", TITLE, { rules: [{ match: "^api repos/o/r/pulls", responses: [DOWN] }] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change find", 1, "github", "settle"]);

  s.orch("unit", "set", "U1", "--pr", "5", "--state", "pr-open");
  res = s.gh("pr", TITLE, { rules: [VIEW({ state: "CLOSED", headRefOid: s.head })] });
  assert.deepEqual(route(res), [1, null, "9 PR"]);
  assert.match(res.json.next.action, /A person closed it/);
  assert.doesNotMatch(res.log, /pr create/);
  const merged = VIEW({ state: "MERGED", headRefOid: s.head, mergeCommit: { oid: "a".repeat(40) } });
  assert.deepEqual(route(s.gh("pr", TITLE, { rules: [merged] })), [1, null, "11 Merge gate"]);

  const round = ["--round", "1", "--head", s.head, "--model", "sonnet", "--verdict", "APPROVE"];
  assert.deepEqual(route(s.gh("review", round, { rules: [merged] })), [1, null, "11 Merge gate"]);
  res = s.gh("review", round, { rules: [VIEW({ headRefOid: s.head }), { match: "^pr edit 5", responses: [DOWN] }] });
  assert.deepEqual([res.json.failure.gate, ...route(res)], ["forge.mjs change edit", 1, null, "10b Review"]);
  assert.match(res.json.next.action, /Round 1 is recorded, but the PR body is not updated/);
  res = s.gh("review", round, { rules: [VIEW({ headRefOid: s.head }), { match: "^pr edit 5", responses: [{}] }] });
  assert.equal(res.code, 0, res.out + res.err);
});
