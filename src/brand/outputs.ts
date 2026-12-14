// review status:unreviewed

/** The brand folder's files, from the app's root. */
export const brandInputs = {
  tokens: 'brand/tokens.app.json',
  mark: 'brand/mark.app.svg',
  markSmall: 'brand/mark-small.app.svg',
  wordmark: 'brand/wordmark.app.svg',
  banner: 'brand/banner.app.txt',
} as const;

/** The text files `pnpm cella brand` writes, from the app's root. */
export const brandTextOutputs = {
  css: 'frontend/src/styling/brand.gen.css',
  config: 'shared/config/brand.gen.ts',
  logoArt: 'frontend/src/modules/common/logo-art.gen.tsx',
} as const;

/** Which drawing of the mark an image shows: the small cut, where the app has one, at 64 px and below. */
type Cut = 'small' | 'large';

/**
 * An image the command writes, at the path the app serves it from. A mark image fills `scale` of its side with the
 * mark's square, centred, on the app icon ground when `ground` is set; the lockup puts the name `lockup.gap` mark
 * heights to the right of the mark.
 */
export type BrandImage =
  | { kind: 'svg'; path: string; cut: Cut }
  | { kind: 'ico'; path: string; sizes: number[] }
  | { kind: 'mark'; path: string; size: number; cut: Cut; scale?: number; ground?: true; manifest?: { purpose?: 'any' | 'maskable' } }
  | { kind: 'lockup'; path: string; height: number }
  | { kind: 'mailLogo'; path: string; width: number; height: number };

const icons = 'frontend/public/static/common/icons';
const logos = 'frontend/public/static/common/logo';

/** The images the template names in index.html, the manifest, the mail and the backend. */
export const brandImages: BrandImage[] = [
  { kind: 'svg', path: 'frontend/public/favicon.svg', cut: 'small' },
  { kind: 'ico', path: 'frontend/public/favicon.ico', sizes: [16, 32, 48] },
  { kind: 'mark', path: `${icons}/favicon-16x16.png`, size: 16, cut: 'small' },
  { kind: 'mark', path: `${icons}/favicon-32x32.png`, size: 32, cut: 'small' },
  { kind: 'mark', path: `${icons}/favicon-64x64.png`, size: 64, cut: 'small' },
  // The apple-touch icon: iOS fills a transparent pixel with black and rounds the corners itself
  { kind: 'mark', path: `${icons}/favicon-180x180.png`, size: 180, cut: 'large', scale: 0.75, ground: true },
  { kind: 'mark', path: `${icons}/favicon-192x192.png`, size: 192, cut: 'large', manifest: {} },
  { kind: 'mark', path: `${icons}/favicon-512x512.png`, size: 512, cut: 'large', manifest: { purpose: 'any' } },
  // A maskable icon keeps what matters inside a circle of 80% of its side: a square mark at 60% stays inside it
  { kind: 'mark', path: `${icons}/maskable-icon-512x512.png`, size: 512, cut: 'large', scale: 0.6, ground: true, manifest: { purpose: 'maskable' } },
  { kind: 'svg', path: `${logos}/logo-icon-only.svg`, cut: 'large' },
  { kind: 'lockup', path: `${logos}/logo.png`, height: 480 },
  // Shown at 136 by 52 (`email-logo.tsx`), at three times that for sharp screens
  { kind: 'mailLogo', path: `${logos}/logo-email.png`, width: 408, height: 156 },
];

/** Every file the command writes: generated output, which upgrades leave alone. */
export const brandOutputPaths: readonly string[] = [...Object.values(brandTextOutputs), ...brandImages.map((image) => image.path)];

/** The path the frontend serves a file of `frontend/public` at. */
export function servedPath(path: string): string {
  return path.replace(/^frontend\/public/, '');
}
