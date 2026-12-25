#!/usr/bin/env node
// Print the absolute path of this session's transcript, for the audit and the trail review.
// Usage: transcript.mjs
// A headless session's allowlist refuses `printenv` and `ls ~/.claude`, so a session cannot find the file by itself.
// It looks only for the file named after this session's id and opens none. Exit 1 when there is no such file.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

function claude(id) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"), "projects");
  return list(root).map((d) => path.join(root, d, `${id}.jsonl`)).find((f) => existsSync(f));
}

// <root>/<yyyy>/<mm>/<dd>/rollout-<time>-<id>.jsonl
function codex(id) {
  const root = path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "sessions");
  const files = existsSync(root) ? readdirSync(root, { recursive: true }).map(String) : [];
  const found = files.find((f) => path.basename(f).startsWith("rollout-") && f.endsWith(`-${id}.jsonl`));
  return found && path.join(root, found);
}

// CODEX_THREAD_ID first: a Codex session started from a Claude Code shell inherits the other variable.
const [id, find] = process.env.CODEX_THREAD_ID ? [process.env.CODEX_THREAD_ID, codex] : [process.env.CLAUDE_CODE_SESSION_ID, claude];
const file = id && find(id);
if (!file) {
  console.error(id ? `error: no transcript for session ${id}` : "error: no session id in the environment");
  process.exit(1);
}
console.log(file);
