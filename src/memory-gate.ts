// PreToolUse hook for shell commands. Heavy ones wait until there is memory for them.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { freemem, platform, totalmem } from "node:os";
import { basename, join } from "node:path";
import { runHook, setting, sleep, stateDir, withLock, type HookCall } from "./hook.ts";

const ALWAYS = new Set(["vitest", "jest", "playwright", "vite", "tsc", "webpack", "pytest", "next-server"]);
const AFTER: Record<string, RegExp> = {
  next: /^(dev|build|start)$/,
  cargo: /^(build|test|run|check|clippy)$/,
  go: /^(build|test|run)$/,
  docker: /^(build|compose)$/,
  npm: /^(test|t)$/,
  pnpm: /^(test|dev|build)$/,
  yarn: /^(test|dev|build)$/,
  bun: /^(test|dev|build)$/,
};
const SCRIPT = /^(dev|build|test|typecheck|e2e|check|start|preview)/;
const HARMLESS = new Set(["kill", "pkill", "killall", "taskkill", "grep", "rg", "cat", "ls", "which", "echo", "git"]);

/** True when any part of a shell line starts something that usually takes gigabytes. */
export function isHeavy(command: string): boolean {
  return command.split(/[;&|()\n\r]+/).some((part) => {
    const words = part
      .split(/[\s'"]+/)
      .filter((word) => word && !/^\w+=/.test(word))
      .map((word) => basename(word.replaceAll("\\", "/")).replace(/\.(exe|cmd)$/i, ""));
    if (HARMLESS.has(words[0] ?? "") || words.includes("--version") || words.includes("--help")) return false;
    return words.some((word, i) => {
      const next = words[i + 1] ?? "";
      if (ALWAYS.has(word)) return words[i - 1] !== "install" && words[i - 1] !== "add";
      if (/^(npm|pnpm|yarn|bun)$/.test(word) && next === "run") return SCRIPT.test(words[i + 2] ?? "");
      return AFTER[word]?.test(next) ?? false;
    });
  });
}

/** Percent of memory that is really available. os.freemem() ignores reclaimable cache on Linux and macOS. */
export function freePercent(): number {
  if (platform() === "darwin") {
    const report = execFileSync("/usr/bin/memory_pressure", ["-Q"], { encoding: "utf8", timeout: 3_000 });
    return Number(/free percentage: (\d+)%/.exec(report)![1]);
  }
  if (platform() === "linux") {
    const info = readFileSync("/proc/meminfo", "utf8");
    const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(info)![1]);
    return (kb("MemAvailable") / kb("MemTotal")) * 100;
  }
  return (freemem() / totalmem()) * 100;
}

export interface GateOptions {
  floor: number;
  jobPercent: number;
  settleMs: number;
  waitMs: number;
  pollMs: number;
  free: () => number;
}

export function options(env: NodeJS.ProcessEnv = process.env): GateOptions {
  return {
    floor: setting("ATC_MEMORY_FLOOR_PERCENT", 20, env),
    jobPercent: ((setting("ATC_JOB_GB", 2, env) * 1024 ** 3) / totalmem()) * 100,
    settleMs: setting("ATC_SETTLE_SECONDS", 90, env) * 1000,
    waitMs: setting("ATC_WAIT_SECONDS", 90, env) * 1000,
    pollMs: 2_000,
    free: freePercent,
  };
}

let ticket = 0;

/** Admit one job if memory would stay above the floor, counting jobs too new to show up in the reading. */
export function tryAdmit(dir: string, o: GateOptions): { ok: boolean; free: number; settling: number } {
  return withLock(dir, () => {
    let settling = 0;
    for (const name of readdirSync(dir)) {
      if (name === ".lock") continue;
      const file = join(dir, name);
      if (Date.now() - statSync(file).mtimeMs > o.settleMs) rmSync(file);
      else settling++;
    }
    const free = o.free();
    const ok = free - (settling + 1) * o.jobPercent >= o.floor;
    if (ok) writeFileSync(join(dir, `${process.pid}-${ticket++}`), "");
    return { ok, free, settling };
  });
}

export function memoryGate(call: HookCall, o: GateOptions = options(), dir = stateDir("memory")): string | null {
  const command = call.input.command;
  if (typeof command !== "string" || !isHeavy(command)) return null;
  const deadline = Date.now() + o.waitMs;
  let result = tryAdmit(dir, o);
  while (!result.ok && Date.now() < deadline) {
    sleep(Math.min(o.pollMs, Math.max(deadline - Date.now(), 1)));
    result = tryAdmit(dir, o);
  }
  if (result.ok) return null;
  return (
    `Memory is tight: ${Math.round(result.free)}% free, ${result.settling} heavy job(s) just started, ` +
    `and ${o.floor}% must stay free. Waited ${Math.round(o.waitMs / 1000)} seconds. ` +
    `Stop your own dev servers or test runs first, or do lighter work and try again in a few minutes.`
  );
}

if (import.meta.main) runHook((call) => memoryGate(call));
