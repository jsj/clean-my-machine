# Headless commands for macOS, Windows and Linux

One `clean-my-machine` entry point shares package discovery, explicit selection,
planning, execution and JSON/NDJSON envelopes. Manager commands, command launching,
and cache paths vary by OS. All three platforms support the headless commands
below. All three platforms also support directory size reports and explicit repository artifact cleanup. macOS additionally supports system cleanup, Xcode, app installation and maintenance.

```sh
clean-my-machine packages inventory --ndjson
clean-my-machine packages cache-clean --manager npm --dry-run --ndjson
clean-my-machine packages runtimes --ndjson
clean-my-machine packages upgrade --package winget:Oven-sh.Bun --dry-run --ndjson
clean-my-machine packages upgrade --package npm:agent-browser --ndjson
# Only when the user has chosen the exact installed package:
clean-my-machine packages upgrade --package winget:Oven-sh.Bun --yes --ndjson
clean-my-machine packages upgrade --bun --runtime-package winget:Oven-sh.Bun --dry-run --ndjson
clean-my-machine packages upgrade --manager scoop --dry-run --ndjson
clean-my-machine packages upgrade --manager npm --manager bun --runtime-package winget:OpenJS.NodeJS.LTS --runtime-package winget:Oven-sh.Bun --ndjson
clean-my-machine packages upgrade --manager brew --dry-run --ndjson
clean-my-machine review caches --dry-run --ndjson
clean-my-machine review worktrees --root C:\Developer\gh\clean-my-machine --ndjson
```

Inventory detects Winget, Scoop, Chocolatey, npm globals and Bun globals on
Windows, and Homebrew, npm globals and Bun globals on macOS and Linux when installed. Missing managers are
omitted. Detected managers that fail are reported in completion `errors` and
produce exit 1. Winget uses a temporary export (removed afterwards); its catalog
matches do **not** prove which installer originally installed an application.
Chocolatey inventory targets its current v2+ installed-package list contract.
No manager is installed automatically. Inventory may consult manager metadata;
it is not an offline guarantee.

Upgrades require exact case-sensitive `manager:id` selections from inventory.
They default to a plan; only `--yes` executes, and `--dry-run` always wins.
Each task invokes the selected manager for that exact package; a manager preset expands into individual inventory selections. Scoped npm names are supported. npm update follows the
manager's update semantics rather than forcing a latest major version.
Node/Bun candidates are reported by `packages runtimes`; select their installer
package through `packages upgrade`. Active executable ownership is deliberately
not inferred from a Winget catalog match. When ownership is ambiguous, review it
before selecting the installer. Updating a runtime through npm/Bun globals and
selecting multiple Node/Bun installer candidates in one plan are rejected. The
same global package cannot be selected through both npm and Bun in one plan.
Use repeatable --manager values to include each manager and its installed
packages. Scoop and Homebrew use their native update commands. Winget and
Chocolatey require Microsoft.AppInstaller and chocolatey respectively in their
inventory. npm includes its own update, Node and global packages. Bun includes
the runtime and its globals. The --bun option is shorthand for --manager bun.
Supply one verified --runtime-package manager:id per selected Node or Bun
runtime. Use the matching installer from inventory, including brew:node or
brew:bun on Mac where applicable. A missing installer or manager blocks the
whole execution and produces a nonzero result. Review the completion components
for uncertainty. The CLI cannot prove ownership from version matches.

Repeated selections are deduplicated before execution. Each plan or upgrade
record identifies the component (runtime, manager or package) and status.
Plans describe the commands to run. They do not assert a newer version exists.
Execution stops after the first failure and reports remaining tasks as skipped.

`packages cache-clean --manager npm` and `--manager pip` preview clearing
the selected tool's configured download cache. Use `--yes` to apply.
The cache must be inside your home directory. These commands use the selected
tool's cache cleanup command. Bun's shared install store is outside their scope.

`review caches` measures known developer cache locations without deleting or
following junctions/symlinks. It reports inaccessible paths as errors and exits 1.
It does not currently discover customized npm/pip/Yarn cache settings, scan whole
package stores, or delete files during review. Linux review uses `XDG_CACHE_HOME` for pip and Yarn when it is an absolute path. `review worktrees` uses Git's
registered worktrees for explicitly supplied repository roots, including agent
worktrees registered there. It identifies primary and linked checkouts, recognizes
Codex, Claude and Cursor worktree directory conventions, and reports locks,
prunability, detached HEAD, dirty status and ignored files separately. An ignored
.env can exist in a clean checkout. Overlapping repository roots are deduplicated.
Review is read-only and never marks a worktree eligible for removal.

The primaryHead field is the commit at the primary checkout's HEAD.
commitsAbsentFromPrimary counts commits reachable from this checkout's HEAD
but absent from primaryHead (git rev-list --count primaryHead..head). This
comparison says nothing about push or merge status. upstream reports ahead
and behind using the configured upstream's local ref, which may be stale.
No fetch occurs. Detached or unavailable upstreams have status unknown.
Process use, hidden index changes and reflogs require separate review.

Both `--json` and `--ndjson` output only machine-readable stdout. NDJSON uses
`schemaVersion: 1`: `package`, `runtime`, `finding`, `worktree`, `plan`, or `upgrade`
records contain `data`; a final `completion` contains `command`, `count` and
command metadata. An unrecoverable failure emits an `error` with
`error.message` and exits 1 (no completion is promised after a fatal error).
JSON uses an envelope with `type` and `records`. Exit 0 means successful
inventory/review/plan/execution, 1 means failure or partial results. Discovery is
currently buffered per command; records are emitted after discovery completes.
A bare invocation on macOS runs a read-only scan. Windows and Linux require an explicit shared command.

For repository artifacts, use `scan --root . --category node-modules --json` and
`clean --root . --categories node-modules --dry-run --json`. Use `--yes` in place of
`--dry-run` to apply the selected cleanup. Windows and Linux require the root to
be inside your home directory and accept `node-modules`, `node-build-artifacts`,
`rust-artifacts` and `go-artifacts`. The existing age, keep and Git safety rules apply.
`storage . --json` reports allocated sizes on macOS and logical sizes on Windows and Linux. Mac headless `clean`
requires explicit categories/`--all` plus `--yes` for writes, or `--dry-run`.

Local verification uses mocked package managers, closed-stdin CLI subprocesses,
read-only live inventory/worktree review, type checking, lint and build. No real
system cleanup or package upgrades are needed for tests. Mac adapter execution
still requires verification on a Mac; Windows live testing does not establish
Mac compatibility.

Windows cache scope was informed by
[windows-cleaner-cli](https://github.com/guhcostan/windows-cleaner-cli).
