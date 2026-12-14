// review status:unreviewed

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultBranchContains, git } from '../lib/deploy/git-remote';
import { type RunRecord, RunRecorder, runId } from '../lib/deploy/run-record';
import { decideScheduledRun } from '../lib/deploy/scheduled-run';
import {
  defaultRule,
  environmentsFile,
  NoReleaseError,
  parseEnvironmentsFile,
  parseLsRemote,
  releaseRefusal,
  resolveTarget,
  type Target,
} from '../lib/deploy/target';
import { engineConfig } from '../lib/description/app';
import { deriveInfra } from '../lib/naming';
import type { Environment } from '../lib/stack/environment';
import { engineTaskCommand } from '../lib/utils/engine-task';
import { repoRoot } from '../lib/utils/paths';
import { type HostPaths, hostBusyExit, hostPaths, lockHolder, readRunRecords, writeRunRecord } from './state';

/** How long one git command of a look waits: a remote that stalls ends the look, and the next one asks again. */
const gitTimeoutMs = 5 * 60_000;

/** One git command in the checkout the timer runs from, with the machine's own access to `origin`. */
const inCheckout = (...args: string[]): Promise<string> => git(undefined, ['-C', repoRoot, ...args], { timeoutMs: gitTimeoutMs });

/** The environments file at a commit; empty when that commit has none. */
async function environmentsText(commit: string): Promise<string> {
  const listed = await inCheckout('ls-tree', '--name-only', commit, '--', environmentsFile);
  return listed.trim() ? inCheckout('show', `${commit}:${environmentsFile}`) : '';
}

/**
 * Run a command in a folder with this process's output.
 * @returns its exit status; 1 when a signal ended it, which a line names
 * @throws when the command cannot start
 */
function runInherited([command, ...args]: readonly [string, ...string[]], cwd: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal) console.error(`${command} was ended by ${signal}`);
      resolve(code ?? 1);
    });
  });
}

/** Whether the default branch contains the commit, read from `origin` into a folder of its own: the checkout may hold part of the history. */
async function onDefaultBranch(sha: string): Promise<boolean> {
  const repository = (await inCheckout('remote', 'get-url', 'origin')).trim();
  const dir = mkdtempSync(join(tmpdir(), 'default-branch-'));
  try {
    return await defaultBranchContains({ repository, key: undefined, dir, sha });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Keep a failed run of a target no deploy recorded: a look never starts a recorded target again. */
function recordFailed(paths: HostPaths, mode: string, target: Target, why: string): void {
  console.error(why);
  const recorder = new RunRecorder({ run: runId(target.sha), environment: mode, target: target.sha, retry: target.retry });
  recorder.finish('failed', why);
  writeRunRecord(paths, recorder.record());
}

/**
 * One look of the host's timer: the environment's target, and its deploy when no run record names it under its retry counter. The
 * target deploys from a git worktree of its own in the state folder, made anew, by the engine that commit installs: the checkout the
 * timer runs from stays as it is, and nothing that lies in it reaches a release.
 *
 * The record of a run is the deploy's own, opened once it holds the host. What comes before leaves none, and the next look tries again:
 * a remote that does not answer, an install that fails, a deploy that finds the host held. Two ends are the look's to record, as a look
 * would meet them again every time: a target the release rule refuses, and a deploy that ends before its record.
 * @returns 0 when it starts nothing, else the exit status of the install or the deploy
 * @throws when git cannot read the remote or the environments file, or a command cannot start
 */
export async function hostTick({ mode }: { mode: Environment }): Promise<number> {
  const paths = hostPaths(deriveInfra(engineConfig).naming.slug);
  const listRemote = async (patterns: string[]) => parseLsRemote(await inCheckout('ls-remote', 'origin', ...patterns));
  // The remote's own answer names the default branch: the checkout's `origin/HEAD` is a local ref no fetch moves.
  const head = (await listRemote(['HEAD'])).find((ref) => ref.ref === 'HEAD')?.sha;
  if (!head) throw new Error('origin names no default branch');
  await inCheckout('fetch', '-q', 'origin', head);
  const line = parseEnvironmentsFile(await environmentsText(head)).get(mode);
  const target = await resolveTarget({ environment: mode, line, listRemote }).catch((error: unknown) => {
    if (error instanceof NoReleaseError) return null;
    throw error;
  });
  if (target === null) {
    console.info('no release yet: starts nothing');
    return 0;
  }
  if (!target) {
    console.info(`no line in ${environmentsFile}: starts nothing`);
    return 0;
  }
  const named = `${target.sha.slice(0, 10)} (${target.source}, retry ${target.retry})`;
  const recorded = readRunRecords(paths);
  const decision = decideScheduledRun(target, recorded);
  if (decision.action === 'none') {
    console.info(`${named}: has run ${decision.record.run}, ${decision.record.outcome}`);
    return 0;
  }
  const holder = lockHolder(paths.lock);
  if (holder !== undefined) {
    console.info(`${named}: a deploy runs as pid ${holder}: starts nothing`);
    return 0;
  }
  await inCheckout('fetch', '-q', 'origin', target.sha);
  if (defaultRule(mode)?.kind === 'releases') {
    const refs = await listRemote(['refs/tags/*']);
    const refusal = await releaseRefusal({ environment: mode, sha: target.sha, refs, onDefaultBranch: () => onDefaultBranch(target.sha) });
    if (refusal) {
      recordFailed(paths, mode, target, refusal);
      return 1;
    }
  }

  console.info(`${named}: deploys`);
  // Twice forced: a look that was killed while git filled the worktree leaves it locked.
  await inCheckout('worktree', 'remove', '-f', '-f', paths.checkout).catch(() => undefined);
  rmSync(paths.checkout, { recursive: true, force: true });
  await inCheckout('worktree', 'add', '-q', '--detach', paths.checkout, target.sha);
  const install = ['pnpm', 'install', '--frozen-lockfile', '--prod', '--filter', '{./cella}...', '--filter', '{./shared}...'] as const;
  const installed = await runInherited(install, paths.checkout);
  if (installed !== 0) return installed;
  const words = ['deploy', '--mode', mode, '--retry', String(target.retry)];
  const exit = await runInherited(engineTaskCommand(paths.checkout, 'host', words), paths.checkout);

  const before = new Set(recorded.map((record) => record.run));
  const made = readRunRecords(paths).find((record) => !before.has(record.run) && record.target === target.sha);
  if (!made) {
    if (exit === hostBusyExit) return 0;
    recordFailed(paths, mode, target, `the deploy of ${target.sha} ended with exit ${exit} before its record`);
  } else if (made.outcome === 'running') {
    // The deploy died: its record keeps the steps it came through.
    const died: RunRecord = { ...made, outcome: 'failed', endedAt: new Date().toISOString(), error: `the deploy ended with exit ${exit}` };
    writeRunRecord(paths, died);
  }
  return exit;
}
