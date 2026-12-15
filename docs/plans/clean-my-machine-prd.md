# Clean My Machine product requirements

## Problem Statement

When a Mac runs low on space, the user has two questions. What is filling the disk, and what can I safely clear? The answers often span personal folders, external drives, rebuildable development artifacts, package manager caches, simulator data, and macOS-managed storage. Developers end up using several commands to find the largest folders, decide what matters, and check whether the cleanup actually helped.

The manual workflow behind this product found storage pressure in project trees, media workspaces, research captures, Xcode files, and swap. The largest folders often required judgment. Known caches and build outputs were the easier candidates to clear. The product needs to handle both cases in one session.

## Solution

Run `bunx clean-my-machine` to start. The primary workflow scans for cleanup candidates, lets the user review and confirm a selection, then offers package maintenance in the same run. The opening screen also provides a read-only map of large folders and an Xcode simulator review. Users can switch between those views and the cleanup flow without starting another command.

A large folder is evidence of disk usage. Eligibility for cleanup requires a scanner rule or a supported package manager action. Before any change, show the scope and ask for confirmation. Afterward, show what succeeded, what failed, and the observed change in available space on the measured volumes.

The tool should cover a wide range of Mac cleanup work while keeping the everyday workflow short. Add new cleanup sources behind the existing review and confirmation interaction.

## User Stories

1. As a Mac user, I want one command to start diagnosis and cleanup, so that I can get help without memorizing subcommands.
2. As a first-time user, I want the opening screen to offer a clear default action, so that pressing Enter gets me started.
3. As a user with a full drive, I want to see the largest folders before deciding what to remove, so that I can identify the main source of disk pressure.
4. As a developer, I want to drill into a project folder by size, so that I can distinguish source, libraries, and generated files.
5. As a user with an external drive, I want to map that drive independently, so that I can locate files on the volume I actually need to free.
6. As a user browsing folders, I want to go up a level or return to the main menu, so that I can investigate several locations in one run.
7. As a user with restricted folders, I want incomplete measurements called out, so that I can interpret the map correctly.
8. As a user reviewing storage, I want folder sizes and available volume space displayed together, so that I can put the largest folders in context.
9. As a user with valuable project files, I want the folder map to be read-only, so that exploring disk usage carries no deletion risk.
10. As a developer, I want known build artifacts and caches grouped by category, so that I can recognize what my tools will rebuild.
11. As a user cleaning personal files, I want risk labels and file-level review where applicable, so that I can keep items I still need.
12. As a user reviewing cleanup candidates, I want to choose which items change, so that nothing is selected merely because it is large.
13. As a cautious user, I want dry runs and a separate confirmation before changes, so that I can inspect the plan first.
14. As a user with backups enabled, I want the review to explain which selected items can be backed up, so that I understand what recovery is available.
15. As a user freeing space, I want to see the observed change per measured volume, so that I can compare the result with the estimate.
16. As a user maintaining developer tools, I want package maintenance offered after file review, so that I can handle both tasks in one run.
17. As a user with nothing to delete, I want to proceed to package maintenance, so that I can update tools independently.
18. As a Homebrew user, I want to select upgrade and cleanup separately, so that I control when packages change and when old versions are removed.
19. As a Homebrew user selecting both tasks, I want cleanup to follow a successful upgrade, so that a failed upgrade does not also remove older files.
20. As an npm user, I want the active npm installation to update its global packages, so that project dependencies stay untouched.
21. As a Bun user, I want to update packages installed globally with Bun, so that I can keep my command-line tools current.
22. As a user with several package managers, I want to select only the ones I intend to update, so that other toolchains stay untouched.
23. As a user running package updates, I want live output and clear failure messages, so that I can see what each manager did.
24. As an Xcode developer, I want to see the sizes of simulator devices and shared runtimes, so that I can identify which storage is worth investigating.
25. As an Xcode developer, I want host swap shown alongside simulator state, so that I can investigate memory pressure without treating swap as deletable space.
26. As a developer with a booted simulator and substantial swap use, I want the optional XC slimming action surfaced, so that I can follow the existing simulator workflow when needed.
27. As a developer with simulator test data, I want to preview caches, logs, and temporary files for one exact device, so that I can clear disposable data while keeping apps and documents.
28. As a developer using a simulator, I want cleanup to require that the selected device is shut down, so that the cleaner avoids changing files under a running device.
29. As a user who cancels or skips a step, I want to continue browsing or exit cleanly, so that I stay in control of the session.
30. As an automation author, I want explicit scan and cleanup commands with stable JSON output, so that scripts can use the same tool independently of the interactive menu.

## Implementation Decisions

- The default interactive command owns session navigation. Its primary action runs the existing file review and then package maintenance. The folder map and Xcode review are available in the same session. Script entry points and explicit options retain their existing behavior.
- The folder map owns volume selection, allocated-size measurement, sorting, and navigation. It measures the selected filesystem, skips symlinked directories, and reports partial results when access or measurement fails. It supplies usage information only.
- The cleanup engine owns scanner eligibility, risk levels, configured exclusions, selection, dry runs, and execution. Reuse its category and confirmation rules when adding cleanup sources. Preserve project data and durable simulator content by default.
- Package maintenance owns manager discovery, task selection, ordering, and command results. Offer available managers only. Homebrew upgrade and cleanup are separate selections. npm and Bun update their respective global installations. Report the net free-space change, which can be negative after updates.
- Xcode review owns the device and shared-runtime inventory, host swap diagnostics, and the per-device cleanup plan. Require one exact simulator ID and an allowlist of paths. Recheck shutdown state before applying cleanup. Keep shared runtimes, installed apps, documents, media, and host swap outside the deletion plan.
- Reuse volume measurement across cleanup and package maintenance. Present observed free-space changes as a volume measurement that can include concurrent disk activity. Keep estimates and measured values distinct.
- Treat the one-command experience as a release criterion. Verify the packaged CLI before updating npm, and verify the published entry point from a fresh working directory.

## Testing Decisions

- Test external behavior using an isolated home, controlled data, and explicit selections. Follow the existing CLI integration and terminal picker tests. Set the terminal type explicitly for keypress tests.
- Exercise the packaged command in a terminal. Cover default Enter, file review, skipping file cleanup, selecting a package task, returning to the main screen, and exiting.
- Check folder ranking and drill-down using known allocations across fixture directories. Include a symlink, an unreadable path, and a mounted-volume boundary.
- Verify scanner dry runs leave fixture files intact. Confirm a real fixture cleanup removes only selected files and shows the observed free-space change.
- Use stub package managers to verify exact arguments, confirmation, individual manager selection, upgrade order, and failure reporting. Check that a Homebrew upgrade failure skips its follow-up cleanup.
- Use a disposable Xcode simulator for cleanup verification. Confirm that app documents, unselected categories, and files outside the device remain intact. Exercise invalid device IDs and booted-device refusal.
- Run type checks, lint, build, and the full test suite before releasing. Smoke-test the public package with the documented command after publishing.

## Out of Scope

- Automatic cleanup, package updates, or simulator shutdown without consent.
- Manual deletion of active swap, macOS-managed storage, or shared simulator runtimes.
- Heuristics that treat unknown folders, projects, archives, or virtual machines as disposable.
- Upgrading the npm or Bun executable itself, or updating project-local dependencies.
- A new desktop interface or support for additional operating systems in this iteration.

## Further Notes

The product direction comes from the cleanup work on the MacBook Pro and Mac mini. Ranking folders explained major storage pressure that cache scans alone would miss. Known build outputs, caches, and package manager leftovers were useful cleanup candidates. Simulator memory changes and disk reclamation needed separate measurements.

The improvements branch has the folder map, simulator review, package maintenance, and measured free-space reporting. Public availability follows the npm release of that branch's changes.
