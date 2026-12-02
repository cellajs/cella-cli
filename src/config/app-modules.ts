import { existsSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { Project, SyntaxKind } from 'ts-morph';

/** Glob patterns (relative to repo root) for module definition files. */
const moduleFileGlobs = ['backend/src/modules/*/*-module.ts', 'frontend/src/modules/*/*-module.ts', 'frontend/src/modules/*/*-module.tsx'];

/** Call names that register a module and carry its `owner` in the first argument. */
const moduleRegisterCalls = new Set(['registerModule', 'defineBackendModule', 'defineFrontendModule']);
const frontendStaticRoot = 'frontend/public/static';

/** Read the string value of an object literal's `owner` property, if present. */
function readOwner(call: import('ts-morph').CallExpression): string | undefined {
  const arg = call.getArguments()[0]?.asKind(SyntaxKind.ObjectLiteralExpression);
  const initializer = arg?.getProperty('owner')?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
  return initializer?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue();
}

/**
 * Scan a repository for the folders of the modules whose `registerModule`, `defineBackendModule` or
 * `defineFrontendModule` call declares `owner`: each source folder, plus a matching frontend static asset folder. An
 * `owner: 'app'` module is app territory, which never merges and is never offered back upstream. The parse is
 * syntax-only (ts-morph, no type-checker).
 *
 * @param repoPath - Absolute path to the repository root to scan.
 * @returns Repo-relative folder paths (POSIX separators), deduplicated.
 */
export function resolveModuleFolders(repoPath: string, owner: 'app' | 'cella'): string[] {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    skipLoadingLibFiles: true,
  });

  const sourceFiles = project.addSourceFilesAtPaths(moduleFileGlobs.map((glob) => `${repoPath}/${glob}`));

  const folders = new Set<string>();
  const moduleNames = new Set<string>();

  for (const sourceFile of sourceFiles) {
    const owned = sourceFile
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .some((call) => moduleRegisterCalls.has(call.getExpression().getText()) && readOwner(call) === owner);

    if (!owned) continue;

    const folder = relative(repoPath, sourceFile.getDirectoryPath()).split(sep).join('/');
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
