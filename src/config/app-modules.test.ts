// review status:unreviewed

/**
 * Unit tests for app-module territory resolution.
 *
 * Builds a temporary repo fixture with module files declaring different maintainers
 * and asserts that only `maintainer: 'app'` module territory is returned.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveModuleFolders } from './app-modules';

let repoPath: string;

/** Write a `*-module.ts` file declaring the given maintainer, under `key`. */
function writeModule(scope: 'backend' | 'frontend', name: string, maintainer: 'app' | 'cella', key = 'maintainer'): void {
  const dir = join(repoPath, scope, 'src', 'modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${name}-module.ts`),
    `import { registerModule } from 'shared/module-registry';\n\nregisterModule({\n  name: '${name}',\n  ${key}: '${maintainer}',\n  scope: ['frontend', 'backend'],\n  description: 'test',\n});\n`,
  );
}

beforeEach(() => {
  repoPath = mkdtempSync(join(tmpdir(), 'cella-territory-'));
});

afterEach(() => {
  rmSync(repoPath, { recursive: true, force: true });
});

describe('resolveModuleFolders', () => {
  it('returns source folders for app-owned modules only', () => {
    writeModule('backend', 'projects', 'app');
    writeModule('backend', 'attachment', 'cella');
    writeModule('frontend', 'projects', 'app');
    writeModule('frontend', 'page', 'cella');

    const folders = resolveModuleFolders(repoPath, 'app');

    expect(folders.sort()).toEqual(['backend/src/modules/projects', 'frontend/src/modules/projects']);
  });

  it('returns existing static asset folders for app-owned modules', () => {
    writeModule('frontend', 'marketing', 'app');
    writeModule('frontend', 'ui', 'cella');
    mkdirSync(join(repoPath, 'frontend', 'public', 'static', 'marketing'), { recursive: true });
    mkdirSync(join(repoPath, 'frontend', 'public', 'static', 'ui'), { recursive: true });

    const folders = resolveModuleFolders(repoPath, 'app');

    expect(folders.sort()).toEqual(['frontend/public/static/marketing', 'frontend/src/modules/marketing']);
  });

  it('does not return missing static asset folders for app-owned modules', () => {
    writeModule('frontend', 'marketing', 'app');

    expect(resolveModuleFolders(repoPath, 'app')).toEqual(['frontend/src/modules/marketing']);
  });

  it('reads the maintainer under its former name owner', () => {
    writeModule('backend', 'projects', 'app', 'owner');
    writeModule('frontend', 'page', 'cella', 'owner');

    expect(resolveModuleFolders(repoPath, 'app')).toEqual(['backend/src/modules/projects']);
    expect(resolveModuleFolders(repoPath, 'cella')).toEqual(['frontend/src/modules/page']);
  });

  it('returns an empty array when no app modules exist', () => {
    writeModule('backend', 'attachment', 'cella');
    writeModule('frontend', 'page', 'cella');

    expect(resolveModuleFolders(repoPath, 'app')).toEqual([]);
  });

  it('returns an empty array when there are no module files', () => {
    expect(resolveModuleFolders(repoPath, 'app')).toEqual([]);
  });

  it('is tolerant of formatting, comments, and property order', () => {
    const dir = join(repoPath, 'backend', 'src', 'modules', 'tasks');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'tasks-module.ts'),
      [
        "import { registerModule } from 'shared/module-registry';",
        '',
        '// app-specific module',
        'registerModule({',
        "  scope: ['frontend', 'backend'],",
        "  name: 'tasks',",
        "  description: 'multi',",
        "  maintainer: 'app', // maintained by the app",
        '});',
        '',
      ].join('\n'),
    );

    expect(resolveModuleFolders(repoPath, 'app')).toEqual(['backend/src/modules/tasks']);
  });
});
