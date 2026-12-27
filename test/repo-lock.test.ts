import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HookCall } from "../src/hook.ts";
import { repoLock } from "../src/repo-lock.ts";

function setup() {
  const base = mkdtempSync(join(tmpdir(), "atc-"));
  for (const dir of ["repo/.git", "repo/src", "tree", "plain", "locks"]) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(base, "tree", ".git"), "gitdir: elsewhere");
  const edit = (agent: string, session: string, file: string, minutes = 20) => {
    const call: HookCall = { agent, session, cwd: base, input: { file_path: file }, cursor: false };
    return repoLock(call, minutes, join(base, "locks"));
  };
  return { base, edit };
}

test("the first session keeps the checkout and others are refused", () => {
  const { edit } = setup();
  assert.equal(edit("claude-code", "1", "repo/a.ts"), null);
  assert.equal(edit("claude-code", "1", "repo/src/new/b.ts"), null);
  assert.match(edit("cursor", "9", "repo/a.ts") ?? "", /in use by another claude-code session/);
  assert.match(edit("claude-code", "2", "repo/a.ts") ?? "", /in use/);
});

test("the lock runs out", () => {
  const { edit } = setup();
  assert.equal(edit("claude-code", "1", "repo/a.ts"), null);
  assert.equal(edit("cursor", "9", "repo/a.ts", 0), null);
  assert.match(edit("claude-code", "1", "repo/a.ts") ?? "", /in use by another cursor session/);
});

test("worktrees and files outside git are separate", () => {
  const { edit } = setup();
  assert.equal(edit("claude-code", "1", "repo/a.ts"), null);
  assert.equal(edit("cursor", "9", "tree/a.ts"), null);
  assert.equal(edit("cursor", "9", "plain/a.ts"), null);
  assert.equal(edit("claude-code", "1", "plain/a.ts"), null);
});

test("the installed hook speaks both formats and never blocks on bad input", () => {
  const { base } = setup();
  const hook = (payload: string) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../src/repo-lock.ts")], {
      input: payload, encoding: "utf8", stdio: "pipe", env: { ...process.env, ATC_STATE_DIR: join(base, "state"), ATC_AGENT: "" },
    });
  const payload = { cwd: base, tool_input: { file_path: "repo/a.ts" } };
  assert.equal(hook(JSON.stringify({ ...payload, session_id: "1" })), "");
  assert.equal(JSON.parse(hook(JSON.stringify({ ...payload, session_id: "2" }))).hookSpecificOutput.permissionDecision, "deny");
  const cursor = { ...payload, conversation_id: "3", cursor_version: "3.0" };
  assert.equal(JSON.parse(hook(JSON.stringify(cursor))).permission, "deny");
  assert.equal(JSON.parse(hook(JSON.stringify({ ...cursor, tool_input: { file_path: "plain/x" } }))).permission, "allow");
  assert.equal(hook("not json"), "");
});
