// review status:unreviewed

import { basename, dirname, join, relative } from 'node:path';
import { agentProfile } from '../../compose/machine';
import { pinnedNodeImage } from '../deploy/node-image';
import { agentImageName } from '../deploy/release-archives';
import { engineAssets } from './builder-machine';

// The bake definition the builder machine runs: targets derive from the deploy's build matrix, and each image is written as an archive.

export interface BuildImageRow {
  service: string;
  dockerfile: string;
  /** The stage of a multi-stage Dockerfile: without it every image of that file would be its last stage. */
  target?: string;
}

export interface ImageOptions {
  registry: string;
  namespace: string;
  /** The release sha: every image's tag and its `RELEASE_SHA`. */
  releaseSha: string;
  /** The root package.json `engines.node`: every image's `FROM` takes the `node` image at it by digest, as `NODE_IMAGE`. */
  nodeVersion: string;
  /** Path of the build context relative to the bake process cwd (the repo root). */
  context?: string;
  /** The folder that holds the engine's build folders on the machine that builds; the builder machine's `/engine-assets` when absent. */
  engineAssets?: string;
}

export interface BakeOptions extends ImageOptions {
  /** The folder each image's archive is written to, as `<name>.tar`. */
  archiveDir: string;
}

/** One image's entry in a bake definition's `target`. */
export interface ImageTarget {
  context: string;
  dockerfile: string;
  target?: string;
  tags: string[];
  args: Record<string, string>;
}

const imageTag = (opts: ImageOptions, name: string): string => `${opts.registry}/${opts.namespace}/${name}:${opts.releaseSha}`;

const fromEngine = (row: BuildImageRow): boolean => row.dockerfile.startsWith(`${engineAssets}/`);

/** The bake target of each app image, keyed by its service, tagged as the release's compose file names it and written nowhere. */
export function imageTargets(rows: readonly BuildImageRow[], opts: ImageOptions): Record<string, ImageTarget> {
  const assets = opts.engineAssets ?? engineAssets;
  const targets: Record<string, ImageTarget> = {};
  for (const row of rows) {
    targets[row.service] = {
      // An engine Dockerfile copies what lies beside it
      context: fromEngine(row) ? join(assets, relative(engineAssets, dirname(row.dockerfile))) : (opts.context ?? '.'),
      dockerfile: fromEngine(row) ? basename(row.dockerfile) : row.dockerfile,
      ...(row.target ? { target: row.target } : {}),
      tags: [imageTag(opts, row.service)],
      args: { RELEASE_SHA: opts.releaseSha, NODE_IMAGE: pinnedNodeImage(opts.nodeVersion, 'alpine') },
    };
  }
  return targets;
}

/**
 * A `docker buildx bake` definition covering every app image and the agent, in two groups: `services` bakes while the release's
 * engine installs, `engine` after it, with the agent and every image whose Dockerfile is one of the engine's. Each image is written to `<archiveDir>/<name>.tar` in the format `docker load` reads, tagged as the release's
 * compose file names it, and pushed nowhere.
 */
export function bakeDefinition(rows: BuildImageRow[], opts: BakeOptions): { group: unknown; target: Record<string, unknown> } {
  const archive = (name: string) => [`type=docker,dest=${opts.archiveDir}/${name}.tar`];
  const target: Record<string, unknown> = {};
  for (const [service, image] of Object.entries(imageTargets(rows, opts))) target[service] = { ...image, output: archive(service) };
  target[agentProfile] = {
    context: join(opts.engineAssets ?? engineAssets, 'agent'),
    dockerfile: 'Dockerfile',
    tags: [imageTag(opts, agentImageName)],
    args: { NODE_IMAGE: pinnedNodeImage(opts.nodeVersion, 'bookworm-slim') },
    output: archive(agentImageName),
  };
  const services = rows.filter((row) => !fromEngine(row)).map((row) => row.service);
  const engine = [...rows.filter((row) => !services.includes(row.service)).map((row) => row.service), agentProfile];
  return {
    group: { default: { targets: [...services, ...engine] }, services: { targets: services }, engine: { targets: engine } },
    target,
  };
}
