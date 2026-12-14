// review status:unreviewed

import { classTexts, classTokens, splitToken } from './class-strings';
import { type Finding, isFrontendSource, lineColumn, parseSource, type Rule } from './rule';

const tokenModifier = /^text-[a-z-]*foreground(?:-soft)?\/[\w.[\]]+$/;

// Tailwind 4.3's default palettes. A theme that gives one of these names another value still fails: the name says the hue.
const palettes =
  'red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe';
const paletteColor = new RegExp(`^-?[a-z][a-z-]*?-(?:${palettes})-\\d{2,3}(?:\\/[\\w.[\\]%]+)?$`);
const paletteInSource = new RegExp(`-(?:${palettes})-\\d`);
const paletteGray = /^text-(?:gray|slate|zinc|neutral|stone)-/;

/** The class tokens of one frontend file's class strings, each with its offset and its parts. */
function classParts(file: string, source: string) {
  return classTexts(parseSource(file, source))
    .flatMap(classTokens)
    .map(({ token, offset }) => ({ token, offset, ...splitToken(token) }));
}

/** Text color findings in the class strings of one frontend file: a text token with an opacity modifier. */
export const textColorRule: Rule = {
  id: 'text-color',
  reads: isFrontendSource,
  check: (file, source) => {
    if (!/text-/.test(source)) return [];
    return classParts(file, source)
      .filter(({ variants, base }) => tokenModifier.test(base) && !variants.some((variant) => variant.includes('disabled')))
      .map(({ token, offset }) => ({
        file,
        ...lineColumn(source, offset),
        rule: 'text-color',
        term: token,
        message: 'a text token takes no opacity modifier; pick the step: text-foreground-soft, text-muted-foreground or text-faint-foreground',
      }));
  },
};

/** Color utilities in the class strings of one frontend file that name a default palette color, under any variant or modifier. */
export const rawColorRule: Rule = {
  id: 'raw-color',
  reads: isFrontendSource,
  check: (file, source) => {
    if (!paletteInSource.test(source)) return [];
    return classParts(file, source)
      .filter(({ base }) => paletteColor.test(base))
      .map(
        ({ token, offset, base }): Finding => ({
          file,
          ...lineColumn(source, offset),
          rule: 'raw-color',
          term: token,
          message: paletteGray.test(base)
            ? 'a palette gray skips the theme and the contrast setting; use a text step such as text-muted-foreground'
            : 'a palette color skips the theme; use a theme color such as bg-primary or text-destructive',
        }),
      );
  },
};
