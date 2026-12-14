// review status:unreviewed

/**
 * Tests for upstream override changes.
 *
 * The upgrade config is managed (never merged), so entries upstream adds to its own
 * `pinned`/`ignored` never reach the app.
 * `parseOverrideLists` reads the lists without evaluating the file, `diffOverrideLists` keeps
 * what the app config does not follow, and `compareUpstreamOverrides` runs both against
 * upstream's config at two refs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureInfo, createRepo, exec, write } from '../../tests/helpers/test-env';
import type { CellaCliConfig } from '../config/types';
import { compareUpstreamOverrides, diffOverrideLists, hasBlockingOverrideChanges, parseOverrideLists } from './config-gate';
import type { MergeResult } from './model';
import { printUpstreamOverrideChanges } from './report';

/** No change in one list. */
const none = { added: [], removed: [] };

/** A cella-style config with the given list bodies (raw source, so tests can embed comments). */
function configSource(pinned: string, ignored: string): string {
  return `import { defineConfig } from '@cellajs/cli/config';

export default defineConfig({
  upstreamUrl: 'git@github.com:cellajs/cella.git',
  // Paths the app fully owns
  ignored: [${ignored}],
  pinned: [${pinned}],
});
`;
}

function appConfig(lists: { pinned?: string[]; ignored?: string[] }): CellaCliConfig {
  return { upstreamUrl: 'test', ...lists };
}

describe('parseOverrideLists', () => {
  it('reads string entries and skips comments inside the arrays', () => {
    const source = configSource(
      `
      // Attachment seam: app-filled
      'backend/src/modules.ts',
      /* block comment */ "frontend/src/menu-config.tsx",
      \`json/text-blocks.json\`, // trailing comment
    `,
      `
      'README.md',
      // 'commented/out',
      'shared/config',
    `,
    );
    expect(parseOverrideLists(source)).toEqual({
      pinned: ['backend/src/modules.ts', 'frontend/src/menu-config.tsx', 'json/text-blocks.json'],
      ignored: ['README.md', 'shared/config'],
    });
  });

  it('reads empty lists when a list is absent', () => {
    expect(parseOverrideLists(`export default defineConfig({ upstreamUrl: 'x' });`)).toEqual({ pinned: [], ignored: [] });
  });

  it('returns null when the config cannot be read statically', () => {
    expect(parseOverrideLists('this is { not a config')).toBeNull();
    expect(parseOverrideLists('export default defineConfig(buildConfig());')).toBeNull();
    expect(parseOverrideLists('export default defineConfig({ pinned: list() });')).toBeNull();
  });
});

describe('diffOverrideLists', () => {
  const base = { pinned: ['a.ts', 'b.ts', 'gone.ts'], ignored: ['README.md', 'old'] };
  const incoming = {
    pinned: ['a.ts', 'b.ts', 'backend/src/bundle-config.ts'],
    ignored: ['README.md', 'shared/config/'],
  };

  it('reports upstream additions the app lacks and removals the app still carries', () => {
    const app = { pinned: ['a.ts', 'gone.ts'], ignored: ['README.md', 'old/'] };
    expect(diffOverrideLists(base, incoming, app)).toEqual({
      pinned: { added: ['backend/src/bundle-config.ts'], removed: ['gone.ts'] },
      ignored: { added: ['shared/config'], removed: ['old'] },
    });
  });

  it('skips additions the app already covers, by entry or parent folder', () => {
    const app = { pinned: ['backend/src/bundle-config.ts'], ignored: ['shared'] };
    expect(diffOverrideLists(base, incoming, app)).toEqual({ pinned: none, ignored: none });
  });

  it('never reports entries upstream had all along, whether the app has them or not', () => {
    // 'a.ts' is in both upstream refs and the app; 'b.ts' in both upstream refs, dropped by the app
    const result = diffOverrideLists(base, incoming, { pinned: ['a.ts'], ignored: [] });
    expect(result.pinned.added).not.toContain('a.ts');
    expect(result.pinned.added).not.toContain('b.ts');
    expect(result.pinned.removed).toEqual([]);
  });

  it('reports an upstream rename the app never carried as moved, which blocks nothing', () => {
    // Upstream renamed its own pin json/text-blocks.json; the app never had it under either path.
    const before = { pinned: ['a.ts', 'json/text-blocks.json'], ignored: [] };
    const after = { pinned: ['a.ts', 'shared/json/text-blocks.json'], ignored: [] };
    const app = { pinned: ['a.ts'], ignored: [] };

    const changes = diffOverrideLists(before, after, app);
    expect(changes.pinned).toEqual({
      added: [],
      removed: [],
      moved: [{ from: 'json/text-blocks.json', to: 'shared/json/text-blocks.json' }],
    });
    expect(hasBlockingOverrideChanges({ type: 'changes', ...changes })).toBe(false);

    // The app carrying the old path keeps the rename blocking: after the merge the old entry protects nothing.
    const carrying = diffOverrideLists(before, after, { ...app, pinned: ['a.ts', 'json/text-blocks.json'] });
    expect(carrying.pinned).toEqual({
      added: [],
      removed: [],
      renamed: [{ from: 'json/text-blocks.json', to: 'shared/json/text-blocks.json' }],
    });
    expect(hasBlockingOverrideChanges({ type: 'changes', ...carrying })).toBe(true);
  });

  it('reports a folder upstream replaced by entries beneath it as narrowed, which blocks nothing', () => {
    const before = { pinned: [], ignored: ['static/common', 'old'] };
    const after = { pinned: [], ignored: ['static/common/icons', 'static/common/logo'] };
    const app = { pinned: [], ignored: ['static/common'] };

    // Dropping the folder entry as "dropped upstream" would let the merge overwrite the app's icons and logo
    const changes = diffOverrideLists(before, after, app);
    expect(changes.ignored).toEqual({
      added: [],
      removed: [],
      narrowed: [{ from: 'static/common', to: ['static/common/icons', 'static/common/logo'] }],
    });
    expect(hasBlockingOverrideChanges({ type: 'changes', ...changes })).toBe(false);
  });

  // raak, cella#1847: a pin moved into the app-owned marketing module stopped the upgrade as "dropped upstream".
  it('reports a carried rename into a folder the app ignores as covered, which blocks nothing', () => {
    const before = { pinned: ['auth/legal/legal-config.ts'], ignored: [] };
    const after = { pinned: ['marketing/legal/legal-config.ts'], ignored: [] };
    const app = { pinned: ['auth/legal/legal-config.ts'], ignored: ['marketing'] };

    const changes = diffOverrideLists(before, after, app);
    expect(changes.pinned).toEqual({
      added: [],
      removed: [],
      renamed: [{ from: 'auth/legal/legal-config.ts', to: 'marketing/legal/legal-config.ts', coveredBy: 'marketing' }],
    });
    expect(hasBlockingOverrideChanges({ type: 'changes', ...changes })).toBe(false);
  });
});

describe('compareUpstreamOverrides', () => {
  let repoPath: string;

  /** Commit `files` (null deletes) and return the commit sha. */
  function commit(files: Record<string, string | null>): string {
    for (const [file, content] of Object.entries(files)) {
      if (content === null) {
        fs.rmSync(path.join(repoPath, file), { force: true });
      } else {
        write(repoPath, { [file]: content });
      }
    }
    exec('git add -A && git commit -q --allow-empty -m step', repoPath);
    return exec('git rev-parse HEAD', repoPath);
  }

  afterEach(() => {
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  it('stays silent when upstream has no config, it did not change, or the app already follows', async () => {
    repoPath = createRepo('cella-upstream-overrides-');
    const empty = commit({ 'other.ts': 'a' });
    const alsoEmpty = commit({ 'other.ts': 'b' });
    expect(await compareUpstreamOverrides(repoPath, empty, alsoEmpty, appConfig({}))).toBeUndefined();

    const withConfig = commit({ 'cella/cella.config.ts': configSource(`'a.ts'`, '') });
    const unchanged = commit({ 'other.ts': 'c' });
    expect(await compareUpstreamOverrides(repoPath, withConfig, unchanged, appConfig({}))).toBeUndefined();

    const added = commit({ 'cella/cella.config.ts': configSource(`'a.ts', 'b.ts'`, '') });
    const followed = appConfig({ pinned: ['a.ts', 'b.ts'] });
    expect(await compareUpstreamOverrides(repoPath, withConfig, added, followed)).toBeUndefined();
  });

  it('degrades to unreadable when the config is missing or unparsable at one side', async () => {
    repoPath = createRepo('cella-upstream-overrides-');
    const missing = commit({ 'other.ts': 'a' });
    const present = commit({ 'cella/cella.config.ts': configSource(`'a.ts'`, '') });
    const broken = commit({ 'cella/cella.config.ts': 'export default buildConfig(' });

    expect(await compareUpstreamOverrides(repoPath, missing, present, appConfig({}))).toEqual({
      type: 'unreadable',
      side: 'base',
    });
    expect(await compareUpstreamOverrides(repoPath, present, broken, appConfig({}))).toEqual({
      type: 'unreadable',
      side: 'incoming',
    });
  });
});

describe('printUpstreamOverrideChanges', () => {
  const capture = (upstreamOverrides: MergeResult['upstreamOverrides']) => captureInfo(() => printUpstreamOverrideChanges({ upstreamOverrides }));

  it('lists added and removed entries by name', () => {
    const out = capture({
      type: 'changes',
      pinned: { added: ['backend/src/bundle-config.ts'], removed: [] },
      ignored: { added: ['cella/infra/Pulumi.staging.yaml'], removed: ['old'] },
    });
    expect(out).toContain('upstream changed its CLI config · 3 entries to review');
    expect(out).toContain('+ pinned: backend/src/bundle-config.ts');
    expect(out).toContain('+ ignored: cella/infra/Pulumi.staging.yaml');
    expect(out).toContain('− ignored: old');
    expect(out).toContain('dropped upstream, still in your config');
    expect(out).toContain('cella/cella.config.ts never merges');
  });

  it('prints one dim line when upstream config was unreadable, nothing when there is no report', () => {
    const unreadable = capture({ type: 'unreadable', side: 'incoming' });
    expect(unreadable.trim().split('\n')).toHaveLength(1);
    expect(unreadable).toContain('upstream CLI config not compared');
    expect(capture(undefined)).toBe('');
  });
});
