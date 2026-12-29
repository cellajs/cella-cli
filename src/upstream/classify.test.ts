// review:unreviewed

import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepo, exec, trees, write } from '../../tests/helpers/test-env';
import type { CellaCliConfig } from '../config/types';
import { type FileChange, getMergeBase } from '../utils/git';
import { analyzeRefs, caseCollisions, classifyFiles, classifyUpgradeRun, movesFromRenamedBase, repairIncomingRenames } from './classify';
import type { AnalyzedFile } from './model';
import { groupIgnoredUpstreamChanges, isHeldPin, isPinned, isUnderAnyFolder } from './protection';
import { findProtectedBehindUpstream } from './report';

interface Case {
  name: string;
  base: Record<string, string>;
  app: Record<string, string>;
  upstream: Record<string, string>;
  upstreamMoves?: Record<string, string>;
  /** New path onto the path the app moved a file away from. */
  appMoves?: Record<string, string>;
  /** The same for a move with an edit, which git's merge follows at 50% similarity and `-M90%` reads as an add and a delete. */
  appEditMoves?: Record<string, string>;
  pinned?: string[];
  ignored?: string[];
  expected: [string, string][];
}

const cases: Case[] = [
  {
    name: 'rejects a file variant of a pinned file',
    base: { 'cella/cella.config.ts': 'app' },
    app: { 'cella/cella.config.ts': 'app' },
    upstream: { 'cella/cella.config.ts': 'app', 'cella/Cella.config.ts': 'variant' },
    pinned: ['cella/cella.config.ts'],
    expected: [['cella/Cella.config.ts', 'cella/cella.config.ts']],
  },
  {
    name: 'rejects a folder variant of a pinned folder',
    base: { 'pinned/keep.ts': 'a' },
    app: { 'pinned/keep.ts': 'a' },
    upstream: { 'pinned/keep.ts': 'a', 'Pinned/new.ts': 'variant' },
    pinned: ['pinned'],
    expected: [['Pinned', 'pinned']],
  },
  {
    // Resolves to `keep` with no app copy: the upgrade would delete `own/Key.ts`, the app's `own/key.ts` on a case-insensitive disk
    name: 'rejects a variant under an ignored entry',
    base: { 'README.md': 'a' },
    app: { 'README.md': 'a', 'own/key.ts': 'app' },
    upstream: { 'README.md': 'a', 'own/Key.ts': 'variant' },
    ignored: ['own'],
    expected: [['own/Key.ts', 'own/key.ts']],
  },
  {
    name: "passes upstream's case-only rename",
    base: { 'docs/Readme.md': 'a' },
    app: { 'docs/Readme.md': 'a' },
    upstream: { 'docs/README.md': 'a' },
    upstreamMoves: { 'docs/README.md': 'docs/Readme.md' },
    expected: [],
  },
  {
    name: "passes the app's own case-only rename that upstream later edits",
    base: { 'src/Foo.ts': 'a' },
    app: { 'src/foo.ts': 'a' },
    upstream: { 'src/Foo.ts': 'b' },
    appMoves: { 'src/foo.ts': 'src/Foo.ts' },
    expected: [],
  },
  {
    name: "passes the app's own case-only rename with an edit that upstream later edits",
    base: { 'src/Foo.ts': 'a' },
    app: { 'src/foo.ts': 'a2' },
    upstream: { 'src/Foo.ts': 'b' },
    appEditMoves: { 'src/foo.ts': 'src/Foo.ts' },
    expected: [],
  },
  {
    name: 'passes a case-only rename in an ignored folder',
    base: { 'own/Foo.ts': 'a' },
    app: { 'own/Foo.ts': 'app' },
    upstream: { 'own/foo.ts': 'a' },
    upstreamMoves: { 'own/foo.ts': 'own/Foo.ts' },
    ignored: ['own'],
    expected: [],
  },
];

it.each(cases)('$name', ({ base, app, upstream, upstreamMoves, appMoves = {}, appEditMoves = {}, pinned = [], ignored = [], expected }) => {
  const tree = trees(base, app, upstream, upstreamMoves);
  for (const [to, from] of Object.entries(appMoves)) {
    tree.appChanges.delete(from);
    tree.appChanges.delete(to);
    tree.appChanges.set(to, { status: 'R', oldPath: from, baseHash: base[from], targetHash: app[to] });
  }
  const files = classifyFiles(tree, {
    isIgnored: (path) => isUnderAnyFolder(path, ignored),
    isPinned: (path) => isUnderAnyFolder(path, pinned),
    entries: { ignored, pinned },
  });

  const appMoved = new Set([...Object.values(appMoves), ...Object.values(appEditMoves)]);
  expect(caseCollisions(tree, files, appMoved)).toEqual(expected);
});

/**
 * Tests for protected files arriving and moving by path.
 *
 * git pairs renames by content. Identical or near-identical copies in a moved folder can then pair
 * crosswise, and a copy whose content pairs nowhere arrives as delete plus add. For a protected
 * file the pair decides which local bytes land where: a wrong pair crosses app files
 * (projectcampus: its nl/app.json content arrived as nl/about.json) and a missing one drops the
 * app's copy for upstream's. `repairIncomingRenames` re-aims the pairs by path. `classifyFiles`
 * classifies a pinned path that is new in upstream as `behind`, and upstream's copy then arrives as
 * the app's first one.
 */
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

describe('an upgrade over moves upstream made in a commit of their own', () => {
  it("carries the app's copy to the new name and keeps its deletion, where the whole range pairs neither move", async () => {
    const repoPath = createEditedThenMovedRepo();
    const mergeBase = await getMergeBase(repoPath, 'main', 'upstream');
    // `.app.` files are pinned by their name.
    const config = { upstreamUrl: '', pinned: ['src/tables.ts'], repoRoot: repoPath, upstreamRef: 'upstream' };
    const commit = { hash: '', message: '', date: '' };
    const { files } = await classifyUpgradeRun(config, { ref: 'upstream', mergeBase, mergeRef: mergeBase, commit, commitCount: 2 });
    const verdict = (path: string) => files.find((file) => file.path === path);

    expect(verdict('src/tables.app.ts')).toMatchObject({ status: 'pinned', resolution: 'move', renamedFrom: 'src/tables.ts', upstreamChanged: true });
    expect(verdict('src/tables.ts')).toBeUndefined();
    // Unpaired, upstream's stylesheet would arrive as the first copy of a path new in upstream
    expect(verdict('src/gradients.app.css')).toMatchObject({ resolution: 'keep', renamedFrom: 'src/gradients.css', existsInApp: false });
  });
});

describe('movesFromRenamedBase', () => {
  it('drops a move the word renames made on both sides and reads the old path of any other where the renames put it', () => {
    const renamePath = (path: string) => path.replaceAll('refusal', 'rejection');
    const moves = new Map([
      ['src/rejection.ts', 'src/refusal.ts'],
      ['src/new/rejection-notes.ts', 'src/old/refusal-notes.ts'],
      ['src/new/index.ts', 'src/old/index.ts'],
    ]);
    expect(movesFromRenamedBase(moves, renamePath)).toEqual(
      new Map([
        ['src/new/rejection-notes.ts', 'src/old/rejection-notes.ts'],
        ['src/new/index.ts', 'src/old/index.ts'],
      ]),
    );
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

/**
 * Tests for upstream-only changes to ignored paths.
 *
 * Ignored paths never upgrade. When both sides changed a file, `upstreamChanged` puts it in the
 * protected-but-behind section; when only upstream changed, added or deleted it, `classifyFiles`
 * flags it `upstreamOnly` and `groupIgnoredUpstreamChanges` groups it by its `ignored` entry.
 */
const ignored = ['own', 'own/nested', 'untouched', 'sdk/gen', 'frontend/src/routes/routeTree.gen.ts', 'backend/drizzle'];

/**
 * The merge-base, with `own` and `own/nested` ignored:
 * - own/changed.ts:      upstream changed, app untouched → upstreamOnly
 * - own/new.ts:          upstream added                   → upstreamOnly, new
 * - own/gone.ts:         upstream deleted, app untouched → upstreamOnly, deleted
 * - own/both.ts:         both changed                     → upstreamChanged (existing section)
 * - own/template-only.ts: upstream changed, the app left it out → neither (shared/config/config.template.ts)
 * - own/app-only.ts:    app changed only                → neither
 * - own/package.json:    upstream changed                 → managed, never flagged
 * - own/nested/deep.ts:  upstream changed                 → upstreamOnly, grouped under own/nested
 * - untouched/keep.ts:   nobody changed                   → no group
 * - plain.ts:            unprotected, upstream changed    → behind, never flagged
 * - sdk/gen/sdk.ts, frontend/src/routes/routeTree.gen.ts: upstream changed → generated, never flagged
 * - backend/drizzle/0001_init.sql: upstream changed, 0002_add_column.sql added → upstreamOnly
 */
const base = {
  'own/changed.ts': 'a',
  'own/gone.ts': 'a',
  'own/both.ts': 'a',
  'own/template-only.ts': 'a',
  'own/app-only.ts': 'a',
  'own/package.json': '{}',
  'own/nested/deep.ts': 'a',
  'untouched/keep.ts': 'a',
  'plain.ts': 'a',
  'sdk/gen/sdk.ts': 'sdk 1',
  'frontend/src/routes/routeTree.gen.ts': 'routes 1',
  'backend/drizzle/0001_init.sql': 'init 1',
};
const { 'own/gone.ts': _gone, ...upstreamKept } = base;
const upstream = {
  ...upstreamKept,
  'own/changed.ts': 'a newKey',
  'own/new.ts': 'added',
  'own/both.ts': 'a upstream',
  'own/template-only.ts': 'a upstream',
  'own/package.json': '{ "version": "2" }',
  'own/nested/deep.ts': 'a upstream',
  'plain.ts': 'a upstream',
  'sdk/gen/sdk.ts': 'sdk 2',
  'frontend/src/routes/routeTree.gen.ts': 'routes 2',
  'backend/drizzle/0001_init.sql': 'init 2',
  'backend/drizzle/0002_add_column.sql': 'add column',
};
const { 'own/template-only.ts': _templateOnly, ...appKept } = base;
const app = { ...appKept, 'own/both.ts': 'a fork', 'own/app-only.ts': 'a fork' };

describe('ignored paths only upstream changed', () => {
  const files = classifyFiles(trees(base, app, upstream), {
    isIgnored: (p) => isUnderAnyFolder(p, ignored),
    isPinned: () => false,
  });
  const byPath = new Map(files.map((f) => [f.path, f]));

  it('flags changed, added and deleted files the app left alone', () => {
    for (const p of ['own/changed.ts', 'own/new.ts', 'own/gone.ts', 'own/nested/deep.ts']) {
      expect(byPath.get(p)?.status, p).toBe('ignored');
      expect(byPath.get(p)?.upstreamOnly, p).toBe(true);
      expect(byPath.get(p)?.upstreamChanged, p).toBeUndefined();
    }
  });

  it('keeps a file both sides changed in the protected-but-behind section only', () => {
    const both = byPath.get('own/both.ts');
    expect(both?.upstreamChanged).toBe(true);
    expect(both?.upstreamOnly).toBeUndefined();
    expect(findProtectedBehindUpstream({ files }).map((f) => f.path)).toEqual(['own/both.ts']);
  });

  // Every app got `shared/config · 1 file, 1 new` for config.template.ts, which only the template repo holds
  it('never flags a file upstream changed that the app left out before the upgrade point', () => {
    expect(byPath.get('own/template-only.ts')?.upstreamOnly).toBeUndefined();
    expect(byPath.get('own/template-only.ts')?.upstreamChanged).toBeUndefined();
  });

  it('never flags app-only changes, managed files or unprotected files', () => {
    expect(byPath.get('own/app-only.ts')?.upstreamOnly).toBeUndefined();
    expect(byPath.get('own/package.json')?.upstreamOnly).toBeUndefined();
    expect(byPath.get('plain.ts')?.status).toBe('behind');
    expect(byPath.get('plain.ts')?.upstreamOnly).toBeUndefined();
  });

  it('leaves out generated output but keeps upstream migrations', () => {
    for (const p of ['sdk/gen/sdk.ts', 'frontend/src/routes/routeTree.gen.ts']) {
      expect(byPath.get(p)?.status, p).toBe('ignored');
      expect(byPath.get(p)?.upstreamOnly, p).toBeUndefined();
    }
    expect(byPath.get('backend/drizzle/0001_init.sql')?.upstreamOnly).toBe(true);
    expect(byPath.get('backend/drizzle/0002_add_column.sql')?.upstreamOnly).toBe(true);
  });

  it('groups flagged files under the most specific ignored entry, in config order', () => {
    expect(groupIgnoredUpstreamChanges(files, ignored)).toEqual([
      { entry: 'own', paths: ['own/changed.ts', 'own/gone.ts', 'own/new.ts'], added: 1, deleted: 1 },
      { entry: 'own/nested', paths: ['own/nested/deep.ts'], added: 0, deleted: 0 },
      {
        entry: 'backend/drizzle',
        paths: ['backend/drizzle/0001_init.sql', 'backend/drizzle/0002_add_column.sql'],
        added: 1,
        deleted: 0,
      },
    ]);
  });
});

/**
 * Tests for protected-but-behind detection.
 *
 * A pinned/ignored file wins whole-file on conflict. When upstream ALSO changed it since the
 * merge-base, upstream's hunks are then dropped with no message. `analyzeRefs` flags exactly those files
 * (`upstreamChanged` + `upstreamChangedLines`), `findProtectedBehindUpstream` selects them for display,
 * and `printUpgradeComplete` lists `MergeResult.protectedConflicts` at the end of an upgrade. The list
 * prints no `git diff` lines: the diffs themselves are on the review page. The analyze section
 * is covered in `analyze-report.test.ts`.
 */
/**
 * Repo with a `main` (app) and `upstream` branch off one base commit:
 * - pinned.css:    both changed (upstream +3 −1)      → flagged, 4 lines
 * - only-app.css: app changed, upstream untouched  → plain ahead
 * - masking.css:   upstream changed, app untouched  → behind (masking pin, not flagged)
 * - own/mine.ts:   ignored, both changed             → flagged
 * - plain.ts:      unprotected, upstream changed     → behind, never flagged
 * - stale.css:     pinned, app dropped 2 base lines, upstream untouched → ahead, 2 lines absent
 * - own/stale.ts:  ignored, same shape as stale.css  → ignored, never annotated
 * - own/shot.webp: ignored binary the app deleted, upstream changed → neither: the app left it out
 * - gone.css:      pinned, the app deleted, upstream changed → deleted, neither
 * - own/new.webp:  ignored binary upstream added   → upstreamOnly
 * - own/logo.png:  ignored binary both changed       → flagged as binary
 */
function createScenarioRepo(): string {
  const dir = createRepo('cella-protected-behind-');

  write(dir, {
    'pinned.css': 'a\nb\nc\n',
    'only-app.css': 'a\n',
    'masking.css': 'a\n',
    'own/mine.ts': 'a\n',
    'plain.ts': 'a\n',
    'stale.css': 'a\nb\nc\n',
    'own/stale.ts': 'a\nb\n',
    'own/shot.webp': 'RIFF\0base',
    'own/logo.png': 'PNG\0base',
    'gone.css': 'a\n',
  });
  exec('git add -A && git commit -q -m base', dir);

  exec('git checkout -q -b upstream', dir);
  write(dir, {
    'pinned.css': 'a\nb\nx\ny\nz\n', // c removed, x y z added
    'masking.css': 'a\nupstream\n',
    'own/mine.ts': 'a\nupstream\n',
    'plain.ts': 'a\nupstream\n',
    'own/shot.webp': 'RIFF\0upstream',
    'own/logo.png': 'PNG\0upstream',
    'own/new.webp': 'RIFF\0new',
    'gone.css': 'a\nupstream\n',
  });
  exec('git add -A && git commit -q -m upstream', dir);

  exec('git checkout -q main', dir);
  write(dir, {
    'pinned.css': 'a\nb\nc\nfork\n',
    'only-app.css': 'a\nfork\n',
    'own/mine.ts': 'a\nfork\n',
    'stale.css': 'a\nfork\n', // b, c gone: 2 upstream lines absent
    'own/stale.ts': 'a\n',
    'own/logo.png': 'PNG\0fork',
  });
  fs.rmSync(`${dir}/own/shot.webp`);
  fs.rmSync(`${dir}/gone.css`);
  exec('git add -A && git commit -q -m app', dir);

  return dir;
}

describe('analyzeRefs upstreamChanged', () => {
  let repoPath: string;
  let byPath: Map<string, AnalyzedFile>;

  beforeEach(async () => {
    repoPath = createScenarioRepo();
    const mergeBase = await getMergeBase(repoPath, 'main', 'upstream');
    const files = await analyzeRefs(repoPath, 'main', 'upstream', mergeBase, {
      isIgnored: (p) => p.startsWith('own/'),
      isPinned: (p) => p.endsWith('.css'),
    });
    byPath = new Map(files.map((f) => [f.path, f]));
  });

  afterEach(() => {
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  it('flags a pinned file both sides changed and counts the upstream lines', () => {
    const pinned = byPath.get('pinned.css');
    expect(pinned?.status).toBe('pinned');
    expect(pinned?.upstreamChanged).toBe(true);
    expect(pinned?.upstreamChangedLines).toBe(4);
  });

  it('leaves a pinned file only the app changed as plain ahead', () => {
    const ahead = byPath.get('only-app.css');
    expect(ahead?.status).toBe('ahead');
    expect(ahead?.upstreamChanged).toBeUndefined();
    expect(ahead?.upstreamChangedLines).toBeUndefined();
  });

  it('does not flag a masking pin (app copy still equals base)', () => {
    const masking = byPath.get('masking.css');
    expect(masking?.status).toBe('behind');
    expect(masking?.isPinned).toBe(true);
    expect(masking?.upstreamChanged).toBeUndefined();
  });

  it('flags an ignored file both sides changed', () => {
    const ignored = byPath.get('own/mine.ts');
    expect(ignored?.status).toBe('ignored');
    expect(ignored?.upstreamChanged).toBe(true);
    expect(ignored?.upstreamChangedLines).toBe(1);
  });

  it('flags no protected file the app deleted, and marks a binary', () => {
    for (const path of ['own/shot.webp', 'gone.css']) {
      expect(byPath.get(path)?.upstreamOnly, path).toBeUndefined();
      expect(byPath.get(path)?.upstreamChanged, path).toBeUndefined();
    }
    expect(byPath.get('gone.css')?.status).toBe('deleted');
    expect(byPath.get('own/new.webp')).toMatchObject({ upstreamOnly: true, upstreamBinary: true });
    expect(byPath.get('own/logo.png')).toMatchObject({ upstreamChanged: true, upstreamBinary: true });
  });

  it('never flags unprotected files', () => {
    const plain = byPath.get('plain.ts');
    expect(plain?.status).toBe('behind');
    expect(plain?.upstreamChanged).toBeUndefined();
  });

  it('counts upstream lines absent from a pinned ahead file', () => {
    const stale = byPath.get('stale.css');
    expect(stale?.status).toBe('ahead');
    expect(stale?.upstreamLinesAbsent).toBe(2);
    // app only added lines: nothing absent
    expect(byPath.get('only-app.css')?.upstreamLinesAbsent).toBe(0);
  });

  it('never counts absent lines for ignored or unprotected files', () => {
    expect(byPath.get('own/stale.ts')?.status).toBe('ignored');
    expect(byPath.get('own/stale.ts')?.upstreamLinesAbsent).toBeUndefined();
    expect(byPath.get('plain.ts')?.upstreamLinesAbsent).toBeUndefined();
  });
});
