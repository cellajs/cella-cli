// review:unreviewed

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { escaped } from '../../../utils/menu';
import type { InfraContext } from '../shared';
import { importEnvFile } from './env-import';
import { offerDeploy, secretsMenu } from './secrets';

// The app stage loads for the APP_MODE an entry point sets, and the fixture holds production alone
vi.stubEnv('APP_MODE', 'production');
const { engineConfig: appConfig } = await import('../../lib/description/app');

const menuSelect = vi.fn();
const maskedSecret = vi.fn();
const confirm = vi.fn();
const input = vi.fn();

vi.mock('../../../utils/menu', async (original) => ({
  ...(await original<typeof import('../../../utils/menu')>()),
  menuSelect: (...args: unknown[]) => menuSelect(...args),
}));
vi.mock('../prompts/masked-secret', () => ({ maskedSecret: (...args: unknown[]) => maskedSecret(...args) }));
vi.mock('../prompts/back', async (original) => ({
  ...(await original<typeof import('../prompts/back')>()),
  confirm: (...args: unknown[]) => confirm(...args),
  input: (...args: unknown[]) => input(...args),
}));
vi.mock('./rotate-secrets', async (original) => ({
  ...(await original<typeof import('./rotate-secrets')>()),
  lastSecretsRotation: async () => undefined,
}));

const listSecretsUnder = vi.fn();
const getSecretByName = vi.fn();
const ensureSecret = vi.fn();
const putSecretValue = vi.fn();
const deleteSecret = vi.fn();
const provisionManagedKey = vi.fn();
const writeKey = vi.fn();

vi.mock('../../lib/scaleway/scaleway-secret-manager', () => ({
  createSecretManagerClient: () => ({
    listSecretsUnder,
    listSecretVersions: async () => [],
    accessLatestValue: async () => 'the value set before',
    getSecretByName,
    ensureSecret,
    putSecretValue,
    deleteSecret,
  }),
}));

vi.mock('../../tasks/provision-managed-key', () => ({ provisionManagedKey: (...args: unknown[]) => provisionManagedKey(...args) }));

const acquireStackLockOrEnd = vi.fn();
const confirmOrDefault = vi.fn();
const recordRotation = vi.fn();
const startBlockedTarget = vi.fn();
const redeployAfterRotation = vi.fn();

vi.mock('../shared', async (original) => ({
  ...(await original<typeof import('../shared')>()),
  acquireStackLockOrEnd: (...args: unknown[]) => acquireStackLockOrEnd(...args),
  confirmOrDefault: (...args: unknown[]) => confirmOrDefault(...args),
}));
vi.mock('../../lib/stack/control-store', async (original) => ({
  ...(await original<typeof import('../../lib/stack/control-store')>()),
  makeControlClient: async () => ({}),
  recordRotation: (...args: unknown[]) => recordRotation(...args),
}));
vi.mock('./start-deploy', async (original) => ({
  ...(await original<typeof import('./start-deploy')>()),
  startBlockedTarget: (...args: unknown[]) => startBlockedTarget(...args),
  redeployAfterRotation: (...args: unknown[]) => redeployAfterRotation(...args),
}));

const listed = [
  { id: 'c-admin', name: 'admin-email', path: '/runtime', version_count: 0 },
  { id: 'c-brevo', name: 'brevo-api-key', path: '/runtime', version_count: 1 },
  { id: 'c-gh-id', name: 'github-client-id', path: '/runtime', version_count: 0 },
  { id: 'c-gh', name: 'github-client-secret', path: '/runtime', version_count: 0 },
];

const context = { appConfig, environment: 'production', projectId: 'proj-1', state: 'bootstrapped' } as InfraContext;
const operator = { accessKey: 'SCWOPERATOR', secretKey: 'operator-secret', organizationId: 'org-1' };
const keys = {
  read: { accessKey: 'SCWOBSERVER', secretKey: 'observer-secret' },
  write: writeKey,
  owner: async () => ({ secretKey: 'caller-secret', organizationId: 'org-1' }),
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  listSecretsUnder.mockResolvedValue(listed);
  putSecretValue.mockResolvedValue({ revision: 7 });
  writeKey.mockResolvedValue(operator);
});

/** What the action printed, without colors. */
function logged(): string[] {
  return vi.mocked(console.info).mock.calls.map(([line]) => stripVTControlCharacters(String(line)));
}

/** A `.env` file in a fresh folder, its path. */
function envFile(text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'secrets-import-')), '.env');
  writeFileSync(path, text);
  return path;
}

describe('secretsMenu', () => {
  it('reads the table before any key is asked, and asks for the operator key once, at the first write', async () => {
    menuSelect
      .mockResolvedValueOnce('Brevo email')
      .mockResolvedValueOnce('set')
      .mockResolvedValueOnce('GitHub sign-in')
      .mockResolvedValueOnce('githubClientSecret')
      .mockResolvedValueOnce('set')
      .mockResolvedValueOnce(escaped);
    maskedSecret.mockResolvedValueOnce('  new-api-key ').mockResolvedValueOnce('gh-secret');

    await expect(secretsMenu(context, keys, true, undefined)).resolves.toEqual({ changed: true, rotated: false });

    expect(listSecretsUnder).toHaveBeenCalledWith('/runtime/');
    expect(listSecretsUnder.mock.invocationCallOrder[0]).toBeLessThan(writeKey.mock.invocationCallOrder[0] ?? 0);
    expect(writeKey).toHaveBeenCalledTimes(1);
    expect(ensureSecret).not.toHaveBeenCalled();
    expect(putSecretValue).toHaveBeenCalledWith(expect.objectContaining({ secretId: 'c-brevo', value: 'new-api-key' }));
    expect(putSecretValue).toHaveBeenCalledWith(expect.objectContaining({ secretId: 'c-gh', value: 'gh-secret' }));
  });

  it('will not create a missing container, asks for no key and tells the operator to apply first', async () => {
    listSecretsUnder.mockResolvedValue([]);
    menuSelect.mockResolvedValueOnce('Brevo email').mockResolvedValueOnce('set').mockResolvedValueOnce(escaped);

    await expect(secretsMenu(context, keys, true, undefined)).resolves.toEqual({ changed: false, rotated: false });

    // Creating the container out-of-band would make the next `pulumi up` 409.
    expect(ensureSecret).not.toHaveBeenCalled();
    expect(putSecretValue).not.toHaveBeenCalled();
    expect(maskedSecret).not.toHaveBeenCalled();
    expect(writeKey).not.toHaveBeenCalled();
    expect(logged()).toContainEqual(expect.stringContaining('Apply first'));
  });

  it('prints the table without a pick under --defaults or without a TTY, below the notice', async () => {
    const notice = 'A deploy of aaaaaaaaaa waits for ADMIN_EMAIL: setting them starts it again.';

    await expect(secretsMenu(context, keys, false, Promise.resolve(notice))).resolves.toEqual({ changed: false, rotated: false });

    const lines = logged();
    expect(menuSelect).not.toHaveBeenCalled();
    expect(writeKey).not.toHaveBeenCalled();
    const table = lines.findIndex((line) => /Admin email.*missing · required/.test(line));
    expect(lines.findIndex((line) => line.startsWith(notice))).toBeLessThan(table);
    expect(lines.at(-1)).toMatch(/^◇ Made by infra \(\d+\)$/);
  });

  it('cancels deletion when confirmation is declined', async () => {
    menuSelect
      .mockResolvedValueOnce('GitHub sign-in')
      .mockResolvedValueOnce('githubClientSecret')
      .mockResolvedValueOnce('delete')
      .mockResolvedValueOnce(escaped)
      .mockResolvedValueOnce(escaped);
    confirm.mockResolvedValueOnce(false);

    await secretsMenu(context, keys, true, undefined);

    expect(deleteSecret).not.toHaveBeenCalled();
    expect(logged()).toContainEqual(expect.stringContaining('Deletion cancelled'));
  });

  it('creates a managed key after confirmation, passing the Owner key through', async () => {
    menuSelect.mockResolvedValueOnce('Scaleway AI').mockResolvedValueOnce('create').mockResolvedValueOnce(escaped);
    confirm.mockResolvedValueOnce(true);
    provisionManagedKey.mockResolvedValueOnce({ applicationId: 'app-ai', seeded: { 'scw-ai-api-key': 1 } });

    await secretsMenu(context, keys, true, undefined);

    expect(provisionManagedKey).toHaveBeenCalledWith(
      expect.objectContaining({ auth: expect.objectContaining({ secretKey: 'caller-secret' }), projectId: 'proj-1', slug: appConfig.slug }),
    );
    expect(logged()).toContainEqual(expect.stringContaining('Created a new key'));
  });
});

describe('importEnvFile', () => {
  it('sets each matched value after one confirmation, on the operator key, and leaves one with no container to the apply', async () => {
    const path = envFile(
      '# app values\nexport BREVO_API_KEY="xkeysib-abc"\nGITHUB_CLIENT_SECRET=gh-secret\nSCW_AI_API_KEY=scw-key\nCOOKIE_SECRET=dev\nFOO=bar\n',
    );
    input.mockResolvedValueOnce(path);
    confirm.mockResolvedValueOnce(true);

    await expect(importEnvFile(context, keys)).resolves.toEqual({ changed: true });

    expect(logged()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/BREVO_API_KEY +set \(11 chars\) · replaces the value set$/),
        expect.stringMatching(/GITHUB_CLIENT_SECRET +set \(9 chars\)$/),
        expect.stringMatching(/COOKIE_SECRET +made by infra/),
        expect.stringMatching(/FOO +no such env var/),
        expect.stringContaining('SCW_AI_API_KEY has no secret in Secret Manager yet'),
        expect.stringContaining('Set 2 of 3 values'),
      ]),
    );
    expect(confirm.mock.calls).toEqual([[expect.objectContaining({ message: 'Set 3 values in production?', default: false })]]);
    expect(writeKey).toHaveBeenCalledTimes(1);
    expect(putSecretValue.mock.calls.map(([input]) => [input.secretId, input.value])).toEqual([
      ['c-brevo', 'xkeysib-abc'],
      ['c-gh', 'gh-secret'],
    ]);
  });

  it('writes nothing and asks for no key when the import is declined', async () => {
    input.mockResolvedValueOnce(envFile('BREVO_API_KEY=xkeysib-abc\n'));
    confirm.mockResolvedValueOnce(false);

    await expect(importEnvFile(context, keys)).resolves.toEqual({ changed: false });

    expect(writeKey).not.toHaveBeenCalled();
    expect(putSecretValue).not.toHaveBeenCalled();
    expect(logged()).toContainEqual(expect.stringContaining('Import cancelled'));
  });
});

describe('offerDeploy', () => {
  it('records a changed value as a rotation before it deploys the live release again, which alone would leave the machines on their env file', async () => {
    const release = vi.fn();
    acquireStackLockOrEnd.mockResolvedValue({ release });
    recordRotation.mockResolvedValue({ counter: 4, values: { at: '2026-11-20T10:00:00.000Z', by: 'operator:flip' } });
    startBlockedTarget.mockResolvedValue(false);
    confirmOrDefault.mockResolvedValue(true);
    redeployAfterRotation.mockResolvedValue(undefined);

    await offerDeploy(context, operator, true);

    expect(recordRotation).toHaveBeenCalledWith(expect.objectContaining({ kind: 'values' }));
    expect(release).toHaveBeenCalled();
    expect(redeployAfterRotation).toHaveBeenCalledWith(context, operator);
    expect(recordRotation.mock.invocationCallOrder[0]).toBeLessThan(redeployAfterRotation.mock.invocationCallOrder[0] ?? 0);
  });
});
