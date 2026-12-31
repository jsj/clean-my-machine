![Clean My Machine. Find your biggest folders.](.README/cover.png)

Find large folders, clean rebuildable repository artifacts, and review developer caches, Git worktrees and package updates on macOS, Windows and Linux. macOS also supports system cleanup and maintenance.

```sh
bunx clean-my-machine
```

On macOS, the default command runs a read-only scan and exits. On Windows and Linux, use one of the shared commands below.

The full scan checks the active Xcode against the public Xcode Releases catalog. Stable builds are compared with stable releases. Betas and release candidates also see newer prereleases. The check needs no Apple sign-in and shows an Apple download link when an update is available.

## Shared CLI for macOS, Windows and Linux

Use the [headless commands](docs/headless.md) to measure developer caches, review Git worktrees and preview package upgrades. Use an explicit repository root under your home directory to clean selected artifact categories on Windows and Linux.

```sh
clean-my-machine review caches --dry-run --ndjson
clean-my-machine review worktrees --root . --ndjson
clean-my-machine packages inventory --ndjson
clean-my-machine packages cache-clean --manager npm --dry-run --ndjson
clean-my-machine storage . --json
clean-my-machine scan --root . --category node-modules --json
clean-my-machine clean --root . --categories node-modules --dry-run --json
```

## Mac commands

```sh
bunx clean-my-machine scan --json --verbose --root ~/Developer
bunx clean-my-machine clean --categories dev-cache --dry-run
bunx clean-my-machine clean --categories dev-cache --yes
bunx clean-my-machine scan --category git-worktrees --verbose
bunx clean-my-machine worktree remove /path/to/checkout --dry-run
bunx clean-my-machine storage ~/Developer --json
bunx clean-my-machine xcode scan --json
bunx clean-my-machine uninstall "/Applications/Example.app" --dry-run
bunx clean-my-machine maintenance --timemachine --dry-run
bunx clean-my-machine update --yes
```

Cleanup requires `--categories` or `--all` and either `--dry-run` to preview or `--yes` to apply. Add `--notify` to get a macOS notification after successful cleanup. Application uninstall takes an exact installed bundle path and requires `--dry-run` or `--yes`.

Add `--authorize` in a local terminal to allow one macOS administrator approval if permissions prevent removing the pnpm store. It applies to that cache only.

`update --yes` upgrades Homebrew formulae (including Node when installed through Homebrew), standalone Bun, and global npm and Bun packages. It exits with a nonzero status if an update fails.

Use `--help` for more commands and options. Cleanup deletes files permanently by default. To keep backups of supported files, run `bunx clean-my-machine config --init` and set `"backupEnabled": true` in `~/.maccleanerrc`.

## Copy-on-write worktrees

From a clean checkout on APFS, create a linked worktree in an existing parent directory on the same volume:

```sh
clean-my-machine worktree add ../my-agent-worktree --branch agent/task
```

The new worktree starts at the current commit and clones tracked files. Untracked files such as local environment files and build caches stay in the source checkout. Omit `--branch` to start with a detached HEAD. Repositories with submodules are currently unsupported.

## Develop

```sh
bun install
bun run dev
bun run test
```

## License

[MIT](LICENSE). Based on [mac-cleaner-cli by Gustavo Costa](https://github.com/guhcostan/mac-cleaner-cli).

### Review and apply a saved repository cleanup

```sh
clean-my-machine schema clean --json
clean-my-machine clean --root . --categories rust-artifacts --json --dry-run --save-plan ../review.json
clean-my-machine clean --root . --categories rust-artifacts --json --yes --apply-plan ../review.json
```

Save the file outside the target directories. The preview creates a new file and never overwrites one.
Repeat the same scope on apply. Cleanup rescans and compares eligible paths, directory and marker
identities, file counts, sizes, newest timestamps, policy and backup settings. A mismatch stops
the operation before cleanup. These are metadata checks, not file-content hashes.
Plans require explicit repository categories and a complete, nonempty preview.
