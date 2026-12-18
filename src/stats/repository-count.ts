// review:unreviewed

import { countReviews, type ReviewCount } from '../review/review-count';
import { readUpgradePoint } from '../upstream/upgrade-point';
import pc from '../utils/colors';
import { createSpinner, divider, spinnerSuccess } from '../utils/display';
import { git } from '../utils/git';
import { printCoverageSummary } from './coverage';
import { classifyFile, type FileKind, getWorkspacePackages, matchPackage, type RowKind, rowKindOf, sourceExtensions } from './file-kinds';

/** Files and lines of one kind; `appLoc` counts the lines in files the template lacked at the app's last upgrade. */
interface KindCount {
  files: number;
  loc: number;
  appLoc: number;
}

/** File and LOC counts of one package or folder, broken down by category */
interface PackageStats {
  total: number;
  loc: number;
  categories: Record<FileKind, KindCount>;
}

/** The template's paths at the app's last upgrade, the commit `cella/cella.manifest.json` records. */
interface TemplateTree {
  /** The template commit, a full sha. */
  point: string;
  /** Null while this clone lacks the commit: a squashed upgrade keeps the template's commits out of the app's history. */
  paths: Set<string> | null;
}

/** Stats result for display or JSON output */
interface StatsResult {
  total: number;
  totalLoc: number;
  categories: Record<FileKind, KindCount>;
  rowKind: RowKind;
  packages: Record<string, PackageStats>;
  /** Null outside an app, the template included. */
  template: TemplateTree | null;
}

/** Pathspec patterns for source extensions */
const sourcePathspecs = [...sourceExtensions].map((ext) => `*.${ext}`);

/** Kinds whose rows show the app column: generated and json lines say nothing about who wrote the code. */
const appColumnKinds = new Set<FileKind>(['source', 'test', 'stories']);

/** The template's tree at the app's last upgrade, or null outside an app. */
async function readTemplateTree(repoRoot: string): Promise<TemplateTree | null> {
  const point = await readUpgradePoint(repoRoot);
  if (!point) return null;
  const tree = await git(['ls-tree', '-r', '--name-only', point], repoRoot, { ignoreErrors: true });
  return { point, paths: tree ? new Set(tree.split('\n')) : null };
}

/** File and LOC stats for the repository; one `git grep -c ''` call yields paths and line counts. */
async function collectStats(repoRoot: string): Promise<StatsResult> {
  const [output, packages, template] = await Promise.all([
    // Tracked source files with line counts (respects .gitignore, ~15ms).
    git(['grep', '-c', '', '--', ...sourcePathspecs], repoRoot, { ignoreErrors: true, env: { GIT_LITERAL_PATHSPECS: '0' } }),
    getWorkspacePackages(repoRoot),
    readTemplateTree(repoRoot),
  ]);

  // Parse "path:count" lines
  const entries: { path: string; loc: number }[] = [];
  for (const line of output.split('\n')) {
    if (!line) continue;
    const sep = line.lastIndexOf(':');
    if (sep === -1) continue;
    entries.push({ path: line.slice(0, sep), loc: Number.parseInt(line.slice(sep + 1), 10) });
  }

  const emptyCount = (): KindCount => ({ files: 0, loc: 0, appLoc: 0 });
  const emptyCat = (): Record<FileKind, KindCount> => ({
    source: emptyCount(),
    test: emptyCount(),
    stories: emptyCount(),
    generated: emptyCount(),
    json: emptyCount(),
    docs: emptyCount(),
    other: emptyCount(),
  });
  const categories = emptyCat();
  const pkgStats = new Map<string, PackageStats>();
  let totalLoc = 0;

  for (const { path, loc } of entries) {
    const category = classifyFile(path);
    const appLoc = template?.paths && !template.paths.has(path) ? loc : 0;
    totalLoc += loc;

    const pkg = matchPackage(path, packages);
    let entry = pkgStats.get(pkg);
    if (!entry) {
      entry = { total: 0, loc: 0, categories: emptyCat() };
      pkgStats.set(pkg, entry);
    }
    entry.total++;
    entry.loc += loc;
    for (const count of [categories[category], entry.categories[category]]) {
      count.files++;
      count.loc += loc;
      count.appLoc += appLoc;
    }
  }

  const sortedPackages = Object.fromEntries([...pkgStats.entries()].sort((a, b) => b[1].categories.source.loc - a[1].categories.source.loc));

  return { total: entries.length, totalLoc, categories, rowKind: rowKindOf(packages), packages: sortedPackages, template };
}

function pad(n: number, width = 6): string {
  return String(n).padStart(width);
}

function formatLoc(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtPct(value: number, total: number): string {
  const pct = ((value / total) * 100).toFixed(1);
  return `${pct.padStart(5)}%`;
}

/** The app column's cell: the share of a row's lines in files the template lacked. */
function appCell(count: KindCount): string {
  return `  ${count.appLoc ? fmtPct(count.appLoc, count.loc) : pc.dim(fmtPct(0, 1))}`;
}

function printStats(stats: StatsResult, verbose: boolean): void {
  const { template } = stats;
  const showApp = Boolean(template?.paths);
  // Category rows and plain package rows are 52 columns wide, verbose package rows 72.
  const headLine = (text: string, width: number) => pc.dim(showApp ? `${text.padEnd(width)}${'app'.padStart(8)}` : text);

  console.info();
  console.info(`  ${pc.bold('code files'.padEnd(13))}  ${String(stats.total)}  ${pc.dim(`(${[...sourceExtensions].join(' ')})`)}`);
  console.info(`  ${pc.bold('lines of code')}  ${pc.cyan(formatLoc(stats.totalLoc))}`);
  console.info();
  if (template && !template.paths) {
    console.info(pc.dim(`  no app column: this clone lacks the template at ${template.point.slice(0, 7)}, which pnpm cella analyze fetches`));
  } else if (showApp) console.info(headLine('', 52));

  const catEntries: [string, FileKind][] = [
    ['source & config', 'source'],
    ['test', 'test'],
    ['stories', 'stories'],
    ['generated', 'generated'],
    ['json', 'json'],
  ];
  for (const [label, kind] of catEntries) {
    const data = stats.categories[kind];
    const app = showApp && appColumnKinds.has(kind) ? appCell(data) : '';
    console.info(
      `  ${pad(data.files)} ${pc.dim(fmtPct(data.files, stats.total))}  ${label.padEnd(18)} ${pc.cyan(formatLoc(data.loc).padStart(8))}  ${pc.dim(fmtPct(data.loc, stats.totalLoc))}${app}`,
    );
  }

  console.info();
  console.info(divider);
  console.info();

  const header = verbose
    ? `  ${''.padEnd(6)}  ${stats.rowKind.padEnd(18)} ${'loc'.padStart(8)} ${'test'.padStart(6)} ${'story'.padStart(6)} ${'gen'.padStart(6)} ${'json'.padStart(6)} ${'src'.padStart(6)}`
    : `  source & config by ${stats.rowKind}`;
  console.info(headLine(header, verbose ? 72 : 52));
  const { source } = stats.categories;
  for (const [name, { categories: c }] of Object.entries(stats.packages)) {
    if (c.source.files === 0) continue;
    // Verbose: file counts per category. Plain: shares of all source & config files and lines.
    const head = verbose ? pc.dim(pad(c.source.files)) : `${pad(c.source.files)} ${pc.dim(fmtPct(c.source.files, source.files))}`;
    const tail = verbose
      ? ` ${[c.test, c.stories, c.generated, c.json, c.source].map((cat) => pc.dim(pad(cat.files))).join(' ')}`
      : `  ${pc.dim(fmtPct(c.source.loc, source.loc))}`;
    console.info(`  ${head}  ${name.padEnd(18)} ${pc.cyan(formatLoc(c.source.loc).padStart(8))}${tail}${showApp ? appCell(c.source) : ''}`);
  }

  console.info();
}

/** The review part: every file that takes a review line, by workspace package or folder. A repository without lines prints none. */
function printReviews(reviews: ReviewCount): void {
  if (!reviews.marked) return;
  console.info(divider);
  console.info();
  const summary = `${reviews.reviewed} wholly, ${reviews.partly} partly, of ${reviews.files} files; ${reviews.changed} changed since review`;
  console.info(
    `  ${pc.bold('reviewed'.padEnd(13))}  ${pc.cyan(fmtPct(reviews.partly + reviews.reviewed, reviews.files).trim())}  ${pc.dim(summary)}`,
  );
  const unmarked = reviews.files - reviews.marked;
  if (unmarked === 1) console.info(pc.yellow('  1 file lacks a review line: pnpm check adds it'));
  if (unmarked > 1) console.info(pc.yellow(`  ${unmarked} files lack a review line: pnpm check adds them`));
  console.info();
  const head = `${'wholly'.padStart(8)} ${'partly'.padStart(8)} ${'share'.padStart(6)} ${'changed'.padStart(8)}`;
  console.info(pc.dim(`  ${`review by ${reviews.rowKind}`.padEnd(26)} ${head}`));
  for (const row of reviews.packages) {
    const shareCell = pc.dim(fmtPct(row.partly + row.reviewed, row.files));
    console.info(
      `  ${pad(row.files)}  ${row.name.padEnd(18)} ${pad(row.reviewed, 8)} ${pad(row.partly, 8)} ${shareCell} ${pc.dim(pad(row.changed, 8))}`,
    );
  }
  console.info();
}

export async function runStats(repoRoot: string, verbose: boolean): Promise<void> {
  createSpinner('counting files...');
  const [stats, reviews] = await Promise.all([collectStats(repoRoot), countReviews(repoRoot)]);
  spinnerSuccess('counted raw lines of code');

  printStats(stats, verbose);
  printReviews(reviews);
  console.info();
  printCoverageSummary(repoRoot);
}
