// review:unreviewed

/**
 * E2E tests for upgrade CLI services.
 *
 * These tests create real git repos and run the actual upgrade services
 * to verify end-to-end behavior.
 */
import { execSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAnalyze } from '../../src/upstream/analyze';
import { leftProtection } from '../../src/upstream/classify';
import { gitDiffFile } from '../../src/upstream/diff-page';
import { reviewSections } from '../../src/upstream/review-page';
import { runUpgrade } from '../../src/upstream/upgrade';
import { fetchUpstreamTags, resolveUpstreamCommit } from '../../src/upstream/upstream-ref';
import { commitSquash, git } from '../../src/utils/git';
import {
  buildRuntimeConfig,
  createTestEnv,
  deleteFileAndCommit,
  fetchUpstream,
  fileExists,
  makeCommit,
  readRepoFile,
  renameFileAndCommit,
  type TestEnv,
  tagUpstream,
  upstreamRemote,
} from '../helpers/test-env';

describe('upgrade e2e', () => {
  let env: TestEnv;

  beforeEach(() => {
    env = createTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  /** The release the upgrade recorded in the manifest it staged; null when it followed a branch or a commit. */
  const recordedRelease = () => JSON.parse(readRepoFile(env.repoRoot, 'cella/cella.manifest.json') ?? '{}').upstream?.release;

  /**
   * Commit the staged upgrade. With `squash`, single-parent the way the finishing `cella upgrade` rerun
   * does, so git's native merge-base goes stale; else as a two-parent merge commit.
   */
  async function commitMerge(message: string, { squash = false } = {}): Promise<void> {
    if (squash) {
      await git(['add', '-A'], env.repoRoot);
      await commitSquash(env.repoRoot, message);
    } else {
      execSync(`git add -A && git commit -q --allow-empty -m "${message}"`, { cwd: env.repoRoot });
    }
  }

  describe('analyze', () => {
    it('detects diverged files when both sides modify', async () => {
      // Add file to upstream
      makeCommit(env.upstreamPath, {
        files: { 'shared.ts': '// Upstream version\nexport const source = "upstream";\n' },
        message: 'chore: add shared file',
      });

      // Add same file to app with different content
      makeCommit(env.repoRoot, {
        files: { 'shared.ts': '// App version\nexport const source = "app";\n' },
        message: 'chore: add shared file',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env);

      const result = await runAnalyze(config, {});

      const divergedFile = result.files.find((f) => f.path === 'shared.ts');
      expect(divergedFile).toBeDefined();
      expect(divergedFile?.status).toBe('diverged');
    });

    it('summarizes changed managed files separately from protected files', async () => {
      makeCommit(env.repoRoot, {
        files: {
          'package.json': '{"name": "test-app", "dependencies": {"app-only": "1.0.0"}}\n',
          'pnpm-lock.yaml': 'lockfileVersion: "9.0"\n\npackages:\n  app-only: {}\n',
          'cella/cella.config.ts': 'export default { upstreamUrl: "app" };\n',
          'backend/src/index.ts': '// App custom backend\nexport const backend = "app";\n',
        },
        message: 'chore: customize managed files and backend',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, {
        pinned: ['backend/src/index.ts'],
      });

      const result = await runAnalyze(config, {});

      expect(result.summary.managed).toBe(3);
      expect(result.summary.ahead).toBe(1);
      expect(result.files.find((f) => f.path === 'package.json')?.status).toBe('ahead');
      expect(result.files.find((f) => f.path === 'pnpm-lock.yaml')?.status).toBe('local');
      expect(result.files.find((f) => f.path === 'cella/cella.config.ts')?.status).toBe('local');
    });
  });

  describe('upgrade', () => {
    it('upgrades new files from upstream', async () => {
      // Add new file to upstream
      makeCommit(env.upstreamPath, {
        files: { 'new-feature.ts': '// New feature\nexport const feature = true;\n' },
        message: 'feat: add new feature',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env);

      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(result.summary.identical).toBeGreaterThan(0);
      expect(result.files.find((f) => f.path === 'new-feature.ts')?.status).toBe('behind');
      expect(fileExists(env.repoRoot, 'new-feature.ts')).toBe(true);
      expect(readRepoFile(env.repoRoot, 'new-feature.ts')).toContain('New feature');
    });

    it('preserves pinned files during upgrade', async () => {
      const appContent = '// App custom\nexport const custom = "app";\n';

      // Add file to app first (pinned)
      makeCommit(env.repoRoot, {
        files: { 'custom.ts': appContent },
        message: 'chore: add custom file',
      });

      // Add same file to upstream with different content
      makeCommit(env.upstreamPath, {
        files: { 'custom.ts': '// Upstream version\nexport const custom = "upstream";\n' },
        message: 'chore: add custom file',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, {
        pinned: ['custom.ts'],
      });

      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(result.files.find((f) => f.path === 'custom.ts')?.status).toBe('pinned');
      // App version should be preserved
      expect(readRepoFile(env.repoRoot, 'custom.ts')).toBe(appContent);
    });

    it('--unpinned merges upstream into a pinned file, including a change an earlier upgrade dropped', async () => {
      const styles = (first: string, third: string, fifth: string) => `${first}\nb\n${third}\nd\n${fifth}\n`;
      const pinned = ['styles.css'];

      // Both sides start from the same file.
      makeCommit(env.upstreamPath, { files: { 'styles.css': styles('a', 'c', 'e') }, message: 'feat: styles' });
      fetchUpstream(env.repoRoot);
      execSync(`git merge -q --ff-only ${upstreamRemote}/main`, { cwd: env.repoRoot });

      // The app changes line 1, upstream line 5; a normal upgrade keeps the pinned app file whole.
      makeCommit(env.repoRoot, { files: { 'styles.css': styles('a-app', 'c', 'e') }, message: 'feat: app styles' });
      makeCommit(env.upstreamPath, { files: { 'styles.css': styles('a', 'c', 'e-up') }, message: 'feat: styles 1' });
      fetchUpstream(env.repoRoot);
      await runUpgrade(buildRuntimeConfig(env, { pinned }));
      await commitMerge('chore: upgrade upstream cella', { squash: true });
      expect(readRepoFile(env.repoRoot, 'styles.css')).toBe(styles('a-app', 'c', 'e'));

      // Upstream changes line 3. Analyze shows the file as an ordinary both-changed file under the flag.
      makeCommit(env.upstreamPath, { files: { 'styles.css': styles('a', 'c-up', 'e-up') }, message: 'feat: styles 2' });
      fetchUpstream(env.repoRoot);
      const preview = await runAnalyze(buildRuntimeConfig(env, { pinned, unpinned: true }), {});
      expect(preview.files.find((f) => f.path === 'styles.css')).toMatchObject({ isPinned: false, status: 'diverged' });

      // The merge brings in line 3 and the line 5 change that the first upgrade dropped.
      await runUpgrade(buildRuntimeConfig(env, { pinned, unpinned: true }));
      expect(readRepoFile(env.repoRoot, 'styles.css')).toBe(styles('a-app', 'c-up', 'e-up'));
    });

    it('skips ignored files during upgrade', async () => {
      // Add file in ignored path to upstream
      makeCommit(env.upstreamPath, {
        files: { 'docs/internal.md': '# Internal\nThis should be ignored.\n' },
        message: 'docs: add internal doc',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, {
        ignored: ['docs'],
      });

      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(result.files.find((f) => f.path === 'docs/internal.md')?.status).toBe('ignored');
      // File should NOT be added to app
      expect(fileExists(env.repoRoot, 'docs/internal.md')).toBe(false);
    });

    it('updates modified files from upstream', async () => {
      // Modify existing file in upstream
      makeCommit(env.upstreamPath, {
        files: { 'README.md': '# Updated Readme\nThis is the new version.\n' },
        message: 'docs: update readme',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env);

      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(readRepoFile(env.repoRoot, 'README.md')).toContain('Updated Readme');
    });

    it('handles file deletions from upstream', async () => {
      // Add a file to upstream first
      makeCommit(env.upstreamPath, {
        files: { 'temp.ts': '// Temporary file\n' },
        message: 'chore: add temp file',
      });

      // Upgrade to get the file
      fetchUpstream(env.repoRoot);
      let config = buildRuntimeConfig(env);
      await runUpgrade(config);

      expect(fileExists(env.repoRoot, 'temp.ts')).toBe(true);

      // Complete the merge commit (runUpgrade leaves merge in progress)
      await commitMerge('upgrade: merge upstream');

      // Now delete it in upstream
      deleteFileAndCommit(env.upstreamPath, 'temp.ts', 'chore: remove temp file');

      fetchUpstream(env.repoRoot);
      config = buildRuntimeConfig(env);
      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      // File should be deleted from app
      expect(fileExists(env.repoRoot, 'temp.ts')).toBe(false);
    });

    // raak lost an app-marked file this way: the deletion applied over its own edit, with no conflict
    it('keeps a file the app changed as a conflict when upstream deletes it', async () => {
      makeCommit(env.upstreamPath, { files: { 'temp.ts': '// Temporary file\n' }, message: 'chore: add temp file' });
      fetchUpstream(env.repoRoot);
      await runUpgrade(buildRuntimeConfig(env));
      await commitMerge('upgrade: merge upstream');

      makeCommit(env.repoRoot, { files: { 'temp.ts': '// fork: kept by the app\n' }, message: 'feat: own temp' });
      deleteFileAndCommit(env.upstreamPath, 'temp.ts', 'chore: remove temp file');
      fetchUpstream(env.repoRoot);

      const analysis = await runAnalyze(buildRuntimeConfig(env), {});
      expect(analysis.files.find((file) => file.path === 'temp.ts')?.status).toBe('diverged');

      const result = await runUpgrade(buildRuntimeConfig(env));
      expect(result.conflicts).toContain('temp.ts');
      expect(readRepoFile(env.repoRoot, 'temp.ts')).toBe('// fork: kept by the app\n');
    });

    it('keeps app-deleted files deleted when upstream leaves them unchanged', async () => {
      // README.md exists in the shared base. The app deliberately removes it.
      deleteFileAndCommit(env.repoRoot, 'README.md', 'chore: remove readme in app');
      expect(fileExists(env.repoRoot, 'README.md')).toBe(false);

      // Upstream leaves README.md untouched, so its absence in the app is an app-owned deletion.
      fetchUpstream(env.repoRoot);

      // Analyze: the app's deletion must be classified as 'deleted', not 'behind': otherwise it
      // would be re-added as if upstream introduced a new file, resurfacing on every upgrade.
      const analyzeConfig = buildRuntimeConfig(env);
      const analysis = await runAnalyze(analyzeConfig, {});
      const deletedFile = analysis.files.find((f) => f.path === 'README.md');
      expect(deletedFile).toBeDefined();
      expect(deletedFile?.status).toBe('deleted');

      // Upgrade: the deletion is respected: README.md stays gone.
      const upgradeConfig = buildRuntimeConfig(env);
      const result = await runUpgrade(upgradeConfig);
      expect(result.conflicts).toEqual([]);
      expect(fileExists(env.repoRoot, 'README.md')).toBe(false);
    });

    it.each([
      ['left unchanged', '# Test Repo\n', 'behind'],
      ['changed', '# App readme\n', 'pinned'],
    ])('keeps a pinned file the app %s when upstream deletes it beside other changes', async (_, content, status) => {
      makeCommit(env.repoRoot, { files: { 'README.md': content, 'app.ts': 'app\n' }, message: 'feat: app' });
      makeCommit(env.upstreamPath, { files: { 'util.ts': 'util\n' }, message: 'feat: util' });
      deleteFileAndCommit(env.upstreamPath, 'README.md', 'chore: drop readme');
      fetchUpstream(env.repoRoot);

      const result = await runUpgrade(buildRuntimeConfig(env, { pinned: ['README.md'] }));

      expect(result.files.find((f) => f.path === 'README.md')?.status).toBe(status);
      expect(readRepoFile(env.repoRoot, 'README.md')).toBe(content);
      expect(fileExists(env.repoRoot, 'util.ts')).toBe(true);
    });

    it('handles file renames from upstream with squashed (single-parent) history', async () => {
      // Add a file in a subdirectory to upstream first
      makeCommit(env.upstreamPath, {
        files: { 'old-dir/moved-file.ts': '// File to be moved\nexport const value = 1;\n' },
        message: 'chore: add file in old-dir',
      });

      // Upgrade to get the file
      fetchUpstream(env.repoRoot);
      let config = buildRuntimeConfig(env);
      await runUpgrade(config);

      expect(fileExists(env.repoRoot, 'old-dir/moved-file.ts')).toBe(true);

      await commitMerge('upgrade: squash upstream', { squash: true });

      // Now rename the file in upstream using git mv (single commit, detected as rename)
      renameFileAndCommit(env.upstreamPath, 'old-dir/moved-file.ts', 'new-dir/moved-file.ts', 'refactor: move file to new location');

      fetchUpstream(env.repoRoot);
      config = buildRuntimeConfig(env);
      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      // Old file should be deleted, new file should exist
      expect(fileExists(env.repoRoot, 'old-dir/moved-file.ts')).toBe(false);
      expect(fileExists(env.repoRoot, 'new-dir/moved-file.ts')).toBe(true);

      // Check that the rename was detected in analysis
      const renamedFile = result.files.find((f) => f.path === 'new-dir/moved-file.ts');
      expect(renamedFile).toBeDefined();
      expect(renamedFile?.status).toBe('renamed');
      expect(renamedFile?.renamedFrom).toBe('old-dir/moved-file.ts');
    });

    it.each([
      ['the new path', 'new-dir/texts.json'],
      ['the old path', 'old-dir/texts.json'],
    ])('moves the app copy of an ignored file upstream moves, the config naming %s', async (_, entry) => {
      makeCommit(env.upstreamPath, {
        files: { 'old-dir/texts.json': '{ "a": "template" }\n' },
        message: 'chore: texts',
      });
      fetchUpstream(env.repoRoot);
      await runUpgrade(buildRuntimeConfig(env));
      await commitMerge('upgrade: merge upstream');
      makeCommit(env.repoRoot, { files: { 'old-dir/texts.json': '{ "a": "app" }\n' }, message: 'feat: app texts' });

      renameFileAndCommit(env.upstreamPath, 'old-dir/texts.json', 'new-dir/texts.json', 'refactor: move texts');
      fetchUpstream(env.repoRoot);
      const result = await runUpgrade(buildRuntimeConfig(env, { ignored: [entry] }));

      expect(result.conflicts).toEqual([]);
      expect(fileExists(env.repoRoot, 'old-dir/texts.json')).toBe(false);
      expect(readRepoFile(env.repoRoot, 'new-dir/texts.json')).toBe('{ "a": "app" }\n');
    });
  });

  describe('drifted and local detection', () => {
    it('detects drifted files (app-only modification), and counts none that differs in its review line alone', async () => {
      // Modify an existing file only in app (not pinned, not ignored)
      makeCommit(env.repoRoot, {
        files: {
          'README.md': '# App Customized Readme\n',
          'backend/src/index.ts': `// review:unreviewed\n\n${readRepoFile(env.repoRoot, 'backend/src/index.ts')}`,
          'frontend/src/index.ts': `// reviewers: only legal\n\n${readRepoFile(env.repoRoot, 'frontend/src/index.ts')}`,
        },
        message: 'chore: customize readme in app',
      });

      // Add an unrelated upstream change so there's something to analyze
      makeCommit(env.upstreamPath, {
        files: { 'new-util.ts': '// New util\n' },
        message: 'chore: add util',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env);

      const result = await runAnalyze(config, {});

      const driftedFile = result.files.find((f) => f.path === 'README.md');
      expect(driftedFile).toBeDefined();
      expect(driftedFile?.status).toBe('drifted');
      expect(result.files.find((f) => f.path === 'backend/src/index.ts')?.reviewLineOnly).toBe(true);
      expect(result.summary.drifted).toBe(2);
    });

    it('keeps an app-only file that is a copy of an upstream file at another path', async () => {
      makeCommit(env.repoRoot, { files: { 'docs/readme-copy.md': '# Test Repo\n' }, message: 'docs: readme copy' });
      makeCommit(env.upstreamPath, { files: { 'upstream-util.ts': '// util\n' }, message: 'chore: util' });
      fetchUpstream(env.repoRoot);

      const result = await runUpgrade(buildRuntimeConfig(env));

      expect(result.files.find((f) => f.path === 'docs/readme-copy.md')?.status).toBe('local');
      expect(readRepoFile(env.repoRoot, 'docs/readme-copy.md')).toBe('# Test Repo\n');
    });
  });

  describe('merge conflicts', () => {
    it('keeps the markers of a conflicted file and auto-merges the rest', async () => {
      // Shared multi-line file present at the merge base in BOTH repos.
      const baseLines = `${Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
      makeCommit(env.upstreamPath, { files: { 'shared.ts': baseLines }, message: 'chore: add shared' });

      // Upgrade shared.ts into the app and finalize so it becomes part of the merge base.
      fetchUpstream(env.repoRoot);
      await runUpgrade(buildRuntimeConfig(env));
      await commitMerge('upgrade: shared');

      // Upstream: conflicting README edit + non-overlapping edit at the TOP of shared.ts.
      makeCommit(env.upstreamPath, {
        files: {
          'README.md': '# Upstream Version\nupstream conflict line\n',
          'shared.ts': baseLines.replace('line 1', 'line 1 (upstream)'),
        },
        message: 'feat: upstream changes',
      });

      // App: conflicting README edit + non-overlapping edit at the BOTTOM of shared.ts.
      makeCommit(env.repoRoot, {
        files: {
          'README.md': '# App Version\nfork conflict line\n',
          'shared.ts': baseLines.replace('line 9', 'line 9 (app)'),
        },
        message: 'feat: app changes',
      });

      fetchUpstream(env.repoRoot);
      const result = await runUpgrade(buildRuntimeConfig(env));

      // README conflicts and keeps its markers; shared.ts auto-merges cleanly.
      expect(result.conflicts).toContain('README.md');
      expect(readRepoFile(env.repoRoot, 'README.md')).toContain('<<<<<<<');
      expect(result.autoMergedFiles).toContain('shared.ts');
    });

    it("keeps the app's review line in a file both sides changed, a conflict over that line alone included", async () => {
      const body = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join('\n');
      const file = (mark: string, text = body) => `// review:${mark}\n\n${text}\n`;
      makeCommit(env.upstreamPath, { files: { 'taken.ts': file('unreviewed'), 'both.ts': file('unreviewed') }, message: 'chore: add files' });
      fetchUpstream(env.repoRoot);
      await runUpgrade(buildRuntimeConfig(env));
      await commitMerge('upgrade: files');

      // Upstream stamps both files and edits their top; the app edits their bottom and stamps both.ts its own way
      const upstreamMark = 'reviewed by:upstream-dev (2026-01-01, 0123abcd)';
      const top = body.replace('line 3', 'line 3 (upstream)');
      makeCommit(env.upstreamPath, { files: { 'taken.ts': file(upstreamMark, top), 'both.ts': file(upstreamMark, top) }, message: 'feat: upstream' });
      const bottom = body.replace('line 9', 'line 9 (app)');
      makeCommit(env.repoRoot, {
        files: { 'taken.ts': file('unreviewed', bottom), 'both.ts': file('partly by:app-dev', bottom) },
        message: 'feat: app',
      });

      fetchUpstream(env.repoRoot);
      const result = await runUpgrade(buildRuntimeConfig(env));

      const merged = body.replace('line 3', 'line 3 (upstream)').replace('line 9', 'line 9 (app)');
      expect(readRepoFile(env.repoRoot, 'taken.ts')).toBe(file('unreviewed', merged));
      expect(readRepoFile(env.repoRoot, 'both.ts')).toBe(file('partly by:app-dev', merged));
      expect(result.conflicts).toEqual([]);
    });
  });

  describe('multi-cycle upgrade', () => {
    it('recovers from stale merge-base after squash upgrade', async () => {
      // ── Cycle 1: squash upgrade ──
      makeCommit(env.upstreamPath, {
        files: { 'squash-file.ts': '// Squash v1\nexport const s = 1;\n' },
        message: 'feat: squash cycle 1',
      });

      fetchUpstream(env.repoRoot);
      let config = buildRuntimeConfig(env);
      let result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);

      await commitMerge('upgrade: squash cycle 1', { squash: true });

      // ── Cycle 2: upstream modifies the file ──
      makeCommit(env.upstreamPath, {
        files: { 'squash-file.ts': '// Squash v2\nexport const s = 2;\n' },
        message: 'feat: squash cycle 2',
      });

      fetchUpstream(env.repoRoot);

      // Upgrade should work correctly despite squash history
      config = buildRuntimeConfig(env);
      result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(readRepoFile(env.repoRoot, 'squash-file.ts')).toContain('Squash v2');

      // File should be detected as 'behind' (not 'diverged' which was the old bug)
      const behindFile = result.files.find((f) => f.path === 'squash-file.ts');
      expect(behindFile).toBeDefined();
      expect(behindFile?.status).toBe('behind');
    });
  });

  describe('release tracking', () => {
    it('upgrades to the latest release tag, not the untagged branch tip', async () => {
      // Released change (tagged) followed by an unreleased change (no tag).
      makeCommit(env.upstreamPath, {
        files: { 'released.ts': '// released\nexport const r = 1;\n' },
        message: 'feat: released change',
      });
      tagUpstream(env.upstreamPath, 'v0.1.0');
      makeCommit(env.upstreamPath, {
        files: { 'unreleased.ts': '// unreleased\nexport const u = 1;\n' },
        message: 'feat: unreleased change',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, { track: 'release' });
      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(recordedRelease()).toBe('v0.1.0');
      // Released file is merged; the untagged commit is not pulled in.
      expect(fileExists(env.repoRoot, 'released.ts')).toBe(true);
      expect(fileExists(env.repoRoot, 'unreleased.ts')).toBe(false);
      // The diff hint range ends at the released commit, not the annotated tag object.
      const tagged = result.upstreamCommit?.hash ?? '';
      expect(result.upstreamDiffRange).toMatch(/^[0-9a-f]+\.\.[0-9a-f]+$/);
      expect(tagged.startsWith(result.upstreamDiffRange?.split('..')[1] ?? '-')).toBe(true);
    });

    it('errors when release tracking finds no release tags', async () => {
      makeCommit(env.upstreamPath, {
        files: { 'untagged.ts': '// untagged\nexport const x = 1;\n' },
        message: 'feat: untagged change',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, { track: 'release' });

      await expect(runUpgrade(config)).rejects.toThrow(/no upstream release tags found/);
    });

    it('lets --track branch override release config to follow the untagged tip', async () => {
      // Release-track config, but no release tags exist yet.
      makeCommit(env.upstreamPath, {
        files: { 'tip.ts': '// tip\nexport const t = 1;\n' },
        message: 'feat: untagged tip change',
      });

      fetchUpstream(env.repoRoot);
      const config = buildRuntimeConfig(env, {
        track: 'release',
        trackOverride: 'branch',
      });
      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(recordedRelease()).toBeNull();
      expect(fileExists(env.repoRoot, 'tip.ts')).toBe(true);
    });
  });

  describe('pinned upstream ref (--ref)', () => {
    it('analyzes and upgrades to a pinned commit, not the tip, recorded like branch tracking', async () => {
      const pinned = makeCommit(env.upstreamPath, {
        files: { 'pinned.ts': 'export const p = 1;\n' },
        message: 'feat: pinned change',
      });
      makeCommit(env.upstreamPath, { files: { 'later.ts': 'export const l = 1;\n' }, message: 'feat: later change' });
      fetchUpstream(env.repoRoot);

      // Release tracking without any release: --ref wins, so no "no upstream releases" error
      const ref = pinned.slice(0, 7);
      const analysis = await runAnalyze(buildRuntimeConfig(env, { track: 'release', ref }), {});
      expect(analysis.files.find((f) => f.path === 'pinned.ts')?.status).toBe('behind');
      expect(analysis.files.find((f) => f.path === 'later.ts')).toBeUndefined();

      const result = await runUpgrade(buildRuntimeConfig(env, { track: 'release', ref }));

      expect(result.conflicts).toEqual([]);
      expect(recordedRelease()).toBeNull();
      expect(result.upstreamCommit?.hash).toBe(pinned);
      expect(fileExists(env.repoRoot, 'pinned.ts')).toBe(true);
      expect(fileExists(env.repoRoot, 'later.ts')).toBe(false);
      const manifest = JSON.parse(readRepoFile(env.repoRoot, 'cella/cella.manifest.json') ?? '{}');
      expect(manifest.upstream).toMatchObject({ track: 'branch', commit: pinned, release: null });
    });

    it('upgrades a pinned release tag as that release', async () => {
      makeCommit(env.upstreamPath, { files: { 'one.ts': 'export const o = 1;\n' }, message: 'feat: one' });
      tagUpstream(env.upstreamPath, 'v0.1.0');
      makeCommit(env.upstreamPath, { files: { 'two.ts': 'export const t = 2;\n' }, message: 'feat: two' });
      tagUpstream(env.upstreamPath, 'v0.2.0');
      fetchUpstream(env.repoRoot);

      await runUpgrade(buildRuntimeConfig(env, { ref: 'v0.1.0' }));

      expect(recordedRelease()).toBe('v0.1.0');
      expect(fileExists(env.repoRoot, 'one.ts')).toBe(true);
      expect(fileExists(env.repoRoot, 'two.ts')).toBe(false);
    });

    it('finds a release tag without the v prefix, past tags that are no template release', async () => {
      makeCommit(env.upstreamPath, { files: { 'released.ts': 'export const r = 1;\n' }, message: 'feat: released' });
      tagUpstream(env.upstreamPath, '0.18.1');
      makeCommit(env.upstreamPath, { files: { 'later.ts': 'export const l = 1;\n' }, message: 'feat: later' });
      // git sorts both above every version tag
      tagUpstream(env.upstreamPath, 'create-cella-0.2.3');
      tagUpstream(env.upstreamPath, 'archive/pre-release');
      fetchUpstream(env.repoRoot);

      await runUpgrade(buildRuntimeConfig(env, { track: 'release' }));

      expect(recordedRelease()).toBe('0.18.1');
      expect(fileExists(env.repoRoot, 'released.ts')).toBe(true);
      expect(fileExists(env.repoRoot, 'later.ts')).toBe(false);
    });

    it('upgrades a pinned release tag without the v prefix, published by the tag alone', async () => {
      // A release cut from a branch that never reached main: only the tag publishes its commit
      execSync('git checkout -q -b release', { cwd: env.upstreamPath });
      makeCommit(env.upstreamPath, { files: { 'one.ts': 'export const o = 1;\n' }, message: 'feat: one' });
      tagUpstream(env.upstreamPath, '0.3.0');
      execSync('git checkout -q main', { cwd: env.upstreamPath });
      fetchUpstream(env.repoRoot);

      await runUpgrade(buildRuntimeConfig(env, { ref: '0.3.0' }));

      expect(recordedRelease()).toBe('0.3.0');
      expect(fileExists(env.repoRoot, 'one.ts')).toBe(true);
    });

    it("resolves upstream's tag before the app's own and reports only a plain tag name as a release", async () => {
      makeCommit(env.upstreamPath, { files: { 'one.ts': 'export const o = 1;\n' }, message: 'feat: one' });
      tagUpstream(env.upstreamPath, 'v0.1.0');
      // The app runs its own release-please: same tag name, its own commit
      makeCommit(env.repoRoot, { files: { 'app.ts': 'export const f = 1;\n' }, message: 'feat: app change' });
      execSync('git tag v0.1.0 && git fetch -q --no-tags cella-upstream', { cwd: env.repoRoot });
      await fetchUpstreamTags(env.repoRoot, 'cella-upstream');
      const tagged = execSync('git rev-parse v0.1.0^{commit}', { cwd: env.upstreamPath }).toString().trim();

      expect(await resolveUpstreamCommit(env.repoRoot, 'cella-upstream', 'v0.1.0')).toEqual({
        sha: tagged,
        release: { tag: 'v0.1.0', ref: 'refs/cella-upstream/tags/v0.1.0' },
      });
      expect(await resolveUpstreamCommit(env.repoRoot, 'cella-upstream', 'v0.1.0~1')).toMatchObject({
        release: undefined,
      });
      expect(await resolveUpstreamCommit(env.repoRoot, 'cella-upstream', '--output=x')).toBeNull();
    });

    it("resolves a branch name to upstream's branch, not the app's own", async () => {
      makeCommit(env.repoRoot, { files: { 'app.ts': 'export const f = 1;\n' }, message: 'feat: app change' });
      makeCommit(env.upstreamPath, { files: { 'tip.ts': 'export const t = 1;\n' }, message: 'feat: tip' });
      fetchUpstream(env.repoRoot);

      const result = await runUpgrade(buildRuntimeConfig(env, { ref: 'main' }));

      expect(result.upstreamCommit?.hash).toBe(execSync('git rev-parse main', { cwd: env.upstreamPath }).toString().trim());
      expect(fileExists(env.repoRoot, 'tip.ts')).toBe(true);
    });

    it('rejects a ref that does not resolve, or one upstream never published on its branch or in a release', async () => {
      execSync('git checkout -q -b feature', { cwd: env.upstreamPath });
      makeCommit(env.upstreamPath, { files: { 'wip.ts': 'export const w = 1;\n' }, message: 'feat: wip' });
      execSync('git checkout -q main', { cwd: env.upstreamPath });
      const appCommit = makeCommit(env.repoRoot, {
        files: { 'app.ts': 'export const f = 1;\n' },
        message: 'feat: app change',
      });
      fetchUpstream(env.repoRoot);
      const upgrade = (ref: string) => runUpgrade(buildRuntimeConfig(env, { ref }));

      await expect(upgrade('no-such-ref')).rejects.toThrow(/--ref 'no-such-ref' does not resolve to a commit/);
      await expect(upgrade('feature')).rejects.toThrow(/is not on cella-upstream\/main or in an upstream release/);
      await expect(upgrade(appCommit)).rejects.toThrow(/is not on cella-upstream\/main or in an upstream release/);
      expect(fileExists(env.repoRoot, 'wip.ts')).toBe(false);
    });

    it('rejects an upstream ref behind the last upgrade point instead of staging a revert', async () => {
      makeCommit(env.upstreamPath, { files: { 'version.ts': 'v1\n' }, message: 'feat: v1' });
      tagUpstream(env.upstreamPath, 'v0.1.0');
      makeCommit(env.upstreamPath, { files: { 'version.ts': 'v2\n' }, message: 'feat: v2' });
      fetchUpstream(env.repoRoot);

      // A branch-tracking upgrade moves the upgrade point past the latest release
      await runUpgrade(buildRuntimeConfig(env, { track: 'branch' }));
      await commitMerge('chore: upgrade upstream cella', { squash: true });

      await expect(runUpgrade(buildRuntimeConfig(env, { ref: 'v0.1.0' }))).rejects.toThrow(/Pick a newer --ref/);
      expect(readRepoFile(env.repoRoot, 'version.ts')).toBe('v2\n');
      expect(execSync('git status --porcelain', { cwd: env.repoRoot }).toString()).toBe('');
    });
  });

  describe('files git merges', () => {
    const text = `${Array.from({ length: 10 }, (_, i) => `export const line${i} = ${i};`).join('\n')}\n`;
    const edit = (content: string, line: number, value: string) => content.replace(`line${line} = ${line};`, `line${line} = '${value}';`);

    /** Files both sides start from: committed upstream and fast-forwarded into the app. */
    function share(files: Record<string, string>): void {
      makeCommit(env.upstreamPath, { files, message: 'chore: shared files' });
      fetchUpstream(env.repoRoot);
      execSync('git merge -q --ff-only cella-upstream/main', { cwd: env.repoRoot });
    }
    const commit = (repo: string, command: string) => execSync(`${command} && git add -A && git commit -q -m "chore: change"`, { cwd: repo });
    const upgrade = (options: Parameters<typeof buildRuntimeConfig>[1] = {}) => {
      fetchUpstream(env.repoRoot);
      return runUpgrade(buildRuntimeConfig(env, options));
    };
    const tracked = (path: string) => execSync(`git ls-files -- ${path}`, { cwd: env.repoRoot }).toString();

    it('removes a workspace upstream deleted, its package.json included', async () => {
      share({ 'packages/old/package.json': '{ "name": "old" }\n', 'packages/old/index.ts': 'export {};\n' });
      commit(env.upstreamPath, 'git rm -rq packages/old');

      expect((await upgrade()).conflicts).toEqual([]);
      expect(tracked('packages')).toBe('');
    });

    it('leaves the folder the app put where upstream moved a file away', async () => {
      share({ tool: 'echo tool\n' });
      commit(env.repoRoot, 'git rm -q tool && mkdir tool && printf "export {};\\n" > tool/index.ts');
      commit(env.upstreamPath, 'mkdir -p bin && git mv tool bin/tool');

      await upgrade();
      expect(readRepoFile(env.repoRoot, 'tool/index.ts')).toBe('export {};\n');
    });

    it("keeps a file the app moved beside upstream's copy where upstream moved it elsewhere", async () => {
      share({ 'a.ts': text });
      commit(env.repoRoot, 'git mv a.ts b.ts');
      commit(env.upstreamPath, 'git mv a.ts c.ts');

      expect((await upgrade()).conflicts).toEqual([]);
      expect(tracked('a.ts b.ts c.ts')).toBe('b.ts\nc.ts\n');
    });

    it.each([[[]], [['cfg']]])("never overwrites the app's own file where upstream moves one, pinned %j", async (pinned) => {
      share({ 'cfg/a.ts': text });
      makeCommit(env.repoRoot, { files: { 'shared/a.ts': 'export const own = true;\n' }, message: 'feat: own' });
      commit(env.upstreamPath, 'mkdir -p shared && git mv cfg/a.ts shared/a.ts');

      expect((await upgrade({ pinned })).conflicts).toContain('shared/a.ts');
      expect(readRepoFile(env.repoRoot, 'shared/a.ts')).toContain('export const own = true;');
    });

    it('keeps the edit of a move the app made ahead of upstream', async () => {
      share({ 'a.ts': text });
      commit(env.repoRoot, `git mv a.ts b.ts && printf "export const app = 1;\\n" >> b.ts`);
      commit(env.upstreamPath, 'git mv a.ts b.ts');

      await upgrade();
      expect(readRepoFile(env.repoRoot, 'b.ts')).toBe(`${text}export const app = 1;\n`);
    });

    it("keeps the app's edit to a file upstream moves and edits", async () => {
      share({ 'a.ts': text });
      makeCommit(env.repoRoot, { files: { 'a.ts': edit(text, 0, 'app') }, message: 'feat: app edit' });
      commit(env.upstreamPath, 'git mv a.ts b.ts');
      makeCommit(env.upstreamPath, { files: { 'b.ts': edit(edit(text, 4, 'up'), 8, 'up') }, message: 'feat: edit' });

      expect((await upgrade()).conflicts).toEqual([]);
      expect(tracked('a.ts')).toBe('');
      expect(readRepoFile(env.repoRoot, 'b.ts')).toBe(edit(edit(edit(text, 0, 'app'), 4, 'up'), 8, 'up'));
    });

    it('merges an upstream edit into the file the app moved', async () => {
      share({ 'a.ts': text });
      commit(env.repoRoot, 'git mv a.ts b.ts');
      makeCommit(env.upstreamPath, { files: { 'a.ts': edit(text, 0, 'up') }, message: 'feat: edit' });

      expect((await upgrade()).conflicts).toEqual([]);
      expect(tracked('a.ts')).toBe('');
      expect(readRepoFile(env.repoRoot, 'b.ts')).toBe(edit(text, 0, 'up'));
    });

    it('passes paths with glob characters to git literally', async () => {
      share({ 'r/[ab].ts': 'export const t = 1;\n' });
      makeCommit(env.repoRoot, { files: { 'r/a.ts': 'export const own = 1;\n' }, message: 'feat: own' });
      commit(env.upstreamPath, "git rm -q 'r/[ab].ts'");

      await upgrade();
      expect(tracked('r')).toBe('r/a.ts\n');
    });

    it('keeps a pinned file upstream renames by case alone', async () => {
      share({ 'docs/Guide.md': '# Guide\n' });
      makeCommit(env.repoRoot, { files: { 'docs/Guide.md': '# App guide\n' }, message: 'docs: app guide' });
      commit(env.upstreamPath, 'git mv docs/Guide.md docs/GUIDE.md');

      await upgrade({ pinned: ['docs'] });
      expect(tracked('docs')).toBe('docs/GUIDE.md\n');
      expect(readRepoFile(env.repoRoot, 'docs/GUIDE.md')).toBe('# App guide\n');
    });

    it("brings upstream's copy of a file it moved out of an ignored folder, and leaves the app's edited copy to port", async () => {
      const [old, next] = ['shared/config/transloadit-config.ts', 'shared/src/upload-templates.ts'];
      share({ 'shared/config/config.default.ts': 'export {};\n', [old]: text, 'shared/config/plain.ts': text.replaceAll('line', 'plain') });
      makeCommit(env.repoRoot, { files: { [old]: edit(text, 0, 'app') }, message: 'feat: app templates' });
      commit(env.upstreamPath, `mkdir -p shared/src && git mv ${old} ${next} && git mv shared/config/plain.ts shared/src/plain.ts`);
      makeCommit(env.upstreamPath, { files: { [next]: edit(text, 8, 'up') }, message: 'feat: new upload template' });

      const result = await upgrade({ ignored: ['shared/config'] });
      expect(result.conflicts).toEqual([]);
      expect(readRepoFile(env.repoRoot, next)).toBe(edit(text, 8, 'up'));
      expect(readRepoFile(env.repoRoot, old)).toBe(edit(text, 0, 'app'));
      expect(tracked('shared/config/plain.ts shared/src/plain.ts')).toBe('shared/src/plain.ts\n');
      expect(leftProtection(result.files)).toEqual([
        { from: 'shared/config/plain.ts', to: 'shared/src/plain.ts', outcome: 'arrives', stays: false },
        { from: old, to: next, outcome: 'arrives', stays: true },
      ]);
    });

    it('leaves an ignored folder as the app has it where both sides renamed a baseline in it, and an app file where it is', async () => {
      const [migration, snapshot] = [text, text.replaceAll('line', 'column')];
      const baseline = (name: string) => [`backend/drizzle/${name}/migration.sql`, `backend/drizzle/${name}/snapshot.json`];
      const [baseFiles, appFiles, upstreamFiles] = ['2026_init', '2026_app', '2027_init'].map(baseline);
      share({ [baseFiles[0]]: migration, [baseFiles[1]]: snapshot, 'legal/terms.ts': text.replaceAll('line', 'term') });
      commit(env.repoRoot, 'git mv backend/drizzle/2026_init backend/drizzle/2026_app');
      makeCommit(env.repoRoot, {
        files: {
          [appFiles[0]]: edit(migration, 2, 'app'),
          [appFiles[1]]: snapshot.replace('column2', 'app'),
          'legal/own.ts': 'export const own = 1;\n',
        },
        message: 'feat: app baseline',
      });
      commit(env.upstreamPath, 'git mv backend/drizzle/2026_init backend/drizzle/2027_init && mkdir marketing && git mv legal marketing/legal');
      makeCommit(env.upstreamPath, {
        files: { [upstreamFiles[0]]: edit(migration, 2, 'up'), [upstreamFiles[1]]: snapshot.replace('column2', 'up') },
        message: 'feat: new baseline',
      });

      expect((await upgrade({ ignored: ['backend/drizzle', 'marketing'] })).conflicts).toEqual([]);
      expect(execSync('git diff HEAD --stat -- backend/drizzle', { cwd: env.repoRoot }).toString()).toBe('');
      expect(tracked('legal marketing')).toBe('legal/own.ts\nmarketing/legal/terms.ts\n');
      expect(readRepoFile(env.repoRoot, 'legal/own.ts')).toBe('export const own = 1;\n');
    });

    it('leaves a line both sides changed as a conflict of three versions at the path upstream moved the file to, and an app file at its own', async () => {
      share({ 'lib/a.ts': text });
      makeCommit(env.repoRoot, { files: { 'lib/a.ts': edit(text, 0, 'app'), 'lib/own.ts': 'export {};\n' }, message: 'feat: app edit' });
      commit(env.upstreamPath, 'git mv lib pkg');
      makeCommit(env.upstreamPath, { files: { 'pkg/a.ts': edit(text, 0, 'up') }, message: 'feat: edit' });

      expect((await upgrade()).conflicts).toEqual(['pkg/a.ts']);
      const stages = [1, 2, 3].map((stage) => execSync(`git show :${stage}:pkg/a.ts`, { cwd: env.repoRoot }).toString());
      expect(stages).toEqual([text, edit(text, 0, 'app'), edit(text, 0, 'up')]);
      expect(readRepoFile(env.repoRoot, 'pkg/a.ts')).toMatch(
        /^<<<<<<< HEAD:lib\/a\.ts\n.*'app';\n=======\n.*'up';\n>>>>>>> cella-upstream\/main:pkg\/a\.ts\n/,
      );
      expect(readRepoFile(env.repoRoot, 'lib/a.ts')).toBeNull();
      expect(tracked('lib')).toBe('lib/own.ts\n');
    });

    it('merges an upstream edit into the file the app moved to a folder upstream renames, whatever git is set to', async () => {
      const long = text + text.replaceAll('line', 'more');
      share({ 'src/t.ts': long, 'lib/a.ts': text.replaceAll('line', 'lib') });
      commit(env.repoRoot, 'git config merge.directoryRenames true && git mv src/t.ts lib/é.ts');
      makeCommit(env.repoRoot, { files: { 'lib/é.ts': edit(long, 0, 'app') }, message: 'feat: app edit' });
      commit(env.upstreamPath, 'mkdir vendor && git mv lib vendor/lib');
      makeCommit(env.upstreamPath, { files: { 'src/t.ts': edit(long, 8, 'up') }, message: 'feat: edit' });

      const { conflicts, autoMergedFiles } = await upgrade({ ignored: ['vendor'] });
      expect({ conflicts, autoMergedFiles }).toEqual({ conflicts: [], autoMergedFiles: ['lib/é.ts'] });
      expect(readRepoFile(env.repoRoot, 'lib/é.ts')).toBe(edit(edit(long, 0, 'app'), 8, 'up'));
      expect(tracked('src')).toBe('');
    });

    it('leaves the edit to a file upstream moves and rewrites in one commit as a conflict at the old path', async () => {
      const long = text + text.replaceAll('line', 'more');
      const rewritten = long.replaceAll(/more[0-6] = \d/g, 'fresh = null');
      share({ 'lib/t.ts': long });
      makeCommit(env.repoRoot, { files: { 'lib/t.ts': edit(long, 0, 'app') }, message: 'feat: app edit' });
      execSync('git rm -q lib/t.ts', { cwd: env.upstreamPath });
      makeCommit(env.upstreamPath, { files: { 'pkg/t.ts': rewritten }, message: 'refactor: move and rewrite' });

      expect((await upgrade()).conflicts).toEqual(['lib/t.ts']);
      expect(readRepoFile(env.repoRoot, 'lib/t.ts')).toBe(edit(long, 0, 'app'));
      expect(readRepoFile(env.repoRoot, 'pkg/t.ts')).toBe(rewritten);
    });

    it("merges the app's edit into a file upstream renames by case alone", async () => {
      share({ 'docs/Guide.md': text });
      makeCommit(env.repoRoot, { files: { 'docs/Guide.md': edit(text, 0, 'app') }, message: 'docs: app guide' });
      commit(env.upstreamPath, 'git mv docs/Guide.md docs/GUIDE.md');
      makeCommit(env.upstreamPath, { files: { 'docs/GUIDE.md': edit(text, 8, 'up') }, message: 'docs: guide' });

      expect((await upgrade()).conflicts).toEqual([]);
      expect(readdirSync(join(env.repoRoot, 'docs'))).toEqual(['GUIDE.md']);
      expect(tracked('docs')).toBe('docs/GUIDE.md\n');
      expect(readRepoFile(env.repoRoot, 'docs/GUIDE.md')).toBe(edit(edit(text, 0, 'app'), 8, 'up'));
    });

    it("keeps the app's file and folder in an ignored path where upstream moves files to their names, and lists those", async () => {
      share({ 'lib/x.ts': text, 'lib/y.ts': text.replaceAll('line', 'other') });
      makeCommit(env.repoRoot, { files: { 'own/tool': 'own file\n', 'own/kit/m.ts': 'export {};\n' }, message: 'feat: own' });
      commit(env.upstreamPath, 'mkdir -p own/tool && git mv lib/x.ts own/tool/x.ts && git mv lib/y.ts own/kit');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      expect((await upgrade({ ignored: ['own'] })).conflicts).toEqual([]);
      const printed = info.mock.calls.flat().join('\n');
      info.mockRestore();
      expect(execSync('git diff HEAD --stat -- own', { cwd: env.repoRoot }).toString()).toBe('');
      expect(tracked('own')).toBe('own/kit/m.ts\nown/tool\n');
      expect(printed).toMatch(/not arrived.*2 files.*\n.*own\/kit · .*own\/kit\/m\.ts\n.*own\/tool\/x\.ts · .*own\/tool\n/);
      expect(printed).not.toContain('not kept');
    });

    it('merges no edit into an unrelated file at a path the edited one had before upstream deleted it', async () => {
      const [other, unrelated] = ['other', 'unrelated'].map((name) => text.replaceAll('line', name));
      share({ 'm/a.ts': text, 'm/c.ts': other });
      makeCommit(env.repoRoot, { files: { 'm/a.ts': edit(text, 0, 'app'), 'm/c.ts': `${other}app\n` }, message: 'feat: app edits' });
      commit(env.upstreamPath, 'git mv m/a.ts m/b.ts');
      commit(env.upstreamPath, 'git rm -q m/b.ts m/c.ts');
      makeCommit(env.upstreamPath, { files: { 'm/b.ts': unrelated, 'm/c.ts': unrelated.toUpperCase() }, message: 'feat: other files' });
      commit(env.upstreamPath, 'git mv m/c.ts m/d.ts');

      expect((await upgrade()).conflicts).toEqual(['m/a.ts', 'm/c.ts']);
      expect(['m/a.ts', 'm/b.ts', 'm/d.ts'].map((path) => readRepoFile(env.repoRoot, path))).toEqual([
        edit(text, 0, 'app'),
        unrelated,
        unrelated.toUpperCase(),
      ]);
    });

    it('merges no edit into a file upstream moved and then replaced with an unrelated one', async () => {
      const [unread, read] = ['// review:unreviewed\n\n', '// review:scanned by:app-dev (2026-12-01, 1a2b3c4d)\n\n'];
      const own = `${read}${text}export function app() {}\n`;
      const unrelated = `${unread}${text.replaceAll(/line[0-8] = \d/g, 'fresh = null')}`;
      share({ 'm/a.ts': unread + text });
      makeCommit(env.repoRoot, { files: { 'm/a.ts': own }, message: 'feat: app function' });
      commit(env.upstreamPath, 'git mv m/a.ts m/b.ts');
      makeCommit(env.upstreamPath, { files: { 'm/b.ts': unrelated }, message: 'refactor: replace' });

      expect((await upgrade()).conflicts).toEqual(['m/a.ts']);
      expect(readRepoFile(env.repoRoot, 'm/a.ts')).toBe(own);
      expect(readRepoFile(env.repoRoot, 'm/b.ts')).toBe(unrelated);
    });

    it('lists a pinned file whose folder upstream replaced with a file', async () => {
      share({ 'bin/run.ts': text });
      commit(env.upstreamPath, 'git rm -q bin/run.ts && echo run > bin');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      await upgrade({ pinned: ['bin/run.ts'] });
      const printed = info.mock.calls.flat().join('\n');
      info.mockRestore();
      expect(tracked('bin')).toBe('bin\n');
      expect(printed).toMatch(/not kept.*\n.*bin\/run\.ts/);
    });

    it('restores protected files when upstream turns a file into a folder', async () => {
      share({ tool: 'echo tool\n', 'own/a.ts': 'base\n' });
      makeCommit(env.repoRoot, { files: { 'own/a.ts': 'app\n' }, message: 'feat: own' });
      commit(env.upstreamPath, 'git rm -q tool && mkdir tool && printf "export {};\\n" > tool/index.ts');
      makeCommit(env.upstreamPath, { files: { 'own/a.ts': 'upstream\n' }, message: 'feat: own' });

      await upgrade({ ignored: ['own'] });
      expect(readRepoFile(env.repoRoot, 'own/a.ts')).toBe('app\n');
      expect(readRepoFile(env.repoRoot, 'tool/index.ts')).toBe('export {};\n');
    });
  });

  describe('upstream changes the upgrade never brings in', () => {
    /** Upstream upgrade config with the given pinned entries (a comment inside the array on purpose). */
    const upstreamConfig = (pinned: string[]) =>
      `export default defineConfig({\n  upstreamUrl: 'x',\n  ignored: ['shared/config'],\n  pinned: [\n` +
      `    // app-owned seams\n${pinned.map((entry) => `    '${entry}',\n`).join('')}  ],\n});\n`;

    /** Base both sides share: upstream config + an ignored config folder, fast-forwarded into the app. */
    async function setupBase(): Promise<void> {
      makeCommit(env.upstreamPath, {
        files: {
          'cella/cella.config.ts': upstreamConfig(['a.ts']),
          'shared/config/default.ts': 'export const config = { a: 1 };\n',
        },
        message: 'chore: add upgrade config',
      });
      fetchUpstream(env.repoRoot);
      execSync('git merge -q --ff-only cella-upstream/main', { cwd: env.repoRoot });

      makeCommit(env.upstreamPath, {
        files: {
          'cella/cella.config.ts': upstreamConfig(['a.ts', 'backend/src/bundle-config.ts']),
          'shared/config/default.ts': 'export const config = { a: 1, newKey: true };\n',
          'shared/config/staging.ts': 'export const staging = {};\n',
        },
        message: 'feat: new config key and pin',
      });
      fetchUpstream(env.repoRoot);
    }

    it('analyze --json flags the files and carries the override changes on the upgrade config', async () => {
      await setupBase();
      const config = buildRuntimeConfig(env, { pinned: ['a.ts'], ignored: ['shared/config'] });

      const chunks: string[] = [];
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });
      try {
        await runAnalyze(config, { json: true });
      } finally {
        write.mockRestore();
        info.mockRestore();
      }

      const out = JSON.parse(chunks.join('')) as Array<Record<string, unknown>>;
      const byPath = new Map(out.map((entry) => [entry.path, entry]));
      expect(byPath.get('shared/config/staging.ts')).toMatchObject({ status: 'ignored', upstreamOnly: true });
      expect(byPath.get('shared/config/default.ts')).toMatchObject({ upstreamOnly: true, upstreamOverrides: null });
      expect(byPath.get('cella/cella.config.ts')?.upstreamOverrides).toEqual({
        pinned: { added: ['backend/src/bundle-config.ts'], removed: [] },
        ignored: { added: [], removed: [] },
      });
    });

    it('upgrade --keep-config merges, reports the same and leaves the app config and ignored files alone', async () => {
      await setupBase();
      const config = buildRuntimeConfig(env, {
        pinned: ['a.ts'],
        ignored: ['shared/config'],
        keepConfig: true,
      });

      const result = await runUpgrade(config);

      expect(result.conflicts).toEqual([]);
      expect(result.upstreamOverrides?.type).toBe('changes');
      expect(result.ignoredUpstreamChanges?.map((group) => group.entry)).toEqual(['shared/config']);
      expect(readRepoFile(env.repoRoot, 'cella/cella.config.ts')).not.toContain('bundle-config');
      expect(readRepoFile(env.repoRoot, 'shared/config/default.ts')).not.toContain('newKey');
      expect(fileExists(env.repoRoot, 'shared/config/staging.ts')).toBe(false);
    });

    it('lists protected files both sides changed, diffed over a range that shows only upstream changes', async () => {
      await setupBase();
      // The app changed an ignored config file and a pinned file that upstream changes too
      makeCommit(env.upstreamPath, {
        files: { 'backend/src/index.ts': '// Backend entry\nexport const backend = "upstream";\n' },
        message: 'feat: upstream backend',
      });
      makeCommit(env.repoRoot, {
        files: {
          'shared/config/default.ts': 'export const config = { a: 1, forkKey: true };\n',
          'backend/src/index.ts': '// Backend entry\nexport const backend = "app";\n',
        },
        message: 'feat: app config and backend',
      });
      fetchUpstream(env.repoRoot);
      const options = { pinned: ['a.ts', 'backend/src'], ignored: ['shared/config'], keepConfig: true };
      const dropped = ['backend/src/index.ts', 'shared/config/default.ts'];

      const analysis = await runAnalyze(buildRuntimeConfig(env, { ...options }), {});
      expect(analysis.protectedConflicts?.sort()).toEqual(dropped);

      const result = await runUpgrade(buildRuntimeConfig(env, { ...options }));
      const [section] = reviewSections(result, 'upgrade');
      expect(section.paths.sort()).toEqual(dropped);

      // The review page's diff: upstream's side since the last upgrade, without the app's own changes
      const diff = await gitDiffFile(env.repoRoot, section.range, 'shared/config/default.ts');
      expect(diff).toContain('+export const config = { a: 1, newKey: true };');
      expect(diff).not.toContain('forkKey');
    });
  });
});
