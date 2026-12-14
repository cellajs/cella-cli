// review status:unreviewed

import { BrandError } from './tokens';

export interface SvgElement {
  name: string;
  attributes: [name: string, value: string][];
  children: SvgElement[];
  /** Character data inside the element, whitespace included. */
  text: string;
}

/** A drawing of the brand folder, checked: its root's own attributes and its children, with what the outputs need to know. */
export interface Drawing {
  file: string;
  /** As written, with single spaces. */
  viewBox: string;
  width: number;
  height: number;
  /** The root's presentation attributes, such as a `fill` its shapes inherit. */
  attributes: [name: string, value: string][];
  children: SvgElement[];
  /** A fill or stroke takes `currentColor`, which the logo's ink sets. */
  inked: boolean;
  /** Some element has an id, which an inline copy has to make unique on the page. */
  hasIds: boolean;
}

const allowed = new Set([
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
]);
// A design tool writes these; they draw nothing
const dropped = new Set(['title', 'desc', 'metadata']);
const rootOnly = new Set(['xmlns', 'viewBox', 'width', 'height', 'x', 'y', 'version', 'baseProfile', 'id', 'preserveAspectRatio']);
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return entities[name] ?? whole;
  });
}

/**
 * Parses the XML of an SVG file into its root element: elements, attributes and text. A declaration, a comment and a
 * doctype are skipped.
 * @throws an Error that says where the markup breaks
 */
export function parseSvg(source: string): SvgElement {
  const stack: SvgElement[] = [];
  let root: SvgElement | undefined;
  let at = 0;
  const skip = (open: string, close: string) => {
    if (!source.startsWith(open, at)) return false;
    const end = source.indexOf(close, at + open.length);
    if (end === -1) throw new Error(`${open} is never closed`);
    at = end + close.length;
    return true;
  };
  while (at < source.length) {
    const next = source.indexOf('<', at);
    const text = source.slice(at, next === -1 ? source.length : next);
    if (stack.length > 0) stack[stack.length - 1].text += decode(text);
    else if (text.trim()) throw new Error('text outside the svg element');
    if (next === -1) break;
    at = next;
    if (skip('<!--', '-->') || skip('<?', '?>')) continue;
    if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at);
      if (end === -1 || stack.length === 0) throw new Error('<![CDATA[ outside an element or never closed');
      stack[stack.length - 1].text += source.slice(at + 9, end);
      at = end + 3;
      continue;
    }
    if (source.startsWith('<!', at)) {
      const end = source.indexOf('>', at);
      if (end === -1 || source.slice(at, end).includes('[')) throw new Error('a doctype with declarations of its own');
      at = end + 1;
      continue;
    }
    const closing = /^<\/([^\s>]+)\s*>/.exec(source.slice(at, at + 200));
    if (closing) {
      const open = stack.pop();
      if (open?.name !== closing[1]) throw new Error(`</${closing[1]}> closes ${open ? `<${open.name}>` : 'nothing'}`);
      at += closing[0].length;
      continue;
    }
    const tag = /<([A-Za-z_][\w:.-]*)/y;
    tag.lastIndex = at;
    const name = tag.exec(source)?.[1];
    if (!name) throw new Error(`a stray < at character ${at}`);
    const element: SvgElement = { name, attributes: [], children: [], text: '' };
    at = tag.lastIndex;
    const attribute = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    const end = /\s*(\/?)>/y;
    while (true) {
      end.lastIndex = at;
      const done = end.exec(source);
      if (done) {
        at = end.lastIndex;
        if (stack.length > 0) stack[stack.length - 1].children.push(element);
        else if (root) throw new Error(`<${name}> after the root element`);
        else root = element;
        if (!done[1]) stack.push(element);
        break;
      }
      attribute.lastIndex = at;
      const pair = attribute.exec(source);
      if (!pair) throw new Error(`<${name}> has an attribute without a quoted value`);
      if (element.attributes.some(([known]) => known === pair[1])) throw new Error(`<${name}> has ${pair[1]} twice`);
      element.attributes.push([pair[1], decode(pair[2] ?? pair[3])]);
      at = attribute.lastIndex;
    }
  }
  if (stack.length > 0) throw new Error(`<${stack[stack.length - 1].name}> is never closed`);
  if (!root) throw new Error('no element');
  return root;
}

/** What a drawing's elements show: an element painted with `currentColor`, and an `id` attribute. */
type Seen = { inked: boolean; hasIds: boolean };

/** The element as the outputs write it, or undefined when it is dropped; a problem for each part the contract refuses. */
function checkElement(element: SvgElement, problems: string[], seen: Seen, root: true): SvgElement;
function checkElement(element: SvgElement, problems: string[], seen: Seen, root?: false): SvgElement | undefined;
function checkElement(element: SvgElement, problems: string[], seen: Seen, root = false): SvgElement | undefined {
  const { name } = element;
  // An editor's own elements, such as Inkscape's named view, carry a namespace prefix
  if (!root && (dropped.has(name) || name.includes(':'))) return undefined;
  if (!root && !allowed.has(name)) {
    problems.push(`<${name}> is refused: a drawing holds shapes, groups, gradients, clip paths and masks`);
    return undefined;
  }
  if (element.text.trim()) problems.push(`<${name}> holds text`);
  const attributes: SvgElement['attributes'] = [];
  for (const [attribute, value] of element.attributes) {
    if (root && rootOnly.has(attribute)) continue;
    const href = attribute === 'href' || attribute === 'xlink:href';
    if (attribute === 'style') problems.push(`<${name}> has a style attribute: write each property as an attribute of its own`);
    else if (/^on/i.test(attribute)) problems.push(`<${name}> has the event handler ${attribute}`);
    else if (href && (!name.endsWith('Gradient') || !value.startsWith('#')))
      problems.push(`<${name}> links ${value}: only a gradient may link, to another gradient`);
    else if (href) attributes.push(['href', value]);
    else if (attribute !== 'class' && !attribute.includes(':') && attribute !== 'xmlns') attributes.push([attribute, value]);
    if (/^currentcolor$/i.test(value)) seen.inked = true;
    if (attribute === 'id') seen.hasIds = true;
  }
  const children = element.children.flatMap((child) => checkElement(child, problems, seen) ?? []);
  return { name, attributes, children, text: '' };
}

/**
 * Reads a drawing of the brand folder: an SVG whose viewBox is square when `square` is set.
 * @throws BrandError naming each element or attribute the contract refuses: text, images, style elements, scripts,
 * `style` attributes and anything else that is no shape, group, gradient, clip path or mask
 */
export function readDrawing(source: string, file: string, { square }: { square: boolean }): Drawing {
  let root: SvgElement;
  try {
    root = parseSvg(source);
  } catch (error) {
    throw new BrandError([`${file}: not an SVG file this command reads: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const problems: string[] = [];
  if (root.name !== 'svg') problems.push(`the root is <${root.name}>, and a drawing's root is <svg>`);
  const viewBox =
    root.attributes
      .find(([name]) => name === 'viewBox')?.[1]
      .trim()
      .split(/[\s,]+/) ?? [];
  const [, , width, height] = viewBox.map(Number);
  if (viewBox.length !== 4 || !viewBox.every((part) => Number.isFinite(Number(part))) || !(width > 0) || !(height > 0)) {
    problems.push('the svg has no viewBox of four numbers with a width and a height');
  } else if (square && width !== height) {
    problems.push(`the viewBox is ${width} by ${height}, and a mark's viewBox is square`);
  }
  const seen = { inked: false, hasIds: false };
  const checked = checkElement(root, problems, seen, true);
  if (problems.length > 0) throw new BrandError(problems.map((problem) => `${file}: ${problem}`));
  return {
    file,
    viewBox: viewBox.join(' '),
    width,
    height,
    attributes: checked.attributes,
    children: checked.children,
    ...seen,
  };
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** Gives every id of a drawing `prefix`, in the ids and in the links to them. */
function prefixIds(attributes: SvgElement['attributes'], prefix: string): SvgElement['attributes'] {
  return attributes.map(([name, value]) => {
    if (name === 'id') return [name, `${prefix}${value}`];
    if (name === 'href' && value.startsWith('#')) return [name, `#${prefix}${value.slice(1)}`];
    return [name, value.replace(/url\(\s*#/g, `url(#${prefix}`)];
  });
}

function elementMarkup(element: SvgElement, prefix: string): string {
  const attributes = prefix ? prefixIds(element.attributes, prefix) : element.attributes;
  const open = `<${element.name}${attributes.map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('')}`;
  if (element.children.length === 0) return `${open}/>`;
  return `${open}>${element.children.map((child) => elementMarkup(child, prefix)).join('')}</${element.name}>`;
}

/**
 * The drawing as one SVG document, `currentColor` taking `ink`. A size draws it at that many pixels; `idPrefix` keeps
 * its ids apart from another drawing's on the same page.
 */
export function svgMarkup(
  drawing: Drawing,
  { ink, size, idPrefix = '' }: { ink: string; size?: { width: number; height: number }; idPrefix?: string },
) {
  const attributes: SvgElement['attributes'] = [
    ['xmlns', 'http://www.w3.org/2000/svg'],
    ['viewBox', drawing.viewBox],
  ];
  if (size) attributes.push(['width', String(size.width)], ['height', String(size.height)]);
  if (drawing.inked) attributes.push(['color', ink]);
  attributes.push(...drawing.attributes);
  return elementMarkup({ name: 'svg', attributes, children: drawing.children, text: '' }, idPrefix);
}
