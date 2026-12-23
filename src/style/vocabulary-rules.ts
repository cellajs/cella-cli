// review:unreviewed

import { basename, extname } from 'node:path';
import { fileComments, scriptExtensions } from './comments';
import { blankOut, type Finding, lineColumn, type Rule } from './rule';

const disallowedTerm = /fork/gi;
/** The product name as an identifier or wire string; prose may still contrast the template with the app. */
const productNameInLogic = /cella_[a-z0-9]|\bCella[A-Z]|cellajs\.com|_cella-/g;
/** Logic roots the product-name rule covers; tests, config and docs are the template's own voice. */
const logicRoots = ['backend/src/', 'shared/src/', 'frontend/src/'];
/**
 * The app-side marker the cella-upgrade skill puts on intentional app edits: `// fork: <why>`, the css/md forms and a
 * ` * fork: <why>` line inside a JSDoc block. A file whose comments start with `#` has a `# fork: <why>` line, which in a
 * script could be a private field.
 */
const markerComment = /\/\/[ \t]*fork:[^\n]*|\/\*[ \t]*fork:[\s\S]*?\*\/|<!--[ \t]*fork:[\s\S]*?-->|^[ \t]*\*[ \t]*fork:[^\n]*/gim;
/** The `#` marker: a comment starts a line or follows whitespace, and a `#` inside a value is text. */
const hashMarkerComment = /(^|[ \t])#[ \t]*fork:[^\n]*/gim;
const sourceControlAdvice = 'use template/app terminology';
const productNameAdvice = 'derive it from appConfig or use a neutral name; the product name is not an identifier or wire string';

/** YAML, TOML, shell, Dockerfiles, Caddyfiles, env files and git's or a tool's ignore and attribute files. */
function hasHashComments(file: string): boolean {
  const name = basename(file);
  return /\.(?:ya?ml|toml|sh)$/.test(name) || /^(?:Dockerfile|Caddyfile|\.env)/.test(name) || /^\.\w+(?:ignore|attributes)$/.test(name);
}

/** Whether a file's text holds a fork marker in one of the forms above. */
export const holdsForkMarker = (file: string, source: string) =>
  source.search(markerComment) !== -1 || (hasHashComments(file) && source.search(hashMarkerComment) !== -1);

/** A script's comments in place, its code blanked: an API name such as Node's process `fork` is no vocabulary. */
function scriptCommentText(file: string, source: string): string {
  let text = '';
  let at = 0;
  for (const { offset, end } of fileComments(file, source)) {
    text += blankOut(source.slice(at, offset)) + source.slice(offset, end);
    at = end;
  }
  return text + blankOut(source.slice(at));
}

/** The CLI's source-control term in a file's path and text, a script's comments alone, outside the fork markers. */
export const sourceControlTermRule: Rule = {
  id: 'source-control-term',
  reads: () => true,
  check: (file, source) => {
    const finding = (term: string) => ({ file, rule: 'source-control-term', term, message: sourceControlAdvice });
    const text = scriptExtensions.has(extname(file)) ? scriptCommentText(file, source) : source;
    const markers = text.replace(markerComment, blankOut);
    const scanned = hasHashComments(file) ? markers.replace(hashMarkerComment, blankOut) : markers;
    return [
      ...[...file.matchAll(disallowedTerm)].map((match) => finding(match[0])),
      ...[...scanned.matchAll(disallowedTerm)].map((match) => ({
        ...finding(match[0]),
        ...lineColumn(scanned, match.index),
      })),
    ];
  },
};

/** An identifier, claim or URL carrying the product name: an app derives such names from `appConfig` or picks a neutral one. */
export const productNameRule: Rule = {
  id: 'product-name',
  reads: (file) => logicRoots.some((root) => file.startsWith(root)) && !/\.test\.tsx?$/.test(file),
  check: (file, source) =>
    [...source.matchAll(productNameInLogic)].map(
      (match): Finding => ({
        file,
        ...lineColumn(source, match.index),
        rule: 'product-name',
        term: match[0],
        message: productNameAdvice,
      }),
    ),
};

/** A family of word forms the template replaced. */
interface WordFamily {
  /** Lowercase forms, each also matched capitalized and uppercase, inside a longer identifier or path too. */
  forms: string[];
  /** The advice printed after the matched form. */
  message: string;
  /** Literal terms holding a form that pass, matched in any case: a platform's own error code or message, a feature's own word. */
  kept: string[];
}

/** The replaced word families: a new family is one entry, a kept term one more string in its `kept` list. */
const wordFamilies: WordFamily[] = [
  {
    forms: ['refuse', 'refused', 'refuses', 'refusing', 'refusal', 'refusals'],
    message: 'write reject, rejected or rejection',
    kept: ['ECONNREFUSED', 'connection refused'],
  },
  {
    forms: ['answer', 'answers', 'answered', 'answering', 'unanswered'],
    message: 'write response, respond or return',
    // A FAQ pairs each question with its text under this key
    kept: ['faq.answer_'],
  },
];

/** Every casing of each family's forms, longest first: `refusalSpan` holds `refusal`, never `refusalS`. */
const familyPatterns = wordFamilies.map(({ forms, message, kept }) => {
  const casings = forms.flatMap((form) => [form, `${form[0].toUpperCase()}${form.slice(1)}`, form.toUpperCase()]);
  return { pattern: new RegExp(casings.sort((a, b) => b.length - a.length).join('|'), 'g'), message, kept };
});

/** A locale file's keys in place and its values blanked: a value is text for users. */
function localeKeys(source: string): string {
  return source.replace(/"(?:[^"\\]|\\.)*"(\s*:)?/g, (match, colon?: string) => (colon ? match : blankOut(match)));
}

/**
 * A replaced word in a file's path and its whole text; in a JSON file under a `locales` folder, its keys alone.
 * `run.ts` lists it from the release the template's rename sweep pins: until the words are renamed, every file fails it.
 */
export const replacedWordRule: Rule = {
  id: 'replaced-word',
  reads: () => true,
  check: (file, source) => {
    const text = file.endsWith('.json') && file.split('/').includes('locales') ? localeKeys(source) : source;
    return familyPatterns.flatMap(({ pattern, message, kept }) => {
      const unkept = (value: string) => kept.reduce((masked, term) => masked.replace(new RegExp(RegExp.escape(term), 'gi'), blankOut), value);
      const finding = (term: string): Finding => ({ file, rule: 'replaced-word', term, message });
      const scanned = text.search(pattern) === -1 ? '' : unkept(text);
      return [
        ...[...unkept(file).matchAll(pattern)].map((match) => finding(match[0])),
        ...[...scanned.matchAll(pattern)].map((match) => ({ ...finding(match[0]), ...lineColumn(scanned, match.index) })),
      ];
    });
  },
};
