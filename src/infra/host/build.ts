// review status:unreviewed

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootPackage } from '../../utils/app';
import { type ExecOptions, type ExecResult, execCommand, mustExec } from '../agent/src/exec';
import { imageTargets } from '../lib/builder/build-images';
import { frontendScript } from '../lib/builder/builder-machine';
import { frontendBuildEnv } from '../lib/builder/frontend-build-env';
import { readUstar, writeArchiveFiles } from '../lib/deploy/frontend-archive';
import { pinnedNodeImage } from '../lib/deploy/node-image';
import { engineAssetsDir, repoRoot } from '../lib/utils/paths';
import type { DeployEnv } from '../tasks/deploy-env';
import type { HostPaths } from './state';

/** What the host builds a release from. */
export interface HostBuild {
  mode: string;
  sha: string;
  slug: string;
  /** The images' namespace under `localhost`, as the roles' static env names them. */
  namespace: string;
  env: DeployEnv;
  paths: HostPaths;
  /** Whether the app has a frontend to build: false without a frontend bucket. */
  frontend: boolean;
}

/**
 * Run a command in the checkout, printing each line it writes as it arrives.
 * @throws when it exits with another code than 0, with its output
 */
export function run(command: string, args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const onLine: ExecOptions['onLine'] = (line, stream) => (stream === 'stderr' ? console.error(line) : console.info(line));
  return mustExec(execCommand, command, args, { cwd: repoRoot, onLine, ...opts });
}

/**
 * The Node and pnpm versions the root package.json names, which the images and the frontend build on.
 * @throws when `engines.node` or `packageManager` names none
 */
function toolchain(): { nodeVersion: string; pnpmVersion: string } {
  const pkg = rootPackage(repoRoot);
  const pnpmVersion = pkg.packageManager?.match(/^pnpm@(.+)$/)?.[1];
  if (!pnpmVersion) throw new Error("the frontend builds with the pnpm the root package.json's 'packageManager' names");
  const nodeVersion = pkg.engines?.node;
  if (!nodeVersion) throw new Error("the images build on the Node the root package.json's 'engines.node' names");
  return { nodeVersion, pnpmVersion };
}

/** Settles when the child ends: resolved on exit 0, rejected naming `what` otherwise. */
function ended(child: ChildProcess, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed with exit ${code}`))));
  });
}

/** The container's command: unpack the commit from stdin, build it, then write the built files to stdout as a ustar archive. */
const frontendCommand =
  'mkdir /build && tar -x -C /build && cd /build && bash -eo pipefail /script.sh >&2 && tar --format=ustar -C frontend/dist -c .';

/** Build the frontend of the commit the checkout is on in a keyless container. @returns the built files as a ustar archive */
async function frontendArchive(build: HostBuild, nodeVersion: string, scriptFile: string): Promise<Buffer> {
  const args = [
    ...['run', '--rm', '-i', '-e', 'APP_MODE', '-e', 'APP_ORIGIN', '-e', 'RELEASE_SHA'],
    ...['-v', `${build.slug}-pnpm-store:/root/.local/share/pnpm/store`, '-v', `${scriptFile}:/script.sh:ro`],
    pinnedNodeImage(nodeVersion, 'bookworm-slim'),
    ...['bash', '-eo', 'pipefail', '-c', frontendCommand],
  ];
  const source = spawn('git', ['archive', 'HEAD'], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'inherit'] });
  const container = spawn('docker', args, {
    cwd: repoRoot,
    env: { ...process.env, ...frontendBuildEnv(build.mode, build.env.enabled_services, build.sha) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  // A build that ends early closes its stdin under the pipe: its exit code reports the failure.
  container.stdin.on('error', () => {});
  source.stdout.pipe(container.stdin);
  const chunks: Buffer[] = [];
  container.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  await Promise.all([ended(source, 'git archive HEAD'), ended(container, 'the frontend build')]);
  return Buffer.concat(chunks);
}

/**
 * Build the release with the host's Docker: its app images into the host's image store, tagged as the host's Compose file names them,
 * then the frontend's files into the state folder.
 * @throws when a build fails
 */
export async function buildRelease(build: HostBuild): Promise<void> {
  const { nodeVersion, pnpmVersion } = toolchain();
  const target = imageTargets(build.env.build_images, {
    registry: 'localhost',
    namespace: build.namespace,
    releaseSha: build.sha,
    nodeVersion,
    engineAssets: engineAssetsDir,
  });
  const bakeFile = join(build.paths.dir, 'bake.json');
  writeFileSync(bakeFile, `${JSON.stringify({ target }, null, 2)}\n`);
  // Bake reads a context outside its working folder only when allowed: the engine's own build folders lie in its package.
  await run('docker', ['buildx', 'bake', `--allow=fs.read=${engineAssetsDir}`, '--file', bakeFile, '--load', ...Object.keys(target)]);
  if (!build.frontend) return;

  const scriptFile = join(build.paths.dir, 'frontend-build.sh');
  writeFileSync(scriptFile, frontendScript(pnpmVersion));
  const archive = await frontendArchive(build, nodeVersion, scriptFile);
  rmSync(build.paths.frontend, { recursive: true, force: true });
  mkdirSync(build.paths.frontend, { recursive: true });
  await writeArchiveFiles(readUstar(archive), build.paths.frontend);
}

/** Remove this app's local images of other releases; one a container still uses is refused and stays. */
export async function removeOldImages(namespace: string, sha: string): Promise<void> {
  const listed = await mustExec(execCommand, 'docker', [
    ...['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'],
    ...['--filter', `reference=localhost/${namespace}/*`],
  ]);
  const old = listed.stdout.split('\n').filter((image) => image.trim() !== '' && !image.endsWith(`:${sha}`));
  for (const image of old) {
    const removed = await execCommand('docker', ['image', 'rm', image]);
    console.info(`${image}: ${removed.code === 0 ? 'removed' : 'kept'}`);
  }
}
