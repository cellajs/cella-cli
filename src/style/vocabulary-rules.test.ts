// review:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { productNameRule, replacedWordRule, sourceControlTermRule } from './vocabulary-rules';

const legacyTerm = ['fo', 'rk'].join('');

describe('source-control-term', () => {
  it('finds the term in prose, casing, plurals, and keys', () => {
    const source = [`${legacyTerm}-owned`, `${legacyTerm}Breaking: true`, legacyTerm.toUpperCase(), `${legacyTerm}s`].join('\n');

    expect(check([sourceControlTermRule], 'example.md', source).map(({ line, term }) => ({ line, term }))).toEqual([
      { line: 1, term: legacyTerm },
      { line: 2, term: legacyTerm },
      { line: 3, term: legacyTerm.toUpperCase() },
      { line: 4, term: legacyTerm },
    ]);
  });

  it("reads a script's comments alone: an API name in its code is no vocabulary", () => {
    const source = [
      `import { ${legacyTerm} } from 'node:child_process';`,
      `const child = ${legacyTerm}(entry); // a ${legacyTerm} of the worker`,
      `/** Starts a ${legacyTerm}. */`,
      'export const start = () => child;',
    ].join('\n');

    expect(check([sourceControlTermRule], 'example.ts', source).map(({ line, column }) => ({ line, column }))).toEqual([
      { line: 2, column: 33 },
      { line: 3, column: 14 },
    ]);
  });

  it('skips the upgrade marker comments but not the term elsewhere on the same lines', () => {
    const source = [
      `const a = 1; // ${legacyTerm}: keeps the app's default`,
      `/* ${legacyTerm}: multi`,
      `   line */ /* a ${legacyTerm} after it */`,
      `<!-- ${legacyTerm}: app copy -->`,
      '/**',
      ` * ${legacyTerm}: the app keeps its own default`,
      ` * and a ${legacyTerm} word on a later line still counts`,
      ' */',
    ].join('\n');

    expect(check([sourceControlTermRule], 'example.ts', source).map(({ line, column, term }) => ({ line, column, term }))).toEqual([
      { line: 3, column: 17, term: legacyTerm },
      { line: 7, column: 10, term: legacyTerm },
    ]);
  });

  it('skips a `#` marker line in the files whose comments start with `#`, and nowhere else', () => {
    const source = [`  '@babel/traverse': 7.29.0 # ${legacyTerm}: pinned until the upstream fix`, `  # ${legacyTerm}: the app's own catalog`].join(
      '\n',
    );

    expect(check([sourceControlTermRule], 'pnpm-workspace.yaml', source)).toEqual([]);
    for (const file of ['Dockerfile', '.dockerignore', '.gitignore', '.env.example', 'scripts/run.sh']) {
      expect(check([sourceControlTermRule], file, `# ${legacyTerm}: the app's own step`)).toEqual([]);
    }
    // A Markdown heading is text
    expect(check([sourceControlTermRule], 'README.md', `# ${legacyTerm}: a heading`)).toHaveLength(1);
    // Inside a value a `#` starts no comment
    expect(check([sourceControlTermRule], 'pnpm-workspace.yaml', `key: abc#${legacyTerm}: value`)).toHaveLength(1);
  });

  it('finds the term in a file path', () => {
    const findings = check([sourceControlTermRule], `src/${legacyTerm}-config.ts`, 'export {};');

    expect(findings).toEqual([
      {
        file: `src/${legacyTerm}-config.ts`,
        rule: 'source-control-term',
        term: legacyTerm,
        message: 'use template/app terminology',
      },
    ]);
  });

  it('allows the Cella CLI configuration', () => {
    expect(check([sourceControlTermRule], 'cella/cella.config.ts', legacyTerm)).toEqual([]);
  });

  it('allows the release-please changelogs, template and app root alike', () => {
    expect(check([sourceControlTermRule], 'cella/CHANGELOG.md', legacyTerm)).toEqual([]);
    expect(check([sourceControlTermRule], 'CHANGELOG.md', legacyTerm)).toEqual([]);
  });
});

describe('product-name', () => {
  const name = ['cel', 'la'].join('');

  it('finds the product name in identifiers, claims, DNS records and URLs of app logic', () => {
    const source = [
      `const claim = '${name}_kind';`,
      `type ${name[0].toUpperCase()}${name.slice(1)}TokenClaims = {};`,
      `const host = \`_${name}-verification.\${domain}\`;`,
      `const url = 'https://www.${name}js.com/mcp';`,
    ].join('\n');
    expect(check([productNameRule], 'backend/src/modules/x/x.ts', source).map(({ line, term }) => ({ line, term }))).toEqual([
      { line: 1, term: `${name}_k` },
      { line: 2, term: 'CellaT' },
      { line: 3, term: `_${name}-` },
      { line: 4, term: `${name}js.com` },
    ]);
  });

  it('leaves prose, tags and module maintainers alone', () => {
    const source = [`// none in ${name}; apps with other vocabularies add theirs`, `tags: ['me', '${name}'],`, `maintainer: '${name}',`].join('\n');
    expect(check([productNameRule], 'backend/src/modules/x/x.ts', source)).toEqual([]);
  });

  it('covers logic roots only, never tests, config, docs or the marketing site', () => {
    const source = `const url = 'https://www.${name}js.com';`;
    expect(check([productNameRule], 'backend/src/x.test.ts', source)).toEqual([]);
    expect(check([productNameRule], 'shared/config/config.default.ts', source)).toEqual([]);
    expect(check([productNameRule], 'frontend/src/modules/marketing/about.tsx', source)).toEqual([]);
    expect(check([productNameRule], 'frontend/src/content/docs/x.mdx', source)).toEqual([]);
    expect(check([productNameRule], 'infra/lib/x.ts', source)).toEqual([]);
    expect(check([productNameRule], 'frontend/src/modules/me/x.tsx', source)).toHaveLength(1);
  });
});

describe('replaced-word', () => {
  // Stems that hold no form themselves, so a rename of this repository leaves the cases as written
  const refus = 'refus';
  const answ = 'answ';
  const Refus = 'Refus';
  const Answ = 'Answ';
  const min = 'min';
  const Min = 'Min';
  const counted = 'counted';
  const spread = 'spread';
  const lost = 'lost';
  const capital = (word: string) => `${word[0].toUpperCase()}${word.slice(1)}`;
  const reject = 'write reject, rejected or rejection';
  const respond = 'write response, respond or return';
  const issue = 'write issue, generate or create';
  const durable = 'write durable signal';
  const jitter = 'write jitter window';
  const reset = 'write full reset';
  const found = (file: string, source: string) =>
    check([replacedWordRule], file, source).map(({ line, column, term, message }) => ({ line, column, term, message }));

  it.each([
    [`${refus}e`, `${refus}e`, reject],
    [`${refus}ed`, `${refus}ed`, reject],
    [`${refus}es`, `${refus}es`, reject],
    [`${refus}ing`, `${refus}ing`, reject],
    [`${refus}al`, `${refus}al`, reject],
    [`${refus}als`, `${refus}als`, reject],
    [`${answ}er`, `${answ}er`, respond],
    [`${answ}ers`, `${answ}ers`, respond],
    [`${answ}ered`, `${answ}ered`, respond],
    [`${answ}ering`, `${answ}ering`, respond],
    [`un${answ}ered`, `un${answ}ered`, respond],
    // Capitalized and uppercase, inside a longer identifier; a camelCase hump after a form is no plural
    [`const ${refus}edIds = [];`, `${refus}ed`, reject],
    [`class Yjs${Refus}al {}`, `${Refus}al`, reject],
    [`lti_launch_${refus}ed`, `${refus}ed`, reject],
    [`${refus.toUpperCase()}AL_REASON`, `${refus.toUpperCase()}AL`, reject],
    [`${refus}alSpan`, `${refus}al`, reject],
    [`const ${answ}erMs = 5;`, `${answ}er`, respond],
    [`type Range${Answ}er = {};`, `${Answ}er`, respond],
    [`${answ}erSchema`, `${answ}er`, respond],
    [`${min}t`, `${min}t`, issue],
    [`${min}ts`, `${min}ts`, issue],
    [`${min}ted`, `${min}ted`, issue],
    [`${min}ting`, `${min}ting`, issue],
    [`const ${min}tedAt = now;`, `${min}ted`, issue],
    [`function ${min}tToken() {}`, `${min}t`, issue],
    [`await re${Min}t(key)`, `${Min}t`, issue],
    [`${min.toUpperCase()}TED_KEY`, `${min.toUpperCase()}TED`, issue],
    // A phrase: its words joined by a space, hyphen, underscore or camelCase hump, at the start of a word or identifier
    [`a ${counted} signal`, `${counted} signal`, durable],
    [`${counted}-signals`, `${counted}-signals`, durable],
    [`type ${counted}Signal = {};`, `${counted}Signal`, durable],
    [`is${capital(counted)}Signals()`, `${capital(counted)}Signals`, durable],
    [`${counted.toUpperCase()}_SIGNAL`, `${counted.toUpperCase()}_SIGNAL`, durable],
    [`${capital(spread)} window of a reconnect`, `${capital(spread)} window`, jitter],
    [`const ${spread}WindowMs = 30_000;`, `${spread}Window`, jitter],
    [`${spread}_windows`, `${spread}_windows`, jitter],
    [`the ${lost} cases`, `${lost} cases`, reset],
    [`handle${capital(lost)}Case()`, `${capital(lost)}Case`, reset],
    [`${lost.toUpperCase()}-CASE`, `${lost.toUpperCase()}-CASE`, reset],
  ])('finds %s', (source, term, message) => {
    expect(found('backend/src/x.ts', source)).toEqual([{ line: 1, column: source.indexOf(term) + 1, term, message }]);
  });

  it('finds a phrase wrapped over two lines of a comment or prose, the term on one line', () => {
    const script = ['/**', ` * Reloads the whole list in the ${lost}`, ' * case, when the client missed a sync counter.', ' */'].join('\n');
    expect(found('backend/src/x.ts', script)).toEqual([{ line: 2, column: 34, term: `${lost} case`, message: reset }]);
    expect(found('backend/src/x.ts', `// the ${spread}\n// window of a reconnect`).map(({ term }) => term)).toEqual([`${spread} window`]);
    expect(found('docs/sync.md', `A ${counted}\nsignal stays in the stream.`).map(({ line, term }) => ({ line, term }))).toEqual([
      { line: 1, term: `${counted} signal` },
    ]);
  });

  // The reset phrase has no such accident to pin: no other word ends in `lost`
  it.each([
    'randomInt(62)',
    'const minTypedFontPx = 12;',
    `a dis${counted} signal`,
    `dis${counted}Signal`,
    `DIS${counted.toUpperCase()}_SIGNAL`,
    `a wide${spread} window`,
    `const wide${spread}Window = true;`,
  ])('passes %s, which holds no replaced word', (source) => {
    expect(found('backend/src/x.ts', source)).toEqual([]);
  });

  it('reads the whole text: code, strings and comments of a script, Markdown prose and code blocks', () => {
    const script = [`// The ${answ}er of the API`, `const reason = '${refus}ed';`, 'export {};'].join('\n');
    expect(found('backend/src/x.ts', script).map(({ line, column }) => ({ line, column }))).toEqual([
      { line: 1, column: 8 },
      { line: 2, column: 17 },
    ]);
    const doc = ['# Guide', '', `The API ${refus}es it.`, '', '```ts', `const ${answ}ered = true;`, '```'].join('\n');
    expect(found('docs/guide.md', doc).map(({ line, column }) => ({ line, column }))).toEqual([
      { line: 3, column: 9 },
      { line: 6, column: 7 },
    ]);
    for (const file of ['schema.sql', 'ci.yml', 'run.sh', 'theme.css', 'config.json']) {
      expect(found(file, `x ${refus}al`)).toHaveLength(1);
    }
  });

  it('finds a form in a file or folder name, the finding on the path itself', () => {
    expect(check([replacedWordRule], `frontend/src/${answ}ers/${refus}ed-values.ts`, 'export {};')).toEqual([
      { file: `frontend/src/${answ}ers/${refus}ed-values.ts`, rule: 'replaced-word', term: `${refus}ed`, message: reject },
      { file: `frontend/src/${answ}ers/${refus}ed-values.ts`, rule: 'replaced-word', term: `${answ}ers`, message: respond },
    ]);
  });

  it("reads a locale file's keys alone: a value is text for users", () => {
    const locale = [
      '{',
      `  "lti_launch_${refus}ed": "Launch ${refus}ed",`,
      `  "quoted": "a \\"${answ}er\\": kept",`,
      `  "nested": { "${answ}ered": "${answ}ered" }`,
      '}',
    ].join('\n');
    expect(found('shared/locales/en/error.json', locale).map(({ line, column, term }) => ({ line, column, term }))).toEqual([
      { line: 2, column: 15, term: `${refus}ed` },
      { line: 4, column: 16, term: `${answ}ered` },
    ]);
    // A JSON file outside a `locales` folder is read whole
    expect(found('shared/config/x.json', `{ "k": "${refus}ed" }`)).toHaveLength(1);
  });

  it.each([
    'ECONNREFUSED',
    `new Error('connect ECONNREFUSED 127.0.0.1:5432')`,
    `{ code: 'econnrefused' }`,
    `connection ${refus}ed`,
    `Connection ${refus}ed by peer`,
  ])('passes the kept term in %s', (source) => {
    expect(found('backend/src/x.ts', source)).toEqual([]);
  });

  it('passes the FAQ key and still finds the word beside it', () => {
    expect(found('frontend/src/x.tsx', `t(\`about:faq.${answ}er_\${n}\`)`)).toEqual([]);
    expect(found('frontend/src/x.tsx', `const ${answ}er = 'about:faq.${answ}er_1';`).map(({ column }) => column)).toEqual([7]);
  });

  it('finds a form beside a kept term', () => {
    expect(found('backend/src/x.ts', `const ${refus}ed = { code: 'ECONNREFUSED' };`).map(({ column }) => column)).toEqual([7]);
  });

  it.each([
    'CHANGELOG.md',
    'cella/CHANGELOG.md',
    `cella/alignments/20261218T0011-${refus}ed-values/README.md`,
    'cella/cella.alignments.json',
    'backend/drizzle/20261209151812_baseline/migration.sql',
    'cella/AGENTS.md',
    'cella/a11y-ledger.json',
    'pnpm-lock.yaml',
  ])('skips %s', (file) => {
    expect(found(file, `${refus}ed ${answ}ers`)).toEqual([]);
  });
});
