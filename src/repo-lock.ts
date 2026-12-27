// PreToolUse hook for file edits. One agent session at a time gets to write in a checkout.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runHook, setting, stateDir, withLock, type HookCall } from "./hook.ts";

interface Holder {
  agent: string;
  session: string;
  root: string;
  at: number;
}

/** The checkout a path belongs to. A git worktree has its own .git file, so it counts as its own checkout. */
export function checkoutOf(path: string): string | null {
  let dir = path;
  while (!existsSync(dir)) dir = dirname(dir);
  dir = realpathSync(dir);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return null;
    dir = dirname(dir);
  }
}

export function repoLock(
  call: HookCall,
  minutes = setting("ATC_LOCK_MINUTES", 20),
  dir = stateDir("repos"),
): string | null {
  const { file_path, notebook_path, path } = call.input;
  const target = [file_path, notebook_path, path].find((value) => typeof value === "string" && value);
  if (!target) return null;
  const root = checkoutOf(resolve(call.cwd, target as string));
  if (!root) return null;

  const file = join(dir, `${createHash("sha256").update(root).digest("hex").slice(0, 16)}.json`);
  return withLock(dir, () => {
    if (existsSync(file)) {
      const holder = JSON.parse(readFileSync(file, "utf8")) as Holder;
      const age = (Date.now() - holder.at) / 60_000;
      const mine = holder.agent === call.agent && holder.session === call.session;
      if (!mine && age < minutes) {
        return (
          `${root} is in use by another ${holder.agent} session, last edit ${Math.round(age)} minute(s) ago. ` +
          `Do not edit it now. Work in a separate git worktree, or ask the user. ` +
          `If that session is finished, the user can delete ${file}.`
        );
      }
    }
    const next: Holder = { agent: call.agent, session: call.session, root, at: Date.now() };
    writeFileSync(file, JSON.stringify(next));
    return null;
  });
}

if (import.meta.main) runHook((call) => repoLock(call));
