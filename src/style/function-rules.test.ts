// review:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { functionRules } from './function-rules';

const file = 'backend/src/modules/example/operations/update-example.ts';
const lines = (...text: string[]) => `${text.join('\n')}\n`;
const rules = (source: string, path = file) => check(functionRules, path, source).map(({ rule, term }) => `${rule} ${term}`);
/** What `--fix` makes of `source`; a second run must find nothing and change nothing. */
function fix(source: string, path = file) {
  const run = (text: string) => functionRules.reduce((result, rule) => (rule.reads(path) ? (rule.fix?.(path, result) ?? result) : result), text);
  const fixed = run(source);
  expect(run(fixed)).toBe(fixed);
  expect(rules(fixed, path)).toEqual([]);
  return fixed;
}

describe('function-declaration', () => {
  it.each([
    [
      'export const add = (a: number, b: number): number => { return a + b; };',
      'export function add(a: number, b: number): number { return a + b; }',
    ],
    ['const load = async <T extends Row>(id: string) => { await id; };', 'async function load<T extends Row>(id: string) { await id; }'],
    ['const first = rows => { return rows[0]; };', 'function first(rows) { return rows[0]; }'],
    ['const isRow = (value: unknown): value is Row => { return !!value; };', 'function isRow(value: unknown): value is Row { return !!value; }'],
    ['const reject = () => { throw new Error(); };', 'function reject(): never { throw new Error(); }'],
    ['const reject = async () => { throw new Error(); };', 'async function reject(): Promise<never> { throw new Error(); }'],
    ['const pick = (a) => { if (a) return 1; throw new Error(); };', 'function pick(a) { if (a) return 1; throw new Error(); }'],
  ])('rewrites %s', (source, expected) => {
    expect(fix(lines(source))).toBe(lines(expected));
  });

  it.each([
    ['one expression', 'const add = (a, b) => a + b;'],
    ['a typed const', 'const handler: Handler = (ctx) => { ctx.end(); };'],
    ['an outer this', 'const bound = () => { this.run(); };'],
    ['a nested arrow', 'function outer() { const inner = () => { run(); }; return inner; }'],
    ['a wrapped function', 'const guard = xMiddleware({}, async (ctx) => { await ctx; });'],
  ])('leaves %s alone', (_, source) => {
    expect(rules(source)).toEqual([]);
  });
});

describe('helper-order', () => {
  it('puts helpers below their first caller in call order, each with the types only it uses', () => {
    const source = lines(
      "import { db } from './db';",
      '',
      'const limit = 5;',
      '',
      'interface CountOpts { of: string }',
      '',
      '/** Counts. */',
      'function count(opts: CountOpts) { return db(opts, limit); } // one query',
      '',
      'function check(of: string) { return count({ of }); }',
      '',
      'export function update(of: string) { return check(of); }',
    );
    expect(rules(source)).toEqual(['helper-order count', 'helper-order check']);
    expect(fix(source)).toBe(
      lines(
        "import { db } from './db';",
        '',
        'const limit = 5;',
        '',
        'export function update(of: string) { return check(of); }',
        '',
        'function check(of: string) { return count({ of }); }',
        '',
        'interface CountOpts { of: string }',
        '',
        '/** Counts. */',
        'function count(opts: CountOpts) { return db(opts, limit); } // one query',
      ),
    );
  });

  it('keeps exports, constants, calls at load and section comments in place', () => {
    const source = lines(
      '// Section',
      '',
      'function log() {}',
      'export const a = 1;',
      'export function second() { log(); }',
      'register(second);',
      'export default first;',
      'function first() {}',
    );
    expect(fix(source)).toBe(
      lines(
        '// Section',
        '',
        'export const a = 1;',
        'export function second() { log(); }',
        '',
        'function log() {}',
        '',
        'register(second);',
        'export default first;',
        'function first() {}',
      ),
    );
  });

  it('counts a private const arrow as its callers, since the arrow stays above its use', () => {
    const source = lines('function trim(s) { return s; }', 'const clean = (s) => trim(s);', 'export function save(s) { return clean(s); }');
    expect(fix(source)).toBe(
      lines('const clean = (s) => trim(s);', 'export function save(s) { return clean(s); }', '', 'function trim(s) { return s; }'),
    );
  });

  it('orders helpers that only a const arrow above them reaches', () => {
    const source = lines(
      'function code() {}',
      'function text() { code(); }',
      'const inline = () => text();',
      'export function render() { inline(); }',
    );
    expect(fix(source)).toBe(
      lines('const inline = () => text();', 'export function render() { inline(); }', '', 'function text() { code(); }', '', 'function code() {}'),
    );
  });

  it('places helpers that call each other below the export that reaches them', () => {
    const source = lines('function block() { all(); }', 'function all() { block(); }', 'export function render() { all(); }');
    expect(rules(source)).toEqual(['helper-order block', 'helper-order all']);
    expect(fix(source)).toBe(lines('export function render() { all(); }', '', 'function all() { block(); }', '', 'function block() { all(); }'));
  });

  it.each([
    ['a helper below one of its callers', 'export function a() { b(); }\nfunction b() {}\nexport function c() { b(); }'],
    ['a helper no function calls', 'function unused() {}\nexport const a = 1;'],
    ['helpers that call each other below their caller', 'export function a() { b(); }\nfunction b() { c(); }\nfunction c() { b(); }'],
    ['a function named only as a property', 'function name() {}\nexport const read = (row) => row.name;'],
  ])('accepts %s', (_, source) => {
    expect(rules(source)).toEqual([]);
  });

  it('leaves fixtures above the tests that use them', () => {
    const source = 'function makeRow() { return {}; }\nit("reads", () => { makeRow(); });';
    expect(rules(source, 'backend/src/modules/example/example.test.ts')).toEqual([]);
    expect(rules(source, 'backend/tests/helpers.ts')).toEqual([]);
  });
});
