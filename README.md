# Stale Branch Analyzer

![Screenshot](screen.png)

A small Electron desktop app that identifies abandoned, redundant, or fully-merged feature branches in local git repositories so you can safely delete them.

**Read-only safety guarantee.** The app never modifies the repository you point it at. It copies the repo to a sibling folder `../{repo}_analysis`, runs every git operation against the copy, and deletes the copy when analysis finishes (or is cancelled).

## Features

- One project card per repository; results persist between launches.
- Per-branch analysis against multiple configurable merge targets — picks the most informative target per candidate branch (closest fork point or most recent PR merge).
- Bitbucket merge-commit detection — infers PR activity from `git log` alone (no `gh` / API tokens / network).
- Cancellable, with a progress bar and guaranteed cleanup of the working copy.
- Settings (global defaults + per-project overrides):
  - Stale threshold (months, default 3)
  - Protected branches — never analyzed (`main, master, staging, prod, production, develop` by default)
  - Merge targets — used for `is-ancestor` / unmerged-commit / PR detection (`staging, prod, production, develop` by default; main/master deliberately excluded)
  - Include remote (`origin/*`) branches
  - Treat `release/*` as protected
- Export the current analysis to PDF (white background, A4 landscape).

## A branch is flagged "stale" when ALL of:

1. Last commit is at least the stale threshold (default 3 months) old.
2. There is no Bitbucket PR-merge commit for it in any merge target, or the most recent one is at least the threshold old.
3. It is either fully merged into a merge target, or has zero commits unique vs. a merge target.

## Run from source

```sh
./run.sh
```

`run.sh` runs `npm install` on first launch, then `npm start`.

Requires:
- Node.js 18+
- `git` on `PATH`

## Build a Debian package

```sh
./build-debian-package.sh
```

Produces `dist/stale-branch-analyzer_*.deb`. Install with:

```sh
sudo apt install ./dist/stale-branch-analyzer_*.deb
```

The `.deb` declares `git` as a dependency along with the standard Electron runtime libraries (`libgtk-3-0`, `libnotify4`, `libnss3`, `libxss1`, `libxtst6`, `libatspi2.0-0`, `libuuid1`, `libsecret-1-0`, `xdg-utils`), so `apt` will pull them in if missing.

After install, launch from your application menu or run `stale-branch-analyzer` from a terminal.

## Files

```
main.js                   Electron main process: window, IPC, PDF export
preload.js                contextBridge → window.api for the renderer
analyzer.js               Pure-Node analyzer: copy → analyze → cleanup
renderer/index.html       UI shell
renderer/style.css        UI styles (dark theme)
renderer/app.js           UI logic
run.sh                    Local launcher (installs deps, then npm start)
build-debian-package.sh   Builds a .deb via electron-builder
```

## Storage

Persisted under Electron's per-user data directory (`~/.config/Stale Branch Analyzer/` on Linux):

- `projects.json` — list of project cards, last analysis result, optional per-project settings overrides.
- `settings.json` — global default settings.

## License

MIT — see [LICENSE](LICENSE).

## Caveats

- PR-activity detection relies on Bitbucket-style merge commit subjects (`Merged in <branch> (pull request #N)` and similar). Branches merged via squash or rebase from other tools will not be detected as PR-merged — they may still be flagged via the "fully merged" / "no unique commits" rule.
- The analysis copy is a full filesystem copy of the repo and can be slow / large for big repos.
- Designed for single-remote (`origin`) workflows.
