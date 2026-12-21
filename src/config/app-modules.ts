// review:unreviewed

import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import ts from '@typescript/typescript6';

/** Glob patterns (relative to repo root) for module definition files. */
const moduleFileGlobs = ['backend/src/modules/*/*-module.ts', 'frontend/src/modules/*/*-module.ts', 'frontend/src/modules/*/*-module.tsx'];

/** Call names that declare a module and carry its `maintainer` in the first argument. */
const moduleRegisterCalls = new Set(['defineBackendModule', 'defineFrontendModule']);
const frontendStaticRoot = 'frontend/public/static';

/** The string value of the first argument's `maintainer` property; undefined when it has none. */
function readMaintainer(call: ts.CallExpression, file: ts.SourceFile): string | undefined {
  const arg = call.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return undefined;
  const property = arg.properties.find((member) => member.name?.getText(file) === 'maintainer');
  return property && ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer) ? property.initializer.text : undefined;
}

/** Whether `node` or a call under it declares a module with `maintainer`. */
function declaresMaintainer(node: ts.Node, file: ts.SourceFile, maintainer: string): boolean {
  if (ts.isCallExpression(node) && moduleRegisterCalls.has(node.expression.getText(file)) && readMaintainer(node, file) === maintainer) return true;
  return ts.forEachChild(node, (child) => declaresMaintainer(child, file, maintainer) || undefined) ?? false;
}

/**
 * Scan a repository for the folders of the modules whose `defineBackendModule` or `defineFrontendModule` call declares
 * `maintainer`: each source folder, plus a matching frontend static asset folder. A `maintainer: 'app'` module is app
 * territory, which never merges and is never offered back upstream. The parse is syntax-only, with no type checker.
 *
 * @param repoPath - Absolute path to the repository root to scan.
 * @returns Repo-relative folder paths (POSIX separators), deduplicated.
 */
export function resolveModuleFolders(repoPath: string, maintainer: 'app' | 'cella'): string[] {
  const folders = new Set<string>();
  const moduleNames = new Set<string>();

  // Folder by folder, as a directory walk lists them: `task/` before `task-export/`
  const walkOrder = (path: string) => path.replaceAll('/', '\0');
  for (const path of globSync(moduleFileGlobs, { cwd: repoPath }).sort((a, b) => (walkOrder(a) < walkOrder(b) ? -1 : 1))) {
    const file = ts.createSourceFile(path, readFileSync(join(repoPath, path), 'utf8'), ts.ScriptTarget.Latest, true);
    if (!declaresMaintainer(file, file, maintainer)) continue;

    const folder = relative(repoPath, dirname(join(repoPath, path)))
      .split(sep)
      .join('/');
    folders.add(folder);
    moduleNames.add(basename(folder));
  }

  for (const moduleName of moduleNames) {
    const staticFolder = `${frontendStaticRoot}/${moduleName}`;
    if (existsSync(join(repoPath, staticFolder))) {
      folders.add(staticFolder);
    }
  }

  return [...folders];
}
