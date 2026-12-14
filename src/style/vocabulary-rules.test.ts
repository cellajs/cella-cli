// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { productNameRule, sourceControlTermRule } from './vocabulary-rules';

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
