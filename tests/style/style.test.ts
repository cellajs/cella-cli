// review:unreviewed

import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cliRoot, makeRepo } from '../helpers/style-repo';

const dash = '\u2014';
const word = (...parts: string[]) => parts.join('');
const term = word('invar', 'iant');
const bearing = word('load', '-bearing');
const seam = word('se', 'am');
const maybe = word('may', 'be');
const legacy = word('leg', 'acy');
const name = word('cel', 'la');
const refus = 'refus';
const answ = 'answ';

/** `cella style` as `pnpm cella style` runs it from the root of the repository in `root`. */
function run(root: string, ...args: string[]) {
  const result = spawnSync(join(cliRoot, 'node_modules/.bin/tsx'), [join(cliRoot, 'index.ts'), 'style', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const lines = (...rows: string[]) => rows.map((row) => `${row}\n`).join('');

const dirty = makeRepo({
  'backend/src/rules.ts': [
    `// One ${dash} two ${dash} three`,
    `/** The ${term} holds, ${maybe}. */`,
    `export const a = 1; // the ${seam} and the ${bearing} part`,
    `// ${legacy} path`,
    `const k = '${name}_id';`,
  ].join('\n'),
  'backend/src/long.ts': ['// one', '// two', '// three', '// four', '', 'const x = 1;'].join('\n'),
  [`backend/src/${answ}ers.ts`]: 'export const a = 1;\n',
  'shared/locales/en/common.json': `{\n  "launch_${refus}ed": "Launch ${refus}ed"\n}\n`,
  'cella/infra/c.yaml': [
    `# ${bearing} in infra`,
    `# ${dash} still required`,
    `key: value # ${maybe} later`,
    'run: |',
    `  echo x # ${maybe} shell text`,
  ].join('\n'),
  'shared/config/x.jsonc': ['{', `  // ${term}`, `  "k": "// not a comment ${term} ${dash}"`, '}'].join('\n'),
  'docs/guide.md': [`# Guide ${term}`, '', `Prose ${dash} and \`${dash}\`.`, `The ${bearing} ${seam}.`].join('\n'),
  'CHANGELOG.md': `${dash} ${bearing} ${term}\n`,
  'cella/CHANGELOG.md': `${dash} ${bearing} ${term}\n`,
  'frontend/src/comp.tsx': [
    "import { useCount } from './store';",
    `export const Arrow = () => <div>{/* ${term} */}</div>;`,
    'export function Reader() {',
    '  return <div>{useCount().count}</div>;',
    '}',
  ].join('\n'),
  'frontend/src/store.ts': "import { create } from 'zustand';\nexport const useCount = create(() => ({ count: 0 }));\n",
});

const clean = makeRepo({ 'backend/src/a.ts': '// A plain comment.\nexport const a = 1;\n', 'docs/a.md': '# Plain\n' });

afterAll(() => {
  for (const root of [dirty, clean]) rmSync(root, { recursive: true, force: true });
});

const ok = '[style] OK, terminology, documentation, comments and frontend code follow the required style.';
/** A test repository has no commits and no `origin/main` to measure changed lines from. */
const noBase =
  '[style] skipped the changed-line rules (consequence-tail, class-constant, json-parse-cast, record-cast, css-properties-cast, object-keys-cast, i18n-key-cast, test-cast, keyof-object-cast): HEAD has no merge base with origin/main';
const placement =
  '  backend/src/long.ts:1:1 [detached-long-comment] 4 prose lines; move shared context to a README or attach a concise local constraint to a declaration';
const storeRead = '  frontend/src/comp.tsx:4:16 [store-selector] useCount() subscribes to every field; select the values this component reads';
const tokenBoundary = `  frontend/src/comp.tsx:2:37 [concrete-language] "${term}": name the precise rule, constraint, guarantee, requirement, contract, precondition, or assumption`;
const required = [
  `  backend/src/${answ}ers.ts [replaced-word] "${answ}ers": write response, respond or return`,
  placement,
  `  backend/src/rules.ts:1:8 [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`,
  `  backend/src/rules.ts:1:14 [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`,
  `  backend/src/rules.ts:2:9 [concrete-language] "${term}": name the precise rule, constraint, guarantee, requirement, contract, precondition, or assumption`,
  `  backend/src/rules.ts:2:26 [review-conversation] "${maybe}": resolve the question or track it outside the source comment`,
  `  backend/src/rules.ts:3:41 [${bearing}] "${bearing}": name the dependency, requirement, or failure consequence directly`,
  `  backend/src/rules.ts:5:12 [product-name] "${name}_i": derive it from appConfig or use a neutral name; the product name is not an identifier or wire string`,
  `  cella/infra/c.yaml:2:3 [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`,
  `  cella/infra/c.yaml:3:14 [review-conversation] "${maybe}": resolve the question or track it outside the source comment`,
  `  docs/guide.md:1:9 [concrete-language] "${term}": name the precise rule, constraint, guarantee, requirement, contract, precondition, or assumption`,
  `  docs/guide.md:3:7 [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`,
  `  docs/guide.md:4:5 [${bearing}] "${bearing}": name the dependency, requirement, or failure consequence directly`,
  '  frontend/src/comp.tsx:2:14 [component-declaration] Arrow is an ordinary component; use a named function declaration',
  tokenBoundary,
  storeRead,
  `  shared/config/x.jsonc:2:6 [concrete-language] "${term}": name the precise rule, constraint, guarantee, requirement, contract, precondition, or assumption`,
  `  shared/config/x.jsonc:3:36 [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`,
  `  shared/locales/en/common.json:2:11 [replaced-word] "${refus}ed": write reject, rejected or rejection`,
];
describe('style check', () => {
  it('reports every required finding in file order, changelogs and infra wording excluded', () => {
    expect(run(dirty)).toEqual({
      status: 1,
      stdout: lines(`[style] ${required.length} findings:`, ...required),
      stderr: lines(noBase),
    });
  });

  it('limits the files checked to the requested paths and still knows every store', () => {
    expect(run(dirty, 'backend/src/long.ts', 'frontend/src/comp.tsx').stdout).toBe(
      lines(
        '[style] 4 findings:',
        placement,
        '  frontend/src/comp.tsx:2:14 [component-declaration] Arrow is an ordinary component; use a named function declaration',
        tokenBoundary,
        storeRead,
      ),
    );
  });

  it('prints one line when clean', () => {
    expect(run(clean)).toEqual({ status: 0, stdout: lines(ok), stderr: lines(noBase) });
  });
});

describe("the app's files", () => {
  it('are its workspace packages, root and dot-folders, generated output left out', () => {
    const root = makeRepo({
      'pnpm-workspace.yaml': 'packages:\n  - src\n',
      'reference/old.ts': `// ${dash}\n`,
      'src/new.ts': `// ${dash}\n`,
      'src/icons.gen.json': `["${dash}"]\n`,
      'NOTES.md': `${dash}\n`,
      '.github/README.md': `${dash}\n`,
    });
    const finding = (file: string, at: string) => `  ${file}:${at} [em-dash] "${dash}": split the sentence, use a colon, or drop the clause`;
    try {
      expect(run(root).stdout).toBe(
        lines('[style] 3 findings:', finding('.github/README.md', '1:1'), finding('NOTES.md', '1:1'), finding('src/new.ts', '1:4')),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('tailwind classes', () => {
  const view = [
    "import { cva } from 'class-variance-authority';",
    "import { cn, tw } from './cn';",
    '',
    "const badge = cva('inline-flex bad-base', {",
    "  variants: { size: { sm: 'h-8 bad-variant', lg: ['h-10', 'bad-array'] } },",
    "  compoundVariants: [{ size: 'sm', class: 'bad-compound' }],",
    "  defaultVariants: { size: 'sm' },",
    '});',
    'const cardClass = tw`rounded bad-tagged`;',
    "const edges = ['top', 'bottom'];",
    '',
    'export function rowClass(index: number) {',
    "  if (index === 0) return 'bad-return';",
    "  return edges.includes('top') ? 'p-1' : 'p-2';",
    '}',
    '',
    "export const meta = { argTypes: { className: { control: 'text' } }, args: { className: 'bad-arg' } };",
    '',
    "export function View({ open, size, className = 'bad-default' }: { open: boolean; size: string; className?: string }) {",
    '  return (',
    '    <div className="flex flew-row group/tile soft-text hover:soft-text plain-marker sm:plain-marker toggled in-[.selected]:block">',
    "      <p className={cn('p-2', { hidden: open, 'bad-key': size === 'not-a-class' }, open && 'bad-and', badge({ size: 'sm' }), className)} />",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture line is TSX source holding a template literal
    "      <p className={`text-${size} px-2 ${open ? 'bad-nested' : ''} row-${open ? 'even' : 'odd'} ${cardClass} ${rowClass(1)}`} />",
    '      <span className="selected" />',
    '    </div>',
    '  );',
    '}',
    '',
    'export function toggle(element: HTMLElement) {',
    "  element.classList.toggle('toggled');",
    '}',
  ].join('\n');

  function tailwindRepo(stylesheet: string): string {
    return makeRepo(
      {
        'frontend/package.json': '{ "name": "frontend", "private": true }\n',
        'frontend/src/styling/app.css': stylesheet,
        'frontend/src/view.tsx': view,
        'frontend/src/view.test.tsx': 'export const probe = <div className="made-up" />;\n',
      },
      { frontend: true },
    );
  }

  const stylesheet = lines("@import 'tailwindcss';", '@utility soft-text {', '  color: red;', '}', '.plain-marker {', '  color: red;', '}');

  const deadMessage = 'Tailwind compiles no CSS for it and no stylesheet or script selects it; fix the name or remove it';
  const dead = (at: string, className: string) => `  frontend/src/view.tsx:${at} [tailwind-class] "${className}": ${deadMessage}`;

  it('reports class names that compile to no CSS and that no stylesheet, script or selector uses', () => {
    const root = tailwindRepo(stylesheet);
    try {
      expect(run(root)).toEqual({
        status: 1,
        stderr: lines(noBase),
        stdout: lines(
          '[style] 13 findings:',
          dead('4:32', 'bad-base'),
          dead('5:32', 'bad-variant'),
          dead('5:60', 'bad-array'),
          dead('6:44', 'bad-compound'),
          dead('9:30', 'bad-tagged'),
          dead('13:28', 'bad-return'),
          dead('17:89', 'bad-arg'),
          dead('19:49', 'bad-default'),
          dead('21:26', 'flew-row'),
          '  frontend/src/view.tsx:21:85 [tailwind-class] "sm:plain-marker": plain-marker is a plain CSS class, so variants and ! do not apply to it; define it with @utility',
          dead('22:48', 'bad-key'),
          dead('22:93', 'bad-and'),
          dead('23:50', 'bad-nested'),
        ),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("loads the app's utilities from the app stylesheet that imports the Tailwind one", () => {
    const root = makeRepo(
      {
        'frontend/package.json': '{ "name": "frontend", "private": true }\n',
        'frontend/src/styling/tailwind.css': lines("@import 'tailwindcss';"),
        'frontend/src/styling/tailwind.app.css': lines('@import "./tailwind.css";', '@utility soft-text {', '  color: red;', '}'),
        'frontend/src/card.tsx': 'export const card = <div className="flex hover:soft-text bad-card" />;\n',
      },
      { frontend: true },
    );
    try {
      expect(run(root, 'frontend/src/card.tsx').stdout).toBe(
        lines('[style] 1 finding:', `  frontend/src/card.tsx:1:58 [tailwind-class] "bad-card": ${deadMessage}`),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports a stylesheet Tailwind cannot load on the entry file', () => {
    const root = tailwindRepo(`${stylesheet}.box {\n  @apply p-2 bad-apply;\n}\n`);
    try {
      expect(run(root, 'frontend/src/styling/app.css')).toEqual({
        status: 1,
        stderr: lines(noBase),
        stdout: lines(
          '[style] 1 finding:',
          '  frontend/src/styling/app.css [tailwind-class] Tailwind cannot load this stylesheet: Cannot apply unknown utility class `bad-apply`',
        ),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
