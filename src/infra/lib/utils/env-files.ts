// review:unreviewed

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { infraDir, machineDir, repoRoot } from './paths';

/**
 * The `KEY=VALUE` lines of a dotenv text in order, a repeated key included. A blank line, a `#` comment and any other line are skipped, an
 * `export ` prefix is allowed, one pair of matching quotes around a value is stripped, and an unquoted value ends where a `#` starts a word.
 * No interpolation, escape or multi-line value.
 */
export function parseEnvText(text: string): Array<{ key: string; value: string }> {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match?.[1]) return [];
    const raw = (match[2] ?? '').trim();
    const quoted = /^(['"])(.*)\1(?:\s+#.*)?$/.exec(raw);
    return [{ key: match[1], value: quoted ? (quoted[2] ?? '') : raw.replace(/(^|\s+)#.*$/, '') }];
  });
}

/** Parse a dotenv-style file into key/value pairs, a repeated key taking its last value. */
export function parseEnvFile(path: string): Record<string, string> {
  return Object.fromEntries(parseEnvText(readFileSync(path, 'utf8')).map(({ key, value }) => [key, value]));
}

/** The env file every mode reads. */
export const rootEnvFile = (): string => resolve(repoRoot, '.env');

/** Load the repo-root `.env` so infra tasks share the app's local config. Existing environment variables keep precedence over the file. */
export function loadRootEnvFile(): void {
  if (existsSync(rootEnvFile())) process.loadEnvFile(rootEnvFile());
}

/** The project id the file every mode reads names, read by the parser that loads it. Such an id belongs to no single environment. */
export function sharedFileProjectId(): string | undefined {
  const id = existsSync(rootEnvFile()) ? parseEnv(readFileSync(rootEnvFile(), 'utf8')).SCW_DEFAULT_PROJECT_ID?.trim() : undefined;
  return id || undefined;
}

/** The project id a mode's env file still names: the CLI moves it to the mode's stack file. */
export function ownProjectId(mode: string): string | undefined {
  const path = modeEnvPath(mode);
  return (existsSync(path) ? parseEnvFile(path).SCW_DEFAULT_PROJECT_ID?.trim() : undefined) || undefined;
}

/** Take the project id out of a mode's env file, once the stack file holds it; a file left with no line is deleted. */
export function removeModeProjectId(mode: string): void {
  if (!ownProjectId(mode)) return;
  const path = modeEnvPath(mode);
  writeEnvValues(path, {}, { remove: ['SCW_DEFAULT_PROJECT_ID'] });
  if (readFileSync(path, 'utf8').trim() === '') rmSync(path);
}

/** The names the observer key takes in its file and in the process. */
export const observerKeyNames = { accessKey: 'SCW_OBSERVER_ACCESS_KEY', secretKey: 'SCW_OBSERVER_SECRET_KEY' } as const;

/**
 * Names whose value a person supplies at the prompt, every run: a privileged key. The CLI reads none of them from a file or the environment,
 * in any form, as a value on disk would let it change infrastructure with nobody at the terminal.
 */
const promptOnlyNames = [
  'SCW_OWNER_ACCESS_KEY',
  'SCW_OWNER_SECRET_KEY',
  'SCW_BOOTSTRAP_ACCESS_KEY',
  'SCW_BOOTSTRAP_SECRET_KEY',
  'SCW_BOOTSTRAP_KEY',
] as const;

/** Take the prompt-only names out of the process environment and return the ones it held, for the CLI to name once. */
export function dropPromptOnlyEnv(): string[] {
  const found = promptOnlyNames.filter((name) => process.env[name] !== undefined);
  for (const name of found) delete process.env[name];
  return found;
}

/**
 * Names a mode env file may not set: the prompt-only names, and the provider's own `SCW_ACCESS_KEY` / `SCW_SECRET_KEY`, which keep meaning
 * the key the process was started with (a CI job, a shell export).
 */
const fileRejectedNames = [...promptOnlyNames, 'SCW_ACCESS_KEY', 'SCW_SECRET_KEY'] as const;

/** The values a parsed mode env file exports, and the warning it earns for a name it may not set. */
export function modeEnvValues(parsed: Record<string, string>, mode: string): { values: Record<string, string>; warnings: string[] } {
  const values = { ...parsed };
  const warnings: string[] = [];
  const rejected = fileRejectedNames.filter((name) => name in values);
  for (const name of rejected) delete values[name];
  if (rejected.length > 0) {
    warnings.push(
      `cella/infra/.env.${mode}: ${rejected.join(', ')} ${rejected.length === 1 ? 'is' : 'are'} not read. The CLI asks for a privileged key at the prompt: remove ${rejected.length === 1 ? 'the line' : 'these lines'}.`,
    );
  }
  return { values, warnings };
}

/**
 * Load `cella/infra/.env.<mode>`, which overrides the ambient env so a staging run cannot inherit production values. The file may hold a
 * live secret key: it is tightened to 0600 on sight. Returns the warnings the file earned for names it may not set.
 */
export function loadModeEnvFile(mode: string, log: (message: string) => void = () => {}): string[] {
  // A bare cella/infra/.env is never read; naming the file that is read saves a round of prompts for the values it holds.
  const strayEnvPath = resolve(infraDir, '.env');
  if (existsSync(strayEnvPath)) {
    log(`${strayEnvPath} is not read: mode-scoped keys live in cella/infra/.env.${mode} (cella/infra/README.md, Key files).`);
  }
  const modeEnvPath = resolve(infraDir, `.env.${mode}`);
  if (!existsSync(modeEnvPath)) return [];
  const fileMode = statSync(modeEnvPath).mode;
  if ((fileMode & 0o077) !== 0) {
    chmodSync(modeEnvPath, 0o600);
    log(`Tightened ${modeEnvPath} to 600 (was ${(fileMode & 0o777).toString(8)}): it may carry a live secret key.`);
  }
  const { values, warnings } = modeEnvValues(parseEnvFile(modeEnvPath), mode);
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  return warnings;
}

/** Path of the mode-scoped operator env file. */
function modeEnvPath(mode: string): string {
  return resolve(infraDir, `.env.${mode}`);
}

/**
 * Write (or update) values in a dotenv-style file, keeping every other line and comment as it is, creating the file mode 0600.
 * Values are written unquoted on one line each; a newline in a value is rejected, as `envFileFault` would.
 * `remove` drops the named keys (superseded names); the ones actually found are returned.
 */
export function writeEnvValues(path: string, values: Record<string, string>, opts: { remove?: readonly string[] } = {}): string[] {
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error(`${key}: a value cannot span lines in ${path}`);
  }
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const pending = new Map(Object.entries(values));
  const removable = new Set(opts.remove ?? []);
  const removed: string[] = [];
  const out: string[] = [];
  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    const key = match?.[1];
    if (key && removable.has(key)) {
      removed.push(key);
      continue;
    }
    if (!key || !pending.has(key)) {
      out.push(line);
      continue;
    }
    out.push(`${key}=${pending.get(key) as string}`);
    pending.delete(key);
  }
  for (const [key, value] of pending) out.push(`${key}=${value}`);
  writeFileSync(path, `${out.join('\n')}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return removed;
}

/** The observer key a dotenv file holds, read from the file itself; undefined when it holds none. */
function observerKeyIn(path: string): { accessKey: string; secretKey: string } | undefined {
  if (!existsSync(path)) return undefined;
  const parsed = parseEnvFile(path);
  const accessKey = parsed[observerKeyNames.accessKey]?.trim();
  const secretKey = parsed[observerKeyNames.secretKey]?.trim();
  return accessKey && secretKey ? { accessKey, secretKey } : undefined;
}

/** Where this machine keeps the app's observer key: one file for every environment, checkout and worktree. */
const observerKeyFile = (appSlug: string): string => join(machineDir(appSlug), 'observer.env');

/** The observer key this machine holds for the app; undefined when it holds none. */
export function storedObserverKey(appSlug: string): { accessKey: string; secretKey: string } | undefined {
  return observerKeyIn(observerKeyFile(appSlug));
}

/** Write the observer key to this machine's file, in a folder only this user opens. Returns the file. */
export function writeObserverKey(appSlug: string, pair: { accessKey: string; secretKey: string }): string {
  mkdirSync(machineDir(appSlug), { recursive: true, mode: 0o700 });
  const path = observerKeyFile(appSlug);
  writeEnvValues(path, { [observerKeyNames.accessKey]: pair.accessKey, [observerKeyNames.secretKey]: pair.secretKey });
  return path;
}

/** Load the app's observer key from this machine's file into the process, over the ambient env. */
export function loadObserverKey(appSlug: string): void {
  const key = storedObserverKey(appSlug);
  if (!key) return;
  process.env[observerKeyNames.accessKey] = key.accessKey;
  process.env[observerKeyNames.secretKey] = key.secretKey;
}
