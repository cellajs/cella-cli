// review status:unreviewed

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from '../command';
import { requireChromium } from '../utils/browser';
import pc from '../utils/colors';
import { printStep } from '../utils/display';
import { writeOwnedFile } from '../utils/repo-files';
import { type Drawing, readDrawing } from './drawings';
import { brandConfig, brandCss, logoArt } from './generate';
import { brandImages, brandInputs, brandTextOutputs } from './outputs';
import { type BrandArt, renderImages } from './render';
import { BrandError, readTokens } from './tokens';

/** The console banner's lines; none without the file. A file's last newline ends its last line. */
export function readBanner(source: string | undefined): string[] {
  if (!source) return [];
  return source.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

/**
 * Reads and checks the whole brand folder.
 * @throws BrandError with every problem of every file, each naming its file and its token or element
 */
export function readBrandFolder(repoRoot: string): BrandArt & { banner: string[] } {
  const read = (path: string) => (existsSync(join(repoRoot, path)) ? readFileSync(join(repoRoot, path), 'utf8') : undefined);
  const problems: string[] = [];
  const attempt = <T>(reader: () => T): T | undefined => {
    try {
      return reader();
    } catch (error) {
      if (!(error instanceof BrandError)) throw error;
      problems.push(...error.problems);
      return undefined;
    }
  };
  const drawing = (path: string, square: boolean): Drawing | undefined => {
    const source = read(path);
    if (source === undefined) problems.push(`${path}: missing`);
    return source === undefined ? undefined : attempt(() => readDrawing(source, path, { square }));
  };

  const tokenSource = read(brandInputs.tokens);
  if (tokenSource === undefined) problems.push(`${brandInputs.tokens}: missing`);
  const tokens = tokenSource === undefined ? undefined : attempt(() => readTokens(tokenSource, brandInputs.tokens));
  const mark = drawing(brandInputs.mark, true);
  const markSmall = read(brandInputs.markSmall) === undefined ? mark : drawing(brandInputs.markSmall, true);
  const wordmark = drawing(brandInputs.wordmark, false);
  if (problems.length > 0 || !tokens || !mark || !markSmall || !wordmark) throw new BrandError(problems);
  return { tokens, mark, markSmall, wordmark, banner: readBanner(read(brandInputs.banner)) };
}

async function runBrand(repoRoot: string): Promise<number> {
  let brand: ReturnType<typeof readBrandFolder>;
  try {
    brand = readBrandFolder(repoRoot);
  } catch (error) {
    if (!(error instanceof BrandError)) throw error;
    for (const problem of error.problems) console.info(`  ${pc.red('✗')} ${problem}`);
    console.info();
    printStep('refused', 'nothing was written: fix the brand folder and run it again', pc.red('✗'));
    return 1;
  }
  await requireChromium(repoRoot);

  const files = [
    { path: brandTextOutputs.css, content: brandCss(brand.tokens) },
    { path: brandTextOutputs.config, content: brandConfig(brand.tokens, brand.banner) },
    { path: brandTextOutputs.logoArt, content: logoArt(brand.mark, brand.wordmark) },
    ...(await renderImages(repoRoot, brand, brandImages)),
  ];
  for (const { path, content } of files) await writeOwnedFile(join(repoRoot, path), content);

  for (const { path } of files) {
    const size = `${(statSync(join(repoRoot, path)).size / 1024).toFixed(1).padStart(6)} KB`;
    console.info(`  ${size}  ${pc.dim(path)}`);
  }
  console.info();
  printStep('written', `${files.length} files; look at the images before you commit them`);
  return 0;
}

export const brandCommand: Command<undefined> = {
  name: 'brand',
  group: 'develop',
  description: "write the brand's CSS, config values, logo components and images from the brand folder",
  summary: 'write the brand files from the brand folder',
  jobs: [],
  parse: () => undefined,
  run: (repoRoot) => runBrand(repoRoot),
};
