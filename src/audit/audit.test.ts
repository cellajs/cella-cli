// review:unreviewed

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hyperlink } from '../utils/display';
import { runAudit } from './audit';
import { runPnpmJson } from './pnpm';

const securityPass = vi.hoisted(() => vi.fn());
vi.mock('./security-pass', () => ({ runSecurityPass: securityPass }));

// The update prompt ticks every row it can, as `a` does.
vi.mock('@inquirer/checkbox', () => ({
  default: async ({ choices }: { choices: Array<{ value?: string; disabled?: string | boolean }> }) =>
    choices.flatMap((c) => (c.disabled ? [] : (c.value ?? []))),
}));

// The machine's own tools stay out of these runs: no binaries asked, no feeds fetched.
vi.mock('./machine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./machine')>()),
  readLocalTools: async () => ({ node: { version: '26.12.1', installer: null }, pnpm: null, gh: null }),
}));
vi.mock('./feeds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./feeds')>()),
  fetchFeeds: async () => ({ node: [], pnpm: null, pnpmAdvisories: null, images: [], gh: null, ghAdvisories: null }),
}));

describe('audit', () => {
  describe('hyperlink', () => {
    it('creates OSC 8 hyperlink format', () => {
      const result = hyperlink('click me', 'https://example.com');
      expect(result).toContain('\u001B]8;;https://example.com\u0007');
      expect(result).toContain('click me');
    });

    it('strips control characters from the URL', () => {
      const result = hyperlink('label', 'https://example.com/\x07evil');
      expect(result).toContain('https://example.com/evil');
    });

    it('falls back to the plain label without a URL', () => {
      expect(hyperlink('plain')).toBe('plain');
    });
  });

  /** A `pnpm` on PATH that prints the engine warning unless only errors are logged, then FAKE_PNPM_STDOUT. */
  describe('pnpm JSON output', () => {
    let bin: string;

    beforeEach(() => {
      securityPass.mockClear();
      bin = mkdtempSync(join(tmpdir(), 'cella-fake-pnpm-'));
      const script = join(bin, 'pnpm');
      writeFileSync(
        script,
        [
          '#!/bin/sh',
          'case " $* " in *" --loglevel=error "*) ;; *) echo \'. | [WARN] Unsupported engine: wanted: {"node":"99.0.0"}\' ;; esac',
          'printf "%s" "$FAKE_PNPM_STDOUT"',
          '',
        ].join('\n'),
      );
      chmodSync(script, 0o755);
      vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(bin, { recursive: true, force: true });
      vi.restoreAllMocks();
    });

    it('parses the JSON when pnpm would print a warning ahead of it', async () => {
      vi.stubEnv('FAKE_PNPM_STDOUT', '{"braces":{"current":"3.0.3"}}');
      expect(await runPnpmJson(['-r', 'outdated', '--json'], bin)).toEqual({ braces: { current: '3.0.3' } });
    });

    it('reports an unreadable outdated check, not an up-to-date workspace, and skips the security pass', async () => {
      vi.stubEnv('FAKE_PNPM_STDOUT', 'not json');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      expect(await runAudit(bin, false)).toBe(1);
      const printed = info.mock.calls.flat().join('\n');
      expect(printed).toContain('pnpm outdated gave no answer');
      expect(printed).not.toContain('up to date');
      expect(securityPass).not.toHaveBeenCalled();
    });

    it('shows a package that one workspace lists as a dependency and another as a devDependency once, and updates both', async () => {
      const fork = join(bin, 'fork');
      const entry = (dependencyType: string, dependent: string) => {
        mkdirSync(join(fork, dependent), { recursive: true });
        writeFileSync(
          join(fork, dependent, 'package.json'),
          `${JSON.stringify({ name: dependent, [dependencyType]: { i18next: '^26.5.4' } }, null, 2)}\n`,
        );
        return {
          current: '26.5.4',
          latest: '26.5.6',
          dependencyType,
          dependentPackages: [{ name: dependent, location: join(fork, dependent) }],
        };
      };
      // pnpm 11 keys a name with several entries as `name@current (dev)`.
      const outdated = {
        'i18next@26.5.4': entry('dependencies', 'frontend'),
        'i18next@26.5.4 (dev)': entry('devDependencies', 'backend'),
      };
      vi.stubEnv('FAKE_PNPM_STDOUT', JSON.stringify(outdated));
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      await runAudit(fork, true);

      const tableRows = info.mock.calls.flat().filter((line) => String(line).includes('26.5.4'));
      expect(tableRows).toHaveLength(1);
      const { manifests } = securityPass.mock.calls[0][1].edits;
      expect(JSON.parse(manifests['frontend/package.json']).dependencies.i18next).toBe('^26.5.6');
      expect(JSON.parse(manifests['backend/package.json']).devDependencies.i18next).toBe('^26.5.6');
    });

    it('holds an update that leaves a patched version, also through what the new version asks for, and takes the others', async () => {
      const fork = join(bin, 'fork');
      const frontend = join(fork, 'frontend');
      const writeManifest = (dir: string, manifest: object) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      };
      const specs = { '@editor/core': '^0.57.1', '@editor/react': '^0.57.1', '@editor/icons': '^0.57.1', tsx: '^4.1.0' };
      writeManifest(frontend, { name: 'frontend', dependencies: specs });
      writeManifest(join(frontend, 'node_modules/@editor/react'), { dependencies: { '@editor/core': '^0.57.1' } });
      writeManifest(join(frontend, 'node_modules/@editor/icons'), { dependencies: { '@editor/core': '>=0.50.0' } });
      writeFileSync(
        join(fork, 'pnpm-workspace.yaml'),
        "patchedDependencies:\n  '@editor/core@0.57.1': patches/core.patch\n  tsx: patches/tsx.patch\n",
      );
      const entry = (current: string, latest: string, dependencies = {}) => ({
        current,
        latest,
        dependencyType: 'dependencies',
        dependentPackages: [{ name: 'frontend', location: frontend }],
        latestManifest: { dependencies },
      });
      const outdated = {
        '@editor/core': entry('0.57.1', '0.58.0'),
        '@editor/react': entry('0.57.1', '0.58.0', { '@editor/core': '^0.58.0' }),
        '@editor/icons': entry('0.57.1', '0.58.0', { '@editor/core': '>=0.50.0' }),
        tsx: entry('4.1.0', '4.2.0'),
      };
      vi.stubEnv('FAKE_PNPM_STDOUT', JSON.stringify(outdated));
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      await runAudit(fork, true);

      const { manifests } = securityPass.mock.calls[0][1].edits;
      expect(JSON.parse(manifests['frontend/package.json']).dependencies).toEqual({
        ...specs,
        '@editor/icons': '^0.58.0',
        tsx: '^4.2.0',
      });
      expect(info.mock.calls.flat().join('\n')).toContain('held: @editor/core, @editor/react · needs a new patch for @editor/core@0.57.1');
    });
  });
});
