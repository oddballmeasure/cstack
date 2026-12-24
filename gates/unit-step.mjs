#!/usr/bin/env node
// Run the consecutive mechanical stages of one unit, and stop where the coordinator must judge (docs/unit-flow.md).
// Usage: unit-step.mjs start   --repo-dir <repo> --issue <N> [--run <slug> --unit <id>] [--base <ref>]
//        unit-step.mjs profile --repo-dir <repo> --issue <N> [--run <slug> --unit <id>] <entries.json>...
//        unit-step.mjs ship    --repo-dir <repo> --issue <N> [--run <slug> --unit <id>]
//        unit-step.mjs finish  --repo-dir <repo> --issue <N> [--run <slug> --unit <id>]
//   start    resume detection, 0 preflight, 1 claim, 2 isolate, the stage 3 profile check. --base goes to isolate.mjs.
//   profile  merge explorer entries into <repo>/.cstack/profile.json, write their hashes, run the stage 3 gate again.
//   ship     7 sync, 8 publish, record the sha, look for the open change. Refuses a HEAD the ledger does not approve.
//   finish   11 merge gate, record the merge, 12 settle, the ledger row and the issue state.
// <repo> is the main checkout. Without --run the store is .cstack/runs/issue-<N> and the unit is U1, and start
// creates both. With --run the unit must already be in the store.
// This script decides nothing. Every check is the existing gate, run as its own process; a stage passes only on that
// gate's result. It never writes a ledger row, and it merges only through check-merge.mjs, with --merge only when
// run-settings.mjs reports autonomy send.
// Prints one JSON object (--json is accepted and changes nothing):
//   {step, ok, names, stages: [{stage, result: pass|skip|fail, evidence}], failure, next: {stage, action}, ...}
//   ok       the step reached its end. Otherwise read next.
//   names    absolute repo, store and worktree; unit, issue, branch, base
//   failure  null, or {stage, kind, gate, exit, findings: [{check, detail}], error}. kind is the failure kind to settle
//            with. A null kind means next is a back edge or another decision, not a failed unit.
//   start    adds issue, warnings (doctor), standing (orders to obey), resume, profile {approved, batches}
//   profile  adds profile, merged, warnings
//   ship     adds sha, sync (up-to-date|merged|conflict), conflicted, change (the open change, or null)
//   finish   adds verdict (Merged|Ready to merge), pr, sha, merge_sha, ledger, ledger_summary, issue
// Safe to run again after a crash at any point. Each action is one its gate already repeats safely, and a decision-log
// row equal to the unit's latest row for that stage is not written twice.
// Exit 0 when ok, 1 when a stage stopped it, 2 on a usage or environment error.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { main, parseArgs, UsageError, loadConfig, run, git, gitOut } from "./lib/common.mjs";
import { worktreeRoot } from "./lib/permissions.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DOCTOR = path.join(ROOT, "skills/doctor/scripts/doctor.mjs");
const LOG = path.join(ROOT, "skills/show-me-your-work/scripts/log.mjs");
const USAGE = "usage: unit-step.mjs start|profile|ship|finish --repo-dir <repo> --issue <N> [--run <slug> --unit <id>] [--base <ref>] [<entries.json>...]";
const BATCH = 5;
const PREFLIGHT = "0 Preflight";
const CLAIM = "1 Claim";
const ISOLATE = "2 Isolate";
const PROFILE = "3 Profile";
const SYNC = "7 Sync";
const PUBLISH = "8 Publish";
const PR = "9 PR";
const MERGE = "11 Merge gate";
const SETTLE = "12 Settle";
const STATUSES = ["active", "legacy", "support"];
const short = (sha) => sha.slice(0, 12);
const next = (stage, action) => ({ stage, action });

// Thrown to end the step early: the report's failure and next.
class Stop extends Error {
  constructor(failure, then) {
    super("stop");
    this.failure = failure;
    this.next = then;
  }
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

class Step {
  constructor(name, args) {
    const { root, config } = loadConfig(args["repo-dir"]);
    const slug = args.run ?? `issue-${args.issue}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) throw new UsageError(`run slug ${JSON.stringify(slug)} must match [A-Za-z0-9][A-Za-z0-9._-]*`);
    this.args = args;
    this.config = config;
    this.root = root;
    this.store = path.join(root, ".cstack", "runs", slug);
    this.unit = args.unit ?? "U1";
    this.names = { repo: root, store: this.store, unit: this.unit, issue: Number(args.issue), branch: null, worktree: null, base: null };
    this.report = { step: name, ok: false, names: this.names, stages: [], failure: null, next: null };
  }

  // Run one script as its own process from the repo root.
  node(file, args) {
    const r = run(process.execPath, [file, ...args], { cwd: this.root });
    return { ...r, json: parsed(r.stdout) };
  }
  gate(name, args) {
    return this.node(path.join(HERE, name), [...args, "--json"]);
  }
  orch(...args) {
    return this.gate("orch.mjs", ["--store", this.store, ...args]);
  }
  forge(...args) {
    return this.gate("forge.mjs", [...args, "--repo-dir", this.root]);
  }

  // One decision-log row, unless it repeats the unit's latest row for this stage. The unit id opens the decision,
  // because every unit of a program shares the log.
  log(stage, decision, why, evidence, result) {
    const file = path.join(this.store, "decisions.tsv");
    const text = `${this.unit}: ${decision}`;
    const rows = existsSync(file) ? readFileSync(file, "utf8").split("\n").map((l) => l.split("\t")) : [];
    const last = rows.findLast((r) => r[1] === stage && r[2].startsWith(`${this.unit}: `));
    // Two failures of one gate can have different findings, so there the evidence must match too.
    if (last && last[2] === text && last[5] === result && (result === "pass" || last[4] === evidence)) return;
    const r = this.node(LOG, [file, stage, text, why, evidence, result]);
    if (r.code !== 0) throw new UsageError(`cannot write ${file}: ${r.stderr.trim()}`);
  }
  done(stage, result, evidence) {
    this.report.stages.push({ stage, result, evidence });
  }
  pass(stage, decision, why, evidence) {
    this.log(stage, decision, why, evidence, "pass");
    this.done(stage, "pass", evidence);
  }
  // A stage that did not pass: log it, then end the step.
  stop(stage, gate, r, kind, then, findings = r.json?.findings ?? []) {
    const error = r.stderr.trim();
    const evidence = [...findings.map((f) => `${f.check}: ${f.detail}`), error, `exit ${r.code}`].filter(Boolean).join("; ").replace(/\s+/g, " ").slice(0, 300);
    // Before start has made the store there is no log to write to.
    if (existsSync(this.store)) this.log(stage, `${gate} did not pass`, kind ? `failure kind ${kind}` : then.action, evidence, kind ? "fail" : `back to ${then.stage}`);
    this.done(stage, "fail", evidence);
    throw new Stop({ stage, kind, gate, exit: r.code, findings, error }, then);
  }
  fail(stage, gate, r, kind, findings) {
    this.stop(stage, gate, r, kind, next("settle", `Settle the unit as failed with kind ${kind} (cstack:settle).`), findings);
  }
  setUnit(stage, ...args) {
    const r = this.orch("unit", "set", this.unit, ...args);
    if (r.code !== 0) this.fail(stage, "orch.mjs unit set", r, "setup");
  }

  // The unit's row, checked against the issue; fills in the names that depend on it.
  useUnit(u) {
    if (u.issue !== this.args.issue) throw new UsageError(`unit ${this.unit} in ${this.store} names issue ${u.issue || "(none)"}, not ${this.args.issue}`);
    this.row = u;
    if (u.branch) this.useBranch(u.branch);
  }
  useBranch(branch) {
    const dir = path.join(worktreeRoot(os.homedir(), this.config.repo), branch.replaceAll("/", "-"));
    const at = worktreeOf(this.root, branch);
    this.onDisk = at !== null;
    Object.assign(this.names, { branch, worktree: at ?? dir });
    const remote = git(this.root, ["remote"]).stdout.split("\n").includes("origin");
    this.names.base = `${remote ? "origin/" : ""}${this.config.base_branch}`;
  }
  // For the steps after start: the unit exists and its worktree is on disk.
  requireUnit() {
    const r = this.orch("unit", "get", this.unit);
    if (r.code !== 0) throw new UsageError(`${r.stderr.trim().replace(/^error: /, "")}; run unit-step.mjs start first`);
    this.useUnit(r.json);
  }
  requireWorktree() {
    if (!this.onDisk) throw new UsageError(`unit ${this.unit} has no worktree on disk; run unit-step.mjs start first`);
    return this.names.worktree;
  }
}

// Where a branch is checked out, or null. The first entry is the main checkout, which is never a unit worktree.
function worktreeOf(root, branch) {
  const entries = gitOut(root, ["worktree", "list", "--porcelain"]).split(/\n\n/).slice(1);
  const hit = entries.map((e) => e.split("\n")).find((l) => l.includes(`branch refs/heads/${branch}`));
  const dir = hit && path.resolve(hit[0].slice("worktree ".length));
  return dir && existsSync(dir) ? dir : null;
}

// ---- profile ----

function profileState(s, args = []) {
  const r = s.gate("profile-diff.mjs", [s.root, ...args]);
  if (r.code !== 0) s.fail(PROFILE, "profile-diff.mjs", r, "setup");
  return r.json;
}

function batches(d) {
  const stale = [...d.new, ...d.changed];
  return Array.from({ length: Math.ceil(stale.length / BATCH) }, (_, i) => stale.slice(i * BATCH, (i + 1) * BATCH));
}

// ---- start ----

function preflight(s) {
  if (s.onDisk) {
    s.done(PREFLIGHT, "skip", "the unit worktree exists, and it is created only after this stage passed");
    return;
  }
  const r = s.node(DOCTOR, [s.root]);
  const lines = (word) => r.stdout.split("\n").filter((l) => l.startsWith(`${word} `)).map((l) => l.slice(5));
  s.report.warnings = lines("WARN");
  if (r.code !== 0) {
    const findings = lines("FAIL").map((l) => ({ check: l.split(": ")[0], detail: l.split(": ").slice(1).join(": ") }));
    s.fail(PREFLIGHT, "doctor.mjs", r, "setup", findings);
  }
  s.pass(PREFLIGHT, "ran doctor", "the repo must be ready before a claim", "doctor: ok");
}

function claim(s) {
  const issue = s.forge("issue", "view", s.args.issue);
  if (issue.code !== 0) s.fail(CLAIM, "forge.mjs issue view", issue, "github");
  const { number, title, state } = issue.json;
  s.report.issue = { number, title, state };
  const r = s.gate("settle.mjs", [s.args.issue, "--state", "in-progress", "--repo-dir", s.root]);
  if (r.code !== 0) s.fail(CLAIM, "settle.mjs", r, "github");
  // verifying and pr-open are further along, so a resume keeps them.
  if (!["verifying", "pr-open"].includes(s.row.state)) s.setUnit(CLAIM, "--state", "in-progress");
  s.pass(CLAIM, `claimed issue #${s.args.issue}`, "one coordinator owns the issue", `gate settle: approved, ${r.json.passes[0].detail.split(" ")[0]}`);
  if (!s.row.branch) {
    const branch = `cstack/${s.args.issue}-${title.toLowerCase().replace(/[^a-z0-9]/g, "-").slice(0, 40)}`;
    // Recorded before the worktree exists, so a crash between the two still resumes on this branch.
    s.setUnit(ISOLATE, "--branch", branch);
    s.useBranch(branch);
  }
}

function isolate(s) {
  const { worktree, branch } = s.names;
  // isolate.mjs sets the sparse checkout last. Without it the hidden suite may be on disk, so a crash there is redone.
  // git refuses to remove a worktree that holds changes, and the branch keeps its commits.
  const whole = s.onDisk && (!s.config.paths_hidden.length || git(worktree, ["config", "--get", "core.sparseCheckout"]).stdout.trim() === "true");
  if (s.onDisk && !whole) {
    const rm = git(s.root, ["worktree", "remove", worktree]);
    if (rm.code !== 0) s.fail(ISOLATE, "git worktree remove", rm, "git", [{ check: "sparse checkout", detail: `${worktree} does not exclude paths_hidden, and it holds changes` }]);
  }
  if (!whole) {
    const r = s.gate("isolate.mjs", [s.root, branch, worktree, ...(s.args.base ? ["--base", s.args.base] : [])]);
    if (r.code !== 0) s.fail(ISOLATE, "isolate.mjs", r, "git");
  }
  const evidence = `${worktree} at ${short(gitOut(worktree, ["rev-parse", "HEAD"]))}`;
  s.log(ISOLATE, `isolated the unit on ${branch}`, "the hidden suite must not be on disk for workers", evidence, "pass");
  s.done(ISOLATE, whole ? "skip" : "pass", evidence);
}

// What is already done for this HEAD, each fact from the ledger, the remote or the store.
function resumeState(s) {
  const { worktree, branch, base } = s.names;
  const log = gitOut(worktree, ["log", `${base}..HEAD`, "--format=%B"]);
  const tickets = [...new Set([...log.matchAll(/^Cstack-Ticket:\s*(\S+)/gm)].map((m) => m[1]))].reverse();
  if (!tickets.length) return null;
  const head = gitOut(worktree, ["rev-parse", "HEAD"]);
  return {
    head,
    tickets,
    verified: s.orch("ledger", "check", s.unit, head).code === 0,
    published: git(worktree, ["ls-remote", "origin", `refs/heads/${branch}`]).stdout.startsWith(head),
    pr: s.row.pr ? Number(s.row.pr) : null,
  };
}

function afterStart(s, { resume, profile }) {
  if (resume) {
    const rest = !resume.verified
      ? "On a pass, continue with the first intake ticket that is not in resume.tickets, or with stage 6 when none is left. On a fail, the newest ticket is not done."
      : resume.published && resume.pr
        ? "On a pass, continue at stage 10."
        : "On a pass, run unit-step.mjs ship.";
    return next("5 Implement", `Resume: run the stage 5 gate on HEAD once. ${rest}`);
  }
  if (!profile.approved) return next(PROFILE, "Spawn one cstack-explorer per profile batch (cstack:profile-repo), then run unit-step.mjs profile with their entries.");
  return next("4 Intake", "Run cstack:intake.");
}

function start(s) {
  if (!s.args.run) {
    const init = s.orch("init");
    if (init.code !== 0) s.fail(CLAIM, "orch.mjs init", init, "setup");
  }
  let got = s.orch("unit", "get", s.unit);
  if (got.code !== 0 && !s.args.run) got = s.orch("unit", "add", s.unit, "--track", "issue", "--issue", s.args.issue, "--state", "ready");
  if (got.code !== 0) s.fail(CLAIM, "orch.mjs unit get", got, "setup");
  s.useUnit(got.json);
  if (["merged", "done"].includes(s.row.state)) return next(SETTLE, "The unit is already merged. Run unit-step.mjs finish, which settles only what is missing.");
  const standing = s.orch("standing", "show");
  if (standing.code !== 0) s.fail(CLAIM, "orch.mjs standing show", standing, "setup");
  s.report.standing = standing.json.map((o) => o.line);

  preflight(s);
  claim(s);
  isolate(s);

  let d = profileState(s);
  // Only removed files: nothing to describe, so the gate drops their entries itself.
  if (!d.approved && !batches(d).length) d = profileState(s, ["--write-hashes"]);
  s.report.profile = { approved: d.approved, batches: batches(d) };
  const resume = resumeState(s);
  s.report.resume = resume;
  if (d.approved) s.pass(PROFILE, "the profile covers every tracked file", "planning reads it to find owners", `gate profile-diff: approved, ${d.same} files`);
  else s.done(PROFILE, "skip", `${d.new.length} new, ${d.changed.length} changed files to describe`);
  return afterStart(s, { resume, profile: d });
}

// ---- profile step ----

// The entries of one explorer reply file, or a finding.
function readEntries(file) {
  let list;
  try {
    list = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    return { finding: { check: file, detail: `cannot read it as JSON: ${err.message}` } };
  }
  return Array.isArray(list) ? { list } : { finding: { check: file, detail: "must be a JSON array of entries" } };
}

function entryProblem(e) {
  if (typeof e?.path !== "string") return "an entry needs a path";
  if (typeof e.summary !== "string" || !e.summary.trim()) return "summary must be a non-empty string";
  if (!Array.isArray(e.capabilities) || !e.capabilities.every((c) => typeof c === "string")) return "capabilities must be an array of strings";
  return STATUSES.includes(e.status) ? null : `status must be ${STATUSES.join(", ")}`;
}

function profileStep(s, files) {
  if (!files.length) throw new UsageError("profile needs the explorer entries: unit-step.mjs profile ... <entries.json>...");
  s.requireUnit();
  const wt = s.requireWorktree();
  const before = profileState(s);
  const stale = new Set([...before.new, ...before.changed]);
  const target = before.profile;
  const profile = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : { version: 1, files: {} };
  const findings = [];
  const merged = new Set();
  // Explorers read the worktree, so some answer with its absolute paths.
  const prefix = `${wt.replaceAll("\\", "/")}/`;
  for (const file of files) {
    const { list, finding } = readEntries(file);
    if (finding) {
      findings.push(finding);
      continue;
    }
    for (const e of list) {
      const problem = entryProblem(e);
      const rel = String(e?.path).replaceAll("\\", "/").replace(prefix, "");
      if (problem) findings.push({ check: rel, detail: problem });
      else if (merged.has(rel)) findings.push({ check: rel, detail: "described twice; the first entry is kept" });
      else if (stale.has(rel)) {
        // No sha256: the gate hashes the file itself, never a model.
        profile.files[rel] = { summary: e.summary, capabilities: e.capabilities, status: e.status };
        merged.add(rel);
      } else if (!profile.files[rel]) findings.push({ check: rel, detail: "not a file the profile needs" });
    }
  }
  if (merged.size) {
    // Under runs/, which is gitignored, and on the same file system as the profile.
    const tmp = path.join(s.store, "profile.json.tmp");
    writeFileSync(tmp, `${JSON.stringify(profile, null, 2)}\n`);
    renameSync(tmp, target);
  }
  const d = profileState(s, ["--write-hashes"]);
  const dirty = gitOut(wt, ["status", "--porcelain"]);
  s.report.merged = merged.size;
  s.report.warnings = [
    ...(git(s.root, ["check-ignore", "-q", ".cstack/profile.json"]).code === 0 ? [] : [".cstack/profile.json is not covered by .gitignore"]),
    ...(dirty ? [`the worktree has changes after profiling: ${dirty.replace(/\n/g, ", ")}`] : []),
  ];
  s.report.profile = { approved: d.approved, batches: batches(d) };
  if (!d.approved) {
    const kind = findings.length ? "invalid_output" : "setup";
    const action = `Send profile.batches to fresh explorers once more, with the findings, and run unit-step.mjs profile again. If this was already the second try, settle the unit as failed with kind ${kind}.`;
    s.stop(PROFILE, "profile-diff.mjs", { code: 1, stderr: "" }, null, next(PROFILE, action), [...findings, ...d.findings]);
  }
  s.report.warnings.push(...findings.map((f) => `ignored entry ${f.check}: ${f.detail}`));
  s.pass(PROFILE, "the profile covers every tracked file", "planning reads it to find owners", `gate profile-diff: approved, ${d.same} files`);
  return next("4 Intake", "Run cstack:intake.");
}

// ---- ship ----

function ship(s) {
  s.requireUnit();
  if (["merged", "done"].includes(s.row.state)) throw new UsageError(`unit ${s.unit} is already ${s.row.state}`);
  const wt = s.requireWorktree();
  const head = gitOut(wt, ["rev-parse", "HEAD"]);
  s.report.sha = head;

  // Publish refuses an unapproved head too. Asking first keeps sync from moving a head nobody verified.
  const ledger = s.orch("ledger", "check", s.unit, head);
  if (ledger.code !== 0) {
    if (ledger.code !== 1) s.fail(PUBLISH, "orch.mjs ledger check", ledger, "setup");
    s.stop(PUBLISH, "orch.mjs ledger check", ledger, null, next("6 Verify", "HEAD has no approval. Run the stage 5 gate on it, then stage 6, then ship again."), [{ check: "ledger", detail: `no approval for ${s.unit} at ${short(head)}` }]);
  }

  const sync = s.gate("sync-base.mjs", [wt]);
  // After a crash the conflict of an earlier sync is still in the tree, and the gate reports only a dirty worktree.
  const unmerged = sync.code === 0 ? [] : gitOut(wt, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);
  if (unmerged.length) {
    Object.assign(s.report, { sync: "conflict", conflicted: unmerged });
    s.stop(SYNC, "sync-base.mjs", sync, null, next(SYNC, "Run cstack:repair with source sync and the conflicted files (cstack:sync-base, On conflict), then stages 5 and 6."));
  }
  if (sync.code !== 0) {
    if (!sync.stderr.includes("worktree has uncommitted changes")) s.fail(SYNC, "sync-base.mjs", sync, "git");
    s.stop(SYNC, "sync-base.mjs", sync, null, next("5 Implement", "An implementer left work uncommitted. Treat it as a failed stage 5 attempt."));
  }
  s.report.sync = sync.json.outcome;
  if (sync.json.outcome === "merged") {
    s.report.sha = sync.json.head;
    s.pass(SYNC, `merged ${s.names.base} into the branch at ${short(sync.json.head)}`, "the base moved, so the old verdict is void", "gate sync-base: merged");
    s.report.ok = false;
    return next("5 Implement", "Sync made a new HEAD. Run the stage 5 gate on it (on a fail, cstack:repair with source sync), then stage 6, then ship again.");
  }
  s.pass(SYNC, `nothing to merge at ${short(head)}`, `the branch already contains ${s.names.base}`, "gate sync-base: up-to-date");

  const pub = s.gate("publish.mjs", [wt, "--store", s.store, "--unit", s.unit]);
  // The ledger approved this same head above, so what is left is failure git.
  if (pub.code !== 0) s.fail(PUBLISH, "publish.mjs", pub, "git");
  s.setUnit(PUBLISH, "--sha", pub.json.sha);
  s.pass(PUBLISH, `published ${short(pub.json.sha)}`, "the ledger approves this head", `gate publish: approved, origin/${s.names.branch} is ${short(pub.json.sha)}`);

  const found = s.forge("change", "find", "--head", s.names.branch, "--base", s.config.base_branch, "--state", "open");
  if (found.code !== 0) s.fail(PR, "forge.mjs change find", found, "github");
  const [change] = found.json;
  s.report.change = change ? { id: change.id, url: change.url, head: change.head, draft: change.draft } : null;
  if (!change) return next(PR, "Open the PR with cstack:file-pr. No open PR exists, so skip its step 1.");
  if (s.row.pr === String(change.id)) return next("10 Babysit", `PR #${change.id} is open and recorded. Run cstack:babysit-pr.`);
  return next(PR, `Reuse PR #${change.id} with cstack:file-pr, which checks its body and records it.`);
}

// ---- finish ----

// What to do about a merge gate that did not pass, first match wins (the table in cstack:merge-gate).
// c is the change as the forge shows it after the gate ran.
function mergeRoute(findings, c, send) {
  const has = (...checks) => findings.some((f) => checks.includes(f.check));
  const only = findings.length === 1;
  const bad = { kind: "pr_violation" };
  if (c.state === "merged") return { kind: null, then: next(MERGE, "The PR merged meanwhile. Run finish again.") };
  if (has("pr state", "merge", "config")) return bad;
  if (has("ledger")) return { kind: null, then: next("6 Verify", "The PR head is not the verified SHA. Fast-forward the worktree to it (cstack:merge-gate), then stage 6. If that fails: failure pr_violation.") };
  if (has("base") || (has("merge state") && ["behind", "conflict"].includes(c.merge))) return { kind: null, then: next(SYNC, "The base moved. Run unit-step.mjs ship, which syncs first.") };
  if (has("review")) return { kind: null, then: next("10b Review", "Run cstack:review-loop on this head.") };
  if (has("reviews", "required checks") || findings.some((f) => f.check.startsWith("check "))) return { kind: null, then: next("10 Babysit", "Return to cstack:babysit-pr for the failing checks or requested changes.") };
  if (has("merge state") && c.merge === "unknown") return { kind: null, then: next(MERGE, "The forge is still computing the merge state. Run finish again, at most twice, then failure pr_violation.") };
  if (only && has("autonomy", "no checks")) return { kind: null, then: next(SETTLE, "Only a person may merge this. Settle as merge-ready, verdict Ready to merge (cstack:settle).") };
  if (only && has("merge state") && c.merge === "blocked" && c.reviewRequired) {
    return { kind: null, then: next(SETTLE, `Verdict: Waiting for required approval. ${send ? "Settle as needs a decision, with the missing approval as the question" : "Settle as merge-ready with that verdict"} (cstack:settle).`) };
  }
  return bad;
}

// Post one outcome comment, built from the template in cstack:settle, through settle.mjs.
function settleAs(s, outcome, state, lines) {
  const file = path.join(s.store, `comment-${s.unit}-${outcome}.md`);
  writeFileSync(file, `${lines.join("\n")}\n\n${readFileSync(path.join(ROOT, "templates/footer.md"), "utf8").trim()}\n`);
  const r = s.gate("settle.mjs", [s.args.issue, "--state", state, "--comment-file", file, "--repo-dir", s.root]);
  if (r.code !== 0) s.stop(SETTLE, "settle.mjs", r, "github", next(SETTLE, "Run finish again: it repeats only what is missing. If it fails twice, report failure github. Never settle a merged unit as failed."));
  s.pass(SETTLE, `settled issue #${s.args.issue} as ${outcome}`, `the outcome of PR #${s.row.pr}`, `gate settle: approved, ${file}`);
}

function finish(s) {
  s.requireUnit();
  const pr = s.row.pr;
  if (!pr) throw new UsageError(`unit ${s.unit} has no PR recorded; run cstack:file-pr first`);
  const view = () => {
    const r = s.forge("change", "view", pr);
    if (r.code !== 0) s.fail(MERGE, "forge.mjs change view", r, "github");
    return r.json;
  };
  let c = view();
  s.report.pr = c.id;
  let mergeSha = c.state === "merged" ? c.mergeSha : null;
  let evidence = "the forge shows it merged";

  if (c.state === "merged") {
    if (!mergeSha) s.stop(MERGE, "forge.mjs change view", { code: 1, stderr: "" }, null, next(MERGE, "The forge shows no merge commit yet. Run finish again."), [{ check: "merge sha", detail: `PR #${pr} is merged, but the forge names no merge commit` }]);
    if (s.orch("ledger", "check", s.unit, c.head).code !== 0) {
      s.stop(MERGE, "orch.mjs ledger check", { code: 1, stderr: "" }, null, next(SETTLE, `Someone merged a head this unit never verified. Settle as merged with merge SHA ${mergeSha} (cstack:settle), and say so first in the report.`), [{ check: "ledger", detail: `PR #${pr} merged at ${short(c.head)}, which has no approval` }]);
    }
  } else {
    const wt = s.requireWorktree();
    // Anything but a clear "send" judges without merging.
    const send = s.gate("run-settings.mjs", ["--store", s.store]).json?.autonomy.level === "send";
    const g = s.gate("check-merge.mjs", [pr, "--unit", s.unit, "--repo-dir", wt, "--store", s.store, ...(send ? ["--merge"] : [])]);
    if (g.code !== 0) {
      if (!g.json) s.fail(MERGE, "check-merge.mjs", g, "github");
      const { kind, then } = mergeRoute(g.json.findings, view(), send);
      if (kind) s.fail(MERGE, "check-merge.mjs", g, kind);
      s.stop(MERGE, "check-merge.mjs", g, null, then);
    }
    mergeSha = g.json.merge_sha;
    evidence = "gate check-merge: approved";
    c = { ...c, head: g.json.sha };
  }

  const proof = String(c.body).match(/^Proof:[ \t]*(\S.*)$/m)?.[1].trim() ?? `verifier approved ${short(c.head)}`;
  Object.assign(s.report, { sha: c.head, merge_sha: mergeSha, verdict: mergeSha ? "Merged" : "Ready to merge" });
  let then;
  if (mergeSha) {
    if (s.row.state !== "done") s.setUnit(MERGE, "--state", "merged", "--sha", mergeSha);
    s.pass(MERGE, `PR #${pr} merged as ${short(mergeSha)}`, "every merge check passed at the verified head", `${evidence}, head ${short(c.head)}`);
    settleAs(s, "merged", "done", [`cstack resolved this in #${pr} (merge ${short(mergeSha)}).`, "", `Proof: ${proof}`]);
    then = next("report", "Write the final report.");
  } else {
    s.pass(MERGE, `PR #${pr} is ready to merge at ${short(c.head)}`, "autonomy is stop, so a person merges", evidence);
    if (c.autoMerge) {
      s.report.ok = false;
      return next(SETTLE, "Auto-merge is on, so the PR may merge without the human. Say so first in the verdict, then settle as merge-ready (cstack:settle).");
    }
    settleAs(s, "merge-ready", "in-progress", [`cstack: ready to merge #${pr} at ${short(c.head)}.`, "", "Verdict: Ready to merge", `Proof: ${proof}`]);
    then = next("report", "Write the final report with the verdict Ready to merge.");
  }
  s.report.ledger = s.orch("ledger", "check", s.unit, c.head).json;
  s.report.ledger_summary = s.orch("ledger", "summary").json;
  const issue = s.forge("issue", "view", s.args.issue).json;
  s.report.issue = issue && { number: issue.number, state: issue.state, labels: issue.labels };
  return then;
}

await main(async (argv) => {
  const args = parseArgs(argv, { flags: ["json"], options: ["repo-dir", "issue", "run", "unit", "base"] });
  const [command, ...rest] = args._;
  const steps = { start, profile: profileStep, ship, finish };
  if (!Object.hasOwn(steps, String(command)) || !args["repo-dir"] || !/^[1-9]\d*$/.test(args.issue) || (args.run && !args.unit)) throw new UsageError(USAGE);
  if (rest.length && command !== "profile") throw new UsageError(`unexpected arguments: ${rest.join(" ")}`);
  if (args.base && command !== "start") throw new UsageError("--base belongs to start");
  const s = new Step(command, args);
  s.report.ok = true;
  try {
    s.report.next = steps[command](s, rest);
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    Object.assign(s.report, { ok: false, failure: err.failure, next: err.next });
  }
  process.stdout.write(`${JSON.stringify(s.report, null, 2)}\n`);
  return s.report.ok ? 0 : 1;
});
