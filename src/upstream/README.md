<!-- review:unreviewed -->
# Upgrades

`pnpm cella upgrade` brings upstream cella into an app and keeps the app's customizations; `pnpm cella analyze` is its
dry run. Both read `cella/cella.config.ts` ([Upgrades](../../README.md#upgrades) shows its keys).

## Merge rules

An upgrade compares each file's content in the app and upstream. A file no entry names converges on upstream.
`ignored` keeps a path out of upgrades, existing and new files alike, even one your app does not have. `pinned` keeps
your version whole but leaves it visible to `analyze`, for files you customize:

| Scenario            | `ignored` |          `pinned`          |     Default      |
| ------------------- | :-------: | :------------------------: | :--------------: |
| Content identical   |  ✅ Keep  |          ✅ Keep           |     ✅ Keep      |
| Content differs     |  ⏭️ Skip  |       ✅ Keep yours        | ⬇️ Take upstream |
| New upstream file   |  ⏭️ Skip  | ✅ Keep (respect deletion) |   ➕ Add file    |
| Deleted in upstream |  ✅ Keep  |          ✅ Keep           |    🗑️ Delete     |
| Only in your app    |  ✅ Keep  |          ✅ Keep           |     ✅ Keep      |

Every run warns about an entry that does nothing, such as a pin identical to upstream, which only drops upstream's next
change to it.

Three kinds of path are protected by what they are, with no entry:

| Path                                                                                         | Treated as | Why                                           |
| -------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------- |
| A file with `.app.` in its name (`env.app.ts`, `gradients.app.css`)                          | `pinned`   | The template ships a stub for the app to fill |
| Generated output: a `gen` folder, a `.gen.` name, or an image that `pnpm cella brand` writes | `ignored`  | The app's own build step writes it            |
| The folder of a module with `maintainer: 'app'`, and its static assets                       | `ignored`  | The module is the app's                       |

A pin by name holds your edits only. A stub you never changed follows upstream, its deletion included, where a
`pinned` entry would keep the old copy. An entry for a path a name already protects draws a warning.

After the merge every ignored path is as your last commit has it, and a rename inside an ignored folder changes nothing
in your app. Where upstream renamed the ignored folder whole, your copies of its files move along, and a file upstream
never had stays at its path. A file of upstream does not arrive where an ignored file or folder of yours has its name or
the name of its folder: the run lists it under `not arrived`.

git's merge pairs no moves. The upgrade pairs a file with its new path where at least 90% of it stayed the same: in the
upstream commit that moved it, or in your app since the last upgrade. A file upstream deleted after it moved it has no
pair, whatever arrived at its path later. What becomes of a file both sides changed:

| Move                                          | Result                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| One side moved it                             | Merged at the new path, or a conflict there                                           |
| Both sides moved it, to different paths       | Both copies stay, without a conflict                                                  |
| No pair, such as a move that rewrote the file | A conflict at the old path, and the new path holds the file as the side that moved it |

Some of your files stay as they are, with no conflict to tell you what upstream did. The run and the upgrade PR list
each one:

- a file both sides moved, to different paths
- a file you moved while upstream deleted the original
- a file you moved out of a protected path, where upstream changed the original
- your own file in a folder upstream renamed whole

No write of the upgrade deletes a file of yours. Where upstream has a folder at the path of a pinned file, or a file at
the path of its folder, git's result stands and the run lists your file under `not kept`.

When upstream moves a protected file, your copy moves with it where the protection moves too: the new path is
protected, the entry is that file, or upstream renamed the entry's whole folder. The upgrade reads upstream's moves
commit by commit, so it follows a file upstream also edited since your last upgrade.

A file that leaves protection arrives as upstream has it: one moved out of a folder upstream still has, or one that lost
its `.app.` name. Your edited copy stays at the old path for you to port, and an unedited copy is deleted. The run and
the upgrade PR list each such file with both paths and what the new one holds: upstream's copy, or a conflict with your
own file there. They also list an edited file upstream moved onto your own file in an ignored folder: both of yours stay.

`unrelated` lists paths that hold other software than the app built from the template, such as an old client, and no
template file: a path the template has a file at stops the upgrade before it changes anything, and belongs in `ignored`.
An upgrade treats the others as ignored. An alignment's word renames change nothing there, also inside an
ignored folder they rename, and its `grep` terms pass over them.

## Upstream tracking

`upstreamTrack: 'release'`, the default, upgrades to the latest cella release on `upstreamBranch`, and each bump maps to
a changelog. `'branch'` follows the tip of `upstreamBranch`, for cella maintainers and active development.

`--track` overrides the mode for one run, and `--ref` pins one upstream point: a commit sha, a release tag or an
upstream branch name.

```bash
pnpm cella upgrade --track branch
pnpm cella upgrade --ref 4f7d87c
```

A run never upgrades to a point behind the last upgrade: release tracking says `nothing to upgrade` until a newer
release exists, and a `--ref` behind it is rejected.

## The three runs

`pnpm cella upgrade` never commits to the trunk directly:

```
main ──▶ cella/upgrade/<stamp> ──(3-way merge)──▶ PR ──(squash)──▶ main
```

It runs a git three-way merge in stages, and each run advances it one stage:

1. **The first run** cuts the branch, merges and stops with the merge staged, before anything from upstream runs. It
   lists what arrived that decides what runs: package scripts, dependencies from outside the registry, `pnpm` settings,
   patches, git hooks, and GitHub workflows and actions. Read them and the rest of the merge, since the next run's
   `pnpm check` runs it. Resolve a conflict in your editor and `git add` the files.
2. **The second run** runs `pnpm install`, takes security fixes, runs `pnpm check`, commits the merge and stops on the
   branch. This is where `analyze` triages drift and you add follow-up commits.
3. **The third run** lists the changes CI will run with the repository's secrets, pushes to `origin`, opens a PR into
   the trunk with `gh` and switches you back to the trunk. The PR description lists the upstream commits, the files
   that conflicted in the merge or left protection, the alignments and how many files are drifted at the new upgrade
   point.

Your lockfile is your own, so a fix in the template's never reaches it. The second run therefore moves each package with
an advisory to the newest version your ranges and `minimumReleaseAge` allow. What it cannot fix that way it lists for
[`pnpm cella audit fix`](../audit/README.md), and the upgrade goes on.

When `pnpm check`, the push or `gh` fails, the run prints the steps left to do by hand.

The first run changes nothing and stops when upstream needs a newer `@cellajs/cli`, when upstream changed its own CLI
config in ways yours does not follow (see [Upstream changes that never merge](#upstream-changes-that-never-merge)), or
when two paths differ only in letter case.

When the upgrade brings an alignment with a rename table, the first run applies the table to your files, your own
included, in a commit of its own under the staged merge. It merges against the upgrade point with the same table
applied, so the renamed words conflict nowhere and your edits near them stay. The stop lists what that commit changed
that decides what runs, and `git diff --cached HEAD^` shows it with the merge.

A rename can give two names in one script or SQL file the same name. Where both are in the code of a file your app added,
outside its strings and comments, the file keeps its old words and the run lists it for you to rename by hand. Any other
such file is renamed, and the run lists the names to read. Two old words that a table gives one new word are not listed.

Let the rerun commit: the upgrade commit has a single parent, and its PR holds the incremental diff alone. A manual
`git commit` records a merge commit, whose PR lists upstream's whole history. An upgrade branch is safe to delete once
its PR merges: the first run of the next upgrade deletes each local one whose remote branch is gone. The upgrade commit
keeps the review lines upstream wrote as they are, and the commit hook stamps only a status you raised yourself, or one
in a template file you moved.

`upgrade` also runs from a linked worktree while another has the trunk checked out. Commits on HEAD that build on the
trunk, such as a CLI bump, ride in the upgrade PR.

## Analyze

`pnpm cella analyze` leaves your files and branches alone. It lists files in the order they need you: what merges on its
own (`behind`, `diverged`), then pinned files, drifted files, and the upstream changes the upgrade leaves out. Large
groups collapse into a row per folder or kind, and `--all` lists every path.

Analyze and upgrade both end with `next steps`, numbered in the order you take them:

```
next steps
────────────────────────────────────────────────────────────

  1 review   file:///Users/you/app/.git/cella-diff/analyze-review.html
             22 diffs in 3 sections · 42 listed without a diff
  2 upgrade  pnpm cella upgrade
             merges on a fresh branch and stops for review · 36 update, 2 merge
  3 align    1 alignment arrives with this upgrade
             ○ Migration notes become alignments · manual · not breaking
             after the upgrade: pnpm cella align
```

Both commands mark each file with its status:

| Symbol | Label       | Meaning                                                                                                                    | Action                                                                       |
| :----: | ----------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
|   ◇    | `managed`   | Package/config file changed                                                                                                | Handled separately by cella                                                  |
|   ⨂    | `ignored`   | Protected by ignored config                                                                                                | Excluded from upgrades                                                       |
|   ✓    | `identical` | App matches upstream                                                                                                       | No action needed                                                             |
|   ↑    | `ahead`     | App changed (pinned), upstream did not                                                                                     | Protected, keeping app                                                       |
|   !    | `drifted`   | App changed, not protected                                                                                                 | At risk, consider pinning                                                    |
|   ↓    | `behind`    | Upstream changed, app did not                                                                                              | Will update from upstream; a `pinned` entry keeps the app copy (masking pin) |
|   ⇅    | `diverged`  | Both sides changed                                                                                                         | Will merge from upstream                                                     |
|   ⨀    | `pinned`    | Pinned and both changed (a deletion counts), moved upstream with its protection, or edited and moved into a protected path | Protected, keeping app: review, see below                                    |
|   →    | `renamed`   | Upstream moved a file the app left unchanged, from an unprotected path or out of protection                                | Takes upstream's copy at the new path                                        |
|   ✗    | `deleted`   | App deleted it                                                                                                             | Stays deleted                                                                |
|   +    | `local`     | Only in app, never in upstream                                                                                             | No action needed                                                             |

A file that differs from upstream in its review line alone is not drifted: one line counts those files.

### Protected but behind

A pinned or ignored file wins whole: when upstream also changed it since the last upgrade, upstream's change is dropped,
not merged. A pinned stylesheet can then miss utilities that merged components use. `analyze` lists such files under
`⚠ protected but behind upstream` with the lines upstream changed, and `upgrade` prints the same list in its summary.

A drop in an earlier upgrade shows as plain `ahead`. For that case `analyze` counts the `upstream lines absent` from
each pinned file. `upgrade --unpinned` lifts the pins for one run and merges the full upstream history, which brings
earlier drops back too: review the staged merge and keep what you want. `analyze --unpinned` previews it.

### Upstream changes that never merge

Two more kinds of upstream change never reach the app on their own, and both commands report them:

- **Ignored paths changed upstream**, which no conflict marks. New config keys under `shared/config` show up here. A
  file upstream already had at your last upgrade that your app lacks, such as one only the template uses, stays out.
- **Upstream's CLI config.** `cella/cella.config.ts` never merges. The report names each entry upstream added to,
  dropped from, renamed in or narrowed to entries beneath it in its `pinned` or `ignored`.
  `upgrade` stops before a new merge until you adopt the entries that fit your app and commit, or pass
  `--keep-config`. A narrowed folder is no stop: your entry still covers what upstream kept.

### Review page

The review page shows the listed files' diffs side by side in your browser, under the same section titles. A diff shows
what upstream changed since the last upgrade, except in `arrived and decides what runs` (the staged merge),
`protected in app` (the app against upstream now) and `drifted` (what the app changed). `upgrade` opens it at the stop
for review. It lives in the git directory, and each run overwrites it.

## Package.json merge

These package.json sections merge from upstream: `dependencies`, `devDependencies`, `scripts`, `overrides`, `exports`,
`engines` and `packageManager`. Each section merges three-way against the package.json of your last upgrade:

- An entry your app never touched follows upstream: it is added, updated or removed.
- An entry your app added or changed stays; only a strictly higher upstream version still bumps it, never in `scripts`.
- An entry your app removed is not re-added.
- A dependency or script upstream dropped stays while your own code still uses it, with a warning. Your own code is the lines upstream's copy lacks, outside comments, translations and Markdown, and a package that declares its own copy uses that one.
- `exports` are add-only and merge only when both sides are subpath maps.
- A workspace upstream added arrives with its package.json as upstream has it.

`type` always merges: it follows upstream where your app kept the previous value. Set it yourself to keep your own.

## Alignments

The app lists the alignments it has not handled in `cella/cella.alignments.json`: the upgrade adds the ones that arrive
and starts the marks over, `align mark --outcome` moves one to the marks with what handling it took (`nothing`,
`config`, `generate`, `code`, or `owed` for an operator step still to run), and no file means none are pending.

Alignments never block an upgrade. The upgrade PR carries a row per open or marked alignment, and `align report`
prints that table again after later marks. What an alignment holds and what its frontmatter says:
[cella/alignments](https://github.com/cellajs/cella/blob/main/cella/alignments/README.md).

`align` also prints what the upgrade's own commits tell beyond its alignments: the one `generate` command for the open
schema alignments with their hints joined, the commits that changed the template's reference modules, and the
operation ids and locale keys the upgrade removed that app files still name. A locale key counts only as app code
writes it, after its namespace prefix: `c:dialog`, never the word `dialog`.

`align show <id>` adds the upstream commit and PR that brought the alignment, the files of that commit the app pins,
ignores or changed, and the app lines that hold a `grep` term. `align show --all` prints every open one that way. `align run <id>` runs the codemod with `tsx` from your app
root, report-only unless arguments follow `--`. A file that was identical to upstream gets upstream's content back after
the run: a codemod creates no drift.

An alignment's `renames.json` is a rename table of words and whole tokens, renamed in file contents and paths by the
CLI's own code, so nothing from upstream runs. The upgrade applies it to both sides of its merge (see
[The three runs](#the-three-runs)), and `analyze` classifies the same way without changing a file. `align rename <id>`
applies one table to the tracked files of the working tree, report-only unless `--write`: the template makes its sweep
with it, and an app can apply a table on a branch of its own. What a table leaves alone or stops on:

- No table touches lockfiles, `pnpm-workspace.yaml`, `.npmrc`, changelogs, generated output, the alignments folder or
  the upgrade's own records.
- No table touches a path your config lists as `unrelated`.
- In a `package.json` a table renames script values alone, so no dependency or package name changes.
- A table that would move a path under `.git` or give it an empty, `.` or `..` segment stops the run before anything
  changes.
- A `keysOnly` file whose renamed keys would give one object two equal keys stops the run, naming the file and the key.

## Adopt from forks

The template can pull changes from local forks and adopt them file by file. List your local forks in `cella.config.ts`:

```typescript
forks: [
  { name: 'raak', localPath: '../raak', pullBranch: 'main' },
],
```

`pnpm cella adopt` asks for a fork, fetches its `pullBranch` and builds a local `contrib/<fork>` branch with only that
fork's contributed files. Press `d` on a file to open its diff in your browser. Accepted files are checked out from the
contrib branch and staged for review. Nothing of the fork runs.

It offers each template file the fork changed or deleted, and each file the fork added inside the folder of a module
that declares `maintainer: 'cella'`, new folders included. Every other file the fork added is the fork's own; copy one
by hand with `git checkout <forkRef> -- <path>`. The fork's `ignored` paths and `maintainer: 'app'` modules stay out.
