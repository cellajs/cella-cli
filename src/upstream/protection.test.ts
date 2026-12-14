// review status:unreviewed

/**
 * Unit tests for override matching utilities.
 *
 * Tests isIgnored, isPinned and isHeldPin with the
 * shared path-or-folder-prefix model, the grouping of protected paths by entry, and the config
 * validation warnings.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, deleteFileAndCommit, fetchUpstream, makeCommit, type TestEnv } from '../../tests/helpers/test-env';
import type { CellaCliConfig } from '../config/types';
import { configFile } from './managed-files';
import { isHeldPin, isIgnored, isPinned, validateOverrides } from './protection';

/** Helper to build a minimal config with the given pinned and ignored entries */
function buildConfig({ pinned = [], ignored = [] }: { pinned?: string[]; ignored?: string[] }): CellaCliConfig {
  return { upstreamUrl: 'test', upstreamBranch: 'main', pinned, ignored };
}

describe('overrides', () => {
  const config = buildConfig({
    pinned: ['backend/src/modules.ts', 'backend/src/listed.app.ts', 'frontend/src/modules/home/'],
    ignored: ['docs', 'README.md'],
  });

  // One row per rule: a prefix-only path misses, an `.app.` name pins without holding upstream back while `app-nav.tsx`
  // stays the template's, and generated output and managed files need no entry where migrations do
  it.each([
    ['docs/api/ref.md', { ignored: true, pinned: false, held: false }],
    ['docs-extra/file.ts', { ignored: false, pinned: false, held: false }],
    ['README.md', { ignored: true, pinned: false, held: false }],
    ['READMExmd', { ignored: false, pinned: false, held: false }],
    ['frontend/src/modules/home/onboarding/onboarding-config.ts', { ignored: false, pinned: true, held: true }],
    ['backend/src/modules.ts', { ignored: false, pinned: true, held: true }],
    ['backend/src/utils.ts', { ignored: false, pinned: false, held: false }],
    ['sdk/gen/types.gen.ts', { ignored: true, pinned: false, held: false }],
    ['frontend/src/routes/routeTree.gen.ts', { ignored: true, pinned: false, held: false }],
    ['backend/drizzle/0001_init.sql', { ignored: false, pinned: false, held: false }],
    ['backend/src/env.app.ts', { ignored: false, pinned: true, held: false }],
    ['frontend/src/styling/gradients.app.css', { ignored: false, pinned: true, held: false }],
    ['backend/src/listed.app.ts', { ignored: false, pinned: true, held: true }],
    ['frontend/src/modules/navigation/app-nav.tsx', { ignored: false, pinned: false, held: false }],
    ['backend/src/middlewares/app.ts', { ignored: false, pinned: false, held: false }],
    ['package.json', { ignored: false, pinned: true, held: true }],
    ['frontend/package.json', { ignored: false, pinned: true, held: true }],
    ['pnpm-lock.yaml', { ignored: false, pinned: true, held: true }],
    [configFile, { ignored: false, pinned: true, held: true }],
  ])('%s', (path, expected) => {
    expect({ ignored: isIgnored(path, config), pinned: isPinned(path, config), held: isHeldPin(path, config) }).toEqual(expected);
  });

  describe('validateOverrides', () => {
    let env: TestEnv;

    beforeEach(() => {
      env = createTestEnv();
      // Upstream has a ledger and a docs folder the app keeps out, plus a folder the app keeps
      makeCommit(env.upstreamPath, {
        files: { 'json/ledger.json': '{}\n', 'docs/guide.md': '# Guide\n', 'kept/file.ts': 'export {};\n' },
        message: 'feat: ledger and docs',
      });
      fetchUpstream(env.repoRoot);
      makeCommit(env.repoRoot, { files: { 'kept/file.ts': 'export {};\n' }, message: 'feat: kept' });
    });

    afterEach(() => {
      env.cleanup();
    });

    const ignored = ['json/ledger.json', 'docs/', 'kept', 'never/existed'];

    it('warns about an ignored entry only when the path is in neither the app nor upstream', async () => {
      const warnings = await validateOverrides(buildConfig({ ignored }), env.repoRoot, 'cella-upstream/main');
      expect(warnings).toEqual(['ignored entry not found: never/existed']);
    });

    it('warns once upstream no longer has the path either', async () => {
      deleteFileAndCommit(env.upstreamPath, 'json/ledger.json', 'chore: drop ledger');
      fetchUpstream(env.repoRoot);

      const warnings = await validateOverrides(buildConfig({ ignored }), env.repoRoot, 'cella-upstream/main');
      expect(warnings).toEqual(['ignored entry not found: json/ledger.json', 'ignored entry not found: never/existed']);
    });

    it('warns about every ignored entry missing from the app while no upstream ref resolves', async () => {
      const missing = ['json/ledger.json', 'docs/', 'never/existed'].map((entry) => `ignored entry not found: ${entry}`);
      expect(await validateOverrides(buildConfig({ ignored }), env.repoRoot, 'cella-upstream/unfetched')).toEqual(missing);
      expect(await validateOverrides(buildConfig({ ignored }), env.repoRoot)).toEqual(missing);
    });

    it('warns about a pin only when the path is in neither the app nor upstream, and about globs', async () => {
      const config = buildConfig({ pinned: ['json/ledger.json', 'never/was.json', 'src/*.ts'], ignored: ['docs/*'] });
      // json/ledger.json is upstream's: the merge brings it as the app's first copy, so no warning.
      const warnings = await validateOverrides(config, env.repoRoot, 'cella-upstream/main');
      expect(warnings).toEqual([
        expect.stringMatching(/^pin not found: never\/was\.json$/),
        expect.stringMatching(/^pin uses glob .*: src\/\*\.ts$/),
        expect.stringMatching(/^ignored entry uses glob .*: docs\/\*$/),
      ]);
      // Without a resolved upstream only the app-side check runs, so both missing pins warn.
      expect(await validateOverrides(config, env.repoRoot, 'cella-upstream/unfetched')).toContainEqual('pin not found: json/ledger.json');
    });

    it('warns about an entry a name already covers: generated output and an .app. file', async () => {
      const config = buildConfig({ pinned: ['src/env.app.ts'], ignored: ['shared/locales/resources.gen.d.ts', 'frontend/gen'] });
      expect(await validateOverrides(config, env.repoRoot, 'cella-upstream/main')).toEqual([
        'pin is not needed, the .app. name pins the file: src/env.app.ts',
        'ignored entry is not needed, generated output never merges: shared/locales/resources.gen.d.ts',
        'ignored entry is not needed, generated output never merges: frontend/gen',
      ]);
    });

    it('warns about pins that do nothing: ignored, gone from upstream, or identical to upstream', async () => {
      makeCommit(env.repoRoot, {
        files: {
          'own/file.ts': 'export const own = 1;\n',
          'changed/file.ts': 'export const app = 1;\n',
          'json/x.json': '{}\n',
        },
        message: 'feat: own files',
      });
      makeCommit(env.upstreamPath, { files: { 'changed/file.ts': 'export {};\n' }, message: 'feat: changed' });
      deleteFileAndCommit(env.upstreamPath, 'README.md', 'chore: drop readme');
      fetchUpstream(env.repoRoot);
      const config = buildConfig({
        pinned: ['kept/', 'own/file.ts', 'README.md', 'changed', 'json/x.json'],
        ignored: ['json'],
      });

      // The warning said "no longer has it" for a path upstream never had
      expect(await validateOverrides(config, env.repoRoot, 'cella-upstream/main')).toEqual([
        'pin does nothing, upstream has no such file: own/file.ts',
        'pin does nothing, upstream no longer has it: README.md',
        "pin does nothing, 'json' is ignored: json/x.json",
        "pin is identical to upstream, it only drops upstream's next change: kept/",
      ]);
      // A pin upstream's own config lists is the template's file for the app to fill in
      makeCommit(env.upstreamPath, {
        files: { [configFile]: "export default defineConfig({ pinned: ['kept/'], ignored: [] });\n" },
        message: 'chore: upstream pins kept',
      });
      fetchUpstream(env.repoRoot);
      expect(await validateOverrides(config, env.repoRoot, 'cella-upstream/main')).not.toContainEqual(expect.stringContaining('pin is identical'));
      // Before the first fetch only the app-side checks run
      expect(await validateOverrides(config, env.repoRoot, 'cella-upstream/unfetched')).toEqual(["pin does nothing, 'json' is ignored: json/x.json"]);
    });
  });
});
