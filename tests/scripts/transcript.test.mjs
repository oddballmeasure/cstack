// Tests for skills/show-me-your-work/scripts/transcript.mjs and the jq filters its SKILL.md gives for the file it finds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills/show-me-your-work");
const ID = "11111111-2222-3333-4444-555555555555";

function scratch(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "cstack-transcript-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(file, text = "") {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function locate(env) {
  const { CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID, ...rest } = process.env;
  const r = spawnSync(process.execPath, [path.join(SKILL, "scripts/transcript.mjs")], { encoding: "utf8", env: { ...rest, ...env } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

test("it prints this session's transcript and no other, under Claude Code and Codex", (t) => {
  const dir = scratch(t);
  put(path.join(dir, "projects/-a/other.jsonl"));
  const claude = put(path.join(dir, "projects/-b", `${ID}.jsonl`));
  assert.equal(locate({ CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: ID }).out, claude);
  put(path.join(dir, "sessions/2026/12/24/rollout-2026-12-24T10-00-00-other.jsonl"));
  const codex = put(path.join(dir, "sessions/2026/12/25", `rollout-2026-12-25T10-00-00-${ID}.jsonl`));
  assert.equal(locate({ CODEX_HOME: dir, CLAUDE_CONFIG_DIR: dir, CODEX_THREAD_ID: ID, CLAUDE_CODE_SESSION_ID: "other" }).out, codex);
});

test("without an id or a file it says so and exits 1", (t) => {
  const dir = path.join(scratch(t), "none");
  assert.deepEqual(locate({}), { code: 1, out: "", err: "error: no session id in the environment" });
  for (const env of [{ CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: ID }, { CODEX_HOME: dir, CODEX_THREAD_ID: ID }]) {
    assert.deepEqual(locate(env), { code: 1, out: "", err: `error: no transcript for session ${ID}` });
  }
});

// The two commands of the skill, Claude Code first. Only the filter between the quotes is run, without a shell.
const filters = [...readFileSync(path.join(SKILL, "SKILL.md"), "utf8").matchAll(/^ *jq -r '([^']+)' <transcript>\r?$/gm)].map((m) => m[1]);

function list(t, filter, events) {
  const file = put(path.join(scratch(t), "t.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  const r = spawnSync("jq", ["-r", filter, file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split(/\r?\n/);
}

test("the filter for Claude Code gives one bounded line per call and result", (t) => {
  const use = (name, input) => ({ type: "tool_use", name, input });
  const out = list(t, filters[0], [
    { type: "summary", summary: "x" },
    { timestamp: "T1", type: "user", message: { content: "plain text" } },
    { timestamp: "T2", type: "assistant", message: { content: [{ type: "text", text: "hi" }, use("Bash", { command: `a\n${"b".repeat(900)}` }), use("TodoWrite", { todos: [1] })] } },
    { timestamp: "T3", type: "user", message: { content: [{ type: "tool_result", content: `${"c".repeat(900)}\tgate x: approved` }, { type: "tool_result", is_error: true, content: [{ type: "text", text: "refused" }] }] } },
  ]);
  assert.equal(out.length, 4);
  assert.equal(out[0], `T2\tBash\ta ${"b".repeat(158)}`);
  assert.equal(out[1], 'T2\tTodoWrite\t{"todos":[1]}');
  assert.match(out[2], /^T3\tresult\tc+ gate x: approved$/);
  assert.equal(out[2].length, "T3\tresult\t".length + 120);
  assert.match(out[3], /^T3\terror\t.*refused/);
});

test("the filter for Codex does the same for a rollout", (t) => {
  const item = (timestamp, payload) => ({ timestamp, type: "response_item", payload });
  assert.deepEqual(list(t, filters[1], [
    { timestamp: "T0", type: "event_msg", payload: { type: "function_call", name: "no" } },
    item("T1", { type: "message", content: [] }),
    item("T2", { type: "function_call", name: "shell", arguments: '{"cmd":"ls"}' }),
    item("T3", { type: "function_call_output", output: "ok\nPASS" }),
    item("T4", { type: "custom_tool_call", name: "apply_patch", input: "*** Begin" }),
    item("T5", { type: "custom_tool_call_output", output: "done" }),
  ]), ['T2\tshell\t{"cmd":"ls"}', "T3\tresult\tok PASS", "T4\tapply_patch\t*** Begin", "T5\tresult\tdone"]);
});
