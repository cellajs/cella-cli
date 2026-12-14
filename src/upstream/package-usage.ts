// review status:unreviewed

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git, maxBuffer } from '../utils/git';
import { isManagedFile, isPackageJson } from './managed-files';
import { isUnderAnyFolder } from './protection';

/** App-authored content: a file, or one package.json script. */
interface AppSource {
  /** Repo-relative path, which scopes a workspace's packages to its directory */
  path: string;
  /** Where the reference is, as reported to the user */
  label: string;
  /** The content, read on first use */
  text: () => string;
}

/**
 * Answers where the app's own code still uses an entry upstream dropped; undefined when nowhere. The package merge
 * removes such an entry when the app never touched it in package.json, but an app can use an inherited entry without
 * touching it: an import in an app-only module, a CLI in an app script, a script name in an app workflow. Upstream does
 * not use what it dropped: a reference in app-authored content is the app's own. A false match keeps the entry,
 * which is the safe side: a stale entry costs an install, a missing one breaks the app.
 */
export interface AppUsage {
  /** An app-authored place inside `location` that imports `name` or runs one of its CLIs */
  findPackage(location: string, name: string): string | undefined;
  /** An app-authored place anywhere in the repo that runs script `name` through a package manager */
  findScript(name: string): string | undefined;
}

/** Larger files are generated or binary and are not searched. */
const maxFileBytes = 1024 * 1024;

/** A file's text, or '' when it is missing, too large or binary. */
function readSearchable(filePath: string): string {
  try {
    if (statSync(filePath).size > maxFileBytes) return '';
    const text = readFileSync(filePath, 'utf8');
    return text.includes('\0') ? '' : text;
  } catch {
    return '';
  }
}

const codeFilePattern = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const hashCommentFilePattern = /\.(?:ya?ml|sh|toml)$/;
/** Markdown and translations, which only mention a package or script. */
const proseFilePattern = /\.(?:md|mdx|markdown)$|(?:^|\/)locales\/.+\.json$/i;

/**
 * Code with its block comments and full-line `//` comments dropped: a mention there is prose, not
 * use. A trailing `//` after code stays, which at worst keeps an entry.
 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** A file's searchable text: code and YAML, shell or TOML without their full-line comments. */
function stripFileComments(path: string, text: string): string {
  if (codeFilePattern.test(path)) return stripComments(text);
  return hashCommentFilePattern.test(path) ? text.replace(/^\s*#.*$/gm, '') : text;
}

/**
 * A file the app changed or added. In a file upstream also has, only the lines upstream's copy lacks are the app's:
 * upstream's own lines there do not use what it dropped.
 */
function fileSource(repoRoot: string, path: string, upstreamRef: string | null): AppSource {
  let text: string | undefined;
  const read = () => {
    const code = stripFileComments(path, readSearchable(join(repoRoot, path)));
    if (!upstreamRef) return code;
    const upstream = execFileSync('git', ['show', `${upstreamRef}:${path}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer });
    const upstreamLines = new Set(upstream.split('\n').map((line) => line.trim()));
    return code
      .split('\n')
      .filter((line) => !upstreamLines.has(line.trim()))
      .join('\n');
  };
  return { path, label: path, text: () => (text ??= read()) };
}

async function readScriptsAtRef(repoRoot: string, ref: string, path: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await git(['show', `${ref}:${path}`], repoRoot)).scripts ?? {};
  } catch {
    return {};
  }
}

/** The scripts of an app package.json that differ from both the merge-base and upstream. */
async function scriptSources(repoRoot: string, upstreamRef: string, baseRef: string, path: string): Promise<AppSource[]> {
  let appScripts: Record<string, string>;
  try {
    appScripts = JSON.parse(readFileSync(join(repoRoot, path), 'utf8')).scripts ?? {};
  } catch {
    return [];
  }
  const baseScripts = await readScriptsAtRef(repoRoot, baseRef, path);
  const upstreamScripts = await readScriptsAtRef(repoRoot, upstreamRef, path);

  return Object.entries(appScripts)
    .filter(([name, value]) => value !== baseScripts[name] && value !== upstreamScripts[name])
    .map(([name, value]) => ({ path, label: `${path} (scripts.${name})`, text: () => value }));
}

/** The CLI names a package installs, from its installed package.json; its bare name when not installed. */
function binNames(repoRoot: string, location: string, name: string): string[] {
  const bareName = name.split('/').pop() as string;
  for (const dir of [join(repoRoot, location), repoRoot]) {
    const manifest = join(dir, 'node_modules', name, 'package.json');
    if (!existsSync(manifest)) continue;
    try {
      const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
      if (typeof bin === 'string') return [bareName];
      return bin && typeof bin === 'object' ? Object.keys(bin) : [];
    } catch {
      return [];
    }
  }
  return [bareName];
}

/**
 * How code refers to a package: a quoted specifier or subpath (imports, requires, config
 * strings), the package an `@types/*` entry types, and its CLI names as whole words.
 */
function packagePatterns(repoRoot: string, location: string, name: string): RegExp[] {
  const specifiers = [name];
  const typed = name.match(/^@types\/(.+)$/);
  if (typed) specifiers.push(typed[1].includes('__') ? `@${typed[1].replace('__', '/')}` : typed[1]);

  const patterns = specifiers.map((specifier) => new RegExp(`(['"\`])${RegExp.escape(specifier)}(?:/[^'"\`\\s]*)?\\1`));
  for (const bin of binNames(repoRoot, location, name)) {
    patterns.push(new RegExp(`(?:^|[\\s'"\`(;&|=])${RegExp.escape(bin)}(?=$|[\\s'"\`);&|])`, 'm'));
  }
  return patterns;
}

/** Package manager options whose next word is their value: a package or a folder, never the script. */
const valueOptions = ['--filter', '-F', '-C', '--dir', '--cwd', '--prefix'].map((option) => RegExp.escape(option)).join('|');

/** One option of a package manager: a value option with its value, `-w` with an optional workspace, any flag, yarn's `workspace <name>`. */
const managerOption = `(?:(?:${valueOptions})(?:=|[ \\t]+)\\S+|(?:-w|--workspace)(?:=\\S+|[ \\t]+[^\\s-]\\S*)?|(?!(?:${valueOptions})(?:[\\s=]|$))-\\S+|workspace[ \\t]+\\S+)`;

/**
 * A package manager command that runs the script: its name is the first word after the manager's options and an
 * optional `run`, e.g. `pnpm --filter backend geoip:download`. A later word is an argument, as `infra` in
 * `pnpm cella infra`.
 */
function scriptPattern(name: string): RegExp {
  const options = `(?:[ \\t]+${managerOption})*`;
  const run = `(?:[ \\t]+run(?:-script)?${options})?`;
  return new RegExp(`\\b(?:pnpm|npm|yarn|bun)${options}${run}[ \\t]+${RegExp.escape(name)}(?=$|[\\s'"\`);&|])`, 'm');
}

const dependencyFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/**
 * Whether the package nearest above `path`, other than the one at `location`, declares `name` itself. Its code then
 * resolves that copy, never the entry upstream dropped at `location`.
 */
function hasOwnCopy(repoRoot: string, path: string, location: string, name: string): boolean {
  for (let dir = dirname(path); dir !== '.' && dir !== location; dir = dirname(dir)) {
    const manifest = join(repoRoot, dir, 'package.json');
    if (!existsSync(manifest)) continue;
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      return dependencyFields.some((field) => pkg[field]?.[name] !== undefined);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Collect the app-authored content: files in the working tree (the merge result) that differ
 * from upstream, minus managed files, plus the scripts the app added or changed. Call before
 * any package.json is rewritten.
 */
export async function loadAppUsage(repoRoot: string, upstreamRef: string, baseRef: string): Promise<AppUsage> {
  const diff = await git(['diff', '--name-only', '-z', '--diff-filter=d', upstreamRef], repoRoot);
  const upstreamFiles = new Set((await git(['ls-tree', '-r', '--name-only', '-z', upstreamRef], repoRoot)).split('\0'));
  const sources: AppSource[] = [];

  for (const path of diff.split('\0').filter(Boolean)) {
    if (isPackageJson(path)) sources.push(...(await scriptSources(repoRoot, upstreamRef, baseRef, path)));
    // A mention is not use.
    else if (!isManagedFile(path) && !proseFilePattern.test(path))
      sources.push(fileSource(repoRoot, path, upstreamFiles.has(path) ? upstreamRef : null));
  }

  const findIn = (scoped: AppSource[], patterns: RegExp[]) => scoped.find((source) => patterns.some((pattern) => pattern.test(source.text())))?.label;

  return {
    findPackage: (location, name) =>
      findIn(
        sources.filter((source) => (!location || isUnderAnyFolder(source.path, [location])) && !hasOwnCopy(repoRoot, source.path, location, name)),
        packagePatterns(repoRoot, location, name),
      ),
    findScript: (name) => findIn(sources, [scriptPattern(name)]),
  };
}
