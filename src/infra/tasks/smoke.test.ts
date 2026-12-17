// review:unreviewed

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unhealthyComponents } from '../lib/health-components';
import type { HttpGet, HttpResponse } from '../lib/health-probes';
import { missingSecurityHeaders, runSmoke, type SmokeStep, smokeTargets, smokeTest } from './smoke';

const testSha = 'abc1234';

/** A built page: the scripts it starts with are a library chunk every release shares and the release's own. */
const pageOf = (...assets: string[]) =>
  `<!doctype html><html><head>${assets.map((asset) => `<script type="module" src="${asset}"></script>`).join('')}</head><body></body></html>`;
const hashedHtml = pageOf('/assets/rolldown-runtime-abc123.js', '/assets/app-abc123.js');

/** A /health?depth=full body where every component is healthy. */
const healthyComponents = JSON.stringify({
  status: 'healthy',
  components: {
    api: { status: 'healthy' },
    database: { status: 'healthy' },
    cdc: { status: 'healthy' },
    yjs: { status: 'healthy' },
    mcp: { status: 'healthy' },
  },
});

/** The headers the smoke check must require, spelled out here so a shrunken `securityHeaders` list cannot pass its own fixture. */
const baseline = [
  'Content-Security-Policy',
  'Strict-Transport-Security',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy',
  'Cross-Origin-Opener-Policy',
];

/** Build a Headers object with the full security baseline, minus any omitted names. */
function secureHeaders(extra: Record<string, string> = {}, omit: string[] = []): Headers {
  const h = new Headers();
  for (const name of baseline) {
    if (!omit.includes(name)) h.set(name, 'set');
  }
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return h;
}

function res(partial: Partial<HttpResponse>): HttpResponse {
  return { status: 200, ok: true, headers: new Headers(), body: '', ...partial };
}

describe('missingSecurityHeaders', () => {
  it('requires the whole baseline: every header of a bare response is missing, none of a complete one', () => {
    expect(missingSecurityHeaders(new Headers())).toEqual(baseline);
    expect(missingSecurityHeaders(secureHeaders())).toEqual([]);
  });
});

describe('unhealthyComponents', () => {
  it('fails loudly on an unparseable body', () => {
    expect(unhealthyComponents('not json')).toEqual([{ name: '<body>', status: 'unparseable' }]);
  });
  it('fails loudly when components are missing', () => {
    expect(unhealthyComponents(JSON.stringify({ status: 'healthy' }))).toEqual([{ name: '<components>', status: 'missing' }]);
  });
});

describe('runSmoke', () => {
  /** A get() that returns healthy responses for every endpoint. */
  function healthyGet(url: string): Promise<HttpResponse> {
    if (url.endsWith('/openapi.json')) return Promise.resolve(res({ body: '{}' }));
    if (url.includes('/health?depth=full')) return Promise.resolve(res({ body: healthyComponents }));
    if (url.endsWith('/health')) return Promise.resolve(res({ status: 204, ok: true, headers: new Headers({ 'x-app-version': testSha }) }));
    if (url.includes('/__smoke_')) return Promise.resolve(res({ body: '<html><body>app</body></html>' }));
    if (url.includes('/assets/')) return Promise.resolve(res({ body: 'export {};' }));
    // frontend root, which the index, entry script and header checks read
    return Promise.resolve(res({ body: hashedHtml, headers: secureHeaders() }));
  }

  const services = [
    { service: 'api', publicUrl: 'https://api', healthUrl: 'https://api', lbRoute: 'path' },
    { service: 'web', publicUrl: 'https://app', lbRoute: 'default' },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ fakeNodeBuiltins: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** runSmoke against a healthy deployment, with what a case changes; the component retries wait on the fake clock. */
  const smoke = async (overrides: Partial<SmokeStep> = {}, get: HttpGet = healthyGet) => {
    const running = runSmoke({ sha: testSha, services, ...overrides }, get);
    await vi.runAllTimersAsync();
    return running;
  };

  /** The path of a freshly built index.html that starts with `assets`. */
  const distOf = (...assets: string[]) => {
    const path = join(mkdtempSync(join(tmpdir(), 'smoke-dist-')), 'index.html');
    writeFileSync(path, pageOf(...assets));
    return path;
  };

  it('passes every check against a healthy deployment', async () => {
    const results = await smoke();
    expect(results).toHaveLength(8);
    expect(results.every((r) => r.status === 'ok')).toBe(true);
  });

  it('fails when one entry script index.html names is gone from the bucket, as the SPA fallback answers it', async () => {
    const lost = (url: string) => (url.includes('/assets/app-') ? Promise.resolve(res({ body: '<html>fallback</html>' })) : healthyGet(url));
    const results = await smoke({}, lost);
    expect(results.find((r) => r.name === 'entry scripts load')).toMatchObject({ status: 'fail', detail: '/assets/app-abc123.js: status=200' });
  });

  it('fails a served page of another release, also when its first script is the chunk both releases share', async () => {
    const pass = await smoke({ dist: distOf('/assets/rolldown-runtime-abc123.js', '/assets/app-abc123.js') });
    expect(pass.find((r) => r.name === 'index.html references freshly built bundle')?.status).toBe('ok');

    const stale = await smoke({ dist: distOf('/assets/rolldown-runtime-abc123.js', '/assets/app-NEW.js') });
    const check = stale.find((r) => r.name === 'index.html references freshly built bundle');
    expect(check?.status).toBe('fail');
    expect(check?.detail).toBe('served does not reference /assets/app-NEW.js');
  });

  it('checks deployed SHA for every public service in the services matrix', async () => {
    const results = await smoke({
      services: [
        { service: 'backend', publicUrl: 'https://api', healthUrl: 'https://api', lbRoute: 'path' },
        { service: 'cdc' },
        { service: 'frontend', publicUrl: 'https://app', healthUrl: 'https://app', lbRoute: 'default' },
      ],
    });
    expect(results.find((r) => r.name === 'backend reports deployed SHA')?.status).toBe('ok');
    expect(results.find((r) => r.name === 'frontend reports deployed SHA')?.status).toBe('ok');
    expect(results.find((r) => r.name === 'cdc reports deployed SHA')).toBeUndefined();
  });

  it('flags a stale service SHA without short-circuiting other checks', async () => {
    const get = (url: string) =>
      url === 'https://api/health' ? Promise.resolve(res({ status: 204, headers: new Headers({ 'x-app-version': 'old9999' }) })) : healthyGet(url);
    const results = await smoke({}, get);

    const sha = results.find((r) => r.name === 'api reports deployed SHA');
    expect(sha?.status).toBe('fail');
    expect(sha?.detail).toContain('old9999');
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(7);
  });

  it('reports missing security headers', async () => {
    const get = (url: string) =>
      url === 'https://app/' ? Promise.resolve(res({ body: hashedHtml, headers: secureHeaders({}, ['X-Frame-Options']) })) : healthyGet(url);
    const results = await smoke({}, get);

    const sec = results.find((r) => r.name === 'security headers present');
    expect(sec?.status).toBe('fail');
    expect(sec?.detail).toContain('X-Frame-Options');
  });

  it('fails when the served page holds an import map its policy does not allow, as the page then stays blank', async () => {
    const map = '{"imports":{"/assets/a-1.js":"/assets/a-2.js"}}';
    const html = `<html><head><script type="importmap">${map}</script>${hashedHtml}</head></html>`;
    const source = `'sha256-${createHash('sha256').update(map).digest('base64')}'`;
    const served = (policy: string) => (url: string) =>
      url === 'https://app/' ? Promise.resolve(res({ body: html, headers: secureHeaders({ 'Content-Security-Policy': policy }) })) : healthyGet(url);
    const name = "index.html's policy allows its import map";

    const blocked = await smoke({}, served("default-src 'self'; script-src 'self'"));
    expect(blocked.find((r) => r.name === name)).toEqual({ name, status: 'fail', detail: `script-src lacks ${source}` });
    const allowed = await smoke({}, served(`default-src 'self'; script-src ${source} 'self'`));
    expect(allowed.find((r) => r.name === name)?.status).toBe('ok');
  });

  it('requires the apex to redirect every path to the app host', async () => {
    const apexGet = (url: string, init?: { redirect: 'manual' }) => {
      if (!url.startsWith('https://apex/')) return healthyGet(url);
      expect(init).toEqual({ redirect: 'manual' });
      return Promise.resolve(res({ status: 301, ok: false, headers: new Headers({ location: url.replace('https://apex/', 'https://app/') }) }));
    };
    const pass = await smoke({ apex: 'https://apex' }, apexGet);
    expect(pass).toHaveLength(9);
    expect(pass.every((r) => r.status === 'ok')).toBe(true);
  });

  it('retries the component check and passes once the cdc worker reconnects', async () => {
    const reconnecting = JSON.stringify({
      status: 'unhealthy',
      components: { api: { status: 'healthy' }, database: { status: 'healthy' }, cdc: { status: 'unhealthy', reason: 'cdc_disconnected' } },
    });
    let depthFullCalls = 0;
    const get = (url: string) => {
      if (url.includes('/health?depth=full')) {
        depthFullCalls++;
        return Promise.resolve(res({ body: depthFullCalls < 3 ? reconnecting : healthyComponents }));
      }
      return healthyGet(url);
    };
    const started = Date.now();
    const results = await smoke({}, get);

    expect(results.find((r) => r.name === 'primary components healthy')?.status).toBe('ok');
    expect(depthFullCalls).toBe(3);
    // Two waits of the retry interval, between the three reads.
    expect(Date.now() - started).toBe(16_000);
  });

  const degradedOnly = JSON.stringify({
    status: 'degraded',
    components: { api: { status: 'healthy' }, cdc: { status: 'degraded', reason: 'cdc_report_stale' } },
  });
  const getWith =
    (body: string, status = 200) =>
    (url: string) =>
      url.includes('/health?depth=full') ? Promise.resolve(res({ status, ok: status < 400, body })) : healthyGet(url);

  it('warns instead of failing when only degraded components remain after the retry budget', async () => {
    const results = await smoke({}, getWith(degradedOnly));
    const components = results.find((r) => r.name === 'primary components healthy');
    expect(components?.status).toBe('warn');
    expect(components?.detail).toBe('cdc=degraded(cdc_report_stale)');
  });

  it('reads the component body of a 503 aggregate and fails on an unhealthy component', async () => {
    const unhealthy = JSON.stringify({
      status: 'unhealthy',
      components: { api: { status: 'healthy' }, cdc: { status: 'unhealthy', reason: 'rls_bypass_missing' } },
    });
    const results = await smoke({}, getWith(unhealthy, 503));
    const components = results.find((r) => r.name === 'primary components healthy');
    expect(components?.status).toBe('fail');
    expect(components?.detail).toBe('cdc=unhealthy(rls_bypass_missing)');
  });

  it('fails, not warns, when the aggregate answers a non-ok status with no component issues', async () => {
    const results = await smoke({}, getWith(healthyComponents, 503));
    const components = results.find((r) => r.name === 'primary components healthy');
    expect(components?.status).toBe('fail');
    expect(components?.detail).toBe('status=503');
  });
});

describe('smokeTargets', () => {
  const services = [
    { service: 'api', publicUrl: 'https://api', healthUrl: 'https://api', lbRoute: 'path' },
    { service: 'web', publicUrl: 'https://app', healthUrl: 'https://app', lbRoute: 'default' },
  ];

  it('derives the URLs from the services by ROLE (lbRoute/primary), not by service name', () => {
    expect(smokeTargets({ services, primary: 'api' })).toEqual({ defaultRouteUrl: 'https://app', primaryUrl: 'https://api' });
    // Without a primary: the first non-default-route service with a health URL.
    expect(smokeTargets({ services })).toMatchObject({ primaryUrl: 'https://api' });
    // Frontend-less services: no defaultRouteUrl, checks 1/4/5 will skip.
    expect(smokeTargets({ services: services.slice(0, 1) }).defaultRouteUrl).toBeUndefined();
  });

  it('throws when no service gives the primary URL', () => {
    expect(() => smokeTargets({ services: services.slice(1) })).toThrow(/primary/);
  });
});

describe('smokeTest', () => {
  it('hard-fails when dist is set but unreadable, before any network probe', async () => {
    // An explicit unreadable distribution would disable build-hash verification, so fail before probing.
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      smokeTest({
        sha: testSha,
        services: [
          { service: 'api', publicUrl: 'https://api', healthUrl: 'https://api', lbRoute: 'path' },
          { service: 'web', publicUrl: 'https://app', healthUrl: 'https://app', lbRoute: 'default' },
        ],
        dist: '/nonexistent/does-not-exist.html',
      }),
    ).rejects.toThrow(/Could not read/);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
