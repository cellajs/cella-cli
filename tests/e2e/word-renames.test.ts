// review:unreviewed

/**
 * E2E tests for an alignment's word renames: upstream renames a word with `align rename`, and the upgrade that brings
 * the alignment applies its table to the upgrade point and to the app before it merges, so the rename itself never
 * conflicts. The control upgrade ships the same sweep without the table and conflicts where the app edited near it.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAlignRename } from '../../src/upstream/align-rename';
import { runAnalyze } from '../../src/upstream/analyze';
import { parseRenameTable } from '../../src/upstream/renames';
import { runUpgrade, runUpgradeCommand } from '../../src/upstream/upgrade';
import { upgradeFinishedMerge } from '../../src/upstream/upgrade-branch';
import { withUpgradePointGraft } from '../../src/upstream/upgrade-point';
import { renameTree } from '../../src/upstream/upgrade-renames';
import { commitSquash, git, mergeInProgress } from '../../src/utils/git';
import { buildRuntimeConfig, createTestEnv, exec, fetchUpstream, makeCommit, readRepoFile, type TestEnv, write } from '../helpers/test-env';

vi.mock('node:child_process', async (importOriginal) => {
  const { mockPnpmAndGh } = await import('../helpers/mock-pnpm-gh');
  return mockPnpmAndGh(await importOriginal<typeof import('node:child_process')>());
});

const alignment = '20261223T1200-refusal-becomes-rejection';
const folder = `cella/alignments/${alignment}`;

const table = {
  words: [
    ['refusals', 'rejections'],
    ['refusal', 'rejection'],
    ['refused', 'rejected'],
    ['refuse', 'reject'],
  ],
  keep: ['ECONNREFUSED'],
  keysOnly: ['shared/locales/**/*.json'],
};

const invite = (lines: { push?: string; extra?: string; constant: string; unrelated: string }) =>
  [
    '// Invitations a user refused stay listed',
    'export const refusedIds: string[] = [];',
    '',
    'export function markRefused(id: string) {',
    `  ${lines.push ?? 'refusedIds.push(id);'}`,
    ...(lines.extra ? [lines.extra] : []),
    '}',
    '',
    'export class YjsRefusal extends Error {}',
    '',
    "export const lockCode = 'ECONNREFUSED';",
    '',
    lines.constant,
    '',
    lines.unrelated,
    '',
  ].join('\n');

const reasons = (list: string) =>
  `export const refusalReasons = [${list}];\n${Array.from({ length: 12 }, (_, at) => `// reason note ${at}\n`).join('')}`;

const appEdit = "  console.info('marked', id);";

describe('word renames e2e', () => {
  let env: TestEnv;
  const head = (cwd: string, format: string) => execSync(`git log -1 --format=${format}`, { cwd, encoding: 'utf8' }).trim();
  const status = (cwd: string) => execSync('git status --porcelain', { cwd, encoding: 'utf8' }).trim();

  /**
   * Upstream ships a file whose words the app uses, a file named by the word and a locale file. The app edits the
   * template file next to renamed lines, edits the pinned file and adds a file of its own that uses the words.
   */
  beforeEach(() => {
    env = createTestEnv({
      files: {
        'backend/src/invite.ts': invite({ constant: "export const REFUSED = 'refused';", unrelated: 'export const unrelated = 1;' }),
        'backend/src/refusal-reasons.ts': reasons("'spam'"),
        'shared/locales/en/error.json': '{\n  "export": {\n    "refused": "The export was refused"\n  }\n}\n',
        'package.json': '{"name": "test-upstream"}\n',
      },
    });
    makeCommit(env.repoRoot, {
      files: {
        'backend/src/invite.ts': invite({ extra: appEdit, constant: "export const REFUSED = 'refused';", unrelated: 'export const unrelated = 1;' }),
        'backend/src/refusal-reasons.ts': reasons("'spam', 'app-only'"),
        'backend/src/app-own.ts': "import { markRefused, refusedIds } from './invite';\nimport { refusalReasons } from './refusal-reasons';\n",
      },
      message: 'feat: app edits',
    });
  });

  afterEach(() => {
    env.cleanup();
  });

  /** Upstream sweeps the word with the CLI, then changes a renamed line by hand, an unrelated line and the pinned file. */
  async function upstreamSweep(shipTable: boolean): Promise<string> {
    write(env.upstreamPath, {
      [`${folder}/README.md`]: '---\nbreaking: true\nclientCacheBump: false\ncaughtBy: compiler\n---\n\n# Refusal becomes rejection\n\nOne word.\n',
      [`${folder}/renames.json`]: `${JSON.stringify(table, null, 2)}\n`,
    });
    const upstream = { ...buildRuntimeConfig(env), repoRoot: env.upstreamPath };
    await runAlignRename(upstream, alignment, true);
    if (!shipTable) fs.rmSync(path.join(env.upstreamPath, folder, 'renames.json'));
    makeCommit(env.upstreamPath, { files: {}, message: 'refactor: refused becomes rejected' });
    return makeCommit(env.upstreamPath, {
      files: {
        'backend/src/invite.ts': invite({
          push: 'rejectedIds.push(id);',
          constant: "export const REJECTED = 'rejected' as const;",
          unrelated: 'export const unrelated = 2;',
        })
          .replace('refused stay', 'rejected stay')
          .replace('markRefused', 'markRejected')
          .replace('refusedIds:', 'rejectedIds:')
          .replace('YjsRefusal', 'YjsRejection'),
        'backend/src/rejection-reasons.ts': reasons("'spam', 'abuse'").replace('refusalReasons', 'rejectionReasons'),
      },
      message: 'feat: abuse is a reason',
    });
  }

  it('align rename counts without --write and renames words, keys and paths with it', async () => {
    makeCommit(env.upstreamPath, {
      files: {
        'backend/src/queue.ts': 'const refuse = () => {};\nnew Promise((resolve, reject) => refuse());\n',
        'backend/src/invite-db.ts': "export const statuses = ['refused'];\n",
      },
      message: 'feat: a queue and a table',
    });
    write(env.upstreamPath, { [`${folder}/renames.json`]: `${JSON.stringify(table)}\n` });
    const upstream = { ...buildRuntimeConfig(env), repoRoot: env.upstreamPath };
    const before = status(env.upstreamPath);

    const printed: string[] = [];
    const spy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));
    try {
      await runAlignRename(upstream, alignment, false);
      expect(status(env.upstreamPath)).toBe(before);
      expect(printed).toContain('5 files changed, 1 file moved');
      expect(printed.join('\n')).toMatch(/^1 file where a rename joined two names: .+\n.+backend\/src\/queue\.ts: refuse → reject/m);
      expect(printed.join('\n')).toMatch(/^1 table file changed: .+\n.+backend\/src\/invite-db\.ts/m);
      await runAlignRename(upstream, alignment, true);
    } finally {
      spy.mockRestore();
    }
    expect(readRepoFile(env.upstreamPath, 'backend/src/invite.ts')).toContain('export class YjsRejection extends Error {}');
    expect(readRepoFile(env.upstreamPath, 'backend/src/invite.ts')).toContain("export const lockCode = 'ECONNREFUSED';");
    expect(readRepoFile(env.upstreamPath, 'backend/src/rejection-reasons.ts')).toContain('export const rejectionReasons');
    expect(readRepoFile(env.upstreamPath, 'backend/src/refusal-reasons.ts')).toBeNull();
    expect(readRepoFile(env.upstreamPath, 'shared/locales/en/error.json')).toBe(
      '{\n  "export": {\n    "rejected": "The export was refused"\n  }\n}\n',
    );
    expect(readRepoFile(env.upstreamPath, `${folder}/renames.json`)).toContain('"refused"');
  });

  it('merges the renames without a conflict, keeps the app edits, renames its own file and brings the hand-changed line', async () => {
    const upstreamTip = await upstreamSweep(true);
    fetchUpstream(env.repoRoot);
    const config = buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] });
    const appHead = head(env.repoRoot, '%H');

    // The dry run classifies the way the upgrade will and leaves the app as it is
    const preview = await runAnalyze(config, {});
    expect(preview.files.find((file) => file.path === 'backend/src/invite.ts')?.status).toBe('diverged');
    expect(preview.files.find((file) => file.path === 'backend/src/rejection-reasons.ts')).toMatchObject({ status: 'pinned', resolution: 'keep' });
    expect(preview.files.some((file) => file.path === 'backend/src/refusal-reasons.ts')).toBe(false);
    expect(head(env.repoRoot, '%H')).toBe(appHead);
    expect(status(env.repoRoot)).toBe('');

    const result = await runUpgrade(config);
    expect(result.conflicts).toEqual([]);
    expect(readRepoFile(env.repoRoot, 'backend/src/invite.ts')).toBe(
      invite({
        push: 'rejectedIds.push(id);',
        extra: appEdit,
        constant: "export const REJECTED = 'rejected' as const;",
        unrelated: 'export const unrelated = 2;',
      })
        .replace('refused stay', 'rejected stay')
        .replace('markRefused', 'markRejected')
        .replace('refusedIds:', 'rejectedIds:')
        .replace('YjsRefusal', 'YjsRejection'),
    );
    expect(readRepoFile(env.repoRoot, 'backend/src/app-own.ts')).toBe(
      "import { markRejected, rejectedIds } from './invite';\nimport { rejectionReasons } from './rejection-reasons';\n",
    );
    // The pin moved with its file: the app's copy stays whole against upstream's edit
    expect(readRepoFile(env.repoRoot, 'backend/src/rejection-reasons.ts')).toBe(
      reasons("'spam', 'app-only'").replace('refusalReasons', 'rejectionReasons'),
    );
    expect(readRepoFile(env.repoRoot, 'backend/src/refusal-reasons.ts')).toBeNull();
    expect(readRepoFile(env.repoRoot, 'shared/locales/en/error.json')).toContain('"rejected": "The export was refused"');

    // The renames sit in a commit of their own under the staged merge, which is upstream's own commit
    expect(head(env.repoRoot, '%s')).toBe(`refactor: apply the word renames of alignment ${alignment}`);
    expect(head(env.repoRoot, '%P')).toBe(appHead);
    expect(await git(['rev-parse', 'MERGE_HEAD'], env.repoRoot)).toBe(upstreamTip);
    expect(await upgradeFinishedMerge(env.repoRoot)).toBe(true);
    expect(await git(['replace', '-l'], env.repoRoot)).toBe('');

    await git(['add', '-A'], env.repoRoot);
    await commitSquash(env.repoRoot, 'chore: upgrade upstream cella');
    const again = await runUpgrade(buildRuntimeConfig(env, { pinned: ['backend/src/rejection-reasons.ts'] }));
    expect(again.conflicts).toEqual([]);
    expect(again.files.every((file) => file.resolution === 'none')).toBe(true);
    expect(await mergeInProgress(env.repoRoot)).toBe(false);
  });

  it('leaves a file the app added as it is where a rename would join two of its names, and lists it', async () => {
    // tracy: its own function called the template's, and the table gave both one name
    const own = "import { refuseUrl } from './invite';\nexport const rejectUrl = (url: string) => refuseUrl(url);\n";
    const mock = "vi.mock('./refuseUrl');\nexport const rejectUrl = 1;\n";
    makeCommit(env.repoRoot, { files: { 'backend/src/own-url.ts': own, 'backend/src/own-mock.ts': mock }, message: 'feat: own url' });
    await upstreamSweep(true);
    fetchUpstream(env.repoRoot);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await runUpgrade(buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] }));
    const printed = info.mock.calls.flat().join('\n');
    info.mockRestore();
    expect(readRepoFile(env.repoRoot, 'backend/src/own-url.ts')).toBe(own);
    // A path in a string is no name of the code
    expect(readRepoFile(env.repoRoot, 'backend/src/own-mock.ts')).toBe(mock.replace('refuseUrl', 'rejectUrl'));
    expect(printed).toMatch(/where no rename was applied.*\n.*backend\/src\/own-url\.ts: refuseUrl → rejectUrl/);
  });

  it('lists the script values the renames changed at the review stop, and commits the upgrade on top of them', async () => {
    makeCommit(env.repoRoot, {
      files: { 'package.json': '{"name": "test-upstream", "scripts": {"check:refusals": "node check-refusals.js"}}\n' },
      message: 'chore: app script',
    });
    await upstreamSweep(true);
    // The test app is a clone of upstream: without this its trunk tracks upstream and fast-forwards to it
    exec('git branch --unset-upstream main', env.repoRoot);
    const config = buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] });
    const printed: string[] = [];
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));

    expect(await runUpgradeCommand(config)).toBe(0);
    expect(printed.join('\n')).toMatch(/→ package\.json .*scripts\.check:refusals/);
    expect(printed.join('\n')).toContain('git diff --cached HEAD^');

    expect(await runUpgradeCommand(config)).toBe(0);
    vi.restoreAllMocks();
    expect(exec('git log -2 --format=%s', env.repoRoot)).toMatch(/^chore: upgrade cella to \S+\nrefactor: apply the word renames of alignment /);
  });

  it('says at a conflict stop and at its rerun that HEAD is the rename commit', async () => {
    makeCommit(env.repoRoot, {
      files: {
        'backend/src/invite.ts': invite({ extra: appEdit, constant: "export const REFUSED = 'refused';", unrelated: 'export const unrelated = 3;' }),
      },
      message: 'feat: app value',
    });
    await upstreamSweep(true);
    exec('git branch --unset-upstream main', env.repoRoot);
    const config = buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] });
    const printed: string[] = [];
    vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')));

    for (let run = 0; run < 2; run++) {
      printed.length = 0;
      expect(await runUpgradeCommand(config)).toBe(1);
      expect(printed.join('\n')).toContain('git diff --cached HEAD^');
      expect(printed.join('\n')).toContain('HEAD is the rename commit');
    }
    vi.restoreAllMocks();
  });

  it('merges against the renamed upgrade point after a killed run left its graft, and keeps a graft made by hand', async () => {
    const upstreamTip = await upstreamSweep(true);
    fetchUpstream(env.repoRoot);
    const upgradePoint = exec(`git rev-parse ${upstreamTip}~2`, env.repoRoot);
    const lone = exec(`git commit-tree ${upgradePoint}^{tree} -m lone`, env.repoRoot);
    exec(`git replace --graft ${lone} ${upgradePoint}`, env.repoRoot);
    // The killed run grafted upstream's tip onto a base without the renames and never removed it
    const unrenamed = exec(`git commit-tree ${upgradePoint}^{tree} -p ${upgradePoint} -m unrenamed`, env.repoRoot);
    await new Promise<void>((grafted) => {
      void withUpgradePointGraft(env.repoRoot, [upstreamTip], unrenamed, () => {
        grafted();
        return new Promise<never>(() => {});
      });
    });

    const result = await runUpgrade(buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] }));
    expect(result.conflicts).toEqual([]);
    expect(await git(['replace', '-l'], env.repoRoot)).toBe(lone);
  });

  it('conflicts where the app edited near the renamed lines when the alignment holds no table', async () => {
    await upstreamSweep(false);
    fetchUpstream(env.repoRoot);
    const appHead = head(env.repoRoot, '%H');

    const result = await runUpgrade(buildRuntimeConfig(env, { pinned: ['backend/src/refusal-reasons.ts'] }));
    expect(result.conflicts).toContain('backend/src/invite.ts');
    expect(head(env.repoRoot, '%H')).toBe(appHead);
  });
});

describe('renameTree', () => {
  let env: TestEnv;
  const table = parseRenameTable(JSON.stringify({ words: [['widget', 'gadget']] }));
  const paths = (tree: string) => exec(`git ls-tree -r --name-only ${tree} docs src`, env.repoRoot).split('\n');

  afterEach(() => {
    env.cleanup();
  });

  it('moves a file and a symlink with their folder when no text holds a word', async () => {
    env = createTestEnv({ files: { 'docs/widget/guide.md': '# Guide\n' } });
    exec('ln -s guide.md docs/widget/latest.md && git add -A && git commit -qm link', env.repoRoot);

    const renamed = await renameTree(env.repoRoot, 'HEAD', [table]);
    expect(paths(renamed.tree)).toEqual(['docs/gadget/guide.md', 'docs/gadget/latest.md']);
    expect(exec(`git cat-file -p ${renamed.tree}:docs/gadget/latest.md`, env.repoRoot)).toBe('guide.md');
  });

  it('renames texts when the git config turns color on', async () => {
    env = createTestEnv({ files: { 'src/value.ts': 'export const widget = 1;\n' } });
    exec('git config color.ui always', env.repoRoot);

    const renamed = await renameTree(env.repoRoot, 'HEAD', [table]);
    expect(exec(`git cat-file -p ${renamed.tree}:src/value.ts`, env.repoRoot)).toBe('export const gadget = 1;');
  });
});
