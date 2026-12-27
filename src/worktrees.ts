// Lists git worktrees that agents left behind and, with --remove, removes the ones nothing depends on.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface Verdict {
  path: string;
  /** Why it has to stay, or null when it is safe to remove. */
  keep: string | null;
}

/** Links and Windows junctions near the top, such as a shared node_modules, which a removal could follow. */
function linkIn(dir: string, depth = 3): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (lstatSync(path).isSymbolicLink()) {
      if (existsSync(path) && statSync(path).isDirectory()) return path;
    } else if (entry.isDirectory() && depth > 1 && entry.name !== "node_modules") {
      const found = linkIn(path, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

function reasonToKeep(path: string, flags: string[], idleHours: number): string | null {
  if (!existsSync(path)) return "folder is missing, run git worktree prune";
  if (flags.some((flag) => flag.startsWith("locked"))) return "locked";
  if (git(path, "status", "--porcelain", "--untracked-files=all")) return "has uncommitted or untracked files";
  if (!git(path, "branch", "--remotes", "--contains", "HEAD")) return "has commits that are not on a remote";
  const gitDir = git(path, "rev-parse", "--absolute-git-dir");
  const last = Math.max(
    ...["HEAD", "index", "logs/HEAD"]
      .map((name) => join(gitDir, name))
      .filter((file) => existsSync(file))
      .map((file) => statSync(file).mtimeMs),
  );
  const hours = (Date.now() - last) / 3_600_000;
  if (hours < idleHours) return `used ${Math.floor(hours)} hour(s) ago`;
  const link = linkIn(path);
  return link ? `contains a folder link: ${link}` : null;
}

export function inspect(repo: string, idleHours: number): Verdict[] {
  const here = realpathSync(process.cwd());
  return git(repo, "worktree", "list", "--porcelain")
    .split(/\r?\n\r?\n/)
    .slice(1) // the first entry is the main checkout
    .map((block) => {
      const [first = "", ...flags] = block.split(/\r?\n/);
      const path = resolve(first.slice("worktree ".length));
      const current = existsSync(path) && here.startsWith(realpathSync(path));
      return { path, keep: current ? "you are in it" : reasonToKeep(path, flags, idleHours) };
    });
}

export function remove(repo: string, path: string): void {
  // No --force: git checks again that nothing uncommitted is lost. Ignored files do go.
  git(repo, "worktree", "remove", path);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { remove: { type: "boolean", default: false }, "idle-hours": { type: "string", default: "48" } },
  });
  const idleHours = Number(values["idle-hours"]);
  if (!(idleHours >= 0)) throw new Error("--idle-hours must be 0 or more");
  for (const repo of positionals.length ? positionals : ["."]) {
    git(repo, "fetch", "--all", "--prune", "--quiet");
    for (const { path, keep } of inspect(repo, idleHours)) {
      if (keep) console.log(`keep    ${path}  (${keep})`);
      else if (values.remove) {
        remove(repo, path);
        console.log(`removed ${path}`);
      } else console.log(`idle    ${path}  (add --remove to remove it)`);
    }
  }
}
