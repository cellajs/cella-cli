// review status:unreviewed

/**
 * E2E tests for upstream alignments: the upgrade keeps `cella/alignments/` out of the app, records
 * the alignments that arrive as pending, and `cella align mark` records their outcome.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAlign } from '../../src/upstream/align';
import { runAnalyze } from '../../src/upstream/analyze';
import { runUpgrade, runUpgradeCommand } from '../../src/upstream/upgrade';
import {
  buildRuntimeConfig,
  createTestEnv,
  deleteFileAndCommit,
  fetchUpstream,
  fileExists,
  makeCommit,
  readRepoFile,
  resetApp,
  type TestEnv,
} from '../helpers/test-env';

// The full `runUpgradeCommand` flow runs `pnpm install` + `pnpm check` before it commits, and asks for `gh`
vi.mock('node:child_process', async (importOriginal) => {
  const { mockPnpmAndGh } = await import('../helpers/mock-pnpm-gh');
  return mockPnpmAndGh(await importOriginal<typeof import('node:child_process')>());
});

const readme = (title: string) => `---\nbreaking: true\nclientCacheBump: false\ncaughtBy: compiler\n---\n\n# ${title}\n\nWhat the app changes.\n`;
const oldId = '20260101T0000-old-alignment';
const newId = '20260102T0000-new-alignment';

function pending(repoRoot: string): unknown {
  const raw = readRepoFile(repoRoot, 'cella/cella.alignments.json');
  return raw === null ? null : JSON.parse(raw);
}

describe('alignments e2e', () => {
  let env: TestEnv;

  beforeEach(() => {
    env = createTestEnv();
  });

  afterEach(() => {
    resetApp(env.repoRoot);
    env.cleanup();
  });

  it('records arriving alignments as pending and never brings the folder in', async () => {
    makeCommit(env.upstreamPath, {
      files: {
        [`cella/alignments/${newId}/README.md`]: readme('New alignment'),
        'feature.ts': 'export const f = 1;\n',
      },
      message: 'feat: new alignment',
    });

    fetchUpstream(env.repoRoot);
    const result = await runUpgrade(buildRuntimeConfig(env));

    expect(fileExists(env.repoRoot, 'feature.ts')).toBe(true);
    expect(fileExists(env.repoRoot, 'cella/alignments')).toBe(false);
    expect(pending(env.repoRoot)).toEqual({ pending: [newId], marks: {} });
    expect(result.alignments).toEqual({ total: 1, arrived: [newId], open: [newId] });
  });

  it('removes the copy when the upgrade stops at conflicts, and the rerun keeps it gone', async () => {
    const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: env.repoRoot, encoding: 'utf8' }).trim();
    const lines: string[] = [];
    const info = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const printed = () => stripVTControlCharacters(lines.splice(0).join('\n'));

    // An older upgrade brought the whole folder in
    makeCommit(env.upstreamPath, {
      files: {
        'cella/alignments/README.md': '# Alignments\n',
        [`cella/alignments/${oldId}/README.md`]: '# Old alignment\n\nWhat the app changes.\n',
        [`cella/alignments/${oldId}/codemod.ts`]: 'export const codemod = 1;\n',
      },
      message: 'feat: old alignment',
    });
    fetchUpstream(env.repoRoot);
    git('merge --ff-only cella-upstream/main');
    // The test app is a clone of upstream: without this its trunk tracks upstream and fast-forwards to it
    git('branch --unset-upstream main');
    makeCommit(env.repoRoot, {
      files: { 'README.md': '# App readme\n' },
      message: 'chore: own readme',
    });

    // Upstream, in the upgrade range: changes existing alignment files, deletes one, adds an alignment, and conflicts elsewhere
    makeCommit(env.upstreamPath, {
      files: {
        'cella/alignments/README.md': '# Alignments\n\nAlignments stay upstream.\n',
        [`cella/alignments/${oldId}/README.md`]: readme('Old alignment'),
        [`cella/alignments/${newId}/README.md`]: readme('New alignment'),
        [`cella/alignments/${newId}/codemod.ts`]: 'export const codemod = 2;\n',
        'README.md': '# Upstream readme\n',
      },
      message: 'feat: new alignment, frontmatter on the old one',
    });
    deleteFileAndCommit(env.upstreamPath, `cella/alignments/${oldId}/codemod.ts`, 'chore: drop old codemod');

    try {
      // First run: stops at the conflict, with the folder already gone
      await runUpgradeCommand(buildRuntimeConfig(env));

      const branch = git('rev-parse --abbrev-ref HEAD');
      expect(branch).toMatch(/^cella\/upgrade\//);
      expect(git('diff --name-only --diff-filter=U')).toBe('README.md');
      expect(fileExists(env.repoRoot, 'cella/alignments')).toBe(false);
      expect(git('ls-files cella/alignments')).toBe('');
      expect(pending(env.repoRoot)).toEqual({ pending: [newId], marks: {} });
      // It ends on what to do: resolve the conflict, let a rerun commit, and the alignment that arrived
      const stopped = printed();
      expect(stopped).toMatch(/next steps\n─+\n\n {2}1 resolve {2}1 conflict in your editor, then stage them\n {13}README\.md\n/);
      expect(stopped).toMatch(/ {2}2 finish {3}pnpm cella upgrade\n/);
      expect(stopped).toMatch(/ {2}\d align {4}1 alignment open · 1 arrived with this upgrade\n/);
      expect(stopped).toContain('○ New alignment · codemod · breaking · caught by compiler');
      expect(stopped).toContain(`  id ${newId}`);

      // Finishing rerun: commits the resolved merge, and the folder stays gone
      fs.writeFileSync(path.join(env.repoRoot, 'README.md'), '# App readme\n');
      git('add README.md');
      await runUpgradeCommand(buildRuntimeConfig(env));

      expect(git('rev-parse --abbrev-ref HEAD')).toBe(branch);
      expect(git('log -1 --format=%s')).toMatch(/^chore: upgrade cella to/);
      // The commit stop: triage, the open alignment once, and the ship rerun
      const committed = printed();
      expect(committed).toMatch(/✓ committed {2}chore: upgrade cella to/);
      expect(committed).toMatch(/ {2}\d triage {3}pnpm cella analyze\n/);
      expect(committed).toMatch(/ {2}\d align {4}1 alignment open\n/);
      expect(committed).toMatch(/ {2}\d ship {5}pnpm cella upgrade\n/);
      expect(committed.match(/New alignment/g)).toHaveLength(1);
      expect(committed).not.toContain('alignments:');
      expect(git('status --porcelain')).toBe('');
      expect(git('ls-tree -r --name-only HEAD -- cella/alignments')).toBe('');
      expect(fileExists(env.repoRoot, 'cella/alignments')).toBe(false);
      expect(JSON.parse(git('show HEAD:cella/cella.alignments.json'))).toEqual({ pending: [newId], marks: {} });
    } finally {
      info.mockRestore();
    }
  });

  it('reports arriving alignments in analyze without writing anything', async () => {
    makeCommit(env.upstreamPath, {
      files: { [`cella/alignments/${newId}/README.md`]: readme('New alignment') },
      message: 'feat: new alignment',
    });
    fetchUpstream(env.repoRoot);

    const lines: string[] = [];
    const info = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const result = await runAnalyze(buildRuntimeConfig(env)).finally(() => info.mockRestore());

    expect(result.alignments).toEqual({ total: 1, arrived: [newId], open: [] });
    expect(pending(env.repoRoot)).toBeNull();
    // Arriving, not open: `pnpm cella align` lists it only once the upgrade lands
    const out = stripVTControlCharacters(lines.join('\n'));
    expect(out).toContain('○ New alignment · manual · breaking · caught by compiler');
    expect(out).toContain('after the upgrade: pnpm cella align');
    // Only the alignment changed upstream: the upgrade still records it and moves the upgrade point
    expect(out).toMatch(/ {2}1 upgrade {2}pnpm cella upgrade\n {13}merges on a fresh branch and stops for review · no file changes\n/);
    expect(out).toMatch(/ {2}2 align {4}1 alignment arrives with this upgrade\n/);
  });

  it('records a mark with its outcome beside the pending list', async () => {
    makeCommit(env.upstreamPath, {
      files: { [`cella/alignments/${newId}/README.md`]: readme('New alignment') },
      message: 'feat: new alignment',
    });
    fetchUpstream(env.repoRoot);
    await runUpgrade(buildRuntimeConfig(env));

    await runAlign(buildRuntimeConfig(env), { job: 'mark', ids: [newId], outcome: ['code', 'owed'], missed: 'the seed' });

    // A CLI before marks reads `pending` alone
    expect(pending(env.repoRoot)).toEqual({ pending: [], marks: { [newId]: { outcome: ['code', 'owed'], missed: 'the seed' } } });
  });
});
