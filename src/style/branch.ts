// review status:unreviewed

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readManifest } from '../upstream/upgrade-point';
import { git, maxBuffer, revParse } from '../utils/git';
import { parseUnifiedDiff } from '../utils/unified-diff';
import type { Finding } from './rule';

/** What a branch changes against its base: every changed path, the paths it adds, and its commit messages. */
export interface BranchChanges {
  changed: string[];
  added: string[];
  messages: string;
}

/** Git in the repository, printing a non-ASCII path as is: the rules look paths up by their name on disk. */
const run = (root: string, ...args: string[]) => git(['-c', 'core.quotePath=false', ...args], root);

/** The branch's changes since `base`, uncommitted and untracked files included. */
export async function branchChanges(root: string, base: string): Promise<BranchChanges> {
  const untracked = await run(root, 'ls-files', '-o', '--exclude-standard');
  const paths = (diff: string) => `${diff}\n${untracked}`.split('\n').filter(Boolean);
  return {
    changed: paths(await run(root, 'diff', '--name-only', base)),
    added: paths(await run(root, 'diff', '--name-only', '--no-renames', '--diff-filter=A', base)),
    messages: await run(root, 'log', '--format=%B', `${base}..HEAD`),
  };
}

/** The lines of each file a zero-context diff adds or changes, from the `+` side of its hunks. */
export function changedLinesFromDiff(diff: string): Map<string, Set<number>> {
  const lines = new Map<string, Set<number>>();
  for (const { newPath, hunks } of parseUnifiedDiff(diff)) {
    if (!newPath || hunks.length === 0) continue;
    const set = lines.get(newPath) ?? new Set<number>();
    for (const { newStart, newCount } of hunks) for (let i = 0; i < newCount; i++) set.add(newStart + i);
    lines.set(newPath, set);
  }
  return lines;
}

/**
 * Upstream's copy of `file` at `commit`: from the object store when it holds the commit, else from GitHub's raw files of
 * `repo`, which a CI checkout without the upstream remote reaches. Null when upstream has no such file or neither
 * source answers.
 */
async function upstreamCopy(root: string, commit: string, local: boolean, repo: string | undefined, file: string): Promise<string | null> {
  if (local) {
    const show = spawnSync('git', ['cat-file', 'blob', `${commit}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer });
    return show.status === 0 ? show.stdout : null;
  }
  if (!repo) return null;
  const url = `https://raw.githubusercontent.com/${repo}/${commit}/${file.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return response?.ok ? response.text() : null;
}

/** The lines of `file` a zero-context diff of `theirs` against it adds. */
function linesAddedTo(root: string, file: string, theirs: string): Set<number> {
  const dir = mkdtempSync(join(tmpdir(), 'cella-style-'));
  try {
    writeFileSync(join(dir, 'upstream'), theirs);
    // `--no-index` exits 1 on a difference: spawnSync keeps the diff whatever the status
    const { stdout } = spawnSync('git', ['diff', '--no-index', '--unified=0', '--no-color', join(dir, 'upstream'), file], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer,
    });
    const hunks = parseUnifiedDiff(stdout)[0]?.hunks ?? [];
    return new Set(hunks.flatMap(({ newStart, newCount }) => Array.from({ length: newCount }, (_, i) => newStart + i)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The `+` lines of the branch's diff since `base`, working tree included, and the untracked files. In an app (it has an
 * upgrade manifest), a line of `files` is upstream's when a diff of upstream's copy at the manifest's upstream commit
 * against the file does not add it. An upgrade's own lines then do not count, and an app's copy of an upstream line does.
 */
export async function changedLines(
  root: string,
  base: string,
  files: Set<string>,
): Promise<{ changed: Map<string, Set<number>>; untracked: Set<string> }> {
  const untracked = new Set((await run(root, 'ls-files', '-o', '--exclude-standard')).split('\n').filter(Boolean));
  const changed = changedLinesFromDiff(await run(root, 'diff', '--unified=0', '--no-color', base));
  const upstream = (await readManifest(root))?.upstream;
  if (!upstream) return { changed, untracked };
  const local = (await revParse(root, `${upstream.commit}^{commit}`)) !== null;
  for (const file of files) {
    const lines = changed.get(file);
    const theirs = lines ? await upstreamCopy(root, upstream.commit, local, upstream.repo, file) : null;
    if (!lines || theirs === null) continue;
    const ours = linesAddedTo(root, file, theirs);
    for (const line of lines) if (!ours.has(line)) lines.delete(line);
  }
  return { changed, untracked };
}

/**
 * Keeps a finding of a changed-line rule only on a line the branch changed; an untracked file counts whole, and a
 * finding of any other rule passes. Without a base (`changed` is null) the changed-line rules report nothing.
 */
export function onChangedLines(findings: Finding[], rules: Set<string>, changed: Map<string, Set<number>> | null, untracked: Set<string>): Finding[] {
  return findings.filter((finding) => {
    if (!rules.has(finding.rule)) return true;
    if (changed === null) return false;
    if (untracked.has(finding.file)) return true;
    return finding.line !== undefined && (changed.get(finding.file)?.has(finding.line) ?? false);
  });
}
