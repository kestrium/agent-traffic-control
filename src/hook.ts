// Reading a hook call and answering it, for Claude Code and Cursor.
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface HookCall {
  agent: string;
  session: string;
  cwd: string;
  input: Record<string, unknown>;
  cursor: boolean;
}

export function parseCall(raw: string, env: NodeJS.ProcessEnv = process.env): HookCall {
  const data = JSON.parse(raw) as Record<string, unknown>;
  const cursor = typeof data.cursor_version === "string";
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    agent: env.ATC_AGENT || (cursor ? "cursor" : "claude-code"),
    session: text(data.session_id) || text(data.conversation_id),
    cwd: text(data.cwd) || process.cwd(),
    input: (data.tool_input ?? {}) as Record<string, unknown>,
    cursor,
  };
}

export function denyReply(call: HookCall, reason: string): string {
  return JSON.stringify(
    call.cursor
      ? { permission: "deny", user_message: reason, agent_message: reason }
      : {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason,
          },
        },
  );
}

/** Run a check and print its answer. A broken hook must never stop the work, so errors allow the call. */
export function runHook(check: (call: HookCall) => string | null): void {
  try {
    const call = parseCall(readFileSync(0, "utf8"));
    const reason = check(call);
    if (reason) console.log(denyReply(call, reason));
    else if (call.cursor) console.log(JSON.stringify({ permission: "allow" }));
  } catch (error) {
    console.error(`agent-traffic-control: allowed after an error: ${error}`);
  }
}

export function stateDir(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const dir = join(env.ATC_STATE_DIR || join(homedir(), ".agent-traffic-control"), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function setting(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env[name] || fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number of 0 or more`);
  return value;
}

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** mkdir either creates the folder or fails, on every system, which makes it a lock between processes. */
export function withLock<T>(dir: string, action: () => T): T {
  const lock = join(dir, ".lock");
  const giveUp = Date.now() + 3_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM") throw error;
      // A holder that crashed leaves the folder behind. No holder needs it for ten seconds.
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > giveUp) throw new Error("the lock stayed busy");
      else sleep(25);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
