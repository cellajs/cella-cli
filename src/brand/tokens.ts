// review status:unreviewed

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** A color in one of the two spaces the command converts. */
export interface Color {
  colorSpace: 'srgb' | 'oklch';
  components: [number, number, number];
  /** 0 to 1, and 1 when the token gives none. */
  alpha: number;
}

export interface GradientStop {
  color: Color;
  /** 0 to 1. */
  position: number;
}

export const mailRoles = ['page', 'panel', 'text', 'muted', 'link', 'button', 'buttonEdge', 'buttonLabel', 'border'] as const;
export type MailRole = (typeof mailRoles)[number];

const fontRoles = ['sans', 'mono', 'heading'] as const;
type FontRole = (typeof fontRoles)[number];

/** What the command reads from `brand/tokens.app.json`, aliases resolved. */
export interface BrandTokens {
  logoInk: { light: Color; dark: Color };
  appIconGround: Color;
  /** A share of the mark's height. */
  lockupGap: number;
  mail: Record<MailRole, Color>;
  /** `--brand` and `--brand-foreground`, each mode where the token is present; `--primary` and its foreground where not. */
  brand: { light?: Color; dark?: Color; foreground?: Color; foregroundOnDark?: Color };
  themes: Record<string, Color>;
  /** By name, the path below `gradient` joined with dots; `dark` from the `OnDark` sibling. */
  gradients: { name: string; light?: GradientStop[]; dark?: GradientStop[] }[];
  /** `alias` names the font role the token points to, which the CSS writes as that role's variable. */
  fonts: Record<FontRole, { families: string[]; alias?: FontRole }>;
}

/** A brand folder the command refuses, with a line per problem that names its file and token or element. */
export class BrandError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

const tokenTypes = new Set([
  'color',
  'dimension',
  'fontFamily',
  'fontWeight',
  'duration',
  'cubicBezier',
  'number',
  'strokeStyle',
  'border',
  'transition',
  'shadow',
  'gradient',
  'typography',
]);
const fontWeightKeywords = new Set([
  'thin',
  'hairline',
  'extra-light',
  'ultra-light',
  'light',
  'normal',
  'regular',
  'book',
  'medium',
  'semi-bold',
  'demi-bold',
  'bold',
  'extra-bold',
  'ultra-bold',
  'black',
  'heavy',
  'extra-black',
  'ultra-black',
]);
const groupKeys = new Set(['$type', '$description', '$extensions', '$deprecated', '$schema']);
const tokenKeys = new Set(['$value', '$type', '$description', '$extensions', '$deprecated']);
const aliasPattern = /^\{([^{}]+)\}$/;

const required: [path: string, type: string][] = [
  ['role.logo.ink', 'color'],
  ['role.logo.inkOnDark', 'color'],
  ...mailRoles.map((role): [string, string] => [`role.mail.${role}`, 'color']),
  ['role.appIcon.ground', 'color'],
  ['lockup.gap', 'number'],
  ...fontRoles.map((role): [string, string] => [`font.${role}`, 'fontFamily']),
];

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function aliasTarget(value: Json): string | undefined {
  return typeof value === 'string' ? aliasPattern.exec(value)?.[1] : undefined;
}

function isNumber(value: Json | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const inUnit = (value: Json | undefined) => isNumber(value) && value >= 0 && value <= 1;

/** Why a color value breaks the format or leaves the spaces the command converts; undefined when it is fine. */
function colorProblem(value: Json): string | undefined {
  if (!isObject(value)) return 'a color is an object with colorSpace and components, as the format writes it since 2025.10';
  const { colorSpace, components, alpha, hex } = value;
  if (colorSpace !== 'srgb' && colorSpace !== 'oklch') return `colorSpace ${JSON.stringify(colorSpace)}: the command reads srgb and oklch`;
  if (!Array.isArray(components) || components.length !== 3 || !components.every(isNumber)) return 'components are three numbers';
  const [first, second, third] = components;
  if (colorSpace === 'srgb' && !components.every(inUnit)) return 'srgb components run from 0 to 1';
  if (colorSpace === 'oklch' && (!inUnit(first) || second < 0 || third < 0 || third > 360)) {
    return 'oklch components are a lightness from 0 to 1, a chroma of 0 or more and a hue from 0 to 360';
  }
  if (alpha !== undefined && !inUnit(alpha)) return 'alpha runs from 0 to 1';
  if (hex !== undefined && (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex))) return 'hex is a 6-digit hex color';
  return undefined;
}

/** Why a value breaks its type; undefined when it is fine or the command reads no part of the type. */
function valueProblem(type: string, value: Json): string | undefined {
  switch (type) {
    case 'color':
      return colorProblem(value);
    case 'number':
      return isNumber(value) ? undefined : 'a number token holds a number';
    case 'fontFamily': {
      const names = Array.isArray(value) ? value : [value];
      const named = names.length > 0 && names.every((name) => typeof name === 'string' && name.trim() !== '');
      return named ? undefined : 'a font family is a name or a list of names';
    }
    case 'fontWeight':
      return (isNumber(value) && value >= 1 && value <= 1000) || (typeof value === 'string' && fontWeightKeywords.has(value))
        ? undefined
        : 'a font weight is a number from 1 to 1000 or a weight keyword';
    case 'dimension':
      return isObject(value) && isNumber(value.value) && (value.unit === 'px' || value.unit === 'rem')
        ? undefined
        : 'a dimension is a value in px or rem';
    case 'duration':
      return isObject(value) && isNumber(value.value) && (value.unit === 'ms' || value.unit === 's') ? undefined : 'a duration is a value in ms or s';
    case 'cubicBezier':
      return Array.isArray(value) && value.length === 4 && value.every(isNumber) && inUnit(value[0]) && inUnit(value[2])
        ? undefined
        : 'a cubic bezier is four numbers, the first and third from 0 to 1';
    case 'gradient': {
      if (!Array.isArray(value) || value.length === 0) return 'a gradient is a list of stops';
      for (const [index, stop] of value.entries()) {
        if (!isObject(stop) || stop.color === undefined) return `stop ${index + 1} has no color`;
        const problem = colorProblem(stop.color);
        if (problem) return `stop ${index + 1}: ${problem}`;
        if (!inUnit(stop.position)) return `stop ${index + 1}: a position runs from 0 to 1`;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

interface RawToken {
  value: Json;
  /** Its own `$type`, else the nearest group's. */
  type?: string;
}

interface Resolved {
  type: string;
  value: Json;
  /** The token the value points to, when it is an alias. */
  alias?: string;
}

/** Every token of the tree by its dotted path, with a problem for each name or key the format refuses. */
function collectTokens(node: Json, path: string[], inherited: string | undefined, tokens: Map<string, RawToken>, problems: string[]): void {
  const name = path.join('.') || 'the root';
  if (!isObject(node)) {
    problems.push(`${name}: a group or a token is an object`);
    return;
  }
  const isToken = '$value' in node;
  const own = node.$type;
  if (own !== undefined && (typeof own !== 'string' || !tokenTypes.has(own)))
    problems.push(`${name}: $type ${JSON.stringify(own)} is no type of the format`);
  const type = typeof own === 'string' && tokenTypes.has(own) ? own : inherited;
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$')) {
      if (!(isToken ? tokenKeys : groupKeys).has(key)) problems.push(`${name}: ${key} is not supported here`);
    } else if (isToken) problems.push(`${name}: a token holds no tokens, and this one holds "${key}"`);
    else if (/[{}.]/.test(key)) problems.push(`${name}: the name "${key}" holds a brace or a dot`);
    else collectTokens(child, [...path, key], type, tokens, problems);
  }
  if (isToken) tokens.set(name, { value: node.$value, type });
}

/**
 * The token at `path` of a map the validation above already checked.
 * @throws when the map holds no token there
 */
function requireToken<T>(tokens: Map<string, T>, path: string): T {
  const token = tokens.get(path);
  if (token === undefined) throw new Error(`${path}: no such token`);
  return token;
}

/** Resolves every token's aliases and checks its value, a problem per token that breaks. */
function resolveTokens(tokens: Map<string, RawToken>, problems: string[]): Map<string, Resolved> {
  const resolved = new Map<string, Resolved | null>();
  const resolving = new Set<string>();

  const follow = (from: string, target: string, type?: string): Resolved | null => {
    if (!tokens.has(target)) {
      problems.push(`${from}: the alias {${target}} names no token`);
      return null;
    }
    const found = resolve(target);
    if (found && type && found.type !== type) {
      problems.push(`${from}: a ${type} is asked for, and {${target}} is a ${found.type}`);
      return null;
    }
    return found;
  };

  // A stop's color and position may point at a color and a number token
  const resolveStops = (path: string, value: Json): Json | null => {
    if (!Array.isArray(value)) return value;
    const stops: Json[] = [];
    for (const stop of value) {
      if (!isObject(stop)) {
        stops.push(stop);
        continue;
      }
      const color = aliasTarget(stop.color ?? null);
      const position = aliasTarget(stop.position ?? null);
      const colorToken = color ? follow(path, color, 'color') : undefined;
      const positionToken = position ? follow(path, position, 'number') : undefined;
      if (colorToken === null || positionToken === null) return null;
      stops.push({ ...stop, color: colorToken?.value ?? stop.color ?? null, position: positionToken?.value ?? stop.position ?? null });
    }
    return stops;
  };

  // Types the command reads no part of still may not point at a token that is missing
  const checkAliases = (path: string, value: Json): boolean => {
    const target = aliasTarget(value);
    if (target) return follow(path, target) !== null;
    if (Array.isArray(value)) return value.every((item) => checkAliases(path, item));
    if (isObject(value)) return Object.values(value).every((item) => checkAliases(path, item));
    return true;
  };

  const resolve = (path: string): Resolved | null => {
    const known = resolved.get(path);
    if (known !== undefined) return known;
    if (resolving.has(path)) {
      problems.push(`${path}: its alias leads back to itself`);
      resolved.set(path, null);
      return null;
    }
    resolving.add(path);
    const { value, type } = requireToken(tokens, path);
    let result: Resolved | null = null;
    const target = aliasTarget(value);
    if (target) {
      const found = follow(path, target, type);
      result = found && { type: found.type, value: found.value, alias: target };
    } else if (!type) {
      problems.push(`${path}: no $type, on the token or on a group above it`);
    } else {
      const inner = type === 'gradient' ? resolveStops(path, value) : checkAliases(path, value) ? value : null;
      const problem = inner === null ? undefined : valueProblem(type, inner);
      if (problem) problems.push(`${path}: ${problem}`);
      else if (inner !== null) result = { type, value: inner };
    }
    resolving.delete(path);
    if (!resolved.has(path)) resolved.set(path, result);
    return resolved.get(path) ?? null;
  };

  for (const path of tokens.keys()) resolve(path);
  return new Map([...resolved].filter((entry): entry is [string, Resolved] => entry[1] !== null));
}

/** A color value that `colorProblem` passed. */
function toColor(value: Json): Color {
  const { colorSpace, components, alpha } = value as JsonObject;
  return {
    colorSpace: colorSpace as Color['colorSpace'],
    components: components as Color['components'],
    alpha: typeof alpha === 'number' ? alpha : 1,
  };
}

/** A gradient value that `valueProblem` passed. */
function toStops(value: Json): GradientStop[] {
  return (value as JsonObject[]).map((stop) => ({ color: toColor(stop.color), position: stop.position as number }));
}

/**
 * Reads a token file in the Design Tokens format 2025.10 and resolves its aliases.
 * @throws BrandError naming each token that breaks the format, an alias that names no token, and each token the
 * command needs that is missing or of another type
 */
export function readTokens(source: string, file: string): BrandTokens {
  let tree: Json;
  try {
    tree = JSON.parse(source);
  } catch (error) {
    throw new BrandError([`${file}: not JSON: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const problems: string[] = [];
  const tokens = new Map<string, RawToken>();
  collectTokens(tree, [], undefined, tokens, problems);
  const resolved = resolveTokens(tokens, problems);

  for (const [path, type] of required) {
    if (!tokens.has(path)) problems.push(`${path}: missing, and the command needs a ${type} here`);
    else if (resolved.has(path) && resolved.get(path)?.type !== type)
      problems.push(`${path}: a ${type} is needed, and this is a ${resolved.get(path)?.type}`);
  }
  for (const [path, token] of resolved) {
    const themed = path.startsWith('role.themes.') || /^role\.brand(Foreground)?(OnDark)?$/.test(path);
    if (themed && token.type !== 'color') problems.push(`${path}: a color is needed, and this is a ${token.type}`);
    if (path.startsWith('gradient.') && token.type !== 'gradient') problems.push(`${path}: a gradient is needed, and this is a ${token.type}`);
  }
  const gap = resolved.get('lockup.gap')?.value;
  if (typeof gap === 'number' && gap < 0) problems.push('lockup.gap: the gap is 0 or more');
  if (problems.length > 0) throw new BrandError(problems.map((problem) => `${file}: ${problem}`));

  const color = (path: string) => toColor(requireToken(resolved, path).value);
  const optional = (path: string) => (resolved.has(path) ? color(path) : undefined);
  const gradients = new Map<string, BrandTokens['gradients'][number]>();
  const themes: Record<string, Color> = {};
  for (const [path, token] of resolved) {
    if (path.startsWith('role.themes.')) themes[path.slice('role.themes.'.length)] = toColor(token.value);
    if (!path.startsWith('gradient.')) continue;
    const dark = path.endsWith('OnDark') && !path.endsWith('.OnDark');
    const name = (dark ? path.slice(0, -'OnDark'.length) : path).slice('gradient.'.length);
    const entry = gradients.get(name) ?? { name };
    entry[dark ? 'dark' : 'light'] = toStops(token.value);
    gradients.set(name, entry);
  }
  const font = (role: FontRole) => {
    const { value, alias } = requireToken(resolved, `font.${role}`);
    const target = fontRoles.find((other) => alias === `font.${other}`);
    return { families: (Array.isArray(value) ? value : [value]) as string[], ...(target && { alias: target }) };
  };

  return {
    logoInk: { light: color('role.logo.ink'), dark: color('role.logo.inkOnDark') },
    appIconGround: color('role.appIcon.ground'),
    lockupGap: gap as number,
    mail: Object.fromEntries(mailRoles.map((role) => [role, color(`role.mail.${role}`)])) as Record<MailRole, Color>,
    brand: {
      light: optional('role.brand'),
      dark: optional('role.brandOnDark'),
      foreground: optional('role.brandForeground'),
      foregroundOnDark: optional('role.brandForegroundOnDark'),
    },
    themes,
    gradients: [...gradients.values()],
    fonts: { sans: font('sans'), mono: font('mono'), heading: font('heading') },
  };
}

const toHexPair = (channel: number) =>
  Math.round(Math.min(1, Math.max(0, channel)) * 255)
    .toString(16)
    .padStart(2, '0');

/** The color in sRGB, each channel 0 to 1; an OKLCH color outside sRGB is clipped. */
function toSrgb({ colorSpace, components }: Color): [number, number, number] {
  if (colorSpace === 'srgb') return components;
  const [lightness, chroma, hue] = components;
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const [red, green, blue] = linear.map((channel) => {
    const clipped = Math.min(1, Math.max(0, channel));
    return clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055;
  });
  return [red, green, blue];
}

/** `#rrggbb`, or `#rrggbbaa` below full alpha: what mail clients and the manifest read. */
export function hexColor(color: Color): string {
  const alpha = color.alpha < 1 ? toHexPair(color.alpha) : '';
  return `#${toSrgb(color).map(toHexPair).join('')}${alpha}`;
}

/** The color for CSS: an OKLCH color stays OKLCH, so a wide-gamut value keeps its gamut. */
export function cssColor(color: Color): string {
  if (color.colorSpace === 'srgb') return hexColor(color);
  const alpha = color.alpha < 1 ? ` / ${color.alpha}` : '';
  return `oklch(${color.components.join(' ')}${alpha})`;
}
