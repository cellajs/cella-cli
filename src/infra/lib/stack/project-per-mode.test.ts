// review:unreviewed

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { infraDir } from '../utils/paths';
import { projectChoices, projectsOfOtherModes, projectVerdict, resolveModeProject } from './project-per-mode';

// The app root and its infra folder are one temporary folder, which each case fills with the files it names.
vi.mock('../utils/paths', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'project-per-mode-'));
  return { ...(await importOriginal<typeof import('../utils/paths')>()), repoRoot: dir, infraDir: dir };
});

/** Write each mode's own env file, the shared root `.env`, and a stack file without a project id for each of `stacks`. */
function appFiles(files: { own?: Record<string, string>; shared?: string; stacks?: string[] }): void {
  rmSync(infraDir, { recursive: true, force: true });
  mkdirSync(infraDir);
  for (const [mode, id] of Object.entries(files.own ?? {})) writeFileSync(join(infraDir, `.env.${mode}`), `SCW_DEFAULT_PROJECT_ID=${id}\n`);
  if (files.shared) writeFileSync(join(infraDir, '.env'), `SCW_DEFAULT_PROJECT_ID=${files.shared}\n`);
  for (const mode of files.stacks ?? []) writeFileSync(join(infraDir, `Pulumi.${mode}.yaml`), 'config: {}\n');
}

describe('resolveModeProject', () => {
  it('takes the stack file over every other source', () => {
    expect(resolveModeProject({ stack: 'stack-1', own: 'own-1', resolved: 'own-1', shared: 'shared-1', hasStack: true })).toEqual({
      projectId: 'stack-1',
      source: 'stack-file',
      dropShared: false,
    });
  });

  it("takes the id of the mode's own file", () => {
    expect(resolveModeProject({ own: 'own-1', resolved: 'own-1', shared: 'shared-1', hasStack: false })).toEqual({
      projectId: 'own-1',
      source: 'env-file',
      dropShared: false,
    });
  });

  it('gives a mode without a stack no project when only a shared file names one, so its install asks', () => {
    expect(resolveModeProject({ resolved: 'shared-1', shared: 'shared-1', hasStack: false })).toEqual({
      projectId: '',
      source: 'none',
      dropShared: true,
    });
  });

  it('lets an existing stack keep the id of the shared file', () => {
    expect(resolveModeProject({ resolved: 'shared-1', shared: 'shared-1', hasStack: true })).toEqual({
      projectId: 'shared-1',
      source: 'env-file',
      dropShared: false,
    });
  });

  it('honours an id exported in the shell for this run', () => {
    expect(resolveModeProject({ resolved: 'shell-1', shared: 'shared-1', hasStack: false })).toEqual({
      projectId: 'shell-1',
      source: 'shell',
      dropShared: false,
    });
    expect(resolveModeProject({ resolved: 'shell-1', hasStack: false }).source).toBe('shell');
  });

  it('has no project when nothing names one', () => {
    expect(resolveModeProject({ hasStack: true })).toEqual({ projectId: '', source: 'none', dropShared: false });
  });
});

describe('projectsOfOtherModes', () => {
  afterAll(() => rmSync(infraDir, { recursive: true, force: true }));

  it("lists another environment's own project", () => {
    appFiles({ own: { production: 'prod-1', staging: 'stag-1' } });
    expect([...projectsOfOtherModes('staging')]).toEqual([['prod-1', 'production']]);
  });

  it('counts the shared file for another environment only when that environment has a stack', () => {
    appFiles({ shared: 'shared-1', stacks: ['production'] });
    expect(projectsOfOtherModes('staging').get('shared-1')).toBe('production');
    appFiles({ shared: 'shared-1' });
    expect(projectsOfOtherModes('staging').size).toBe(0);
  });

  it("prefers the other environment's own file over the shared one", () => {
    appFiles({ own: { production: 'prod-1' }, shared: 'shared-1', stacks: ['production'] });
    expect([...projectsOfOtherModes('staging').keys()]).toEqual(['prod-1']);
  });
});

describe('projectChoices', () => {
  const projects = [
    { id: 'p-default', name: 'default' },
    { id: 'p-app', name: 'app-staging' },
  ];

  it('offers the project named after the slug as the default when it is free', () => {
    const offered = projectChoices(projects, 'app-staging', new Map(), 'CREATE');
    expect(offered.default).toBe('p-app');
    expect(offered.choices.map((choice) => choice.value)).toEqual(['CREATE', 'p-default', 'p-app']);
    expect(offered.choices.every((choice) => choice.disabled === undefined)).toBe(true);
  });

  it("makes another environment's project untakeable and says whose it is", () => {
    const offered = projectChoices(projects, 'app-staging', new Map([['p-default', 'production']]), 'CREATE');
    expect(offered.choices.find((choice) => choice.value === 'p-default')?.disabled).toBe('the project of production');
  });

  it('defaults to creating a project when the one named after the slug is taken or absent', () => {
    expect(projectChoices(projects, 'app-staging', new Map([['p-app', 'production']]), 'CREATE').default).toBe('CREATE');
    expect(projectChoices(projects, 'other', new Map(), 'CREATE').default).toBe('CREATE');
  });
});

describe('projectVerdict', () => {
  it('names the environment a project is shared with', () => {
    expect(projectVerdict('p-1', new Map([['p-1', 'production']]))).toEqual({ status: 'shared', sharedWith: 'production' });
  });

  it('is ok for a project of its own and missing without one', () => {
    expect(projectVerdict('p-1', new Map([['p-2', 'production']]))).toEqual({ status: 'ok' });
    expect(projectVerdict(undefined, new Map())).toEqual({ status: 'missing' });
  });
});
