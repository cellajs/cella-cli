// review:unreviewed

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { printable } from './terminal-text';

const execFileAsync = promisify(execFile);

/** Maximum stdout buffer for subprocess output (50MB). */
export const maxBuffer = 50 * 1024 * 1024;

/**
 * Replace the userinfo part of URLs in text (embedded tokens or passwords) with `***`.
 * Keeps secrets in git remote URLs out of error messages (CWE-532).
 */
function redactUrlSecrets(text: string): string {
  return text.replace(/https?:\/\/[^@\s]+@/g, (match) => {
    const protocol = match.startsWith('https') ? 'https' : 'http';
    return `${protocol}://***@`;
  });
}

/** Options for git command execution */
interface GitCommandOptions {
  /** Skip editor prompts (for merge commits, etc.) */
  skipEditor?: boolean;
  /** Ignore command errors: a failed command returns an empty string. */
  ignoreErrors?: boolean;
  /** Additional environment variables for the git command */
  env?: Record<string, string>;
  /** Run the repository's git hooks: only the upgrade commit and the push that ships a branch do. */
  hooks?: boolean;
}

/** Arguments that turn git hooks off for one command: no hook a merge brought runs before the person reviews it. */
export const noHooks = ['-c', 'core.hooksPath=/dev/null'];

/** Arguments that turn color off for one command whatever the git config sets, since the CLI parses what git prints. */
const noColor = ['ui', 'diff', 'grep', 'branch', 'showBranch', 'status'].flatMap((key) => ['-c', `color.${key}=never`]);

/**
 * Executes a git command, with git hooks and color off, and returns trimmed stdout. Pathspecs are literal: a file name with glob
 * characters (`[id].tsx`) names that file alone, and a caller that globs sets `GIT_LITERAL_PATHSPECS: '0'`.
 */
export async function git(args: string[], cwd: string, options: GitCommandOptions = {}): Promise<string> {
  const env = {
    ...process.env,
    GIT_LITERAL_PATHSPECS: '1',
    ...(options.skipEditor ? { GIT_EDITOR: 'true' } : {}),
    ...options.env,
  };

  try {
    const { stdout } = await execFileAsync('git', [...noColor, ...(options.hooks ? [] : noHooks), ...args], {
      cwd,
      env,
      maxBuffer,
    });
    return stdout.trim();
  } catch (error) {
    if (options.ignoreErrors) return '';
    if (error instanceof Error) {
      error.message = redactUrlSecrets(error.message);
    }
    throw error;
  }
}

/** The fields of what git prints under `-z`, where paths are raw: without it git quotes one with a character outside ASCII. */
const nulSeparated = (out: string) => out.split('\0').filter(Boolean);

/** Runs git with `input` on its stdin, hooks and color off, and resolves to its stdout as bytes, untrimmed. */
export async function gitWithInput(args: string[], cwd: string, input: string | Buffer, env: Record<string, string> = {}): Promise<Buffer> {
  const running = execFileAsync('git', [...noColor, ...noHooks, ...args], {
    cwd,
    env: { ...process.env, GIT_LITERAL_PATHSPECS: '1', ...env },
    maxBuffer,
    encoding: 'buffer',
  });
  // A git that exits before it reads its stdin breaks the pipe (EPIPE): its exit status, which `running` carries, is the result.
  let stdinError: Error | undefined;
  running.child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') stdinError = error;
  });
  if (input.length > 0) running.child.stdin?.end(input);
  else running.child.stdin?.end();
  const { stdout } = await running;
  if (stdinError) throw stdinError;
  return stdout;
}

/** The object `ref` resolves to (`rev-parse -q --verify`), or null when it does not resolve. */
export async function revParse(cwd: string, ref: string): Promise<string | null> {
  return (await git(['rev-parse', '-q', '--verify', ref], cwd, { ignoreErrors: true })) || null;
}

export async function getCurrentBranch(cwd: string): Promise<string> {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
}

/**
 * Create and check out a new branch from a specific start point (branch/ref).
 *
 * `--no-track` keeps a remote-tracking start point (`origin/main`) from becoming the new
 * branch's upstream, where a bare `git push` could then land on the trunk.
 */
export async function createBranchFrom(cwd: string, branch: string, startPoint: string): Promise<void> {
  await git(['switch', '-c', branch, '--no-track', startPoint], cwd);
}

/** Whether a local branch exists. */
export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  return (await revParse(cwd, `refs/heads/${branch}`)) !== null;
}

/**
 * The worktree that has `branch` checked out, or null when none has.
 *
 * Git will not switch to a branch another worktree has checked out (and to move its ref), so
 * callers that would switch to a shared branch such as the trunk check here first.
 */
export async function getBranchWorktree(cwd: string, branch: string): Promise<string | null> {
  const output = await git(['worktree', 'list', '--porcelain'], cwd);
  let worktree: string | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('worktree ')) worktree = line.slice('worktree '.length);
    else if (line === `branch refs/heads/${branch}`) return worktree;
  }
  return null;
}

/**
 * Fast-forward a branch no worktree has checked out to `ref`, without checking it out.
 *
 * Fetching from the repository itself (`git fetch . <ref>:<branch>`) moves the branch ref only,
 * and git rejects the move when that is not a fast-forward or a worktree has the branch checked out.
 * `--no-prune` overrides a `fetch.prune` setting, under which this fetch deletes the branch and then fails.
 */
export async function fastForwardBranch(cwd: string, branch: string, ref: string): Promise<void> {
  await git(['fetch', '--quiet', '--no-prune', '.', `${ref}:refs/heads/${branch}`], cwd);
}

/** How the current branch compares to its upstream tracking branch. */
interface TrackingStatus {
  /** Upstream tracking ref (e.g. `origin/main`), or null when none is configured. */
  tracking: string | null;
  /** Commits the local branch has that its upstream doesn't. */
  ahead: number;
  /** Commits the upstream has that the local branch doesn't. */
  behind: number;
}

/**
 * A branch's upstream tracking ref (e.g. `origin/main`), or null when none is configured.
 * `branch` defaults to the current one.
 */
export async function getTrackingBranch(cwd: string, branch = ''): Promise<string | null> {
  const tracking = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`], cwd, {
    ignoreErrors: true,
  });
  return tracking || null;
}

/**
 * How far ahead/behind a branch is of its tracking branch, as last fetched. `branch` defaults to the
 * current one. A named branch is compared by ref, without checking it out, so this also works for a
 * branch another worktree has checked out. `tracking` is null when the branch has none (local-only repo).
 */
export async function getTrackingStatus(cwd: string, branch?: string): Promise<TrackingStatus> {
  const local = branch ? `refs/heads/${branch}` : 'HEAD';
  const tracking = await getTrackingBranch(cwd, branch);
  if (!tracking) return { tracking: null, ahead: 0, behind: 0 };

  const counts = await git(['rev-list', '--left-right', '--count', `${local}...${tracking}`], cwd);
  const [ahead, behind] = counts.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0);
  return { tracking, ahead: ahead ?? 0, behind: behind ?? 0 };
}

/**
 * Push a branch to a remote, setting upstream tracking.
 *
 * `forceWithLease` allows a rewritten branch (see `flattenBranch`) to replace the version
 * already on the remote, while it still never overwrites remote commits we haven't seen.
 */
export async function pushBranch(cwd: string, remote: string, branch: string, options: { forceWithLease?: boolean } = {}): Promise<void> {
  await git(['push', '-u', ...(options.forceWithLease ? ['--force-with-lease'] : []), remote, branch], cwd, {
    hooks: true,
  });
}

/**
 * List merge commits made on the current branch itself: commits with two parents on the
 * first-parent chain from HEAD down to where the branch forked off `baseRef` (newest first).
 *
 * `--first-parent` keeps the walk on the branch's own commits, so merge commits that merely
 * exist inside a merged-in history (e.g. upstream's internal merges) don't count.
 */
export async function listBranchMergeCommits(cwd: string, baseRef: string): Promise<string[]> {
  const out = await git(['rev-list', '--merges', '--first-parent', `${baseRef}..HEAD`], cwd);
  return out ? out.split('\n').filter(Boolean) : [];
}

/**
 * Rewrite the current branch as one commit with `message`, parented on the point where the
 * branch forked off `baseRef`. The tree (content) is kept exactly as-is; only the commit
 * graph changes, so the branch's diff against the base is untouched.
 *
 * Undoes a two-parent merge commit that was already made; {@link commitSquash} says why one is unwanted.
 */
export async function flattenBranch(cwd: string, baseRef: string, message: string): Promise<void> {
  const parent = await getMergeBase(cwd, baseRef, 'HEAD');
  const tree = await git(['rev-parse', 'HEAD^{tree}'], cwd);
  const commit = await git(['commit-tree', tree, '-p', parent, '-m', message], cwd);
  await git(['reset', '--hard', commit], cwd);
}

/** Holds the upstream commit an upgrade merged, for the hooks of the commit it makes: no `MERGE_HEAD` is left to say so. */
export const upgradeCommitVariable = 'CELLA_UPGRADE_COMMIT';

/**
 * Commit the staged changes as a single-parent commit, discarding any in-progress merge state.
 *
 * A normal commit with `MERGE_HEAD` present records a two-parent merge commit. Because the app
 * doesn't share pushed ancestry with upstream (the local `git replace` graft that makes merges
 * incremental is never pushed), such a merge commit makes the PR list the upstream branch's
 * entire history. Removing the merge state first collapses the staged delta into one clean
 * commit, so the PR shows a single commit with the incremental diff.
 */
export async function commitSquash(cwd: string, message: string): Promise<void> {
  const merged = await revParse(cwd, 'MERGE_HEAD');
  for (const file of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE']) {
    const path = await gitPath(cwd, file);
    if (existsSync(path)) await unlink(path);
  }
  await git(['commit', '-m', message], cwd, { skipEditor: true, hooks: true, env: merged ? { [upgradeCommitVariable]: merged } : {} });
}

/**
 * Absolute path of a file in the current worktree's git dir. In a linked worktree `.git` is a
 * pointer file and the git dir lives under the main checkout's `.git/worktrees/<name>`.
 */
export async function gitPath(cwd: string, file: string): Promise<string> {
  return resolve(cwd, await git(['rev-parse', '--git-path', file], cwd));
}

/**
 * Whether a merge is currently in progress (MERGE_HEAD present), in a linked worktree too.
 */
export async function mergeInProgress(cwd: string): Promise<boolean> {
  return (await revParse(cwd, 'MERGE_HEAD')) !== null;
}

/** A trailing `(#1519)` that squash merges add to a commit subject: the PR number, and the subject without it. */
export function splitPrNumber(subject: string): { subject: string; pr?: number } {
  const match = /\s*\(#(\d+)\)\s*$/.exec(subject);
  return match ? { subject: subject.slice(0, match.index), pr: Number(match[1]) } : { subject };
}

export async function getShortSha(cwd: string, ref: string): Promise<string> {
  return git(['rev-parse', '--short', ref], cwd);
}

export async function getWorkingTreeChangeCount(cwd: string): Promise<number> {
  const status = await git(['status', '--porcelain'], cwd);
  if (!status) return 0;
  return status.split('\n').filter(Boolean).length;
}

/**
 * Add the remote, or point an existing one at `url` (`remote add` fails when it exists). Its fetches never write
 * `refs/tags`, a plain `git fetch` of it included: upstream's release tags share names with the app's own.
 */
export async function ensureRemote(cwd: string, remoteName: string, url: string): Promise<void> {
  await git(['remote', 'add', remoteName, url], cwd, { ignoreErrors: true });
  await git(['remote', 'set-url', remoteName, url], cwd);
  await git(['config', `remote.${remoteName}.tagopt`, '--no-tags'], cwd);
}

/** A remote's URL, empty when the repository has no such remote. */
export async function readRemoteUrl(cwd: string, remoteName: string): Promise<string> {
  return git(['remote', 'get-url', remoteName], cwd, { ignoreErrors: true });
}

/**
 * A GitHub repository from a remote URL (SSH `git@github.com:owner/repo.git` or HTTPS) or an
 * `owner/repo` slug: its slug and base URL. Undefined for anything else, such as a local path.
 */
export function gitHubRepo(remote: string): { slug: string; url: string } | undefined {
  const match = remote.match(/^(?:.*github\.com[:/])?([\w-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (!match) return undefined;
  const slug = `${match[1]}/${match[2]}`;
  return { slug, url: `https://github.com/${slug}` };
}

/** One commit of a log: its full hash, subject and relative date. */
export interface CommitRangeEntry {
  hash: string;
  message: string;
  date: string;
  /** Unix epoch seconds of the commit */
  timestamp?: number;
}

export async function getCommitInfo(cwd: string, ref: string): Promise<CommitRangeEntry> {
  const format = '%H%n%s%n%ar'; // hash, subject, relative date
  const output = await git(['log', '-1', `--format=${format}`, ref], cwd);
  const [hash, message, date] = output.split('\n').map(printable);
  return { hash, message, date };
}

/** The number of commits in `toRef` that are not in `fromRef`. */
export async function countCommitsBetween(cwd: string, fromRef: string, toRef: string): Promise<number> {
  const output = await git(['rev-list', '--count', `${fromRef}..${toRef}`], cwd);
  return Number.parseInt(output.trim(), 10) || 0;
}

/**
 * List commits in a ref range, oldest-first to match GitHub compare ordering. With `limit`, only the
 * newest `limit` commits (git applies `-n` before `--reverse`).
 */
export async function listCommitsBetween(cwd: string, fromRef: string, toRef: string, limit?: number): Promise<CommitRangeEntry[]> {
  const args = ['log', '--format=%H%x1f%s%x1f%ar%x1f%ct', '--reverse', `${fromRef}..${toRef}`];
  if (limit) args.push(`-n${limit}`);

  const output = await git(args, cwd, { ignoreErrors: true });
  if (!output) return [];

  const commits: CommitRangeEntry[] = [];
  for (const line of output.split('\n')) {
    if (!line) continue;
    // Each field is filtered after the split: a subject that holds the separator shifts into the date
    const [hash, message, date, timestamp] = line.split('\x1f').map(printable);
    if (!hash || !message || !date) continue;
    commits.push({ hash, message, date, timestamp: Number(timestamp) || undefined });
  }
  return commits;
}

export interface FileChangeInfo {
  date: string;
  hash: string;
  /** Unix epoch seconds of the change, for sorting */
  timestamp: number;
}

/**
 * Relative date and commit hash of the last change for every file in a range,
 * as filePath -> { date, hash, timestamp }; one `git log` call for the whole range.
 */
export async function getFileChangeInfo(cwd: string, fromRef: string, toRef: string): Promise<Map<string, FileChangeInfo>> {
  const info = new Map<string, FileChangeInfo>();
  const output = await git(['-c', 'core.quotePath=false', 'log', '--name-only', '--format=%h %ct %ar', `${fromRef}..${toRef}`], cwd, {
    ignoreErrors: true,
  });
  if (!output) return info;

  let currentHash = '';
  let currentDate = '';
  let currentTimestamp = 0;
  for (const line of output.split('\n')) {
    if (!line) continue;
    const match = line.match(/^([a-f0-9]{7,})\s+(\d+)\s+(.+)$/);
    if (match) {
      currentHash = match[1];
      currentTimestamp = Number(match[2]);
      currentDate = match[3];
    } else if (currentHash && currentDate && !info.has(line)) {
      // git log lists newest first, so the first entry per path is its last change.
      info.set(line, { date: currentDate, hash: currentHash, timestamp: currentTimestamp });
    }
  }
  return info;
}

/** Whether the working tree is clean (no uncommitted changes). */
export async function isClean(cwd: string): Promise<boolean> {
  return (await getWorkingTreeChangeCount(cwd)) === 0;
}

/** The rename limit of every command that pairs moves, whatever the user's git config says: past it git leaves files unpaired. */
const renameLimit = ['-c', 'diff.renameLimit=7000'];

/**
 * Perform a merge in the current directory, leaving it staged (--no-commit --no-edit).
 * Always uses --no-ff to prevent fast-forward, ensuring HEAD stays in place
 * and MERGE_HEAD is created for proper merge state tracking. No move is paired: each path's result comes from its own
 * three versions. git before 2.50 follows `no-renames` in its `recursive` strategy alone, and later that name means `ort`.
 */
export async function merge(cwd: string, ref: string): Promise<void> {
  try {
    await git(['merge', '-s', 'recursive', '-X', 'no-renames', '--no-ff', '--no-commit', '--no-edit', ref], cwd, { skipEditor: true });
  } catch (error) {
    // A merge that stops on conflicts leaves them for the caller; any other failure throws
    if ((await getConflictedFiles(cwd)).length === 0) throw error;
  }
}

export async function getConflictedFiles(cwd: string): Promise<string[]> {
  return nulSeparated(await git(['diff', '--name-only', '-z', '--diff-filter=U'], cwd));
}

/** One version of a file that {@link mergeBlobs} reads: its blob, and the label of its side in a conflict. */
interface BlobSide {
  sha: string;
  label: string;
}

/**
 * git's merge of three versions of a file by line (`git merge-file`), written as a blob. Lines both sides changed stand
 * between markers in the user's `merge.conflictStyle`.
 * @returns undefined where git merges no lines, as in a binary file, and where the base is empty: any two files start alike there
 */
export async function mergeBlobs(
  cwd: string,
  ours: BlobSide,
  base: BlobSide,
  theirs: BlobSide,
): Promise<{ sha: string; clean: boolean } | undefined> {
  const sides = [ours, base, theirs];
  const blobs = await readBlobs(
    cwd,
    sides.map(({ sha }) => sha),
  );
  if (blobs.get(base.sha)?.length === 0) return undefined;
  const folder = await mkdtemp(join(await git(['rev-parse', '--absolute-git-dir'], cwd), 'cella-merge-'));
  try {
    const paths = await Promise.all(
      sides.map(async ({ sha }, at) => {
        const [path, bytes] = [join(folder, String(at)), blobs.get(sha)];
        if (!bytes) throw new Error(`git holds no blob ${sha}`);
        await writeFile(path, bytes);
        return path;
      }),
    );
    // Writes the result to the first file, and exits with the number of conflicts, up to 127
    const labels = sides.flatMap(({ label }) => ['-L', label]);
    const conflicts = await git(['merge-file', '-q', ...labels, ...paths], cwd).then(
      () => 0,
      (error: unknown) => (error instanceof Error && 'code' in error ? Number(error.code) : Number.NaN),
    );
    if (!(conflicts <= 127)) return undefined;
    return { sha: await git(['hash-object', '-w', '--no-filters', paths[0]], cwd), clean: conflicts === 0 };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Whether `.gitattributes` gives `path` a merge of its own: a driver, none as for a binary, or another marker size. */
export async function hasMergeAttribute(cwd: string, path: string): Promise<boolean> {
  const fields = nulSeparated(await git(['check-attr', '-z', 'merge', 'conflict-marker-size', '--', path], cwd));
  // Each attribute is the path, its name and its value
  return fields.some((value, at) => at % 3 === 2 && value !== 'unspecified');
}

export async function fileExistsAtRef(cwd: string, ref: string, filePath: string): Promise<boolean> {
  const result = await git(['ls-tree', '--name-only', ref, '--', filePath], cwd, { ignoreErrors: true });
  return result !== '';
}

/**
 * Check out paths from a ref into index and worktree. During a merge this also settles unmerged
 * (conflicted) paths on `ref`'s version, which `git restore --source` will not do.
 */
export async function checkoutFromRef(cwd: string, ref: string, paths: string[]): Promise<void> {
  await git(['checkout', ref, '--', ...paths], cwd);
}

/**
 * Restore paths from a ref into the working tree only, in batches, leaving the index untouched: adopted changes
 * remain unstaged for review.
 */
export async function restoreWorktreeFromRef(cwd: string, ref: string, filePaths: string[]): Promise<void> {
  const batchSize = 200;
  for (let i = 0; i < filePaths.length; i += batchSize) {
    const batch = filePaths.slice(i, i + batchSize);
    await git(['restore', `--source=${ref}`, '--worktree', '--', ...batch], cwd);
  }
}

/**
 * Paths at `ref` whose working tree copy is byte-identical to it. Renames are not detected, so a
 * file the working tree moved away counts as changed at its old path.
 */
export async function listIdenticalToRef(cwd: string, ref: string): Promise<Set<string>> {
  const [tracked, changed] = await Promise.all([
    git(['ls-tree', '-r', '--name-only', '-z', ref], cwd),
    git(['diff', '--name-only', '--no-renames', '-z', ref, '--'], cwd),
  ]);
  const differs = new Set(nulSeparated(changed));
  return new Set(nulSeparated(tracked).filter((path) => !differs.has(path)));
}

/** Tracked paths under `paths` whose working tree copy differs from `ref` (renames not detected). */
export async function listChangedSinceRef(cwd: string, ref: string, paths: string[]): Promise<string[]> {
  return nulSeparated(await git(['diff', '--name-only', '--no-renames', '-z', ref, '--', ...paths], cwd));
}

export async function getMergeBase(cwd: string, ref1: string, ref2: string): Promise<string> {
  return git(['merge-base', ref1, ref2], cwd);
}

/** File change status codes from git diff-tree */
type FileChangeStatus = 'A' | 'D' | 'M' | 'T' | 'R';

/** File change info from git diff-tree */
export interface FileChange {
  status: FileChangeStatus;
  baseHash: string | null;
  targetHash: string | null;
  /** For renames: the original path (before rename) */
  oldPath?: string;
}

/**
 * Files changed between two refs (`git diff-tree -r -M90%`), as filePath -> FileChange.
 * Status codes: A=added, D=deleted, M=modified, T=type-changed, R=renamed (90% similarity
 * threshold). A rename is keyed by its NEW path, with `oldPath` stored in the value.
 *
 * The upgrade's classifier pairs moves here, strict on purpose: a wrong pair puts a pinned file at an unrelated path,
 * or merges an edit into another file.
 */
export async function getFileChanges(cwd: string, baseRef: string, targetRef: string): Promise<Map<string, FileChange>> {
  const fields = nulSeparated(await git([...renameLimit, 'diff-tree', '-r', '-M90%', '-z', '--no-commit-id', baseRef, targetRef], cwd));
  const changes = new Map<string, FileChange>();

  // diff-tree prints the all-zero hash for a missing side (added/deleted files).
  const hashOrNull = (hash: string) => (hash === '0'.repeat(40) ? null : hash);

  let at = 0;
  while (at < fields.length) {
    // `:oldmode newmode oldhash newhash status`, then the path; a rename holds its old path before the new one.
    const m = fields[at].match(/^:\d+ \d+ ([a-f0-9]+) ([a-f0-9]+) ([ADMRT])\d*$/);
    if (!m) throw new Error(`git diff-tree printed a change the upgrade cannot read: ${fields[at]}`);
    const status = m[3] as FileChangeStatus;
    const last = at + (status === 'R' ? 2 : 1);
    changes.set(fields[last], {
      status,
      baseHash: hashOrNull(m[1]),
      targetHash: hashOrNull(m[2]),
      ...(status === 'R' ? { oldPath: fields[at + 1] } : {}),
    });
    at = last + 1;
  }
  return changes;
}

/**
 * The files `toRef`'s history moved since `fromRef`, read commit by commit: each new path with the path the file had
 * at `fromRef`. A file moved in one commit and edited in others no longer pairs across the whole range, where the
 * commit that moved it still shows the move. A file moved twice maps to its first path. A path a file left, by a move or a
 * deletion, holds another file from then on, which maps to none.
 */
export async function listMovesInHistory(cwd: string, fromRef: string, toRef: string): Promise<Map<string, string>> {
  const listed = ['--reverse', '-M90%', '--diff-filter=RD', '--name-status', '-z', '--format='];
  const args = [...renameLimit, 'log', ...listed, `${fromRef}..${toRef}`];
  const fields = nulSeparated(await git(args, cwd, { ignoreErrors: true }));
  const firstPath = new Map<string, string>();
  const left = new Set<string>();
  let at = 0;
  while (at < fields.length) {
    // `D` and the path, or `R<score>`, the old path and the new one
    const [status, from, to] = fields.slice(at, at + 3);
    const first = firstPath.get(from) ?? (left.has(from) ? undefined : from);
    firstPath.delete(from);
    left.add(from);
    if (first === to) left.delete(to);
    else if (status !== 'D' && first !== undefined) firstPath.set(to, first);
    at += status === 'D' ? 2 : 3;
  }
  return firstPath;
}

/**
 * Whether the file at `from` in `fromRef` and the one at `to` in `toRef` are at least 50% alike, where git reads a move.
 * The two are compared alone: among more files git pairs near copies crosswise.
 */
export async function isMoveBetween(cwd: string, fromRef: string, toRef: string, from: string, to: string): Promise<boolean> {
  return (await git(['diff', '--name-only', '-z', '-M50%', '--diff-filter=R', fromRef, toRef, '--', from, to], cwd)) !== '';
}

/** Every path whose index entry differs from HEAD, unmerged ones included. Renames are not detected. */
export async function listStagedPaths(cwd: string): Promise<string[]> {
  return nulSeparated(await git(['diff-index', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], cwd));
}

/** One entry of a tree, such as a file, a symlink or a submodule. */
export interface TreeEntry {
  mode: string;
  sha: string;
  path: string;
}

/** Every entry of the tree `treeish` resolves to, its folders left out. */
export async function listTree(cwd: string, treeish: string): Promise<TreeEntry[]> {
  const out = await gitWithInput(['ls-tree', '-r', '-z', '--full-tree', treeish], cwd, '');
  return nulSeparated(out.toString('utf8')).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, , sha] = line.slice(0, tab).split(' ');
    return { mode, sha, path: line.slice(tab + 1) };
  });
}

/** An entry of the index: stage 0 where the path is merged, else the base (1), the app's side (2) or upstream's (3). */
export interface IndexEntry extends TreeEntry {
  stage: number;
}

/** The entries of every path the index holds, each path's in stage order. */
export async function listIndexEntries(cwd: string): Promise<Map<string, IndexEntry[]>> {
  const entries = new Map<string, IndexEntry[]>();
  for (const line of nulSeparated(await git(['ls-files', '-s', '-z'], cwd))) {
    // `<mode> <blob> <stage>\t<path>`
    const tab = line.indexOf('\t');
    const [mode, sha, stage] = line.slice(0, tab).split(' ');
    const path = line.slice(tab + 1);
    entries.set(path, [...(entries.get(path) ?? []), { mode, sha, path, stage: Number(stage) }]);
  }
  return entries;
}

/** Lines added/removed for one path (`null` for binary files, where git reports `-`). */
interface DiffStat {
  additions: number | null;
  deletions: number | null;
}

/**
 * Lines added/removed per file between two refs (`git diff --numstat`), optionally limited
 * to `paths`. Renames are not detected (`--no-renames`) so every entry is keyed by its plain
 * path, never git's `old => new` notation.
 */
export async function getDiffStat(cwd: string, fromRef: string, toRef: string, paths: string[] = []): Promise<Map<string, DiffStat>> {
  const args = ['diff', '--numstat', '--no-renames', '-z', fromRef, toRef];
  if (paths.length > 0) args.push('--', ...paths);
  const out = await git(args, cwd, { ignoreErrors: true });

  const stat = new Map<string, DiffStat>();
  for (const line of nulSeparated(out)) {
    const [a, d, ...rest] = line.split('\t');
    const path = rest.join('\t');
    if (!path) continue;
    stat.set(path, {
      additions: a === '-' ? null : Number(a),
      deletions: d === '-' ? null : Number(d),
    });
  }
  return stat;
}

/** All file hashes at a ref (one `ls-tree -r` call), as filePath -> hash. */
export async function getFileHashesAtRef(cwd: string, ref: string): Promise<Map<string, string>> {
  return new Map((await listTree(cwd, ref)).map(({ path, sha }) => [path, sha]));
}

/** Blobs per `cat-file --batch` call, which keeps each output below the git helper's buffer limit. */
const blobsPerRead = 200;

/** The bytes of each blob, read with `cat-file --batch`. */
export async function readBlobs(cwd: string, shas: string[]): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  for (let first = 0; first < shas.length; first += blobsPerRead) {
    const batch = shas.slice(first, first + blobsPerRead);
    const out = await gitWithInput(['cat-file', '--batch'], cwd, `${batch.join('\n')}\n`);
    let at = 0;
    while (at < out.length) {
      const lineEnd = out.indexOf(10, at);
      const [sha, , size] = out.subarray(at, lineEnd).toString('utf8').split(' ');
      const start = lineEnd + 1;
      blobs.set(sha, out.subarray(start, start + Number(size)));
      at = start + Number(size) + 1;
    }
  }
  return blobs;
}

/**
 * Tracked delete (`git rm -f`), recording a deletion in the merge result. A path the index lacks or
 * holds as a folder is skipped, which git otherwise rejects for the whole batch. With `cached`, the
 * paths leave the index only and the working tree is untouched.
 */
export async function gitRm(cwd: string, paths: string[], options: { cached?: boolean } = {}): Promise<void> {
  const held = new Set(nulSeparated(await git(['ls-files', '-z', '--', ...paths], cwd)));
  const files = paths.filter((path) => held.has(path));
  if (files.length > 0) await git(['rm', ...(options.cached ? ['--cached'] : []), '-f', '--', ...files], cwd);
}

/**
 * Moves the copy of `from` that `ref` holds to `to`, staged in the index and written to the worktree, and removes
 * `from`. Any merge stages at `to` give way to it; the blob is copied by id, so binary files stay intact. `from` goes
 * first: on a case-insensitive file system a move by case alone names one file.
 */
export async function moveFromRef(cwd: string, ref: string, from: string, to: string): Promise<void> {
  const [mode, , blob] = (await git(['ls-tree', ref, '--', from], cwd)).split(/\s+/);
  if (!blob) throw new Error(`${ref} holds no ${from}`);
  await requireRealFolder(cwd, to);
  await removeFilesFully(cwd, [from]);
  await placeBlob(cwd, { mode, sha: blob, path: to });
}

/** Stage a blob at its path, in place of any merge stages there, and write it to the worktree. */
async function placeBlob(cwd: string, { mode, sha, path }: TreeEntry): Promise<void> {
  await gitRm(cwd, [path], { cached: true });
  await git(['update-index', '--add', '--cacheinfo', `${mode},${sha},${path}`], cwd);
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await git(['checkout-index', '-f', '--', path], cwd);
}

/**
 * Write a merged file to the index and the worktree in place of the files it was merged from (`merged`, which the index
 * holds). With `stages`, its merge base and both sides, the file is a conflict at its path, as git leaves one.
 */
export async function placeMerge(cwd: string, file: TreeEntry, merged: string[], stages: TreeEntry[]): Promise<void> {
  await requireRealFolder(cwd, file.path);
  // They go first: on a case-insensitive file system a move by case alone names one file
  if (merged.length > 0) await removeFilesFully(cwd, merged);
  await placeBlob(cwd, file);
  if (stages.length === 0) return;
  const lines = [`0 ${'0'.repeat(file.sha.length)}\t${file.path}`, ...stages.map(({ mode, sha }, at) => `${mode} ${sha} ${at + 1}\t${file.path}`)];
  await gitWithInput(['update-index', '-z', '--index-info'], cwd, lines.map((line) => `${line}\0`).join(''));
}

/**
 * Reject a write or removal at `path` when a folder above it is a symlink: the change would reach a file the
 * repository does not name. A folder stored in another letter case or composition is the same folder and passes.
 * @throws naming the path and the symlinked folder
 */
export async function requireRealFolder(cwd: string, path: string): Promise<void> {
  const parts = dirname(path).split('/');
  for (let depth = 1; depth <= parts.length && parts[0] !== '.'; depth++) {
    const folder = parts.slice(0, depth).join('/');
    const entry = await lstat(join(cwd, folder)).catch(() => null);
    // A folder that does not exist yet is made by the write itself
    if (!entry) return;
    if (entry.isSymbolicLink()) {
      throw new Error(`will not change ${printable(path)}: its folder ${printable(folder)} is a symlink. Remove the link, then rerun.`);
    }
  }
}

/**
 * Remove a file from the worktree filesystem if it exists: what git rm leaves behind, such as after a squash merge.
 * @throws when its folder resolves elsewhere ({@link requireRealFolder})
 */
export async function removeFileFromWorktree(cwd: string, filePath: string): Promise<void> {
  await requireRealFolder(cwd, filePath);
  const fullPath = join(cwd, filePath);
  try {
    await unlink(fullPath);
    await cleanupEmptyParentDirs(cwd, dirname(filePath));
  } catch {
    // File missing or not removable: ignore
  }
}

/**
 * Fully remove files: from the index, then from the filesystem with the folders that leaves empty. A path the
 * filesystem holds as a folder keeps it: a merge can leave a file in the index where the worktree has a folder.
 */
export async function removeFilesFully(cwd: string, paths: string[]): Promise<void> {
  for (const path of paths) await requireRealFolder(cwd, path);
  await gitRm(cwd, paths, { cached: true });
  for (const path of paths) await removeFileFromWorktree(cwd, path);
}

/**
 * Recursively remove empty parent directories up to (but not including) the root.
 * Stops when encountering a non-empty directory or the root.
 */
async function cleanupEmptyParentDirs(cwd: string, relativePath: string): Promise<void> {
  if (!relativePath || relativePath === '.') return;

  const fullPath = join(cwd, relativePath);
  try {
    const entries = await readdir(fullPath);
    if (entries.length === 0) {
      await rmdir(fullPath);
      await cleanupEmptyParentDirs(cwd, dirname(relativePath));
    }
  } catch {
    // Directory missing, not empty, or not removable: stop
  }
}

/**
 * Whether `ancestor` is an ancestor of `descendant`.
 * @throws when git cannot tell, such as for a commit this clone lacks.
 */
export async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', ancestor, descendant], cwd);
    return true;
  } catch (error) {
    // Exit code 1 is git's "no".
    if (error instanceof Error && 'code' in error && error.code === 1) return false;
    throw error;
  }
}
