import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HookCall } from "../src/hook.ts";
import { freePercent, isHeavy, memoryGate, tryAdmit, type GateOptions } from "../src/memory-gate.ts";

const temp = () => mkdtempSync(join(tmpdir(), "atc-"));
const gate = (free: number, extra: Partial<GateOptions> = {}): GateOptions => ({
  floor: 20, jobPercent: 10, settleMs: 60_000, waitMs: 0, pollMs: 5, free: () => free, ...extra,
});
const call = (command: string): HookCall => ({ agent: "a", session: "1", cwd: ".", input: { command }, cursor: false });

test("heavy commands are spotted anywhere in a line", () => {
  for (const command of [
    "npx vitest run", "cd app && npm run dev", "CI=1 npm test", "./node_modules/.bin/tsc -p .", "next build",
    "cargo test", "docker compose up -d", "pnpm run test:unit | tail -5", "uv run pytest -q", "bash -c 'npm run build'",
    "node_modules\\.bin\\tsc.cmd",
  ]) assert.equal(isHeavy(command), true, command);
});

test("light commands pass", () => {
  for (const command of [
    "ls", "git commit -m 'npm test passes'", "npm install vitest", "tsc --version", "grep -r vitest .",
    "pkill -f vite", "npm run lint", "docker ps", "cat jest.config.js",
  ]) assert.equal(isHeavy(command), false, command);
});

test("a burst cannot all pass on the same reading", () => {
  const dir = temp();
  const results = [1, 2, 3, 4].map(() => tryAdmit(dir, gate(45)).ok);
  assert.deepEqual(results, [true, true, false, false]);
});

test("a job stops counting twice once its memory shows in the reading", () => {
  const dir = temp();
  assert.equal(tryAdmit(dir, gate(35)).ok, true);
  assert.equal(tryAdmit(dir, gate(35)).ok, false);
  const old = new Date(Date.now() - 120_000);
  for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
  assert.equal(tryAdmit(dir, gate(35)).ok, true);
});

test("a heavy command waits for room and then runs", () => {
  let reading = 5;
  assert.equal(memoryGate(call("npm test"), gate(0, { waitMs: 2_000, free: () => (reading += 10) }), temp()), null);
  assert.ok(reading >= 30);
});

test("a heavy command is refused when room never comes", () => {
  const reason = memoryGate(call("npm test"), gate(12, { waitMs: 20 }), temp());
  assert.match(reason ?? "", /12% free/);
  assert.equal(memoryGate(call("ls"), gate(12), temp()), null);
});

test("this machine reports a sensible reading", () => {
  const free = freePercent();
  assert.ok(free > 0 && free <= 100, String(free));
});

test("separate processes respect each other's admissions", async () => {
  const dir = temp();
  const module = JSON.stringify(new URL("../src/memory-gate.ts", import.meta.url).href);
  const script = `import(${module}).then(m => console.log(m.tryAdmit(process.argv[1],
    { floor: 20, jobPercent: 10, settleMs: 60000, waitMs: 0, pollMs: 5, free: () => 55 }).ok))`;
  const outputs = await Promise.all(Array.from({ length: 6 }, () => new Promise<string>((done, fail) => {
    const child = spawn(process.execPath, ["-e", script, dir]);
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", fail);
    child.on("close", () => done(out.trim()));
  })));
  assert.deepEqual(outputs.sort(), ["false", "false", "false", "true", "true", "true"]);
});
