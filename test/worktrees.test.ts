import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { inspect, remove } from "../src/worktrees.ts";

test("only a clean, pushed, idle worktree with no folder links can go", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atc-")));
  const repo = join(base, "repo");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
  mkdirSync(repo);
  git(base, "init", "--bare", "-q", "remote.git");
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "node_modules\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  git(repo, "remote", "add", "origin", join(base, "remote.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  for (const name of ["done", "dirty", "ahead", "linked", "locked"]) {
    git(repo, "worktree", "add", "-q", "-b", name, join(base, name));
  }
  writeFileSync(join(base, "dirty", "new.txt"), "x");
  git(join(base, "ahead"), "commit", "-q", "--allow-empty", "-m", "local only");
  mkdirSync(join(base, "shared"));
  writeFileSync(join(base, "shared", "keep.txt"), "x");
  symlinkSync(join(base, "shared"), join(base, "linked", "node_modules"), "junction");
  git(repo, "worktree", "lock", join(base, "locked"));

  const verdicts = Object.fromEntries(inspect(repo, 0).map(({ path, keep }) => [basename(path), keep]));
  assert.equal(verdicts.done, null);
  assert.match(verdicts.dirty ?? "", /uncommitted or untracked/);
  assert.match(verdicts.ahead ?? "", /not on a remote/);
  assert.match(verdicts.linked ?? "", /folder link/);
  assert.equal(verdicts.locked, "locked");
  assert.match(inspect(repo, 48).find(({ path }) => basename(path) === "done")?.keep ?? "", /used 0 hour/);

  remove(repo, join(base, "done"));
  assert.equal(existsSync(join(base, "done")), false);
  assert.throws(() => remove(repo, join(base, "dirty")));
  assert.equal(existsSync(join(base, "shared", "keep.txt")), true);
});
