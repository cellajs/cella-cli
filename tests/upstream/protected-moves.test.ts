// review status:unreviewed

/**
 * Tests for protected files arriving and moving by path.
 *
 * git pairs renames by content, so identical or near-identical copies in a moved folder can pair
 * crosswise, and a copy whose content pairs nowhere arrives as delete plus add. For a protected
 * file the pair decides which local bytes land where, so a wrong pair crosses app files
 * (projectcampus: its nl/app.json content arrived as nl/about.json) and a missing one drops the
 * app's copy for upstream's. `repairIncomingRenames` re-aims the pairs by path, and `classifyFiles`
 * classifies a pinned path that is new in upstream as `behind`, so upstream's copy arrives as the
 * app's first one.
 */
import { describe, expect, it } from 'vitest';
import type { CellaCliConfig } from '../../src/config/types';
import { analyzeRefs, classifyFiles, repairIncomingRenames } from '../../src/upstream/classify';
import { isHeldPin, isPinned } from '../../src/upstream/protection';
import type { FileChange } from '../../src/utils/git';
import { getMergeBase } from '../../src/utils/git';
import { createRepo, exec, trees, write } from '../helpers/test-env';

const rename = (oldPath: string): FileChange => ({ status: 'R', oldPath, baseHash: 'base', targetHash: 'target' });
const added: FileChange = { status: 'A', baseHash: null, targetHash: 'target' };
const deleted: FileChange = { status: 'D', baseHash: 'base', targetHash: null };

/** A repair context over explicit path lists; every path counts as protected unless named. */
function context(options: { base: string[]; incoming: string[]; local: string[]; unprotected?: string[] }) {
  return {
    basePaths: new Set(options.base),
    incomingPaths: new Set(options.incoming),
    localPaths: new Set(options.local),
    isProtected: (path: string) => !options.unprotected?.includes(path),
  };
}

describe('repairIncomingRenames', () => {
  it('re-aims crossed pairs of a moved folder as a swap', () => {
    const changes = new Map<string, FileChange>([
      ['shared/nl/about.json', rename('locales/nl/app.json')],
      ['shared/nl/app.json', rename('locales/nl/about.json')],
      // The same-named pair that maps the directory.
      ['shared/nl/common.json', rename('locales/nl/common.json')],
    ]);
    const olds = ['locales/nl/app.json', 'locales/nl/about.json', 'locales/nl/common.json'];
    const news = ['shared/nl/app.json', 'shared/nl/about.json', 'shared/nl/common.json'];
    repairIncomingRenames(changes, context({ base: olds, incoming: news, local: olds }));

    expect(changes.get('shared/nl/app.json')?.oldPath).toBe('locales/nl/app.json');
    expect(changes.get('shared/nl/about.json')?.oldPath).toBe('locales/nl/about.json');
    expect(changes.get('shared/nl/common.json')?.oldPath).toBe('locales/nl/common.json');
  });

  it('pairs a protected copy incoming carries as delete plus add', () => {
    const changes = new Map<string, FileChange>([
      ['shared/nl/common.json', rename('locales/nl/common.json')],
      ['shared/nl/appError.json', added],
      ['locales/nl/appError.json', deleted],
    ]);
    const olds = ['locales/nl/common.json', 'locales/nl/appError.json'];
    const news = ['shared/nl/common.json', 'shared/nl/appError.json'];
    repairIncomingRenames(changes, context({ base: olds, incoming: news, local: olds }));

    expect(changes.get('shared/nl/appError.json')).toEqual({
      status: 'R',
      oldPath: 'locales/nl/appError.json',
      baseHash: null,
      targetHash: 'target',
    });
    expect(changes.has('locales/nl/appError.json')).toBe(false);
  });

  it('leaves an unprotected delete plus add and a true rename alone', () => {
    const changes = new Map<string, FileChange>([
      ['shared/nl/common.json', rename('locales/nl/common.json')],
      ['shared/nl/plain.json', added],
      ['locales/nl/plain.json', deleted],
      ['src/new-name.ts', rename('src/old-name.ts')],
    ]);
    const olds = ['locales/nl/common.json', 'locales/nl/plain.json', 'src/old-name.ts'];
    const news = ['shared/nl/common.json', 'shared/nl/plain.json', 'src/new-name.ts'];
    repairIncomingRenames(
      changes,
      context({
        base: olds,
        incoming: news,
        local: olds,
        unprotected: ['locales/nl/plain.json', 'shared/nl/plain.json'],
      }),
    );

    expect(changes.get('shared/nl/plain.json')).toEqual(added);
    expect(changes.get('locales/nl/plain.json')).toEqual(deleted);
    expect(changes.get('src/new-name.ts')?.oldPath).toBe('src/old-name.ts');
  });

  // raak, cella#1847: auth/legal/legal-section.tsx moved into the app-owned marketing module at 86% and was lost.
  it('pairs an unprotected copy incoming moves into protected territory as delete plus add', () => {
    const changes = new Map<string, FileChange>([
      ['marketing/legal/terms.tsx', rename('auth/legal/terms.tsx')],
      ['marketing/legal/section.tsx', added],
      ['auth/legal/section.tsx', deleted],
    ]);
    const olds = ['auth/legal/terms.tsx', 'auth/legal/section.tsx'];
    const news = ['marketing/legal/terms.tsx', 'marketing/legal/section.tsx'];
    repairIncomingRenames(changes, context({ base: olds, incoming: news, local: olds, unprotected: olds }));

    expect(changes.get('marketing/legal/section.tsx')?.oldPath).toBe('auth/legal/section.tsx');
    expect(changes.has('auth/legal/section.tsx')).toBe(false);
  });

  it('keeps git pairing whole when the repaired pairs would collide', () => {
    const changes = new Map<string, FileChange>([
      ['b/y.json', rename('a/x.json')],
      ['b/z.json', rename('c/x.json')],
      ['b/x.json', added],
    ]);
    const olds = ['a/x.json', 'c/x.json'];
    const news = ['b/x.json', 'b/y.json', 'b/z.json'];
    repairIncomingRenames(changes, context({ base: olds, incoming: news, local: olds }));

    expect(changes.get('b/y.json')?.oldPath).toBe('a/x.json');
    expect(changes.get('b/z.json')?.oldPath).toBe('c/x.json');
    expect(changes.get('b/x.json')).toEqual(added);
  });

  it('never re-aims onto a path that existed at the merge-base', () => {
    const changes = new Map<string, FileChange>([['b/y.json', rename('a/x.json')]]);
    repairIncomingRenames(changes, context({ base: ['a/x.json', 'b/x.json'], incoming: ['b/x.json', 'b/y.json'], local: ['a/x.json'] }));

    expect(changes.get('b/y.json')?.oldPath).toBe('a/x.json');
    expect(changes.has('b/x.json')).toBe(false);
  });
});

/**
 * Repo with a `main` (app) and `upstream` branch off one base commit. The base holds
 * `locales/nl/` where app.json, about.json and appError.json are byte-identical (`{}`), the shape
 * that lets git pair them crosswise or not at all; upstream moves the folder to `shared/locales/`
 * and the app fills each file with its own content.
 */
function createMovedFolderRepo(): string {
  const dir = createRepo('cella-protected-moves-');
  write(dir, {
    'locales/nl/app.json': '{}\n',
    'locales/nl/about.json': '{}\n',
    'locales/nl/appError.json': '{}\n',
    'locales/nl/common.json': '{"back":"Terug","cancel":"Annuleren","close":"Sluiten","save":"Opslaan"}\n',
    'src/index.ts': 'export {};\n',
  });
  exec('git add -A && git commit -q -m base', dir);

  exec('git checkout -q -b upstream', dir);
  exec('mkdir -p shared && git mv locales shared/locales', dir);
  exec('git commit -q -m "chore: locales into shared"', dir);

  exec('git checkout -q main', dir);
  write(dir, {
    'locales/nl/app.json': '{"app_title":"Fork app"}\n',
    'locales/nl/about.json': '{"about_us":"Over het fork"}\n',
    'locales/nl/appError.json': '{"fork_error":"Fork fout"}\n',
    'locales/nl/common.json': '{"back":"Terug","cancel":"Annuleren","close":"Sluiten","save":"Opslaan","fork":"Fork"}\n',
  });
  exec('git add -A && git commit -q -m app', dir);
  return dir;
}

/**
 * A repo where upstream rewrote two files in one commit and moved both to an `.app.` name in the next: from the base,
 * neither move pairs by content. The app filled `tables.ts` and deleted `gradients.css`.
 */
function createEditedThenMovedRepo(): string {
  const dir = createRepo('cella-edited-then-moved-');
  const lines = (prefix: string) => `${Array.from({ length: 12 }, (_, at) => `${prefix} ${at}`).join('\n')}\n`;
  write(dir, { 'src/tables.ts': lines('base table'), 'src/gradients.css': lines('base hue'), 'src/index.ts': 'export {};\n' });
  exec('git add -A && git commit -q -m base', dir);

  exec('git checkout -q -b upstream', dir);
  write(dir, { 'src/tables.ts': lines('upstream table'), 'src/gradients.css': lines('upstream hue') });
  exec('git add -A && git commit -q -m "feat: new stubs"', dir);
  exec('git mv src/tables.ts src/tables.app.ts && git mv src/gradients.css src/gradients.app.css', dir);
  exec('git commit -q -m "refactor: app files by name"', dir);

  exec('git checkout -q main', dir);
  write(dir, { 'src/tables.ts': lines('app table') });
  exec('git rm -q src/gradients.css && git add -A && git commit -q -m app', dir);
  return dir;
}

describe('analyzeRefs moves upstream made in a commit of their own', () => {
  const pinnedByName = { isIgnored: () => false, isPinned: (path: string) => path.includes('.app.') || path === 'src/tables.ts' };

  it("carries the app's copy to the new name and keeps its deletion, where the whole range pairs neither move", async () => {
    const repoPath = createEditedThenMovedRepo();
    const mergeBase = await getMergeBase(repoPath, 'main', 'upstream');
    const files = await analyzeRefs(repoPath, 'main', 'upstream', mergeBase, pinnedByName, true);
    const verdict = (path: string) => files.find((file) => file.path === path);

    expect(verdict('src/tables.app.ts')).toMatchObject({ status: 'pinned', resolution: 'move', renamedFrom: 'src/tables.ts', upstreamChanged: true });
    expect(verdict('src/tables.ts')).toBeUndefined();
    // Unpaired, upstream's stylesheet would arrive as the first copy of a path new in upstream
    expect(verdict('src/gradients.app.css')).toMatchObject({ resolution: 'keep', renamedFrom: 'src/gradients.css', existsInApp: false });
  });
});

describe('analyzeRefs protected moves', () => {
  it('carries every protected file of a moved folder by its own path', async () => {
    const repoPath = createMovedFolderRepo();
    const mergeBase = await getMergeBase(repoPath, 'main', 'upstream');
    const files = await analyzeRefs(repoPath, 'main', 'upstream', mergeBase, {
      isIgnored: (path) => path.startsWith('locales/') || path.startsWith('shared/locales/'),
      isPinned: () => false,
    });
    const byPath = new Map(files.map((file) => [file.path, file]));

    for (const name of ['app.json', 'about.json', 'appError.json', 'common.json']) {
      const file = byPath.get(`shared/locales/nl/${name}`);
      expect(file?.status, name).toBe('pinned');
      expect(file?.renamedFrom, name).toBe(`locales/nl/${name}`);
    }
  });
});

describe('classifyFiles', () => {
  const unprotected = { isIgnored: () => false, isPinned: () => false };

  it('classifies a pinned path new in upstream as behind, so the first copy arrives', () => {
    const base = { 'src/index.ts': 'export {};' };
    const files = classifyFiles(trees(base, base, { ...base, 'seeds/showcase.json': '{}' }), {
      isIgnored: () => false,
      isPinned: (path) => path === 'seeds/showcase.json',
    });

    expect(files.find((file) => file.path === 'seeds/showcase.json')).toMatchObject({
      status: 'behind',
      resolution: 'take',
      isPinned: true,
      existsInApp: false,
    });
  });

  it('keeps a pinned file upstream made a folder, and labels the folder files that cannot arrive kept', () => {
    const base = { 'src/index.ts': 'export {};', 'docs/guide': 'guide' };
    const files = classifyFiles(trees(base, base, { 'src/index.ts': 'export {};', 'docs/guide/intro.md': '# intro' }), {
      isIgnored: () => false,
      isPinned: (path) => path === 'docs/guide' || path.startsWith('docs/guide/'),
    });

    expect(files.find((file) => file.path === 'docs/guide')).toMatchObject({ status: 'behind', resolution: 'keep' });
    expect(files.find((file) => file.path === 'docs/guide/intro.md')).toMatchObject({ status: 'behind', resolution: 'keep', existsInApp: false });
  });

  it('keeps an app-only file whose content upstream adds at another path', () => {
    const base = { 'src/index.ts': 'export {};' };
    const app = { ...base, 'app/keep/.gitkeep': '', 'src/own.ts': 'export {};' };
    const files = classifyFiles(trees(base, app, { ...base, 'assets/.gitkeep': '', 'src/new.ts': 'export {};' }), unprotected);

    for (const path of ['app/keep/.gitkeep', 'src/own.ts']) {
      expect(
        files.find((file) => file.path === path),
        path,
      ).toMatchObject({ status: 'local', resolution: 'none' });
    }
  });

  it('flags an upstream edit a protected move drops, and no edit the app already has', () => {
    const base = { 'cfg/a.ts': 'base', 'cfg/b.ts': 'base b' };
    const app = { 'cfg/a.ts': 'base', 'cfg/b.ts': 'edited b' };
    const upstream = { 'shared/a.ts': 'edited', 'shared/b.ts': 'edited b' };
    const moves = { 'shared/a.ts': 'cfg/a.ts', 'shared/b.ts': 'cfg/b.ts' };
    const files = classifyFiles(trees(base, app, upstream, moves), {
      isIgnored: () => false,
      isPinned: (path) => path.startsWith('cfg/'),
    });

    expect(files.find((file) => file.path === 'shared/a.ts')).toMatchObject({
      resolution: 'move',
      upstreamChanged: true,
    });
    expect(files.find((file) => file.path === 'shared/b.ts')?.upstreamChanged).toBeUndefined();
  });

  /** The upgrade's protection over a config's `pinned` entries and the `.app.` name. */
  const pins = (pinned: string[]) => {
    const config: CellaCliConfig = { upstreamUrl: 'test', pinned };
    return { isIgnored: () => false, isPinned: (path: string) => isPinned(path, config), isHeldPin: (path: string) => isHeldPin(path, config) };
  };

  it("lets a stub the app never filled follow upstream under a pin by name, and keeps the app's edits", () => {
    const base = { 'src/env.app.ts': 'stub', 'src/gone.app.ts': 'stub', 'src/filled.app.ts': 'stub', 'src/listed.ts': 'stub' };
    const app = { ...base, 'src/filled.app.ts': 'mine' };
    const upstream = { 'src/env.app.ts': 'stub 2', 'src/filled.app.ts': 'stub 2', 'src/listed.ts': 'stub 2' };
    const files = classifyFiles(trees(base, app, upstream), pins(['src/listed.ts']));
    const verdict = (path: string) => files.find((file) => file.path === path);

    expect(verdict('src/env.app.ts')).toMatchObject({ status: 'behind', resolution: 'take', isPinned: true });
    expect(verdict('src/gone.app.ts')).toMatchObject({ status: 'behind', resolution: 'remove' });
    expect(verdict('src/filled.app.ts')).toMatchObject({ status: 'pinned', resolution: 'keep', upstreamChanged: true });
    // A listed pin holds the copy the app never edited: the masking pin
    expect(verdict('src/listed.ts')).toMatchObject({ status: 'behind', resolution: 'keep' });
  });

  it("carries the app's copy to the .app. name upstream gave a file, whether or not the app still lists the old path", () => {
    const base = { 'src/app-env.ts': 'stub', 'src/app-health.ts': 'stub h', 'src/modules.ts': 'stub m', 'src/bundle.ts': 'stub b' };
    const app = { 'src/app-env.ts': 'mine', 'src/app-health.ts': 'stub h', 'src/modules.ts': 'mine m', 'src/bundle.ts': 'stub b' };
    const upstream = { 'src/env.app.ts': 'stub', 'src/health.app.ts': 'stub h2', 'src/modules.app.ts': 'stub m', 'src/bundle.app.ts': 'stub b2' };
    const moves = {
      'src/env.app.ts': 'src/app-env.ts',
      'src/health.app.ts': 'src/app-health.ts',
      'src/modules.app.ts': 'src/modules.ts',
      'src/bundle.app.ts': 'src/bundle.ts',
    };
    const files = classifyFiles(trees(base, app, upstream, moves), pins(['src/modules.ts', 'src/bundle.ts']));
    const verdict = (path: string) => files.find((file) => file.path === path);

    expect(verdict('src/env.app.ts')).toMatchObject({ status: 'pinned', resolution: 'move', renamedFrom: 'src/app-env.ts' });
    expect(verdict('src/env.app.ts')?.upstreamChanged).toBeUndefined();
    expect(verdict('src/modules.app.ts')).toMatchObject({ status: 'pinned', resolution: 'move', renamedFrom: 'src/modules.ts' });
    // The stub the app never filled arrives as upstream has it, also where the app still lists its old path
    expect(verdict('src/health.app.ts')).toMatchObject({ status: 'renamed', resolution: 'take' });
    expect(verdict('src/bundle.app.ts')).toMatchObject({ status: 'renamed', resolution: 'take' });
  });

  it('takes upstream for a template copy moved into ignored territory, and keeps an edited one', () => {
    const base = { 'auth/legal/terms.tsx': 'base', 'auth/legal/privacy.tsx': 'base privacy' };
    const app = { 'auth/legal/terms.tsx': 'base', 'auth/legal/privacy.tsx': 'app privacy' };
    const upstream = { 'marketing/legal/terms.tsx': 'moved', 'marketing/legal/privacy.tsx': 'moved privacy' };
    const moves = {
      'marketing/legal/terms.tsx': 'auth/legal/terms.tsx',
      'marketing/legal/privacy.tsx': 'auth/legal/privacy.tsx',
    };
    const files = classifyFiles(trees(base, app, upstream, moves), {
      isIgnored: (path) => path.startsWith('marketing/'),
      isPinned: () => false,
    });

    expect(files.find((file) => file.path === 'marketing/legal/terms.tsx')).toMatchObject({
      status: 'renamed',
      resolution: 'take',
    });
    expect(files.find((file) => file.path === 'marketing/legal/privacy.tsx')).toMatchObject({
      resolution: 'move',
      upstreamChanged: true,
    });
  });
});
