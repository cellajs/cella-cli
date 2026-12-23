// review:unreviewed

import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { leakableDsn } from '../../tests/helpers/fake-secrets';
import { boot } from './boot';
import { type ExecFn, type ExecResult, execCommand } from './exec';
import { parseBootPlanJson, supportedImageContract } from './plan';

vi.mock('./exec', async (importOriginal) => ({ ...(await importOriginal<typeof import('./exec')>()), execCommand: vi.fn() }));

// An archive's bytes go nowhere: its digest is taken on the way to the file.
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  createWriteStream: () => new Writable({ write: (_chunk, _encoding, done) => done() }),
}));

/** The machine's files: the plan cloud-init writes, plus whatever boot writes itself. */
const files = vi.hoisted(() => new Map<string, string>());

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (path: unknown) => {
      const content = files.get(String(path));
      if (content === undefined) throw Object.assign(new Error(`ENOENT: ${String(path)}`), { code: 'ENOENT' });
      return content;
    }),
    writeFile: vi.fn(async (path: unknown, content: unknown) => {
      files.set(String(path), String(content));
    }),
    mkdir: vi.fn(async () => undefined),
    rm: vi.fn(async () => undefined),
  };
});

const link = (object: string) => `https://app-boot-diag.s3.nl-ams.scw.cloud/${object}?X-Amz-Expires=900&X-Amz-Signature=${'f'.repeat(64)}`;
const envLink = link('env/backend-abc123.env');
const diagnosticsLink = link('boot-diag/backend-20261103T120000Z-boot.log');
const archiveLink = link('releases/abc123/images/backend.tar');
const archiveBody = 'the backend image archive';

function bootPlan(overrides: Record<string, unknown> = {}) {
  return parseBootPlanJson(
    JSON.stringify({
      schemaVersion: 4,
      service: 'backend',
      profile: 'backend',
      services: ['backend'],
      releaseSha: 'abc123',
      imageContract: supportedImageContract,
      links: {
        env: envLink,
        bootDiagnostics: diagnosticsLink,
        archives: [
          { name: 'backend', image: 'rg/ns/backend:abc123', url: archiveLink, sha256: createHash('sha256').update(archiveBody).digest('hex') },
        ],
      },
      bootDiagnostics: { logFile: '/var/log/infra-boot.log' },
      docker: { composeFile: '/opt/app/compose.yml' },
      agent: { ports: [{ service: 'backend', agentPort: 9000, port: 4000 }], drainSeconds: 10 },
      timeouts: { privateNetworkSeconds: 5, fetchAttempts: 1, fetchRetrySeconds: 1, composeWaitSeconds: 240 },
      ...overrides,
    }),
    '/etc/app/boot-plan.json',
  );
}

/** Stub fetch: the env link serves `env`, the archive link the archive; every other request is recorded. */
function stubNetwork(opts: { env: string; archive?: string }) {
  const sent: Array<{ url: string; method: string; body: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      if (url === envLink) return new Response(opts.env, { status: 200 });
      if (url === archiveLink) return new Response(opts.archive ?? archiveBody, { status: 200 });
      sent.push({ url, method: init?.method ?? 'GET', body: String(init?.body ?? '') });
      return new Response('', { status: 200 });
    }),
  );
  return sent;
}

const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' });
const isUp = (line: string) => line.startsWith('docker compose') && line.includes(' up ');

describe('boot', () => {
  afterEach(() => {
    files.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('must not upload or print a secret or a link via a failed release companion', async () => {
    const { password: dbPassword, dsn } = leakableDsn();
    const cookieSecret = 'ck-8888bbbbdd';
    // The host boot log, mounted into the agent: cloud-init's script and earlier output, a secret among it without its name.
    files.set('/var/log/infra-boot.log', `::cella:: boot start\nlauncher saw ${cookieSecret}\nDATABASE_URL=${dsn}\n`);
    const sent = stubNetwork({ env: `DATABASE_URL=${dsn}\nCOOKIE_SECRET=${cookieSecret}\n` });
    const printed: string[] = [];
    vi.spyOn(console, 'info').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });

    // The migrate companion dies printing its connection string; the container log tail repeats secrets it saw, and a link, each without
    // the name that would get its line scrubbed.
    const exec: ExecFn = async (command, args, opts) => {
      const line = [command, ...args].join(' ');
      if (line === 'ip -4 addr show') return ok('inet 10.0.0.12/24 scope global ens2');
      if (isUp(line)) {
        const stderr = `dependency failed to start: container backend-release exited (1): dial ${dsn}: connection refused (auth ${dbPassword})`;
        opts?.onLine?.(stderr, 'stderr');
        return { code: 1, stdout: '', stderr };
      }
      if (line.includes(' logs ')) return ok([`backend | auth rejected ${cookieSecret}`, `fetched ${envLink}`].join('\n'));
      return ok();
    };

    vi.mocked(execCommand).mockImplementation(exec);
    const error = await boot(bootPlan()).catch((err: unknown) => err);

    // Positive control: the boot failed at the start, kept its env file, and every channel still carried the diagnosis.
    expect((error as Error).message).toContain('failed with exit 1');
    expect(files.get('/opt/app/.env.runtime')).toContain('COOKIE_SECRET=');
    const uploads = sent.filter((request) => request.method === 'PUT');
    expect(uploads.map((request) => request.url)).toEqual([diagnosticsLink]);
    expect(uploads[0]?.body).toContain('failed_phase=start-service');
    expect(uploads[0]?.body).toContain('auth rejected [REDACTED]');
    expect(uploads[0]?.body).toContain('::cella:: boot start\nlauncher saw [REDACTED]');

    const channels = [...sent.map((request) => request.body), ...printed, (error as Error).message].join('\n');
    for (const secret of [dbPassword, cookieSecret, envLink, 'X-Amz-Signature']) expect(channels).not.toContain(secret);
  });

  it("must not load an archive that differs from its digest: whoever replaces it in the bucket cannot choose the machine's code", async () => {
    const sent = stubNetwork({ env: 'COOKIE_SECRET=ck-12345678\n', archive: 'an image someone else built' });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const calls: string[] = [];
    const exec: ExecFn = async (command, args) => {
      const line = [command, ...args].join(' ');
      calls.push(line);
      if (line === 'ip -4 addr show') return ok('inet 10.0.0.12/24 scope global ens2');
      if (line.startsWith('docker image inspect')) return { code: 1, stdout: '', stderr: 'No such image' };
      return ok();
    };

    vi.mocked(execCommand).mockImplementation(exec);
    const error = await boot(bootPlan()).catch((err: unknown) => err);

    expect((error as Error).message).toMatch(/differs from its digest/);
    expect(calls.some((line) => line.startsWith('docker load'))).toBe(false);
    expect(calls.some(isUp)).toBe(false);
    expect(sent.find((request) => request.method === 'PUT')?.body).toContain('failed_phase=load-images');
  });

  it('boots again after a reboot without a link: the env file is kept and the images are loaded', async () => {
    files.set('/opt/app/.env.runtime', 'COOKIE_SECRET=ck-12345678\n');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === envLink || url === archiveLink) throw new Error('the link ended');
        return new Response('', { status: 403 });
      }),
    );
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const calls: string[] = [];
    const exec: ExecFn = async (command, args) => {
      calls.push([command, ...args].join(' '));
      return command === 'ip' ? ok('inet 10.0.0.12/24 scope global ens2') : ok();
    };

    vi.mocked(execCommand).mockImplementation(exec);
    await boot(bootPlan());

    expect(calls.filter(isUp)).toEqual(['docker compose --profile backend up -d --wait --wait-timeout 240 backend']);
  });
});
