// review status:unreviewed

import type { Page } from 'playwright';
import { launchBrowser } from '../utils/browser';
import { type Drawing, svgMarkup } from './drawings';
import type { BrandImage } from './outputs';
import { type BrandTokens, hexColor } from './tokens';

/** What the images draw: the drawings and the colors they need from the tokens. */
export interface BrandArt {
  mark: Drawing;
  /** The mark for 64 px and below: the brand folder's small cut, else the mark. */
  markSmall: Drawing;
  wordmark: Drawing;
  tokens: BrandTokens;
}

/** The mail logo's tile: corner radius and inner margin as shares of its height. */
const tileRadius = 0.125;
const tileMargin = 0.22;

/** An absolutely placed box, in pixels. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const place = ({ left, top, width, height }: Box) => `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;

/** The drawing at `box`, its ids kept apart from the other drawings on the page. */
function drawingAt(drawing: Drawing, box: Box, ink: string, idPrefix: string): string {
  const svg = svgMarkup(drawing, { ink, size: { width: box.width, height: box.height }, idPrefix });
  return svg.replace('<svg ', `<svg style="${place(box)}" `);
}

/** The mark and the name side by side at one height, `gap` mark heights apart, from `left`. */
function lockupAt(art: BrandArt, left: number, top: number, height: number, ink: string): string {
  const { mark, wordmark, tokens } = art;
  const wordWidth = (height * wordmark.width) / wordmark.height;
  return (
    drawingAt(mark, { left, top, width: height, height }, ink, 'm') +
    drawingAt(wordmark, { left: left + height * (1 + tokens.lockupGap), top, width: wordWidth, height }, ink, 'w')
  );
}

/** A lockup's width for a height. */
const lockupWidth = (art: BrandArt, height: number) => height * (1 + art.tokens.lockupGap + art.wordmark.width / art.wordmark.height);

/** The page and its size for one PNG. */
function imagePage(art: BrandArt, image: Exclude<BrandImage, { kind: 'svg' | 'ico' }>): { html: string; width: number; height: number } {
  const ink = hexColor(art.tokens.logoInk.light);
  if (image.kind === 'mark') {
    const drawing = image.cut === 'small' ? art.markSmall : art.mark;
    const side = image.size * (image.scale ?? 1);
    const offset = (image.size - side) / 2;
    const ground = image.ground ? `<div style="position:absolute;inset:0;background:${hexColor(art.tokens.appIconGround)}"></div>` : '';
    return {
      html: ground + drawingAt(drawing, { left: offset, top: offset, width: side, height: side }, ink, 'm'),
      width: image.size,
      height: image.size,
    };
  }
  if (image.kind === 'lockup') {
    const width = Math.ceil(lockupWidth(art, image.height));
    return { html: lockupAt(art, 0, 0, image.height, ink), width, height: image.height };
  }
  // The mail logo: the lockup fitted inside the tile's margin and centred, on the mail page's color
  const margin = image.height * tileMargin;
  const height = Math.min(image.height - 2 * margin, (image.width - 2 * margin) / lockupWidth(art, 1));
  const left = (image.width - lockupWidth(art, height)) / 2;
  const tile = `<div style="position:absolute;inset:0;border-radius:${image.height * tileRadius}px;background:${hexColor(art.tokens.mail.page)}"></div>`;
  return { html: tile + lockupAt(art, left, (image.height - height) / 2, height, ink), width: image.width, height: image.height };
}

async function screenshot(page: Page, { html, width, height }: { html: string; width: number; height: number }): Promise<Buffer> {
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${html}</body></html>`);
  return page.screenshot({ type: 'png', omitBackground: true, clip: { x: 0, y: 0, width, height } });
}

/** An ICO file that holds each PNG as it is, the way every browser reads a favicon.ico. */
export function packIco(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  for (const [index, { size, png }] of images.entries()) {
    const entry = 6 + 16 * index;
    // 0 stands for 256 pixels
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

/** Every image file, by its path: the SVG files written as text, the PNG and ICO files drawn in the app's Chromium. */
export async function renderImages(repoRoot: string, art: BrandArt, images: BrandImage[]): Promise<{ path: string; content: string | Buffer }[]> {
  const ink = hexColor(art.tokens.logoInk.light);
  const browser = await launchBrowser(repoRoot);
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    const files: { path: string; content: string | Buffer }[] = [];
    for (const image of images) {
      if (image.kind === 'svg') {
        files.push({ path: image.path, content: `${svgMarkup(image.cut === 'small' ? art.markSmall : art.mark, { ink })}\n` });
      } else if (image.kind === 'ico') {
        const pngs = [];
        for (const size of image.sizes) {
          pngs.push({ size, png: await screenshot(page, imagePage(art, { kind: 'mark', path: image.path, size, cut: 'small' })) });
        }
        files.push({ path: image.path, content: packIco(pngs) });
      } else {
        files.push({ path: image.path, content: await screenshot(page, imagePage(art, image)) });
      }
    }
    return files;
  } finally {
    await browser.close();
  }
}
