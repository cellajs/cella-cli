// review:unreviewed

import { describe, expect, it } from 'vitest';
import { checkRenameTable, parseRenameTable, planRenames, renamePath, renameText } from './renames';

const refusal = [
  ['refusals', 'rejections'],
  ['refusal', 'rejection'],
  ['refused', 'rejected'],
  ['refuses', 'rejects'],
  ['refusing', 'rejecting'],
  ['refuse', 'reject'],
];

const table = parseRenameTable(
  JSON.stringify({
    words: [...refusal, ['answer', 'response']],
    tokens: { answerMs: 'responseMs', 'answer-invitation': 'respond-to-invitation' },
    keep: ['ECONNREFUSED'],
    skip: ['backend/drizzle/**'],
    keysOnly: ['shared/locales/**/*.json'],
  }),
);

describe('renameText', () => {
  it.each([
    ['an identifier with a camelCase hump after the word', 'const refusedIds = [];', 'const rejectedIds = [];'],
    ['a word after a camelCase hump', 'class YjsRefusal extends Error {}', 'class YjsRejection extends Error {}'],
    ['a word after an uppercase run', 'class YJSRefusal {}', 'class YJSRejection {}'],
    ['a constant', 'export const REFUSED = 1;', 'export const REJECTED = 1;'],
    ['a constant before a capitalized word', 'REFUSEDIds', 'REJECTEDIds'],
    ['a snake_case key', "'lti_launch_refused'", "'lti_launch_rejected'"],
    ['a dotted locale key', "t('error:export.refused.too_large')", "t('error:export.rejected.too_large')"],
    ['a word beside a digit', 'refused2fa', 'rejected2fa'],
    ['prose in each case, a plural first', 'Refusing it; two refusals, a refusal’s reason.', 'Rejecting it; two rejections, a rejection’s reason.'],
    ['a word inside an identifier', 'isRefusedNow', 'isRejectedNow'],
    ['a token before the word it holds', 'answer-invitation', 'respond-to-invitation'],
    ['a token with its own case', 'answerMs', 'responseMs'],
    ['a word where the token runs on', 'answer-invitations', 'response-invitations'],
    ['a kept term', "code === 'ECONNREFUSED'", "code === 'ECONNREFUSED'"],
    ['a word with no edge before it', 'unrefused', 'unrefused'],
    ['a word with no edge after it', 'refusedly', 'refusedly'],
    ['a match in mixed case', 'refUsed', 'refUsed'],
  ])('renames %s', (_, text, renamed) => {
    expect(renameText(table, 'backend/src/invite.ts', text)).toBe(renamed);
    expect(renameText(table, 'backend/src/invite.ts', renamed)).toBe(renamed);
  });

  it.each([
    ['a skip glob', 'backend/drizzle/0001_refused/migration.sql'],
    ['a changelog', 'CHANGELOG.md'],
    ['a lockfile', 'pnpm-lock.yaml'],
    ['generated output', 'frontend/src/routeTree.gen.ts'],
    ['the alignments folder', 'cella/alignments/20261223T1200-refusal/README.md'],
    ['the pending alignments', 'cella/cella.alignments.json'],
    ['a package folder', 'node_modules/refuse/index.js'],
    ['the pnpm workspace config', 'pnpm-workspace.yaml'],
    ['an npm config', 'frontend/.npmrc'],
  ])('leaves %s alone', (_, path) => {
    expect(renameText(table, path, 'refused')).toBe('refused');
    expect(renamePath(table, path)).toBe(path);
  });

  it('leaves a binary text alone', () => {
    expect(renameText(table, 'public/refused.bin', 'refused\0')).toBe('refused\0');
  });

  it('renames only the keys of a keysOnly JSON file, its formatting kept', () => {
    const json = '{\n  "export": {\n    "refused": { "too_large":   "The export was refused" }\n  },\n  "refused_text" : "Refused"\n}\n';
    expect(renameText(table, 'shared/locales/en/error.json', json)).toBe(
      '{\n  "export": {\n    "rejected": { "too_large":   "The export was refused" }\n  },\n  "rejected_text" : "Refused"\n}\n',
    );
  });
});

describe('renamePath', () => {
  it('renames folder and file names as words and tokens', () => {
    expect(renamePath(table, 'frontend/src/refusals/refusal-dialog.tsx')).toBe('frontend/src/rejections/rejection-dialog.tsx');
    expect(renamePath(table, 'frontend/src/routes/answer-invitation.tsx')).toBe('frontend/src/routes/respond-to-invitation.tsx');
    expect(renamePath(table, 'frontend/src/rejection.tsx')).toBe('frontend/src/rejection.tsx');
  });
});

describe('checkRenameTable', () => {
  const errors = (value: unknown) => checkRenameTable(typeof value === 'string' ? value : JSON.stringify(value)).errors;

  it.each([
    [
      'a target that holds a source form',
      { words: refusal, tokens: { answerMs: 'refused-ms' } },
      ["target 'refused-ms' holds a source form: a second run would rename it again"],
    ],
    [
      'a target that is another source',
      {
        words: [
          ['refusal', 'rejection'],
          ['rejection', 'denial'],
        ],
      },
      ["target 'rejection' holds a source form: a second run would rename it again"],
    ],
    [
      'a source listed twice',
      {
        words: [
          ['refuse', 'reject'],
          ['refuse', 'deny'],
        ],
      },
      ["words: 'refuse' is listed twice"],
    ],
    ['a source mapped to itself', { tokens: { answerMs: 'answerMs' } }, ["'answerMs' maps to itself"]],
    [
      'a source mapped to itself in another letter case',
      { tokens: { WidgetBox: 'widgetBox' } },
      ["'WidgetBox' and 'widgetBox' differ only in letter case"],
    ],
    [
      'a token whose source holds a word target',
      { words: [['widget', 'gadget']], tokens: { gadgetAll: 'toolAll' } },
      ["token 'gadgetAll' holds a word target: a second run would rename it"],
    ],
    ['a word that is not lowercase letters', { words: [['Refuse', 'reject']] }, ['words.0.0: a word is lowercase letters']],
    ['an unknown key', { word: [] }, ['table: Unrecognized key: "word"']],
    ['a source that is not JSON', '{ words: [] }', [expect.stringMatching(/^renames.json is not JSON: /)]],
  ])('rejects %s', (_, value, expected) => {
    expect(errors(value)).toEqual(expected);
  });

  it('passes an empty table and the table of these tests', () => {
    expect(errors({})).toEqual([]);
    expect(errors({ words: refusal, tokens: { answerMs: 'responseMs' }, keep: ['ECONNREFUSED'] })).toEqual([]);
  });
});

describe('planRenames', () => {
  it('moves and rewrites files in one plan, and applies a second table to the paths the first gave', () => {
    const later = parseRenameTable(JSON.stringify({ words: [['rejection', 'denial']] }));
    const plan = planRenames(
      [table, later],
      [
        { path: 'src/refusal.ts', text: 'export const refusedIds = [];\n' },
        { path: 'src/link-to-refusal', fixed: true },
        { path: 'public/refusal.png' },
      ],
    );
    expect(plan.texts).toEqual(new Map([['src/refusal.ts', 'export const rejectedIds = [];\n']]));
    expect(plan.moves).toEqual([
      ['src/refusal.ts', 'src/denial.ts'],
      ['public/refusal.png', 'public/denial.png'],
    ]);
  });

  it('stops when two paths would become one, in letter case or as a file and a folder', () => {
    expect(() => planRenames([table], [{ path: 'src/refused.ts' }, { path: 'src/rejected.ts' }])).toThrow(/src\/refused\.ts and src\/rejected\.ts/);
    expect(() => planRenames([table], [{ path: 'src/Refused.ts' }, { path: 'src/rejected.ts' }])).toThrow(/src\/Refused\.ts and src\/rejected\.ts/);
    expect(() => planRenames([table], [{ path: 'src/refused' }, { path: 'src/rejected/index.ts' }])).toThrow(
      /src\/refused and src\/rejected\/index\.ts/,
    );
    expect(planRenames([table], [{ path: 'src/Rejected.ts' }, { path: 'src/rejected.ts' }]).moves).toEqual([]);
  });

  it('lists each name a rename joined to a name its script already held, once per file, and no prose', () => {
    const plan = planRenames(
      [table],
      [
        { path: 'src/queue.ts', text: 'const refuse = () => {};\nnew Promise((resolve, reject) => refuse());\n' },
        { path: 'src/count.ts', text: 'function count() {\n  const refused = [];\n  const rejected = 0;\n}\n' },
        { path: 'src/assign.js', text: 'refuse = reject;\n' },
        { path: 'src/fresh.ts', text: 'const refused = [];\n' },
        // Two words of an import path or a comment are no names of the script; in SQL every word counts
        { path: 'src/import.ts', text: "import { list } from './reject/refuse';\n// refuse or reject\nexport const reject = list;\n" },
        { path: 'src/check.sql', text: "SELECT 'refused' AS a, 'rejected' AS b; -- refused\n" },
        { path: 'docs/notes.md', text: 'A refused invite is rejected.\n' },
      ],
    );
    expect(plan.joined).toEqual([
      { path: 'src/queue.ts', from: 'refuse', to: 'reject' },
      { path: 'src/count.ts', from: 'refused', to: 'rejected' },
      { path: 'src/assign.js', from: 'refuse', to: 'reject' },
      { path: 'src/check.sql', from: 'refused', to: 'rejected' },
    ]);
  });

  it('lists the table files a rename changed', () => {
    const plan = planRenames(
      [table],
      [
        { path: 'backend/src/invite-db.ts', text: "status: text('status', { enum: ['refused'] }),\n" },
        { path: 'backend/src/user-db.ts', text: "email: text('email'),\n" },
      ],
    );
    expect(plan.tableFiles).toEqual(['backend/src/invite-db.ts']);
  });
});

describe('what a table leaves alone or stops on', () => {
  const neutral = parseRenameTable(
    JSON.stringify({
      words: [
        ['widget', 'gadget'],
        ['gitx', 'git'],
      ],
      keep: ['connection widget'],
      keysOnly: ['locales/*.json'],
    }),
  );

  it.each([
    ['a .git folder', '.gitx/hooks/post-checkout'],
    ['a .git folder in another letter case', 'src/.GITX/config'],
  ])('stops a move into %s', (_, path) => {
    expect(() => planRenames([neutral], [{ path, text: '' }])).toThrow(/an empty, \., \.\. or \.git segment/);
  });

  it('renames the script values of a package.json and nothing else', () => {
    const pkg = (script: string) =>
      `{\n  "name": "widget-app",\n  "scripts": { "widget:check": "${script}" },\n  "dependencies": { "widget-lib": "^1.0.0" }\n}\n`;
    expect(renameText(neutral, 'backend/package.json', pkg('node widget-check.js'))).toBe(pkg('node gadget-check.js'));
  });

  it('stops a keysOnly file whose renamed keys would give one object two equal keys', () => {
    expect(() => renameText(neutral, 'locales/en.json', '{\n  "widget": "a",\n  "gadget": "b"\n}\n')).toThrow(
      'locales/en.json: the word renames give one object two "gadget" keys',
    );
  });

  it('masks a kept term in any letter case', () => {
    expect(renameText(neutral, 'src/a.ts', 'Connection widget lost; one widget')).toBe('Connection widget lost; one gadget');
  });
});
