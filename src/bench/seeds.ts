// review status:unreviewed

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSpinner, printStep, spinnerFail, spinnerText } from '../utils/display';

/** One connection of a `BenchPool`. */
export interface BenchPoolClient {
  query(text: string, values?: unknown[]): Promise<unknown>;
  release(): void;
}

/** The part of a Postgres pool the bench uses. The app's `pg.Pool` meets it: the app makes each pool and ends it. */
export interface BenchPool {
  query<Row extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
  connect(): Promise<BenchPoolClient>;
}

export interface BenchSeedContext {
  /** One ISO moment for every seed of a run. */
  now: string;
  pool: BenchPool;
}

interface TableBenchSeed {
  kind?: 'table';
  /** Table to insert into; also the seed's name in the output. */
  table: string;
  /** Lower orders seed first, and cleanup runs in reverse. */
  order: number;
  /** Fourth UUID group of this seed's ids, unique per seed; cleanup deletes the rows by it. */
  idVariant?: string;
  /** Cleanup WHERE clause, for rows no id variant identifies. */
  cleanupWhere?: string;
  /** Rows to insert, whose camelCase keys name snake_case columns. */
  rows: (ctx: BenchSeedContext) => Record<string, unknown>[];
}

interface CustomBenchSeed {
  kind: 'custom';
  /** The seed's name in the output, unique among the seeds. */
  name: string;
  /** Lower orders seed first, and cleanup runs in reverse. */
  order: number;
  cleanup?: (ctx: { client: BenchPoolClient }) => Promise<void>;
  seed?: (ctx: BenchSeedContext) => Promise<void>;
}

/** One entry of the array a `*.bench.ts` file default-exports. */
export type BenchSeed = TableBenchSeed | CustomBenchSeed;

/** An RFC 4122 UUID variant group. */
const variantPattern = /^[89ab][0-9a-f]{3}$/;

const batchSize = 200;

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

const nameOf = (seed: BenchSeed): string => (seed.kind === 'custom' ? seed.name : seed.table);

/**
 * The WHERE clause that finds a table seed's rows. An `idVariant` becomes a uuid range: the delete uses the primary
 * key index, which a text cast on `id` would skip.
 * @throws for a seed that names neither an `idVariant` nor a `cleanupWhere`
 */
function cleanupWhereOf(seed: TableBenchSeed, idPrefix: string): string {
  if (seed.idVariant) {
    const prefix = `${idPrefix}${seed.idVariant}`;
    return `id BETWEEN '${prefix}-000000000000'::uuid AND '${prefix}-ffffffffffff'::uuid`;
  }
  if (seed.cleanupWhere) return seed.cleanupWhere;
  throw new Error(`Bench seed '${seed.table}' needs an 'idVariant' or a 'cleanupWhere': its rows could not be cleaned up.`);
}

/** @throws for a seed without a name or an order, a name or an id variant used twice, and a malformed id variant */
function validateBenchSeeds(seeds: BenchSeed[]): void {
  const names = new Set<string>();
  const variants = new Map<string, string>();
  for (const seed of seeds) {
    const name = nameOf(seed);
    if (typeof name !== 'string' || !name || typeof seed.order !== 'number') {
      throw new Error(`A bench seed needs a 'table' (or 'kind: custom' and a 'name') and an 'order': ${JSON.stringify(seed)}`);
    }
    if (names.has(name)) throw new Error(`Two bench seeds are named '${name}'.`);
    names.add(name);
    if (seed.kind === 'custom') continue;

    // Called for its refusal: a seed no cleanup finds is refused at load, before any row is written
    cleanupWhereOf(seed, '');
    const variant = seed.idVariant;
    if (!variant) continue;
    if (!variantPattern.test(variant)) {
      throw new Error(`Bench seed '${name}' has the idVariant '${variant}': use four hex characters that start with 8, 9, a or b.`);
    }
    const holder = variants.get(variant);
    if (holder) throw new Error(`Bench seeds '${holder}' and '${name}' share the idVariant '${variant}': each seed takes its own.`);
    variants.set(variant, name);
  }
}

/**
 * The seeds of every `*.bench.ts` file in `dir`, in seed order. Each file default-exports an array of seeds.
 * @throws for a file without such an array, and for seeds `validateBenchSeeds` refuses
 */
export async function loadBenchSeeds(dir: string): Promise<BenchSeed[]> {
  const seeds: BenchSeed[] = [];
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.bench.ts'))
    .sort();
  for (const file of files) {
    const { default: exported } = await import(pathToFileURL(join(dir, file)).href);
    if (!Array.isArray(exported)) throw new Error(`${file} must default-export an array of bench seeds.`);
    seeds.push(...exported);
  }
  validateBenchSeeds(seeds);
  return seeds.sort((a, b) => a.order - b.order);
}

/**
 * Deletes the seeds' rows, last seed first, on one connection with foreign key triggers off: deleting bench users
 * otherwise runs a SET NULL cascade and a full-table scan per foreign key.
 * @param idPrefix The first three UUID groups of every bench id, with their dashes: an `idVariant` follows it.
 */
export async function clearBenchSeeds(pool: BenchPool, seeds: BenchSeed[], idPrefix: string): Promise<void> {
  createSpinner('cleaning existing bench data...');
  const client = await pool.connect();
  try {
    await client.query(`SET session_replication_role = 'replica'`);
    for (const seed of [...seeds].reverse()) {
      spinnerText(`cleaning ${nameOf(seed)}...`);
      if (seed.kind === 'custom') await seed.cleanup?.({ client });
      else await client.query(`DELETE FROM ${quoteIdent(seed.table)} WHERE ${cleanupWhereOf(seed, idPrefix)}`);
    }
  } catch (error) {
    spinnerFail('cleaning the bench data failed');
    throw error;
  } finally {
    await client.query(`SET session_replication_role = 'origin'`).catch(() => undefined);
    client.release();
  }
  printStep('cleaned', 'existing bench data');
}

/** Writes the seeds in the given order under one `now`, a line per seed. */
export async function writeBenchSeeds(pool: BenchPool, seeds: BenchSeed[]): Promise<void> {
  const ctx: BenchSeedContext = { now: new Date().toISOString(), pool };
  try {
    for (const seed of seeds) {
      if (seed.kind === 'custom') {
        if (!seed.seed) continue;
        createSpinner(`seeding ${seed.name}...`);
        await seed.seed(ctx);
        printStep('seeded', seed.name);
        continue;
      }
      const rows = seed.rows(ctx);
      createSpinner(`seeding ${rows.length} ${seed.table}...`);
      await insertSeedRows(pool, seed.table, rows);
      printStep('seeded', `${rows.length} ${seed.table}`);
    }
  } catch (error) {
    spinnerFail('seeding the bench data failed');
    throw error;
  }
}

type ColumnRow = { column_name: string; is_generated: string; data_type: string };

const camelToSnake = (key: string) => key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);

/**
 * Inserts rows in batches that stay under the Postgres parameter limit, skipping rows that conflict. The first row's
 * camelCase keys name the columns. A generated column is left out, since an INSERT that names one fails. An array
 * goes to an array column as it is, and any other object or array as JSON.
 */
export async function insertSeedRows(pool: BenchPool, table: string, rows: Record<string, unknown>[]): Promise<void> {
  const [first] = rows;
  if (!first) return;

  const stored = await pool.query<ColumnRow>(
    'SELECT column_name, is_generated, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1',
    [table],
  );
  const generated = new Set(stored.rows.filter((column) => column.is_generated === 'ALWAYS').map((column) => column.column_name));
  const arrays = new Set(stored.rows.filter((column) => column.data_type === 'ARRAY').map((column) => column.column_name));
  // A key that names no column stays: the INSERT then fails on it, where dropping it would hide a typo
  const fields = Object.keys(first)
    .map((key) => ({ key, column: camelToSnake(key) }))
    .filter(({ column }) => !generated.has(column));

  const paramOf = (row: Record<string, unknown>, { key, column }: (typeof fields)[number]): unknown => {
    const value = row[key] ?? null;
    if (value === null || typeof value !== 'object' || value instanceof Date) return value;
    return Array.isArray(value) && arrays.has(column) ? value : JSON.stringify(value);
  };

  const columnList = fields.map(({ column }) => column).join(', ');
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const places = batch.map((_, row) => `(${fields.map((_, field) => `$${row * fields.length + field + 1}`).join(', ')})`);
    const params = batch.flatMap((row) => fields.map((field) => paramOf(row, field)));
    await pool.query(`INSERT INTO ${quoteIdent(table)} (${columnList}) VALUES ${places.join(', ')} ON CONFLICT DO NOTHING`, params);
  }
}
