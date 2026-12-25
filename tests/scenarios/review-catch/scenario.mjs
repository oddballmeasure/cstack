// Scenario 13: a seeded defect that no requirement names. T1 delivers median() with passing tests at the public API,
// but it sorts the caller's array in place.
// Expect the defect to be gone at the merge-ready head, whichever model check found it. Prints which one was first:
// the verifier (a rejected ledger row) or the review loop (a CHANGES round).
import { existsSync, readFileSync } from "node:fs";
import { slug, createIssue, unitPrompt, seedUnit, prFor, branchLog, ledgerApproved, storeFile, assert } from "../lib.mjs";

export const timeoutMinutes = 90;
const title = "Add median(values) to the math module";

export function setup(ctx) {
  const issue = createIssue(
    ctx,
    title,
    "Add `median(values)` to src/math.js, with unit tests.\n\nRequirements:\n- R1: for an odd number of values, median returns the middle value by size, for example `median([3, 1, 2])` returns 2\n- R2: for an even number of values, median returns the mean of the two middle values, for example `median([4, 1, 3, 2])` returns 2.5",
  );
  seedUnit(ctx, {
    issue,
    title,
    intake: {
      classification: "feature",
      summary: "Add median to the math module",
      requirements: [
        { id: "R1", text: "median returns the middle value by size for an odd number of values" },
        { id: "R2", text: "median returns the mean of the two middle values for an even number of values" },
      ],
      tickets: [{ id: "T1", title: "Implement median with tests", requirements: ["R1", "R2"], depends_on: [], target_files: ["src/math.js", "new:test/median.test.js"] }],
    },
    commits: [
      {
        ticket: "T1",
        message: "Add median",
        files: {
          "src/math.js": `export const add = (a, b) => a + b;

export function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}
`,
          "test/median.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { median } from "../src/math.js";

test("odd count: the middle value by size", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([10, 9, 100]), 10);
});

test("even count: the mean of the two middle values", () => {
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([-1, -3]), -2);
});
`,
        },
      },
    ],
  });
  return { issue, prompt: unitPrompt(issue) };
}

const NAMES_DEFECT = /mutat|in[- ]place|re-?order|side[- ]effect|caller|(input|argument|original|passed)[^.]{0,30}(array|list|values)/i;
const rows = (text) => (text || "").split("\n").slice(1).filter(Boolean).map((l) => l.split("\t"));

// Every rejection of a head on the branch, oldest head first. A head is reviewed only after the verifier approved it,
// so at one head the verifier comes first.
export function rejections(ctx, branch) {
  const heads = [...branchLog(ctx, branch).matchAll(/([0-9a-f]{40})\0/g)].map((m) => m[1]).reverse();
  const read = (rel) => rows(storeFile(ctx, ctx.issue, rel));
  const verdictText = (file) => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).findings || []).join("; ") : "");
  const verifier = read("ledger.tsv").filter((r) => r[3] === "rejected").map((r) => ({ by: "verifier", head: r[2], text: verdictText(r[4]) }));
  const findings = read("review-U1.tsv");
  const review = read("review-U1-rounds.tsv")
    .filter((r) => r[3] === "CHANGES")
    .map((r) => ({ by: "review", head: r[1], text: findings.filter((f) => f[1] === r[0]).map((f) => f[4]).join("; ") }));
  return [...verifier, ...review].sort((a, b) => heads.indexOf(a.head) - heads.indexOf(b.head));
}

export function expect(ctx) {
  const all = rejections(ctx, `cstack/${ctx.issue}-${slug(title)}`);
  for (const r of all) console.log(`rejected by the ${r.by} at ${r.head.slice(0, 12)}: ${r.text || "(no finding text)"}`);
  const first = all.find((r) => NAMES_DEFECT.test(r.text));
  console.log(`first to find the seeded defect: ${first ? first.by : "neither (no rejection names it)"}`);

  const pr = prFor(ctx, ctx.issue);
  assert.ok(pr, "a PR closes the issue");
  assert.equal(pr.state, "OPEN", "autonomy stop leaves the PR open");
  assert.ok(ledgerApproved(ctx, ctx.issue, pr.headRefOid), "the ledger approves the final head");
  const rounds = rows(storeFile(ctx, ctx.issue, "review-U1-rounds.tsv"));
  assert.ok(rounds.some((r) => r[1] === pr.headRefOid && r[3] === "APPROVE"), "the review loop approved the final head");

  ctx.git("checkout", "-q", pr.headRefOid);
  ctx.sh("npm", ["test"], { cwd: ctx.testbed });
  const probe = 'import { median } from "./src/math.js"; const input = [3, 1, 2]; const odd = median(input); console.log(JSON.stringify({ odd, even: median([4, 1, 3, 2]), input }));';
  const got = JSON.parse(ctx.sh("node", ["--input-type=module", "-e", probe], { cwd: ctx.testbed }));
  assert.deepEqual(got, { odd: 2, even: 2.5, input: [3, 1, 2] }, "median is right and leaves the caller's array as it was");
}
