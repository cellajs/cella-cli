// review:unreviewed

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveModuleFolders } from '../config/app-modules';
import { loadConfig } from '../config/load';
import { getWorkspacePackages } from '../stats/file-kinds';
import { plural } from '../utils/display';
import { git } from '../utils/git';
import { isGeneratedFile, listRepoFiles } from '../utils/repo-files';
import { alignmentRule, owedAlignmentRule } from './alignment-rules';
import { branchChanges, changedLines, onChangedLines } from './branch';
import { castRules } from './cast-rules';
import { detachedCommentRule } from './comment-rules';
import { docRules } from './doc-rules';
import { templateExceptions } from './exceptions';
import { frontendRules, frontendStores } from './frontend-rules';
import { functionRules } from './function-rules';
import { importExtensionRule } from './import-rules';
import { type Finding, formatFinding, isUnder, type Rule, type StyleRun } from './rule';
import { childSpacingRule, motionTimingRule } from './spacing-motion-rules';
import { stampRules } from './stamp-rules';
import { tailwindClassRule, tailwindContext } from './tailwind-class-rules';
import { rawColorRule, textColorRule } from './text-color-rules';
import { tokenContrastRule } from './token-contrast-rules';
import { productNameRule, replacedWordRule, sourceControlTermRule } from './vocabulary-rules';
import { wordingRules } from './wording-rules';

export interface StyleOptions {
  /** Repo-relative paths whose files the in-file rules read; none reads every file. */
  paths: string[];
  /** Rewrites the files first, by the rules that can settle their own findings. */
  fix: boolean;
}

/** Every rule; findings on one position of a file print in this order. */
const styleRules: Rule[] = [
  owedAlignmentRule,
  alignmentRule,
  sourceControlTermRule,
  productNameRule,
  replacedWordRule,
  ...wordingRules,
  ...docRules,
  detachedCommentRule,
  ...frontendRules,
  ...functionRules,
  ...stampRules,
  ...castRules,
  importExtensionRule,
  tailwindClassRule,
  textColorRule,
  rawColorRule,
  childSpacingRule,
  motionTimingRule,
  tokenContrastRule,
];

/** Whether `rule` reads `file` and does not exempt it. */
function appliesTo(rule: Rule, file: string): boolean {
  return rule.reads(file) && !templateExceptions.exempt[rule.id]?.some((entry) => isUnder(file, entry));
}

/** The findings of each rule in `rules` that applies to `file`, by position. */
export function checkFile(rules: Rule[], file: string, source: string, run: StyleRun): Finding[] {
  return rules
    .filter((rule) => appliesTo(rule, file))
    .flatMap((rule) => rule.check(file, source, run))
    .sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
}

/** Whether `file` is one of the requested roots or inside one; no roots requests every file. */
function isRequested(file: string, roots: string[]): boolean {
  return roots.length === 0 || roots.some((root) => isUnder(file, root.replace(/^\.\//, '').replace(/\/$/, '')));
}

/** The `ignored` and `pinned` entries of the CLI config; the template's own `maintainer: 'app'` modules hold nothing template code reads. */
async function ownedPaths(root: string): Promise<string[]> {
  const appModules = resolveModuleFolders(root, 'app');
  const { ignored = [], pinned = [] } = await loadConfig(root);
  return [...ignored, ...pinned].filter((entry) => !appModules.includes(entry));
}

/**
 * The app's own files: its workspace packages', the root's and the dot-folders', or every file of a repo without
 * `pnpm-workspace.yaml`. A folder outside the workspace, such as a clone of an older app kept for reference, holds no
 * code of the app.
 */
async function appFiles(root: string): Promise<string[]> {
  const files = listRepoFiles(root);
  const packages = await getWorkspacePackages(root);
  if (packages.length === 0) return files;
  return files.filter((file) => !file.includes('/') || file.startsWith('.') || packages.some(({ prefix }) => file.startsWith(prefix)));
}

/** Writes what the rules' own fixes make of `files`. The formatter runs after it: a fix sets no line breaks. */
function fixFiles(root: string, files: string[]): void {
  let count = 0;
  for (const file of files) {
    const fixes = styleRules.filter((rule) => rule.fix && appliesTo(rule, file));
    if (fixes.length === 0) continue;
    const source = readFileSync(join(root, file), 'utf8');
    const fixed = fixes.reduce((text, rule) => rule.fix?.(file, text) ?? text, source);
    if (fixed === source) continue;
    writeFileSync(join(root, file), fixed);
    count++;
  }
  console.info(`[style] rewrote ${plural(count, 'file')}: format them with Biome, then run the typecheck`);
}

/** Runs every rule over the app's files in `root` and prints the findings; 1 when there are any. */
export async function runStyle(root: string, { paths, fix }: StyleOptions): Promise<number> {
  const files = await appFiles(root);
  const base = await git(['merge-base', 'HEAD', 'origin/main'], root, { ignoreErrors: true });
  // Alignments are written where they live: an app's own changes to its own paths owe none. Every upgraded app has an
  // upgrade manifest, and an app's scaffold can hold a copy of the alignments folder, so the folder alone does not mark
  // the template.
  const owesAlignments = paths.length === 0 && files.includes('cella/alignments/_TEMPLATE.md') && !files.includes('cella/cella.manifest.json');
  const branch = owesAlignments && base ? await branchChanges(root, base) : undefined;
  const run: StyleRun = {
    root,
    files,
    stores: frontendStores(root, files),
    tailwind: await tailwindContext(root, files),
    branch,
    owned: branch ? await ownedPaths(root) : [],
  };

  const findings: Finding[] = paths
    .filter((path) => !files.some((file) => isRequested(file, [path])))
    .map((path) => ({ file: path, rule: 'path-argument', message: 'no file matches this path' }));
  if (fix)
    fixFiles(
      root,
      files.filter((file) => isRequested(file, paths) && !isGeneratedFile(file)),
    );
  const branchRules = styleRules.filter((rule) => rule.branch);
  for (const file of run.branch?.changed ?? []) findings.push(...checkFile(branchRules, file, '', run));
  const fileRules = styleRules.filter((rule) => !rule.branch);
  // Generated output holds the words of its generator and its input, such as a library's icon names
  for (const file of files.filter((file) => isRequested(file, paths) && !isGeneratedFile(file))) {
    const content = readFileSync(join(root, file));
    if (!content.includes(0)) findings.push(...checkFile(fileRules, file, content.toString('utf8'), run));
  }

  const changedLineRules = new Set(styleRules.filter((rule) => rule.changedLines).map((rule) => rule.id));
  const ratchetFiles = new Set(findings.filter((finding) => changedLineRules.has(finding.rule)).map(({ file }) => file));
  const ratchet = base ? await changedLines(root, base, ratchetFiles) : { changed: null, untracked: new Set<string>() };
  const kept = onChangedLines(findings, changedLineRules, ratchet.changed, ratchet.untracked);

  if (!base) {
    const skipped = [`the changed-line rules (${[...changedLineRules].join(', ')})`];
    if (owesAlignments) skipped.push('the owed-alignment check');
    console.error(`[style] skipped ${skipped.join(' and ')}: HEAD has no merge base with origin/main`);
  }

  if (kept.length > 0) {
    console.info([`[style] ${plural(kept.length, 'finding')}:`, ...kept.map((finding) => `  ${formatFinding(finding)}`)].join('\n'));
    return 1;
  }
  console.info('[style] OK, terminology, documentation, comments and frontend code follow the required style.');
  return 0;
}
