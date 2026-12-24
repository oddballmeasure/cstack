#!/usr/bin/env node
// Run the consecutive mechanical stages of one unit, and stop where the coordinator must judge (docs/unit-flow.md).
// Usage: unit-step.mjs start   --repo-dir <repo> --issue <N> [--run <slug> --unit <id>] [--base <ref>]
//        unit-step.mjs profile --repo-dir <repo> --issue <N> [--run <slug> --unit <id>] <entries.json>...
//        unit-step.mjs ship    --repo-dir <repo> --issue <N> [--run <slug> --unit <id>]
//        unit-step.mjs finish  --repo-dir <repo> --issue <N> [--run <slug> --unit <id>]
//   start    resume detection, 0 preflight, 1 claim, 2 isolate, the stage 3 profile check. --base goes to isolate.mjs.
//            Before it claims, it stops when the unit's PR has merged, when the issue was reopened after that merge was
//            settled, when the branch is checked out outside the unit's own worktree directory, when that worktree is
//            in a rebase or off its branch, or when origin holds commits of the branch that the local one lacks.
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
//   ok       the step reached its end. Otherwise read next. False with a null failure: every gate passed, but the
//            coordinator must act before the unit goes on.
//   names    absolute repo, store and worktree; unit, issue, branch, base
//   failure  null, or {stage, kind, gate, exit, findings: [{check, detail}], error}. kind is the failure kind to settle
//            with. A null kind means next is a back edge or another decision, not a failed unit. Once the PR is merged,
//            or while the forge will not say, kind is always null.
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
import { pathInside, sameDir, worktreeOf, worktreeOff } from "./lib/repo.mjs";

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
const FINISH_AGAIN = next(SETTLE, "The PR is merged. Run finish again: it repeats only what is missing. If it fails twice, report the error. Never settle a merged unit as failed.");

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
    // The merge cannot be taken back, so nothing after it may fail the unit.
    if (this.merged && kind) [kind, then] = [null, FINISH_AGAIN];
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
    const worktree = path.join(worktreeRoot(os.homedir(), this.config.repo), branch.replaceAll("/", "-"));
    // Only this exact directory is the unit's. A checkout anywhere else is someone's own and is never adopted.
    const at = worktreeOf(this.root, branch);
    this.onDisk = at !== null && sameDir(at, worktree);
    this.elsewhere = this.onDisk ? null : at;
    this.off = at ? null : worktreeOff(this.root, branch, worktree);
    this.remote = git(this.root, ["remote"]).stdout.split("\n").includes("origin");
    Object.assign(this.names, { branch, worktree, base: `${this.remote ? "origin/" : ""}${this.config.base_branch}` });
  }
  // The unit's PR as the forge shows it now. No answer is not a failed unit: the PR may have merged.
  change(stage) {
    const r = this.forge("change", "view", this.row.pr);
    if (r.code !== 0) this.stop(stage, "forge.mjs change view", r, null, next(stage, `The forge did not answer, so nobody knows whether PR #${this.row.pr} merged. Run unit-step.mjs ${this.report.step} again. If it fails twice, report the error and that the merge state is unknown. Never settle the unit as failed while that is unknown.`));
    if (r.json.state === "merged") this.merged = true;
    return r.json;
  }
  // For the steps after start: the unit exists and its worktree is on disk.
  requireUnit() {
    const r = this.orch("unit", "get", this.unit);
    if (r.code !== 0) throw new UsageError(`${r.stderr.trim().replace(/^error: /, "")}; run unit-step.mjs start first`);
    this.useUnit(r.json);
  }
  requireWorktree() {
    const why = this.elsewhere ? ` (its branch is checked out in ${this.elsewhere})` : this.off ? ` (${this.off.dir} is ${this.off.state})` : "";
    if (!this.onDisk) throw new UsageError(`unit ${this.unit} has no worktree of its own on disk${why}; run unit-step.mjs start first`);
    return this.names.worktree;
  }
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
  const r = s.node(DOCTOR, [s.root]);
  const lines = (word) => r.stdout.split("\n").filter((l) => l.startsWith(`${word} `)).map((l) => l.slice(5));
  s.report.warnings = lines("WARN");
  if (r.code !== 0) {
    const findings = lines("FAIL").map((l) => ({ check: l.split(": ")[0], detail: l.split(": ").slice(1).join(": ") }));
    s.fail(PREFLIGHT, "doctor.mjs", r, "setup", findings);
  }
  s.pass(PREFLIGHT, "ran doctor", "the repo must be ready before a claim", "doctor: ok");
}

// The issue, and the branch it names when the unit has none yet.
function names(s) {
  const issue = s.forge("issue", "view", s.args.issue);
  if (issue.code !== 0) s.fail(CLAIM, "forge.mjs issue view", issue, "github");
  const { number, title, state } = issue.json;
  s.report.issue = { number, title, state };
  if (!s.row.branch) s.useBranch(`cstack/${s.args.issue}-${title.toLowerCase().replace(/[^a-z0-9]/g, "-").slice(0, 40)}`);
}

// Stop before the claim when the branch is someone else's: checked out outside the unit's directory, or on origin with
// commits the local branch does not hold. A fresh branch would take the first over, and its push would replace the second.
// A worktree in a rebase or off its branch may hold work that only a person can judge, so that stops here too.
function guardBranch(s) {
  const { branch, worktree } = s.names;
  const stop = (detail, action) => s.stop(ISOLATE, "unit-step.mjs", { code: 1, stderr: "" }, null, next(ISOLATE, action), [{ check: "branch", detail }]);
  if (s.elsewhere) {
    stop(`${branch} is checked out in ${s.elsewhere}, not in ${worktree}`, "Settle as needs a decision (cstack:settle): the person who owns that worktree frees the branch. To continue in it on their request, follow cstack:takeover, which runs the gates directly.");
  }
  if (s.off) {
    const fix = s.off.state.includes("rebase") ? `finish or abort the rebase (git -C ${s.off.dir} rebase --continue, or --abort)` : `keep any commits or changes it holds, then put it back on the branch (git -C ${s.off.dir} switch ${branch})`;
    stop(`${s.off.dir} is ${s.off.state}`, `The worktree is ${s.off.state}. Do not repair or remove it yourself. Settle as needs a decision (cstack:settle): a person must ${fix}. Then run start again.`);
  }
  s.remoteHead = "";
  if (!s.remote) return;
  const ls = git(s.root, ["ls-remote", "origin", `refs/heads/${branch}`]);
  if (ls.code !== 0) s.fail(ISOLATE, "git ls-remote", ls, "git");
  const sha = (s.remoteHead = ls.stdout.split(/\s/)[0]);
  if (!sha) return;
  const ref = `refs/heads/${branch}`;
  const local = git(s.root, ["rev-parse", "--verify", "--quiet", ref]).code === 0;
  // row.sha is the head this unit published last, which a rebase leaves behind.
  if (git(s.root, ["merge-base", "--is-ancestor", sha, ref]).code === 0 || (local && s.row.sha === sha)) return;
  stop(
    `origin/${branch} is at ${short(sha)}, which ${local ? "the local branch does not contain" : "exists only on origin: there is no local branch"}`,
    `Look at the commits (git -C ${s.root} fetch origin ${branch}, then git log FETCH_HEAD). If they are this unit's own, ${local ? "fast-forward the local branch to them" : `create the local branch from them (git -C ${s.root} branch ${branch} FETCH_HEAD)`} and run start again. Otherwise settle as needs a decision (cstack:settle).`,
  );
}

function claim(s) {
  const r = s.gate("settle.mjs", [s.args.issue, "--state", "in-progress", "--repo-dir", s.root]);
  if (r.code !== 0) s.fail(CLAIM, "settle.mjs", r, "github");
  // verifying and pr-open are further along, so a resume keeps them.
  if (!["verifying", "pr-open"].includes(s.row.state)) s.setUnit(CLAIM, "--state", "in-progress");
  s.pass(CLAIM, `claimed issue #${s.args.issue}`, "one coordinator owns the issue", `gate settle: approved, ${r.json.passes[0].detail.split(" ")[0]}`);
}

function isolate(s) {
  const { worktree, branch } = s.names;
  // Recorded before the worktree exists, so a crash between the two still resumes on this branch.
  if (!s.row.branch) s.setUnit(ISOLATE, "--branch", branch);
  if (s.args.base && git(s.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0) {
    s.report.warnings.push(`--base ${s.args.base} was not used: ${branch} already exists`);
  }
  // The gate runs on every start. An existing worktree proves nothing about the hidden suite; --resume checks it again.
  const r = s.gate("isolate.mjs", [s.root, branch, worktree, "--resume", ...(s.args.base ? ["--base", s.args.base] : [])]);
  if (r.code !== 0) s.fail(ISOLATE, "isolate.mjs", r, "git");
  s.pass(ISOLATE, `isolated the unit on ${branch}`, "the hidden suite must not be on disk for workers", `${worktree} at ${short(r.json.sha)}`);
}

// What is already done for this HEAD, each fact from git, the ledger, origin or the forge.
function resumeState(s, change) {
  const { worktree, base } = s.names;
  // Only this unit's commits count: a branch taken over from another cstack run carries that run's trailers.
  const own = gitOut(worktree, ["log", `${base}..HEAD`, "--reverse", "--format=%B%x00"])
    .split("\0")
    .filter((m) => trailer(m, "Cstack-Unit") === s.unit && trailer(m, "Refs") === `#${s.args.issue}`);
  const tickets = [...new Set(own.map((m) => trailer(m, "Cstack-Ticket")).filter(Boolean))];
  if (!tickets.length) return null;
  const head = gitOut(worktree, ["rev-parse", "HEAD"]);
  return {
    head,
    tickets,
    // A worker is briefed only from an intake that passed its gate, so its commits plus the file prove stage 4.
    intake: intakeIssue(s) === s.names.issue,
    verified: s.orch("ledger", "check", s.unit, head).code === 0,
    published: s.remoteHead === head,
    pr: change ? change.id : null,
    pr_state: change ? change.state : null,
  };
}
const trailer = (message, key) => message.match(new RegExp(`^${key}:[ \\t]*(\\S+)`, "m"))?.[1];
function intakeIssue(s) {
  const file = path.join(s.store, `intake-${s.unit}.json`);
  return existsSync(file) ? parsed(readFileSync(file, "utf8"))?.issue : null;
}

// The profile feeds only the intake, so a stale one matters until stage 4 has passed.
function afterStart(s, { resume, profile }) {
  if (resume?.intake) {
    const rest = !resume.verified
      ? "On a pass, continue with the first intake ticket that is not in resume.tickets, or with stage 6 when none is left. On a fail, the newest ticket is not done."
      : resume.published && resume.pr_state === "open"
        ? "On a pass, continue at stage 10."
        : "On a pass, run unit-step.mjs ship.";
    return next("5 Implement", `Resume: run the stage 5 gate on HEAD once. ${rest}`);
  }
  const later = resume ? " The branch already holds resume.tickets: after the intake passes, run the stage 5 gate on HEAD before you trust them." : "";
  if (!profile.approved) return next(PROFILE, `Spawn one cstack-explorer per profile batch (cstack:profile-repo), then run unit-step.mjs profile with their entries, then cstack:intake.${later}`);
  return next("4 Intake", `Run cstack:intake.${later}`);
}

// The unit's PR has merged. finish records and settles what a crash left out. But an issue that is open again after
// its outcome comment was posted was reopened by a person: finish would only mark it done a second time.
function afterMerge(s, then) {
  const issue = s.forge("issue", "view", s.args.issue);
  if (issue.code !== 0) s.stop(CLAIM, "forge.mjs issue view", issue, null, next(CLAIM, `PR #${s.row.pr} is merged, but the forge did not show the issue. Run start again. If it fails twice, report the error. Never settle a merged unit as failed.`));
  const settled = issue.json.comments.some((c) => c.body.trim().startsWith(`cstack resolved this in #${s.row.pr} `));
  if (issue.json.state !== "open" || !settled) return then;
  return s.stop(CLAIM, "forge.mjs issue view", { code: 1, stderr: "" }, null, next(SETTLE, `Issue #${s.args.issue} was reopened after PR #${s.row.pr} resolved it, and this unit is finished. Do not run finish. Settle as needs a decision (cstack:settle): the remaining work needs a new issue or a new run.`), [{ check: "issue state", detail: `issue #${s.args.issue} is open again, and its outcome comment for merged PR #${s.row.pr} is already posted` }]);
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
  if (["merged", "done"].includes(s.row.state)) return afterMerge(s, next(SETTLE, "The unit is already merged. Run unit-step.mjs finish, which settles only what is missing."));
  // The forge knows of a merge that a crash kept out of the store. origin/<base> then holds the branch, so git would
  // show a unit with nothing done.
  const change = s.row.pr ? s.change(CLAIM) : null;
  if (change?.state === "merged") return afterMerge(s, next(MERGE, `PR #${change.id} is already merged. Run unit-step.mjs finish, which records the merge and settles the issue.`));
  const standing = s.orch("standing", "show");
  if (standing.code !== 0) s.fail(CLAIM, "orch.mjs standing show", standing, "setup");
  s.report.standing = standing.json.map((o) => o.line);

  preflight(s);
  names(s);
  guardBranch(s);
  claim(s);
  isolate(s);

  let d = profileState(s);
  // Only removed files: nothing to describe, so the gate drops their entries itself.
  if (!d.approved && !batches(d).length) d = profileState(s, ["--write-hashes"]);
  s.report.profile = { approved: d.approved, batches: batches(d) };
  const resume = resumeState(s, change);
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
  for (const file of files) {
    const { list, finding } = readEntries(file);
    if (finding) {
      findings.push(finding);
      continue;
    }
    for (const e of list) {
      const problem = entryProblem(e);
      // Explorers read the worktree, so some answer with its absolute paths.
      const rel = pathInside(wt, String(e?.path));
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
  const recorded = s.row.pr ? s.change(PUBLISH) : null;
  if (recorded?.state === "merged") {
    s.stop(PUBLISH, "forge.mjs change view", { code: 1, stderr: "" }, null, next(MERGE, "The PR is already merged. Run unit-step.mjs finish."), [{ check: "pr state", detail: `PR #${recorded.id} is merged, so nothing more is pushed to its branch` }]);
  }
  const wt = s.requireWorktree();
  const head = gitOut(wt, ["rev-parse", "HEAD"]);
  s.report.sha = head;

  // Publish refuses an unapproved head too. Asking first keeps sync from moving a head nobody verified.
  const verify = next("6 Verify", "HEAD has no approval. Run the stage 5 gate on it, then stage 6, then ship again.");
  const ledger = s.orch("ledger", "check", s.unit, head);
  if (ledger.code !== 0) {
    if (ledger.code !== 1) s.fail(PUBLISH, "orch.mjs ledger check", ledger, "setup");
    s.stop(PUBLISH, "orch.mjs ledger check", ledger, null, verify, [{ check: "ledger", detail: `no approval for ${s.unit} at ${short(head)}` }]);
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
  if (pub.code !== 0) {
    if (pub.json?.findings.some((x) => x.check === "ledger")) s.stop(PUBLISH, "publish.mjs", pub, null, verify);
    s.fail(PUBLISH, "publish.mjs", pub, "git");
  }
  s.setUnit(PUBLISH, "--sha", pub.json.sha);
  s.pass(PUBLISH, `published ${short(pub.json.sha)}`, "the ledger approves this head", `gate publish: approved, origin/${s.names.branch} is ${short(pub.json.sha)}`);

  const found = s.forge("change", "find", "--head", s.names.branch, "--base", s.config.base_branch, "--state", "open");
  if (found.code !== 0) s.fail(PR, "forge.mjs change find", found, "github");
  const [change] = found.json;
  s.report.change = change ? { id: change.id, url: change.url, head: change.head, draft: change.draft } : null;
  if (!change && recorded) return next(PR, `PR #${recorded.id} is ${recorded.state}, and no other PR is open. A person closed it, so settle as needs a decision (cstack:settle). Open a new one with cstack:file-pr only when they asked for that.`);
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
  if (r.code !== 0) s.stop(SETTLE, "settle.mjs", r, null, next(SETTLE, "Run finish again: it repeats only what is missing. If it fails twice, report the error. Never settle the unit as failed."));
  s.pass(SETTLE, `settled issue #${s.args.issue} as ${outcome}`, `the outcome of PR #${s.row.pr}`, `gate settle: approved, ${file}`);
}

// The commit a merged change put on its base. A fast-forward merge makes no merge commit, so the head itself is on the
// base. The fetched base must show that: a forge can also be slow to name a merge commit, and a squash leaves the head out.
function mergedAs(s, c) {
  if (c.mergeSha) return c.mergeSha;
  const base = `refs/remotes/origin/${c.base}`;
  const fetch = git(s.root, ["fetch", "--quiet", "origin", `+refs/heads/${c.base}:${base}`]);
  if (fetch.code === 0 && git(s.root, ["merge-base", "--is-ancestor", c.head, base]).code === 0) return c.head;
  return s.stop(MERGE, "forge.mjs change view", { ...fetch, code: 1 }, null, next(MERGE, `PR #${c.id} is merged, but its merge commit is not known yet. Run finish again, at most twice, then report the error. Never settle a merged unit as failed.`), [{ check: "merge sha", detail: `the forge names no merge commit, and origin/${c.base} does not show the head ${short(c.head)}` }]);
}

function finish(s) {
  s.requireUnit();
  const pr = s.row.pr;
  if (!pr) throw new UsageError(`unit ${s.unit} has no PR recorded; run cstack:file-pr first`);
  let c = s.change(MERGE);
  s.report.pr = c.id;
  let mergeSha = c.state === "merged" ? mergedAs(s, c) : null;
  let why = "the forge shows it merged before this step ran; the ledger approves its head";
  let evidence = "forge change view";

  if (c.state === "merged") {
    const ledger = s.orch("ledger", "check", s.unit, c.head);
    if (ledger.code > 1) s.fail(MERGE, "orch.mjs ledger check", ledger, "setup");
    if (ledger.code === 1) {
      s.stop(MERGE, "orch.mjs ledger check", { code: 1, stderr: "" }, null, next(SETTLE, `Someone merged a head this unit never verified. Settle as merged with merge SHA ${mergeSha} (cstack:settle), and say so first in the report.`), [{ check: "ledger", detail: `PR #${pr} merged at ${short(c.head)}, which has no approval` }]);
    }
  } else {
    const wt = s.requireWorktree();
    const settings = s.gate("run-settings.mjs", ["--store", s.store]);
    if (settings.code !== 0) s.fail(MERGE, "run-settings.mjs", settings, "setup");
    const send = settings.json.autonomy.level === "send";
    const g = s.gate("check-merge.mjs", [pr, "--unit", s.unit, "--repo-dir", wt, "--store", s.store, ...(send ? ["--merge"] : [])]);
    if (g.code !== 0 || !g.json) {
      // The gate may have merged before it died, so ask the forge before anything else.
      const now = s.change(MERGE);
      if (!g.json && now.state !== "merged") s.fail(MERGE, "check-merge.mjs", g, "github");
      const { kind, then } = mergeRoute(g.json?.findings ?? [], now, send);
      if (kind) s.fail(MERGE, "check-merge.mjs", g, kind);
      s.stop(MERGE, "check-merge.mjs", g, null, then);
    }
    mergeSha = g.json.merge_sha;
    s.merged = Boolean(mergeSha);
    why = "every merge check passed at the verified head";
    evidence = "gate check-merge: approved";
    c = { ...c, head: g.json.sha };
  }

  const proof = String(c.body).match(/^Proof:[ \t]*(\S.*)$/m)?.[1].trim() ?? `verifier approved ${short(c.head)}`;
  Object.assign(s.report, { sha: c.head, merge_sha: mergeSha, verdict: mergeSha ? "Merged" : "Ready to merge" });
  let then;
  if (mergeSha) {
    if (s.row.state !== "done") s.setUnit(MERGE, "--state", "merged", "--sha", mergeSha);
    s.pass(MERGE, `PR #${pr} merged as ${short(mergeSha)}`, why, `${evidence}, head ${short(c.head)}`);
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
    // After the merge even an unexpected error must still say so, or the caller would read a failed unit.
    if (!(err instanceof Stop) && !s.merged) throw err;
    const { failure, next: then } = err instanceof Stop ? err : { failure: { stage: SETTLE, kind: null, gate: "unit-step.mjs", exit: 2, findings: [], error: err.message }, next: FINISH_AGAIN };
    Object.assign(s.report, { ok: false, failure, next: then });
  }
  process.stdout.write(`${JSON.stringify(s.report, null, 2)}\n`);
  return s.report.ok ? 0 : 1;
});
