// review:unreviewed

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, rmdir, unlink } from 'node:fs/promises';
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

/** One rename limit, git's own for a merge, for every command that pairs moves: the pairs the upgrade reads are then the merge's, whatever the user's git config says. */
const renameConfig = ['diff', 'merge'].flatMap((command) => ['-c', `${command}.renameLimit=7000`]);

/** A file git moves along with a folder the other side renamed is a conflict, whatever the user's git config says: never a move without one. */
const mergeConfig = [...renameConfig, '-c', 'merge.directoryRenames=conflict'];

/**
 * Rejects a git without `merge-tree --write-tree`, which an upgrade reads the merge's moves from.
 * @throws when git is older than 2.38
 */
export async function requireUpgradeGit(cwd: string): Promise<void> {
  const version = await git(['version'], cwd);
  const [major = 0, minor = 0] = (/\d+\.\d+/.exec(version)?.[0] ?? '').split('.').map(Number);
  if (major < 2 || (major === 2 && minor < 38)) throw new Error(`an upgrade needs git 2.38 or newer, and this is ${version}`);
}

/**
 * Perform a merge in the current directory, leaving it staged (--no-commit --no-edit).
 * Always uses --no-ff to prevent fast-forward, ensuring HEAD stays in place
 * and MERGE_HEAD is created for proper merge state tracking.
 */
export async function merge(cwd: string, ref: string): Promise<void> {
  try {
    await git([...mergeConfig, 'merge', '--no-ff', '--no-commit', '--no-edit', ref], cwd, { skipEditor: true });
  } catch (error) {
    // A merge that stops on conflicts leaves them for the caller; any other failure throws
    if ((await getConflictedFiles(cwd)).length === 0) throw error;
  }
}

export async function getConflictedFiles(cwd: string): Promise<string[]> {
  return nulSeparated(await git(['diff', '--name-only', '-z', '--diff-filter=U'], cwd));
}

/** The stdout of a git command that ended with exit code 1, which `merge-tree` gives for conflicts. */
function stdoutOfExitOne(error: unknown): string {
  if (error instanceof Error && 'code' in error && error.code === 1 && 'stdout' in error && typeof error.stdout === 'string') return error.stdout;
  throw error;
}

/** The kinds of `merge-tree` message that say git puts a file at another path, listed as the new path and then the old one. */
const relocations = ['CONFLICT (directory rename suggested)', 'CONFLICT (file/directory)'];

/**
 * The files {@link merge} of `ref` would put at another path though neither side moved them there: along with a folder
 * the other side renamed, or beside a folder that takes their name. Each old path with its new one, as git itself
 * reports them. Writes neither the index nor the working tree.
 */
export async function listMergeRelocations(cwd: string, ref: string): Promise<Map<string, string>> {
  const args = [...mergeConfig, 'merge-tree', '--write-tree', '--name-only', '--messages', '-z', 'HEAD', ref];
  const fields = (await git(args, cwd).catch(stdoutOfExitOne)).split('\0');
  const moves = new Map<string, string>();
  // The tree and the conflicted paths end with an empty field. Each message is a count, that many paths, its kind and its text.
  let at = fields.indexOf('') + 1;
  while (/^\d+$/.test(fields[at] ?? '')) {
    const kindAt = at + 1 + Number(fields[at]);
    const [to, from] = fields.slice(at + 1, kindAt);
    if (relocations.includes(fields[kindAt])) moves.set(from, to);
    at = kindAt + 2;
  }
  return moves;
}

/** One file {@link mergeBlobs} merges: its name without folders, and its blob at the merge base and on both sides. */
export interface BlobMerge {
  name: string;
  base: string;
  ours: string;
  theirs: string;
}

/**
 * The blob git's merge makes of each file, in order, computed on commits no ref holds. Where both sides changed the same
 * lines, that blob holds conflict markers.
 */
export async function mergeBlobs(cwd: string, files: BlobMerge[]): Promise<(string | undefined)[]> {
  const nameAt = (index: number) => `${index}-${files[index].name}`;
  const commitOf = async (side: 'base' | 'ours' | 'theirs', parents: string[]) => {
    const lines = files.map((file, index) => `100644 blob ${file[side]}\t${nameAt(index)}\0`);
    const tree = (await gitWithInput(['mktree', '-z'], cwd, lines.join(''))).toString('utf8').trim();
    return git(['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', side], cwd);
  };
  const base = await commitOf('base', []);
  const [ours, theirs] = await Promise.all([commitOf('ours', [base]), commitOf('theirs', [base])]);
  const args = [...mergeConfig, 'merge-tree', '--write-tree', '--name-only', '-z', ours, theirs];
  const [tree] = (await git(args, cwd).catch(stdoutOfExitOne)).split('\0');
  const merged = await getFileHashesAtRef(cwd, tree);
  return files.map((_, index) => merged.get(nameAt(index)));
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
 * The upgrade's classifier pairs moves here: which protected copies move with upstream (strict on
 * purpose, as a wrong pair puts a pinned file at an unrelated path) and the report's labels. git's
 * merge follows moves at its own 50%, so a move it follows may be labelled a deletion plus an addition.
 */
export async function getFileChanges(cwd: string, baseRef: string, targetRef: string): Promise<Map<string, FileChange>> {
  const fields = nulSeparated(await git([...renameConfig, 'diff-tree', '-r', '-M90%', '-z', '--no-commit-id', baseRef, targetRef], cwd));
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

/** The moves git lists under `--name-status -z --diff-filter=R`, in its order: `R<score>`, the old path and the new one each. */
function readMoves(out: string): [from: string, to: string][] {
  const fields = nulSeparated(out);
  const moves: [string, string][] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) moves.push([fields[i + 1], fields[i + 2]]);
  return moves;
}

/**
 * The files `toRef`'s history moved since `fromRef`, read commit by commit: each new path with the path the file had
 * at `fromRef`. A file moved in one commit and edited in others no longer pairs across the whole range, where the
 * commit that moved it still shows the move. A file moved twice maps to its first path.
 */
export async function listMovesInHistory(cwd: string, fromRef: string, toRef: string): Promise<Map<string, string>> {
  const listed = ['--reverse', '-M90%', '--diff-filter=R', '--name-status', '-z', '--format='];
  const args = [...renameConfig, 'log', ...listed, `${fromRef}..${toRef}`];
  const firstPath = new Map<string, string>();
  for (const [from, to] of readMoves(await git(args, cwd, { ignoreErrors: true }))) {
    const first = firstPath.get(from) ?? from;
    firstPath.delete(from);
    if (first !== to) firstPath.set(to, first);
  }
  return firstPath;
}

/** The files moved between two refs at git's merge threshold (50% similar), which a merge follows: each new path with its old one. */
export async function listMergeMoves(cwd: string, fromRef: string, toRef: string): Promise<Map<string, string>> {
  const out = await git([...renameConfig, 'diff', '--name-status', '-z', '-M50%', '--diff-filter=R', fromRef, toRef], cwd);
  return new Map(readMoves(out).map(([from, to]) => [to, from]));
}

/** Every path whose index entry differs from HEAD, unmerged ones included. Renames are not detected. */
export async function listStagedPaths(cwd: string): Promise<string[]> {
  return nulSeparated(await git(['diff-index', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], cwd));
}

/** One entry the index holds at a path: stage 0 alone where it is merged, else the base (1), the app's side (2) and upstream's (3). */
export interface IndexEntry {
  stage: number;
  blob: string;
}

/** The entries of every path the index holds, unmerged ones included. */
export async function listIndexEntries(cwd: string): Promise<Map<string, IndexEntry[]>> {
  const entries = new Map<string, IndexEntry[]>();
  for (const line of nulSeparated(await git(['ls-files', '-s', '-z'], cwd))) {
    // `<mode> <blob> <stage>\t<path>`
    const tab = line.indexOf('\t');
    const [, blob, stage] = line.slice(0, tab).split(' ');
    const path = line.slice(tab + 1);
    entries.set(path, [...(entries.get(path) ?? []), { stage: Number(stage), blob }]);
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
  const hashes = new Map<string, string>();
  for (const line of nulSeparated(await git(['ls-tree', '-r', '-z', ref], cwd))) {
    // `<mode> <type> <hash>\t<path>`
    const tab = line.indexOf('\t');
    hashes.set(line.slice(tab + 1), line.slice(0, tab).split(' ')[2]);
  }
  return hashes;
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
 * Tracked delete (`git rm -f`), recording a deletion in the merge result. A path the index lacks is
 * skipped, which git otherwise rejects for the whole batch. With `cached`, the paths leave the index
 * only and the working tree is untouched.
 */
export async function gitRm(cwd: string, paths: string[], options: { cached?: boolean } = {}): Promise<void> {
  await git(['rm', ...(options.cached ? ['--cached'] : []), '-f', '--ignore-unmatch', '--', ...paths], cwd);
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
  await gitRm(cwd, [to], { cached: true });
  await git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${to}`], cwd);
  await mkdir(dirname(join(cwd, to)), { recursive: true });
  await git(['checkout-index', '-f', '--', to], cwd);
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
 * Fully remove files: tracked delete from the index (git rm) plus filesystem removal
 * for cases git rm leaves behind (e.g. during a merge), including empty parent dirs.
 */
export async function removeFilesFully(cwd: string, paths: string[]): Promise<void> {
  for (const path of paths) await requireRealFolder(cwd, path);
  await gitRm(cwd, paths);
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
