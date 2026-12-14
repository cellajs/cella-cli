// review status:unreviewed

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { readBrandFolder } from '.';
import { brandConfig, brandCss, logoArt } from './generate';
import { readTokens } from './tokens';

// The fixture is cella's brand folder; the template's stylesheet, config builder, mail and logo read these outputs
const fixtureRoot = join(import.meta.dirname, 'tests/fixtures');
const cella = readBrandFolder(fixtureRoot);
const folder = mkdtempSync(join(tmpdir(), 'cella-brand-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The block of `css` that `selector` opens, without its braces. */
function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  return start === -1 ? '' : css.slice(start, css.indexOf('}', start));
}

describe('the outputs the template reads', () => {
  it('brand.gen.ts exports one brand object, every color in hex', async () => {
    const path = join(folder, 'brand.gen.ts');
    writeFileSync(path, brandConfig(cella.tokens, cella.banner));
    const { brand } = await import(pathToFileURL(path).href);
    expect(brand).toEqual({
      logoInk: { light: '#000000', dark: '#ffffff' },
      appIconGround: '#ffffff',
      lockupGap: 0.4,
      mail: {
        page: '#f5f5f5',
        panel: '#ffffff',
        text: '#3f3f46',
        muted: '#686871',
        link: '#067df7',
        button: '#17171a',
        buttonEdge: '#808080',
        buttonLabel: '#ffffff',
        border: '#e4e4e7',
      },
      themes: {},
      asciiArt: expect.any(Array),
      manifestIcons: [
        { src: '/static/common/icons/favicon-192x192.png', sizes: '192x192', type: 'image/png' },
        { src: '/static/common/icons/favicon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/static/common/icons/maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
    // The banner prints as drawn: its backslashes survive the trip through a string literal
    expect(brand.asciiArt[2]).toBe('   ▒▓█   █▓▒    / __/ _ \\ | |/ _` |');
  });

  it('brand.gen.css sets the fonts in @theme, and the brand, the ink and the gradients per mode', () => {
    const source = readFileSync(join(fixtureRoot, 'brand/tokens.app.json'), 'utf8');
    const tree = JSON.parse(source);
    tree.role.brand = { $value: '{palette.blue.60}' };
    tree.gradient = {
      $type: 'gradient',
      heroTitle: {
        $value: [
          { color: '{palette.black}', position: 0 },
          { color: '{palette.white}', position: 1 },
        ],
      },
      heroTitleOnDark: {
        $value: [
          { color: '{palette.white}', position: 0 },
          { color: '{palette.zinc.21}', position: 0.5 },
        ],
      },
    };
    const css = brandCss(readTokens(JSON.stringify(tree), 'brand/tokens.app.json'));

    const theme = block(css, '@theme');
    expect(theme).toContain('--font-sans:\n    "Inter Variable", "Inter Fallback", system-ui,');
    expect(theme).toContain('--font-mono: "Roboto Mono Variable", ui-monospace,');
    expect(theme).toContain('--font-heading: var(--font-sans);');
    expect(block(css, ':root')).toContain('--brand: #067df7;\n    --brand-foreground: var(--primary-foreground);\n    --logo-ink: #000000;');
    expect(block(css, ':root')).toContain('--gradient-hero-title: #000000 0%, #ffffff 100%;');
    // Without role.brandOnDark the dark brand follows the primary
    expect(block(css, '.dark')).toContain('--brand: var(--primary);');
    expect(block(css, '.dark')).toContain('--logo-ink: #ffffff;');
    expect(block(css, '.dark')).toContain('--gradient-hero-title: #ffffff 0%, oklch(0.2061 0.006 285.56) 50%;');
  });

  it('logo-art.gen.tsx exports LogoMark and LogoText, whose ink is the color prop or the logo ink', () => {
    const source = logoArt(cella.mark, cella.wordmark);
    for (const name of ['LogoMark', 'LogoText']) {
      expect(source).toContain(`export function ${name}({ className, color }: LogoArtProps) {\n  const ink = color ?? 'var(--logo-ink)';`);
    }
    expect(source).toContain('viewBox="15 15 470 470" className={className} style={{ color: ink }}>');
    expect(source).toContain('viewBox="62 15 1056 470" className={className} style={{ color: ink }}>');
  });
});
