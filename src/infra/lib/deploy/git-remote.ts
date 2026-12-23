// review:unreviewed

import { execFile } from 'node:child_process';
import { devNull, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { errorMessage } from '../utils/errors';
import { rejectedForKey, repositoryUrl } from './repository-key';
import { parseLsRemote, type RemoteRef } from './target';

const execFileAsync = promisify(execFile);

/**
 * The environment that sends a repository read key with one git command, as a header: the key is in no URL, no remote, no file and no
 * argument, which the process list shows to every user of the machine. git reads these variables from 2.31 on.
 */
export function gitKeyEnv(key: string | undefined): Record<string, string> {
  if (!key) return {};
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${key}`).toString('base64')}`,
  };
}

/**
 * Run one git command with the read key as a header and no prompt, without blocking the process: a remote that stalls holds up no other read.
 * @returns its output
 * @throws with git's error output when it fails, or one line when `timeoutMs` passed
 */
export async function git(key: string | undefined, args: string[], opts: { timeoutMs?: number } = {}): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...gitKeyEnv(key) },
      timeout: opts.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const failed = error as { killed?: boolean; signal?: string | null; stderr?: string };
    if (failed.killed || failed.signal) throw new Error(`git ${args.join(' ')} gave no response within ${opts.timeoutMs} ms`);
    throw new Error(`git ${args.join(' ')} failed: ${(failed.stderr ?? '').trim()}`);
  }
}

/**
 * The repository's refs matching `patterns`, with `git ls-remote` and the read key when there is one: how a target is found. `timeoutMs`
 * ends a remote that does not respond.
 */
export function listRemoteRefs(repository: string, key: string | undefined, opts: { timeoutMs?: number } = {}) {
  return async (patterns: string[]): Promise<RemoteRef[]> => parseLsRemote(await git(key, ['ls-remote', repository, ...patterns], opts));
}

/**
 * Whether the repository responds to a read key, or to none, as a run on Scaleway reads it: git without this machine's settings, credential
 * helpers, askpass programs or prompts, which would read a private repository with the operator's own login.
 * @returns undefined when the read failed for another reason than its key, such as no network
 */
export async function respondsTo(repository: string, key: string | undefined): Promise<boolean | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.endsWith('ASKPASS')));
  try {
    await execFileAsync('git', ['ls-remote', repository, 'HEAD'], {
      cwd: tmpdir(),
      timeout: 20_000,
      env: { ...env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...gitKeyEnv(key) },
    });
    return true;
  } catch (error) {
    // The message of a failed execFile ends with git's error output.
    return rejectedForKey(errorMessage(error)) ? false : undefined;
  }
}

/** A repository read into `dir`, an empty folder; a private repository's read key goes as a header with every fetch. */
interface RepositoryRead {
  repository: string;
  key: string | undefined;
  dir: string;
}

/** Fetch one commit of the repository into `dir` as a partial clone under `fetchArgs`. */
async function fetchCommit(opts: RepositoryRead, fetchArgs: string[], commit: string): Promise<void> {
  await git(opts.key, ['init', '-q', '--bare', opts.dir]);
  await git(opts.key, ['-C', opts.dir, 'remote', 'add', 'origin', opts.repository]);
  await git(opts.key, ['-C', opts.dir, 'config', 'extensions.partialClone', 'origin']);
  await git(opts.key, ['-C', opts.dir, 'config', 'remote.origin.promisor', 'true']);
  await git(opts.key, ['-C', opts.dir, 'fetch', '-q', ...fetchArgs, 'origin', commit]);
}

/**
 * Fetch the head of the repository's default branch into `dir` as a partial clone under `fetchArgs`.
 * @returns the head's commit id
 * @throws when the repository names no default branch or a git command fails.
 */
export async function fetchDefaultHead(opts: RepositoryRead, fetchArgs: string[]): Promise<string> {
  const head = (await listRemoteRefs(opts.repository, opts.key)(['HEAD'])).find((ref) => ref.ref === 'HEAD')?.sha;
  if (!head) throw new Error(`${opts.repository} names no default branch`);
  await fetchCommit(opts, fetchArgs, head);
  return head;
}

/** One file's content at a commit `dir` holds without file contents; '' when that commit has no such file. */
export async function fileAt(opts: { key: string | undefined; dir: string }, commit: string, path: string): Promise<string> {
  const listed = (await git(opts.key, ['-C', opts.dir, 'ls-tree', commit, path])).trim();
  return listed ? git(opts.key, ['-C', opts.dir, 'cat-file', 'blob', `${commit}:${path}`]) : '';
}

/**
 * The root `package.json` at a commit of the repository, or '' when that commit has none. The commit is fetched into `dir` without its
 * history or file contents, and then only this one file's content. Ask only for a commit the default branch contains.
 * @throws when a git command fails.
 */
export async function packageJsonAt(opts: RepositoryRead & { sha: string }): Promise<string> {
  await fetchCommit(opts, ['--depth', '1', '--filter=blob:none'], opts.sha);
  return fileAt(opts, opts.sha, 'package.json');
}

/**
 * Whether the repository's default branch contains a commit. The branch's commits are fetched into `dir`, an empty folder, without trees
 * or file contents. The commit asked about is never fetched: a tag may point at a history of any length.
 * @throws when the repository names no default branch or a git command fails.
 */
export async function defaultBranchContains(opts: RepositoryRead & { sha: string }): Promise<boolean> {
  const head = await fetchDefaultHead(opts, ['--filter=tree:0']);
  // Read whole: the 16 MB `git` keeps of a response hold about 400,000 commit ids.
  return (await git(opts.key, ['-C', opts.dir, 'rev-list', head])).split('\n').includes(opts.sha);
}

/** How long a read that only names commits waits for the repository, and how long one response serves the screens of a run. */
const commitRefsTimeoutMs = 4_000;
const commitRefsFreshMs = 30_000;

let commitRefsRead: { at: number; refs: Promise<RemoteRef[] | undefined> } | undefined;

/**
 * The repository's release tags and branch heads, which name a commit on screen; undefined when the repository is not set, does not respond
 * in time or rejects the read key, as a screen then names commits by their id. One read serves every screen of the next half minute.
 */
export function commitRefs(): Promise<RemoteRef[] | undefined> {
  const now = Date.now();
  if (!commitRefsRead || now - commitRefsRead.at > commitRefsFreshMs) {
    const refs = Promise.resolve()
      .then(() =>
        listRemoteRefs(repositoryUrl(), process.env.REPOSITORY_READ_KEY, { timeoutMs: commitRefsTimeoutMs })(['refs/tags/*', 'refs/heads/*']),
      )
      .catch(() => undefined);
    commitRefsRead = { at: now, refs };
  }
  return commitRefsRead.refs;
}
