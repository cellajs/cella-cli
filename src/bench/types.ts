// review status:unreviewed

import type { IncomingHttpHeaders } from 'node:http';
import type { runnerEpoch } from './baseline';
import type { Distribution, EndpointSummary } from './metrics';

/** A stretch of load: `arrivalRate` new VUs per second, or `arrivalCount` VUs spread over `duration` seconds. */
export type Phase = { name: string; duration: number } & (
  | { arrivalRate: number; arrivalCount?: never }
  | { arrivalCount: number; arrivalRate?: never }
);

/** The statistics a threshold or a primary latency names after a histogram's name. */
const stats = ['p50', 'p95', 'p99', 'max', 'min', 'mean'] as const;
export type Stat = (typeof stats)[number];
export type BuiltinHistogram = 'http.response_time' | 'http.total_time' | 'sse.connect_time';
/** A histogram statistic by name, such as `http.response_time.p95`. */
export type MetricKey<H extends string> = `${BuiltinHistogram | H}.${Stat}`;

/** The requests per second of a run's busiest full interval, as a primary. */
export const peakRateKey = 'http.peak_rate';

/** Splits a metric key at its last dot into the histogram name and the statistic; `stat` is null when the tail names none. */
export function splitMetricKey(key: string): { name: string; stat: Stat | null } {
  const dot = key.lastIndexOf('.');
  const tail = key.slice(dot + 1);
  return { name: key.slice(0, dot), stat: stats.find((stat) => stat === tail) ?? null };
}

/** What a run must meet. Percentages are 0-100; latencies are milliseconds. */
export interface Checks<C extends string, H extends string> {
  thresholds?: Partial<Record<MetricKey<H>, number>>;
  /** Highest share of VUs that may fail, in percent: created minus completed, over created; 1 when unset. */
  maxErrorShare?: number;
  /** Highest share of responses that may be other than 2xx, in percent; 1 when unset. */
  maxRejectedShare?: number;
  /** Counters that must have counted (full runs only: a short run plays each role once). */
  expect?: readonly C[];
  /** Counters that must stay at zero. */
  forbid?: readonly C[];
}

export interface HttpRequestOptions {
  json?: unknown;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Endpoint label for the per-endpoint table; method and path without the query when unset. */
  name?: string;
  /** Milliseconds; 10 s when unset. */
  timeout?: number;
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text(): string;
  json(): unknown;
}

/** Requests over one keep-alive connection. Resolves for every status; rejects on a transport error or timeout. */
export interface HttpClient {
  get(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  post(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  patch(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
  delete(url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
}

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export interface SseOptions {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  name?: string;
}

/** What one simulated person sends and reads with. */
export interface VuClient {
  http: HttpClient;
  /** Reads an event stream until it ends or the VU's `signal` aborts; resolves to the response status. Its time to headers is `sse.connect_time`. */
  sse(url: string, onEvent: (event: SseEvent) => void, options?: SseOptions): Promise<number>;
}

/** What one virtual user gets. A throw marks it failed and counts `errors.<code>`. */
export interface Vu<C extends string = string, H extends string = string> extends VuClient {
  /** Arrival number from 0, unique in the run. */
  index: number;
  role: string | null;
  short: boolean;
  /** Aborts when the run stops before this VU is done. */
  signal: AbortSignal;
  /** An HTTP client and an event-stream reader for one more simulated person: a keep-alive connection of its own, counted in this run's metrics. Closed with the VU. */
  client(): VuClient;
  think(ms: number): Promise<void>;
  counter(name: C, n?: number): void;
  histogram(name: H, value: number): void;
  /** Prints a line without breaking the live display. */
  log(text: string): void;
  /** Adds data to the run's log under `name`. */
  attach(name: string, data: unknown): void;
}

export type VuFn<C extends string, H extends string> = (vu: Vu<C, H>) => Promise<void>;

export interface Role<C extends string, H extends string> {
  name: string;
  weight: number;
  vu: VuFn<C, H>;
}

interface ScenarioBase<C extends string, H extends string> {
  /** One line beside the scenario's name in the bench list and its run line: what it asks, without the name again. */
  description: string;
  /** Every counter the scenario counts: `vu.counter`, `expect` and `forbid` accept these names only. */
  counters?: readonly C[];
  /** Every histogram the scenario records, in milliseconds. */
  histograms?: readonly H[];
  checks?: Checks<NoInfer<C>, NoInfer<H>>;
  /**
   * What a baseline compares first; `http.response_time.p95` when unset. A scenario that offers more load than the stack
   * takes names `http.peak_rate`: its latencies time its own queue.
   */
  primary?: MetricKey<NoInfer<H>> | typeof peakRateKey;
  /**
   * Seconds the run waits for VUs in flight after the last arrival before it aborts them; 300 when unset, and no limit
   * for a single-run scenario.
   */
  drainTimeout?: number;
}

/** A load scenario (`phases` with `vu` or weighted `roles`), or a single-run one (`run`, called once). */
export type Scenario<C extends string = string, H extends string = string> = ScenarioBase<C, H> &
  (
    | { phases: Phase[]; vu: VuFn<NoInfer<C>, NoInfer<H>>; roles?: never; run?: never }
    | { phases: Phase[]; roles: Role<NoInfer<C>, NoInfer<H>>[]; vu?: never; run?: never }
    | { run: VuFn<NoInfer<C>, NoInfer<H>>; phases?: never; vu?: never; roles?: never }
  );

export interface CheckResult {
  id: string;
  ok: boolean;
  text: string;
}

/** What a scenario's run left for the app to check. */
export interface RunOutcome {
  counters: Record<string, number>;
  /** The runner's checks. */
  checks: CheckResult[];
  /** More responses than `maxRejectedShare` allows were other than 2xx: the run timed rejections, which the app's checks may skip. */
  rejected: boolean;
  short: boolean;
}

export interface RunSummary {
  type: 'summary';
  runner: typeof runnerEpoch;
  scenario: string;
  startedAt: string;
  durationS: number;
  short: boolean;
  rttMs: number;
  vus: { created: number; completed: number; failed: number };
  requests: number;
  requestRate: number;
  http: Distribution | null;
  endpoints: Record<string, EndpointSummary>;
  histograms: Record<string, Distribution>;
  counters: Record<string, number>;
  errors: Record<string, { count: number; message: string }>;
  checks: CheckResult[];
  generatorLagP99MaxMs: number;
  /** The most of all cores in use over one interval, in percent; 0 for a run shorter than an interval. */
  machineBusyMaxPct: number;
  attachments: Record<string, unknown>;
}
