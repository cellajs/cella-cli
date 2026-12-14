// review status:unreviewed

import { healthContract } from './health-contract';

/**
 * Fetch `url` and `read` its answer, both aborted once `timeoutMs` passed. A ws(s):// URL is fetched over http(s)://: a WebSocket worker's
 * health endpoint speaks HTTP, and fetch rejects the ws scheme.
 */
async function fetchWithTimeout<T>(url: string, timeoutMs: number, init: RequestInit, read: (res: Response) => T | Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await read(await fetch(url.replace(/^ws(s?):/, 'http$1:'), { ...init, signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  body: string;
}

/** Performs a single HTTP GET; `redirect: 'manual'` answers a redirect as the response it is. Injectable so the smoke checks can be unit-tested. */
export type HttpGet = (url: string, init?: { redirect: 'manual' }) => Promise<HttpResponse>;

/** Default GET using global fetch with no-cache headers and a timeout. */
export function createFetchGet(timeoutMs: number): HttpGet {
  return (url, init) =>
    fetchWithTimeout(
      url,
      timeoutMs,
      { redirect: init?.redirect ?? 'follow', headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' } },
      async (res) => ({ status: res.status, ok: res.ok, headers: res.headers, body: await res.text() }),
    );
}

export interface ProbeResult {
  /** HTTP status of the response, or 0 if the request failed entirely. */
  status: number;
  /** Value of the X-App-Version header, lowercased lookup, or undefined. */
  version: string | undefined;
  /** The answer is an HTML page: the frontend's route answered where the service has none, with the release header of the frontend. */
  html?: true;
}

/** Performs a single HTTP probe. Injectable so a caller can be unit-tested. */
export type ProbeFn = (url: string) => Promise<ProbeResult>;

/**
 * A probe is healthy on any 2xx (the SPA proxy's 200, the API services' 204) AND a served version matching the expected SHA.
 * A 2xx with a stale or missing version means the old machine is still answering.
 */
export function isHealthy(result: ProbeResult, expectedSha: string): boolean {
  const statusOk = result.status >= 200 && result.status < 300;
  return statusOk && result.version === expectedSha;
}

/** Default probe using global fetch with a per-request timeout. A network, TLS, or timeout failure reports status 0. */
export function createFetchProbe(timeoutMs: number): ProbeFn {
  return (url) =>
    fetchWithTimeout(url, timeoutMs, { redirect: 'follow' }, (res): ProbeResult => {
      const html = (res.headers.get('content-type') ?? '').startsWith('text/html');
      return { status: res.status, version: res.headers.get(healthContract.versionHeader) ?? undefined, ...(html ? { html: true as const } : {}) };
    }).catch(() => ({ status: 0, version: undefined }));
}
