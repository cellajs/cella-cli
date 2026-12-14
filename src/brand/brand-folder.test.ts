// review status:unreviewed

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDrawing } from './drawings';
import { BrandError, readTokens } from './tokens';

const fixture = join(import.meta.dirname, 'tests/fixtures/brand');
const tokens = readFileSync(join(fixture, 'tokens.app.json'), 'utf8');

/** The fixture's token file with the value at a `/`-separated path replaced, or removed for undefined. */
function edited(path: string, value: unknown): string {
  const tree = JSON.parse(tokens);
  const keys = path.split('/');
  const last = keys.pop() as string;
  let node = tree;
  for (const key of keys) {
    node[key] ??= {};
    node = node[key];
  }
  if (value === undefined) delete node[last];
  else node[last] = value;
  return JSON.stringify(tree);
}

function problemsOf(read: () => unknown): string[] {
  try {
    read();
  } catch (error) {
    if (error instanceof BrandError) return error.problems;
    throw error;
  }
  return [];
}

describe('readTokens', () => {
  it("reads cella's own token file", () => {
    expect(problemsOf(() => readTokens(tokens, 'brand/tokens.app.json'))).toEqual([]);
  });

  const black = { colorSpace: 'srgb', components: [0, 0, 0] };
  it.each<[what: string, path: string, value: unknown, problem: RegExp]>([
    ['a token the command needs', 'role/mail/link', undefined, /role\.mail\.link: missing, and the command needs a color here/],
    ['an alias that names no token', 'role/logo/ink/$value', '{palette.ink}', /role\.logo\.ink: the alias \{palette\.ink\} names no token/],
    [
      'an alias to a token of another type',
      'lockup/gap/$value',
      '{palette.black}',
      /lockup\.gap: a number is asked for, and \{palette\.black\} is a color/,
    ],
    ['an alias that leads back to itself', 'palette/black/$value', '{role.logo.ink}', /: its alias leads back to itself/],
    ['a color written as a string', 'palette/white/$value', '#ffffff', /palette\.white: a color is an object with colorSpace and components/],
    [
      'a color space the command does not convert',
      'palette/black/$value',
      { ...black, colorSpace: 'display-p3' },
      /palette\.black: colorSpace "display-p3"/,
    ],
    ['an srgb component above 1', 'palette/black/$value', { ...black, components: [0, 0, 2] }, /palette\.black: srgb components run from 0 to 1/],
    ['a $type the format lacks', 'lockup/gap/$type', 'size', /lockup\.gap: \$type "size" is no type of the format/],
    ['a token without a type', 'extra', { $value: 1 }, /extra: no \$type, on the token or on a group above it/],
    ['a name with a dot', 'palette/ink.dark', { $value: black }, /palette: the name "ink\.dark" holds a brace or a dot/],
    ['a key the format reads and the command does not', 'role/logo/ink/$ref', '#/palette/black', /role\.logo\.ink: \$ref is not supported here/],
    ['a font family that is no name', 'font/mono/$value', [], /font\.mono: a font family is a name or a list of names/],
    ['a negative lockup gap', 'lockup/gap/$value', -0.1, /lockup\.gap: the gap is 0 or more/],
    ['a theme that is no color', 'role/themes/ocean', { $type: 'number', $value: 1 }, /role\.themes\.ocean: a color is needed, and this is a number/],
    [
      'a gradient stop outside 0 to 1',
      'gradient/glow',
      { $type: 'gradient', $value: [{ color: '{palette.black}', position: 1.5 }] },
      /gradient\.glow: stop 1: a position runs from 0 to 1/,
    ],
    [
      'a gradient stop that points at no color',
      'gradient/glow',
      { $type: 'gradient', $value: [{ color: '{lockup.gap}', position: 0 }] },
      /gradient\.glow: a color is asked for, and \{lockup\.gap\} is a number/,
    ],
  ])('refuses %s, by the token', (_, path, value, problem) => {
    expect(problemsOf(() => readTokens(edited(path, value), 'brand/tokens.app.json'))).toContainEqual(expect.stringMatching(problem));
  });
});

describe('readDrawing', () => {
  const svg = (inner: string, viewBox = '0 0 10 10') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${inner}</svg>`;

  it.each(['mark.app.svg', 'wordmark.app.svg'])("reads cella's %s", (file) => {
    expect(problemsOf(() => readDrawing(readFileSync(join(fixture, file), 'utf8'), file, { square: file === 'mark.app.svg' }))).toEqual([]);
  });

  it.each<[what: string, source: string, problem: RegExp]>([
    ['text', svg('<text x="0" y="8">cella</text>'), /<text> is refused/],
    ['an image', svg('<image href="logo.png" width="10" height="10"/>'), /<image> is refused/],
    ['a style element', svg('<style>path { fill: red }</style>'), /<style> is refused/],
    ['a script', svg('<script>alert(1)</script>'), /<script> is refused/],
    ['a style attribute', svg('<path style="fill: red" d="M0 0h10v10z"/>'), /<path> has a style attribute/],
    ['an event handler', svg('<g onclick="alert(1)"/>'), /<g> has the event handler onclick/],
    ['a link out of the drawing', svg('<linearGradient href="https://example.com/a.svg#b"/>'), /<linearGradient> links https/],
    ['a mark that is not square', svg('<path d="M0 0h10v10z"/>', '0 0 10 20'), /the viewBox is 10 by 20, and a mark's viewBox is square/],
    ['a drawing without a viewBox', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10v10z"/></svg>', /no viewBox of four numbers/],
    ['an element that is never closed', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g>', /<g> is never closed/],
    ['an attribute given twice', svg('<path d="M0 0" d="M1 1"/>'), /<path> has d twice/],
  ])('refuses %s, naming it', (_, source, problem) => {
    expect(problemsOf(() => readDrawing(source, 'brand/mark.app.svg', { square: true }))).toContainEqual(expect.stringMatching(problem));
  });
});
