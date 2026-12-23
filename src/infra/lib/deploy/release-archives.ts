// review:unreviewed

import { z } from 'zod';
import { parseStored } from '../utils/stored';
import { descriptionHash, sha256HexPattern } from './applied-engine';

/** Where a release's image archives, frontend archive and manifest live in the boot-diag bucket: `releases/<sha>/`, kept 60 days. */
export const releasesPrefix = 'releases/';

/** Where the deploy writes each machine's composed env file, deleted once the machine booted and within a day by the bucket's rule. */
export const envPrefix = 'env/';

/** Name of the agent's image repository, and of its archive. */
export const agentImageName = 'infra-agent';

export const releaseArchiveKey = (sha: string, name: string) => `${releasesPrefix}${sha}/images/${name}.tar`;
export const releaseManifestKey = (sha: string) => `${releasesPrefix}${sha}/manifest.json`;
export const frontendArchiveKey = (sha: string) => `${releasesPrefix}${sha}/frontend.tar`;
export const envObjectKey = (machine: string) => `${envPrefix}${machine}.env`;

/** The name a deploy gives the machine of one service it boots for a release, which names that machine's env file. */
export function releaseMachine(service: string, sha: string): string {
  return `${service}-${sha.slice(0, 10)}`;
}

const archiveDigestSchema = z.object({
  sha256: z.string().regex(sha256HexPattern),
  md5: z.string().regex(/^[0-9a-f]{32}$/),
  bytes: z.int().positive(),
});

/**
 * One archive as the builder wrote it: its sha256, which a machine rejects an archive without, and its md5 and size, which Object Storage
 * reports for a single PUT (the ETag and Content-Length), so the deploy checks an archive from its metadata alone.
 */
export type ArchiveDigest = z.infer<typeof archiveDigestSchema>;

const releaseManifestSchema = z.object({
  release: z.string(),
  images: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/), archiveDigestSchema),
  frontend: archiveDigestSchema.optional(),
  /** The description, which names what an apply changes. */
  describes: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A release's manifest, `releases/<sha>/manifest.json`: every image archive by its repository name, the frontend archive, and the
 * release's own description of the app for the environment (lib/deploy/app-description.ts), absent for a commit older than it.
 */
export type ReleaseManifest = z.infer<typeof releaseManifestSchema> & {
  /** The hash of `describes`, which the parse takes. */
  description?: string;
};

/**
 * Parse a release's manifest, rejecting one of another release or with an entry that is not a digest: the builder writes it from its own
 * output, so its form is checked before a digest of it reaches a machine.
 */
export function parseReleaseManifest(text: string, sha: string): ReleaseManifest {
  const manifest = parseStored(releaseManifestSchema, text, 'release manifest');
  if (manifest.release !== sha) throw new Error(`release manifest: not the manifest of ${sha}`);
  return manifest.describes === undefined ? manifest : { ...manifest, description: descriptionHash(manifest.describes) };
}

/**
 * The repository a service's compose image reference names, which is the name of its archive: `${REGISTRY}/backend:${JOBS_TAG:-latest}` is
 * `backend`. A machine loads only archives of the release, so an image from elsewhere is rejected.
 */
export function imageRepositoryOf(imageRef: string): string {
  const repository = imageRef.match(/^\$\{REGISTRY\}\/([^/:$]+):\$\{[A-Z0-9_]+_TAG(?::-[^}]*)?\}$/)?.[1];
  if (!repository)
    throw new Error(`release-archives: '${imageRef}' is not \${REGISTRY}/<repository>:\${<SLUG>_TAG}, so no archive of the release holds it`);
  return repository;
}
