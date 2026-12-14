// review status:unreviewed

import type { Drawing, SvgElement } from './drawings';
import { brandImages, servedPath } from './outputs';
import { type BrandTokens, type Color, cssColor, type GradientStop, hexColor, mailRoles } from './tokens';

/** The template's Biome line width: the outputs are written as Biome formats them, so `pnpm check` leaves them alone. */
const lineWidth = 150;
const writtenBy = 'Written by `pnpm cella brand` from the brand folder: never edit it by hand.';

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** A declaration on one line when it fits, else its value on the lines below, filled up to the line width. */
function declaration(indent: string, name: string, parts: string[]): string[] {
  const line = `${indent}${name}: ${parts.join(', ')};`;
  if (line.length <= lineWidth) return [line];
  const lines = [`${indent}${name}:`];
  let current = '';
  for (const [index, part] of parts.entries()) {
    const piece = `${part}${index === parts.length - 1 ? ';' : ','}`;
    const candidate = current ? `${current} ${piece}` : `${indent}  ${piece}`;
    if (current && candidate.length > lineWidth) {
      lines.push(current);
      current = `${indent}  ${piece}`;
    } else current = candidate;
  }
  lines.push(current);
  return lines;
}

// A family that is one CSS identifier, such as a generic family, goes unquoted
const familyName = (name: string) =>
  /^-?[A-Za-z_][\w-]*$/.test(name) && !/^(inherit|initial|unset|revert|default)$/.test(name) ? name : JSON.stringify(name);

const gradientStops = (stops: GradientStop[]) => stops.map(({ color, position }) => `${cssColor(color)} ${Number((position * 100).toFixed(4))}%`);

/**
 * `brand.gen.css`: the font variables in `@theme`, then `--brand`, `--brand-foreground`, `--logo-ink` and each
 * gradient's stops as `--gradient-<name>` on `:root` and `.dark`.
 */
export function brandCss(tokens: BrandTokens): string {
  const fonts = (['sans', 'mono', 'heading'] as const).flatMap((role) => {
    const { families, alias } = tokens.fonts[role];
    return declaration('  ', `--font-${role}`, alias ? [`var(--font-${alias})`] : families.map(familyName));
  });
  const mode = (dark: boolean) => {
    const pick = (light?: Color, onDark?: Color) => (dark ? onDark : light);
    const brand = pick(tokens.brand.light, tokens.brand.dark);
    const foreground = pick(tokens.brand.foreground, tokens.brand.foregroundOnDark);
    const lines = [
      ...declaration('    ', '--brand', [brand ? cssColor(brand) : 'var(--primary)']),
      ...declaration('    ', '--brand-foreground', [foreground ? cssColor(foreground) : 'var(--primary-foreground)']),
      ...declaration('    ', '--logo-ink', [cssColor(dark ? tokens.logoInk.dark : tokens.logoInk.light)]),
    ];
    for (const gradient of tokens.gradients) {
      const stops = dark ? gradient.dark : gradient.light;
      if (stops) lines.push(...declaration('    ', `--gradient-${gradient.name.split('.').map(kebab).join('-')}`, gradientStops(stops)));
    }
    return lines;
  };
  return [
    `/* ${writtenBy} */`,
    '@theme {',
    ...fonts,
    '}',
    '',
    '@layer base {',
    '  :root {',
    ...mode(false),
    '  }',
    '',
    '  .dark {',
    ...mode(true),
    '  }',
    '}',
    '',
  ].join('\n');
}

type TsValue = string | number | TsValue[] | { [key: string]: TsValue };

/** A string literal as Biome writes it: single quotes, unless the text holds more of them than double quotes. */
function quote(text: string): string {
  const quoteMark = (text.match(/'/g)?.length ?? 0) > (text.match(/"/g)?.length ?? 0) ? '"' : "'";
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(new RegExp(quoteMark, 'g'), `\\${quoteMark}`)
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `${quoteMark}${escaped}${quoteMark}`;
}

const propertyName = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key));

/** The value on one line. */
function inline(value: TsValue): string {
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`;
  const entries = Object.entries(value);
  return entries.length === 0 ? '{}' : `{ ${entries.map(([key, item]) => `${propertyName(key)}: ${inline(item)}`).join(', ')} }`;
}

/**
 * The lines of `prefix` + value + `suffix` at `depth`. An object at depth 0 or 1 is always expanded, as Biome keeps an
 * object that starts on a new line; a list and a deeper object take one line when it fits.
 */
function print(value: TsValue, depth: number, prefix: string, suffix: string): string[] {
  const pad = '  '.repeat(depth);
  const expand = typeof value === 'object' && !Array.isArray(value) && depth < 2 && Object.keys(value).length > 0;
  const oneLine = `${pad}${prefix}${inline(value)}${suffix}`;
  if (typeof value !== 'object' || (!expand && oneLine.length <= lineWidth)) return [oneLine];
  if (Array.isArray(value)) {
    if (value.length === 0) return [oneLine];
    return [`${pad}${prefix}[`, ...value.flatMap((item) => print(item, depth + 1, '', ',')), `${pad}]${suffix}`];
  }
  const entries = Object.entries(value).flatMap(([key, item]) => print(item, depth + 1, `${propertyName(key)}: `, ','));
  return [`${pad}${prefix}{`, ...entries, `${pad}}${suffix}`];
}

/** The manifest's icon list: the images the command writes for it. */
export function manifestIcons(): { src: string; sizes: string; type: string; purpose?: string }[] {
  return brandImages.flatMap((image) =>
    image.kind === 'mark' && image.manifest
      ? [
          {
            src: servedPath(image.path),
            sizes: `${image.size}x${image.size}`,
            type: 'image/png',
            ...(image.manifest.purpose && { purpose: image.manifest.purpose }),
          },
        ]
      : [],
  );
}

/** `brand.gen.ts`: one `brand` object, every color in hex, for the config builder, the mail and the manifest. */
export function brandConfig(tokens: BrandTokens, asciiArt: string[]): string {
  const value: TsValue = {
    logoInk: { light: hexColor(tokens.logoInk.light), dark: hexColor(tokens.logoInk.dark) },
    appIconGround: hexColor(tokens.appIconGround),
    lockupGap: tokens.lockupGap,
    mail: Object.fromEntries(mailRoles.map((role) => [role, hexColor(tokens.mail[role])])),
    themes: Object.fromEntries(Object.entries(tokens.themes).map(([name, color]) => [name, hexColor(color)])),
    asciiArt,
    manifestIcons: manifestIcons(),
  };
  return [
    `// ${writtenBy}`,
    '',
    '/** The brand, resolved from brand/tokens.app.json: every color in hex, as mail clients and the manifest read it. */',
    ...print(value, 0, 'export const brand = ', ' as const;'),
    '',
  ].join('\n');
}

/** A JSX attribute; with `idVar`, an id and each link to one take the component's `useId` prefix. */
function jsxAttribute([name, value]: [string, string], idVar?: string): string {
  const prop = /^(data|aria)-/.test(name) ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const template = (text: string) => text.replace(/[`\\]|\$\{/g, (match) => `\\${match}`);
  if (idVar && name === 'id') return `${prop}={\`\${${idVar}}${template(value)}\`}`;
  if (idVar && ((name === 'href' && value.startsWith('#')) || /url\(\s*#/.test(value))) {
    const linked = template(value)
      .replace(/^#/, `#\${${idVar}}`)
      .replace(/url\(\s*#/g, `url(#\${${idVar}}`);
    return `${prop}={\`${linked}\`}`;
  }
  return /["&]/.test(value) ? `${prop}={${quote(value)}}` : `${prop}="${value}"`;
}

/** An opening tag on one line when it fits, else one attribute per line, as Biome breaks a JSX element. */
function openingTag(name: string, attributes: string[], indent: string, selfClosing: boolean): string[] {
  const close = selfClosing ? ' />' : '>';
  const line = `${indent}<${name}${attributes.map((attribute) => ` ${attribute}`).join('')}${close}`;
  if (line.length <= lineWidth) return [line];
  return [`${indent}<${name}`, ...attributes.map((attribute) => `${indent}  ${attribute}`), `${indent}${close.trim()}`];
}

function jsxElement(element: SvgElement, indent: string, idVar?: string): string[] {
  const attributes = element.attributes.map((attribute) => jsxAttribute(attribute, idVar));
  if (element.children.length === 0) return openingTag(element.name, attributes, indent, true);
  return [
    ...openingTag(element.name, attributes, indent, false),
    ...element.children.flatMap((child) => jsxElement(child, `${indent}  `, idVar)),
    `${indent}</${element.name}>`,
  ];
}

function component(name: string, doc: string, drawing: Drawing): string[] {
  const idVar = drawing.hasIds ? 'id' : undefined;
  const setup = [...(idVar ? ['  const id = useId();'] : []), ...(drawing.inked ? ["  const ink = color ?? 'var(--logo-ink)';"] : [])];
  const root = [
    'xmlns="http://www.w3.org/2000/svg"',
    'aria-hidden="true"',
    `viewBox="${drawing.viewBox}"`,
    'className={className}',
    ...(drawing.inked ? ['style={{ color: ink }}'] : []),
    ...drawing.attributes.map((attribute) => jsxAttribute(attribute, idVar)),
  ];
  const body = drawing.children.length
    ? [...openingTag('svg', root, '    ', false), ...drawing.children.flatMap((child) => jsxElement(child, '      ', idVar)), '    </svg>']
    : openingTag('svg', root, '    ', true);
  return [
    `/** ${doc} */`,
    `export function ${name}({ className${drawing.inked ? ', color' : ''} }: LogoArtProps) {`,
    ...setup,
    ...(setup.length ? [''] : []),
    '  return (',
    ...body,
    '  );',
    '}',
  ];
}

/** `logo-art.gen.tsx`: `LogoMark` and `LogoText`, each with `className` and an optional ink `color`. */
export function logoArt(mark: Drawing, wordmark: Drawing): string {
  return [
    `// ${writtenBy}`,
    ...(mark.hasIds || wordmark.hasIds ? ["import { useId } from 'react';"] : []),
    '',
    'interface LogoArtProps {',
    '  className?: string;',
    "  /** A CSS color for the ink; the logo's ink of the current mode when unset. */",
    '  color?: string;',
    '}',
    '',
    ...component('LogoMark', "The app's mark, without the name.", mark),
    '',
    ...component('LogoText', "The app's name as the logo draws it, without the mark.", wordmark),
    '',
  ].join('\n');
}
