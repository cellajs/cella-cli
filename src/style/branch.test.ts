// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { commitAll, createRepo, exec, write } from '../../tests/helpers/test-env';
import { changedLines, changedLinesFromDiff, onChangedLines } from './branch';

const diff = [
  'diff --git a/docs/a.md b/docs/a.md',
  '--- a/docs/a.md',
  '+++ b/docs/a.md',
  '@@ -3 +3 @@',
  '-line three',
  '+changed line three',
  '@@ -10,2 +11,3 @@',
  '-ten',
  '-eleven',
  '+eleven',
  '+twelve',
  '+thirteen',
  'diff --git a/src/b.ts b/src/b.ts',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -1,0 +2,3 @@',
  '+two',
  '+++ b/not-a-header.md',
  '+four',
  '@@ -9,0 +10 @@',
  '+ten',
].join('\n');

describe('changed lines', () => {
  it('reads the added side of every hunk, one line when the count is absent, an added "++ b/" line included', () => {
    const lines = changedLinesFromDiff(diff);
    expect([...lines.get('docs/a.md')!].sort((a, b) => a - b)).toEqual([3, 11, 12, 13]);
    expect([...lines.get('src/b.ts')!]).toEqual([2, 3, 4, 10]);
  });

  it('keeps a ratcheted finding only on a changed line or in an untracked file, and every other finding', () => {
    const rules = new Set(['consequence-tail']);
    const finding = (file: string, line: number, rule = 'consequence-tail') => ({
      file,
      line,
      column: 1,
      rule,
      message: '',
    });
    const findings = [finding('docs/a.md', 3), finding('docs/a.md', 4), finding('docs/new.md', 9), finding('docs/a.md', 4, 'em-dash')];
    const kept = onChangedLines(findings, rules, changedLinesFromDiff(diff), new Set(['docs/new.md']));
    expect(kept.map(({ file, line, rule }) => `${file}:${line}:${rule}`)).toEqual([
      'docs/a.md:3:consequence-tail',
      'docs/new.md:9:consequence-tail',
      'docs/a.md:4:em-dash',
    ]);
    expect(onChangedLines(findings, rules, null, new Set()).map(({ rule }) => rule)).toEqual(['em-dash']);
  });

  // raak's ci.yml: a comment copied from another job passed locally, where any line upstream's copy holds was dropped,
  // and failed in CI, which has no upstream remote
  it("counts an app's copy of an upstream line and drops a line upstream's copy holds in place", async () => {
    const root = createRepo('style-branch-', { 'ci.yml': 'a\n# shared\nb\n' });
    const upstream = exec('git rev-parse HEAD', root);
    write(root, { 'ci.yml': 'a\nb\n', 'cella/cella.manifest.json': JSON.stringify({ upstream: { commit: upstream } }) });
    const base = commitAll(root, 'base');
    write(root, { 'ci.yml': 'a\n# shared\nb\n# shared\n' });
    const { changed } = await changedLines(root, base, new Set(['ci.yml']));
    expect([...changed.get('ci.yml')!]).toEqual([4]);
  });
});
