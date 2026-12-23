// review:unreviewed

import { rootPackage } from '../../../utils/app';
import { runtimeFolder } from '../scaleway/secret-paths';
import { errorMessage } from '../utils/errors';
import { repoRoot } from '../utils/paths';

/** The repository read key's name in the runtime folder: a read-only key a private repository is fetched with. */
export const repositoryKeyName = 'repository-read-key';

/** The repository the root `package.json` names, as git reads it: the one a release's commit is fetched from. */
export function repositoryUrl(root = repoRoot): string {
  const { repository } = rootPackage(root);
  if (!repository?.startsWith('https://'))
    throw new Error("set the root package.json's 'repository' to the https URL a release's commit is fetched from");
  return `${repository.replace(/\.git$/, '')}.git`;
}

/** The Secret Manager calls the lookup makes. */
interface KeySecrets {
  getSecretByName(name: string, path: string): Promise<{ id: string; version_count?: number } | undefined>;
  accessLatestValue(secretId: string): Promise<string>;
}

/** The runtime folder's repository read key, or undefined for a repository anyone may read. */
export async function readRepositoryKey(secrets: KeySecrets): Promise<string | undefined> {
  const container = await secrets.getSecretByName(repositoryKeyName, runtimeFolder);
  if (!container || (container.version_count ?? 0) === 0) return undefined;
  return (await secrets.accessLatestValue(container.id)).trim() || undefined;
}

/** git's words when a host rejected a read for its key: none was sent, or the one sent no longer opens the repository. */
const rejectedForKeyWords =
  /could not read Username|Authentication failed|Invalid username or (?:password|token)|Repository not found|returned error: 40[134]/i;

/** Whether git's error output says the host rejected the read for its key, not for the network or the host. */
export function rejectedForKey(said: string): boolean {
  return rejectedForKeyWords.test(said);
}

/** A read of the repository its host rejected for the key: the message names the cause and the command that stores a key. */
export class RepositoryReadRejected extends Error {}

/**
 * The error a failed read of the repository throws: a {@link RepositoryReadRejected} when the host rejected it for its key, whose first line
 * is short enough that a run's truncated error keeps it and whose second is git's; else the error as it came.
 */
export function repositoryReadError(environment: string, readKey: string | undefined, error: unknown): Error {
  const said = errorMessage(error);
  if (!rejectedForKey(said)) return error instanceof Error ? error : new Error(said);
  const store = `pnpm cella infra repository-key --mode ${environment}`;
  const cause = readKey
    ? `the repository rejected ${environment}'s read key, which may have expired: ${store}`
    : `the repository is private and ${environment} holds no read key: ${store}`;
  return new RepositoryReadRejected(`${cause}\n${said}`);
}
