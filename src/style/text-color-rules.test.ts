// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { rawColorRule, textColorRule } from './text-color-rules';

const file = 'frontend/src/modules/example/example.tsx';
const findings = (source: string, path = file) => check([textColorRule, rawColorRule], path, source).map(({ rule, term }) => `${rule} ${term}`);

describe('text-color', () => {
  it('fails a modified text token in any class string and under any variant but a disabled one', () => {
    const source = [
      "const a = cn('text-muted-foreground/70', active && 'hover:text-foreground/80');",
      "const c = tw('disabled:not-aria-busy:text-foreground/40 text-faint-foreground');",
    ].join('\n');
    expect(findings(source)).toEqual(['text-color text-muted-foreground/70', 'text-color hover:text-foreground/80']);
  });
});

describe('raw-color', () => {
  it('fails a palette color on any color utility, under variants and with an opacity modifier', () => {
    const source = [
      'const b = <p className="text-slate-400 bg-white">x</p>;',
      "const c = cn('dark:hover:bg-red-500/80 border-x-mauve-200 from-sky-50 bg-primary text-black');",
    ].join('\n');
    expect(findings(source)).toEqual([
      'raw-color text-slate-400',
      'raw-color dark:hover:bg-red-500/80',
      'raw-color border-x-mauve-200',
      'raw-color from-sky-50',
    ]);
  });

  it('keeps palette colors in the excepted docs paths', () => {
    expect(
      findings('const a = <b className="text-gray-600 dark:text-gray-400" />;', 'frontend/src/modules/docs/operations/method-label.tsx'),
    ).toEqual([]);
  });
});
