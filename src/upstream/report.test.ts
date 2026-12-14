// review status:unreviewed

/**
 * Unit tests for the upgrade report's step formatting: `formatUpstreamCommits` and
 * `formatMergeInProgressDetail`, including the VS Code open-file links for auto-merged files.
 */

import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import { captureInfo, emptySummary, analyzedFile as file } from '../../tests/helpers/test-env';
import type { MergeResult } from './model';
import { findProtectedBehindUpstream, formatMergeInProgressDetail, formatUpstreamCommits, printUpgradeComplete } from './report';

const vscodeFile = 'vscode://file';

describe('formatUpstreamCommits', () => {
  const commit = (hash: string, message: string) => ({ hash: hash.padEnd(40, '0'), message, date: '' });

  it('links the hash and the PR number when upstream is on GitHub', () => {
    const [line] = formatUpstreamCommits(1, [commit('b374861', 'fix: x (#7)')], 'https://github.com/cellajs/cella');

    expect(line).toContain(`https://github.com/cellajs/cella/commit/${'b374861'.padEnd(40, '0')}`);
    expect(line).toContain('https://github.com/cellajs/cella/pull/7');
  });

  it('prints no link escapes without a GitHub URL', () => {
    expect(formatUpstreamCommits(1, [commit('b374861', 'fix: x')]).join('\n')).not.toContain('\x1b]8;;');
  });
});

describe('formatMergeInProgressDetail', () => {
  // git can merge an app's marked import beside the template's: both stand twice and nothing conflicts
  it('lists an auto-merged file with a fork marker apart, with the reason', () => {
    const out = stripVTControlCharacters(formatMergeInProgressDetail(1, ['a.ts', 'b.test.ts'], {}, { markedFiles: ['b.test.ts'] }));
    expect(out).toContain('auto-merged files (1):\n  - a.ts');
    expect(out).toContain('auto-merged files with a fork marker (1):');
    expect(out).toContain('stands twice.\n  - b.test.ts');
  });

  it('links auto-merged files to VS Code from the app path, and prints the bare path without one', () => {
    expect(formatMergeInProgressDetail(1, ['a.ts'], { repoRoot: '/tmp/app' })).toContain(`${vscodeFile}/tmp/app/a.ts`);

    const bare = formatMergeInProgressDetail(1, ['a.ts'], {});
    expect(bare).toContain('  - a.ts');
    expect(bare).not.toContain(vscodeFile);
  });
});

describe('findProtectedBehindUpstream', () => {
  it('selects flagged files and skips managed and generated ones', () => {
    const files = [
      file({ path: 'frontend/src/styling/tailwind.css', status: 'pinned', isPinned: true, upstreamChanged: true }),
      file({ path: 'own/a.ts', status: 'ignored', isIgnored: true, upstreamChanged: true }),
      file({ path: 'package.json', status: 'pinned', isPinned: true, upstreamChanged: true }),
      file({ path: 'sdk/gen/types.gen.ts', status: 'ignored', isIgnored: true, upstreamChanged: true }),
      file({ path: 'ahead.ts', status: 'ahead', isPinned: true }),
      file({ path: 'plain.ts', status: 'behind' }),
    ];
    expect(findProtectedBehindUpstream({ files }).map((f) => f.path)).toEqual(['frontend/src/styling/tailwind.css', 'own/a.ts']);
  });
});

describe('printUpgradeComplete protected conflicts', () => {
  const baseResult = (): MergeResult => ({
    files: [],
    conflicts: [],
    summary: emptySummary(),
  });

  const capture = (result: MergeResult) => captureInfo(() => printUpgradeComplete(result));

  it('counts ignored binaries in one line', () => {
    const result = baseResult();
    const shots = ['public/shot-1.webp', 'public/shot-2.webp'];
    result.files = shots.map((path) => file({ path, status: 'ignored', isIgnored: true, upstreamChanged: true, upstreamBinary: true }));
    result.protectedConflicts = shots;

    const out = capture(result);
    expect(out).toContain('2 ignored binary files, such as public/shot-1.webp');
    expect(out).not.toContain('public/shot-2.webp');
  });
});
