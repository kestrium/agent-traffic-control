# Agent traffic control

Run several coding agents on one computer without them running it out of memory, editing the same repo at once, or leaving old worktrees everywhere.

Three small TypeScript files. No dependencies, no build step, no background service.

| | Problem | What it does |
|---|---|---|
| [memory-gate](src/memory-gate.ts) | Seven agents each start a dev server and a test run, and the machine starts swapping | Heavy commands wait for free memory. If none appears, the agent is told to stop something first |
| [repo-lock](src/repo-lock.ts) | Two agents edit the same checkout and overwrite each other | The first session to edit keeps the checkout for 20 minutes after its last edit |
| [worktrees](src/worktrees.ts) | Finished agents leave worktrees behind, and nobody knows which are safe to remove | Lists them with the reason each one has to stay, and removes only the safe ones |

I built this after seven agents working in parallel pushed a 24 GB laptop into its out-of-memory warning. A fixed limit on the number of agents was the obvious fix and the wrong one: ten agents reading code are fine, and three running test suites may not be. So the gate looks at what a command costs and what is free right now.

## Set up

You need Node 22.18 or newer, which runs TypeScript directly.

```bash
git clone https://github.com/kestrium/agent-traffic-control.git
```

**Claude Code:** Merge [examples/claude-settings.json](examples/claude-settings.json) into `~/.claude/settings.json`, replacing `/path/to/agent-traffic-control` with the full path to your cloned copy.

**Other agents:** any tool that sends a hook call as JSON on standard input can use these. Set `ATC_AGENT` to a name for it. Replies use the Claude Code format, or the Cursor format when the call has a `cursor_version`.

Try a hook by hand:

```bash
echo '{"session_id":"one","tool_input":{"file_path":"README.md"}}' | node src/repo-lock.ts
echo '{"session_id":"two","tool_input":{"file_path":"README.md"}}' | node src/repo-lock.ts
```

The first prints nothing, which means go ahead. The second prints a refusal.

## How the memory gate decides

```mermaid
flowchart TD
    A[Shell command] --> B{Starts a build,<br/>test run or server?}
    B -- no --> R[Run it]
    B -- yes --> C{Free memory, minus jobs that<br/>just started, minus this one,<br/>still above the floor?}
    C -- yes --> D[Reserve room for 90 seconds] --> R
    C -- no --> E{Waited 90 seconds?}
    E -- no --> C
    E -- yes --> F[Refuse, and say what to do]
```

The reservation is the part that matters. A test run takes a while to use its memory, so without one, five agents asking in the same second all see the same free memory and all get in. A test starts six processes at once and checks that only the three that fit are let through.

"Free" means available. On Linux and macOS the usual free number leaves out memory the system can reclaim, which would make the gate far too strict.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `ATC_MEMORY_FLOOR_PERCENT` | `20` | Memory that must stay free |
| `ATC_JOB_GB` | `2` | What one heavy job is assumed to need |
| `ATC_SETTLE_SECONDS` | `90` | How long a new job is counted before its real use shows |
| `ATC_WAIT_SECONDS` | `90` | How long to wait for room. Keep it under the hook timeout |
| `ATC_LOCK_MINUTES` | `20` | How long a checkout stays locked after an edit |
| `ATC_AGENT` | detected | Name for this agent in lock messages |
| `ATC_STATE_DIR` | `~/.agent-traffic-control` | Where locks and reservations live |

## Clean up worktrees

```bash
node src/worktrees.ts ~/code/my-project              # list only
node src/worktrees.ts ~/code/my-project --remove     # remove the idle ones
```

A worktree goes only if it is clean, its last commit is on a remote, nobody has used it for 48 hours (`--idle-hours`), and it holds no folder links. That last check is there because a shared `node_modules` is often a link, and on Windows removing the worktree can delete what the link points to. Branches are kept. Ignored files, such as a local `.env`, go with the folder.

## Limits

- These hooks are for agents that cooperate. They are not a security boundary. An agent can edit a file through the shell, and the repo lock will not see it.
- Heavy commands are recognised by name. A script called `./go.sh` that runs your whole test suite gets through. Add names in `isHeavy`.
- If a hook breaks, it lets the call through and writes the error to standard error. A broken guard should not stop your work.

## Tests

```bash
npm install
npm test
```

## License

[MIT](LICENSE)
