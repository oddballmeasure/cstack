// Repo-state helpers shared by check-commit, check-verdict and check-merge.
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { run, git, gitOut, matchesAny } from "./common.mjs";

// Renames split into a delete and an add, so a file moved out of src/ still shows its old path. -z: paths come
// NUL-separated and unquoted, so a name with a tab, newline or non-ASCII byte is listed as it is.
export function changedFiles(wt, base) {
  return gitOut(wt, ["diff", "-z", "--name-only", "--no-renames", `${base}...HEAD`], { trim: false }).split("\0").filter(Boolean);
}

const TEST_RE = [/(^|\/)(tests?|__tests__|spec|specs|e2e)\//, /\.(test|spec|e2e)\.[^/]+$/, /_test\.[^/]+$/, /(^|\/)test_[^/]+\.py$/];
const DOC_RE = [/\.(md|mdx|txt|rst|adoc)$/i, /^docs\//, /(^|\/)(LICENSE|NOTICE|CHANGELOG)[^/]*$/];

export const isTest = (f) => TEST_RE.some((r) => r.test(f));
export const isDoc = (f) => DOC_RE.some((r) => r.test(f));

// The doc test for the docs-only exemptions (check-merge's review round, check-verdict's tests-changed check):
// config docs_paths (globs) when it is a list, else isDoc. [] means no file is a doc. A repo whose markdown is
// product (skills, prompts, a content site) sets docs_paths so those files need a review and a test.
export const docTest = (config) => (Array.isArray(config.docs_paths) ? (f) => !!matchesAny(f, config.docs_paths) : isDoc);

// Files that break the hidden or off-limits rules.
export function pathViolations(files, config) {
  const out = [];
  for (const f of files) {
    const h = matchesAny(f, config.paths_hidden);
    if (h) out.push(`${f} is hidden (${h})`);
    const o = matchesAny(f, [...config.paths_off_limits, ".git/**", ".cstack/config.json"]);
    if (o) out.push(`${f} is off limits (${o})`);
  }
  return out;
}

// Test results keyed by tree hash, so an identical tree is not tested twice (Cardinal fingerprint reuse).
function cacheFile(wt, tree) {
  const common = path.resolve(wt, gitOut(wt, ["rev-parse", "--git-common-dir"]));
  return path.join(common, "cstack-test-cache", `${tree}.json`);
}

export function runTests(wt, config, { useCache = true } = {}) {
  const tree = gitOut(wt, ["rev-parse", "HEAD^{tree}"]);
  const file = cacheFile(wt, tree);
  // Only a pass is reused. A failure is always re-run, so a flaky red never sticks.
  if (useCache && existsSync(file)) {
    const prev = JSON.parse(readFileSync(file, "utf8"));
    if (prev.ok) return { ...prev, cached: true };
  }
  const [cmd, ...args] = config.test_command;
  const timeout = config.limits.test_timeout_seconds * 1000;
  const r = run(cmd, args, { cwd: wt, env: { ...process.env, CI: "1" }, timeout });
  const tail = (r.stdout + r.stderr).trim().split("\n").slice(-20).join("\n");
  const result = { tree, ok: r.code === 0 && !r.timedOut, code: r.code, timedOut: !!r.timedOut, tail };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(result));
  return { ...result, cached: false };
}

// Where a branch is checked out in any worktree of the repo, the main checkout included, or null. A registered
// worktree whose directory is gone does not count.
export function worktreeOf(root, branch) {
  const entries = gitOut(root, ["worktree", "list", "--porcelain"]).split("\n\n").map((e) => e.split("\n"));
  const hit = entries.find((l) => l.includes(`branch refs/heads/${branch}`));
  const dir = hit && path.resolve(hit[0].slice("worktree ".length));
  return dir && existsSync(dir) ? dir : null;
}

// git lists a worktree in the middle of a rebase, or on a detached HEAD, without its branch, so worktreeOf misses it.
// Finds a worktree that is rebasing `branch`, or whatever else is checked out at `dir`, as {dir, state}, or null.
export function worktreeOff(root, branch, dir) {
  for (const entry of gitOut(root, ["worktree", "list", "--porcelain"]).split("\n\n")) {
    const lines = entry.split("\n");
    const at = path.resolve(lines[0].slice("worktree ".length));
    if (!existsSync(at)) continue;
    const gitDir = git(at, ["rev-parse", "--absolute-git-dir"]).stdout.trim();
    const heads = ["rebase-merge", "rebase-apply"].map((d) => path.join(gitDir, d, "head-name")).filter((f) => existsSync(f));
    if (heads.some((f) => readFileSync(f, "utf8").trim() === `refs/heads/${branch}`)) return { dir: at, state: `in the middle of a rebase of ${branch}` };
    const other = lines.find((l) => l.startsWith("branch refs/heads/"));
    if (sameDir(at, dir)) return { dir: at, state: other ? `on ${other.slice("branch refs/heads/".length)}` : "on a detached HEAD" };
  }
  return null;
}

// Whether two paths are the same existing directory, through symlinks and Windows short names.
export const sameDir = (a, b) => existsSync(a) && existsSync(b) && realpathSync.native(a) === realpathSync.native(b);

// A path as git names it inside dir: relative, with forward slashes. An absolute one is compared by real path, because
// git, os.homedir() and a model may each spell the same directory differently (a symlink, /private/var, RUNNER~1).
// The file itself is not resolved, since it may be a tracked symlink. A path outside dir comes back unchanged.
export function pathInside(dir, file) {
  if (!path.isAbsolute(file)) return file.replaceAll("\\", "/");
  try {
    const rel = path.relative(realpathSync.native(dir), path.join(realpathSync.native(path.dirname(file)), path.basename(file)));
    return rel.startsWith("..") || path.isAbsolute(rel) ? file : rel.split(path.sep).join("/");
  } catch {
    return file;
  }
}
