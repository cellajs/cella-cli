// review:unreviewed

import { writeFileSync } from 'node:fs';
import type { PrivilegedFootprint } from '../lib/stack/privileged-footprint';
import { getFlag } from '../lib/utils/args';

/** The project and organization a keyless render names: fixed words, so a base and a head render compare on what the code declares. */
const project = 'project';
const organization = 'organization';

/**
 * Render what one environment's code declares that only an Owner moment or an apply writes, without a key and without Scaleway: the
 * IAM applications with their policies, and every resource of the Pulumi program with its inputs, under mocks (lib/stack/keyless-render.ts): the
 * program holds the foundation only, as a deploy makes the machines. The stack file is not read: the committed one holds markers only, and a database's exposure lives
 * in the operator's own overlay. Writes JSON to `--out`; the pull request check compares a base's with a head's (tasks/privileged-check.ts).
 */
export async function main(words: string[]): Promise<void> {
  const mode = getFlag(words, '--mode');
  const out = getFlag(words, '--out');
  if (!mode || !out) throw new Error('Usage: privileged-footprint --mode <environment> --out <file>');

  // Before anything imports @pulumi/pulumi or the app's config, which read these at evaluation.
  process.env.PULUMI_NODEJS_PROJECT = 'infra';
  process.env.PULUMI_NODEJS_STACK = mode;
  process.env.APP_MODE = mode;
  process.env.SCW_DEFAULT_PROJECT_ID = project;
  process.env.SCW_DEFAULT_ORGANIZATION_ID = organization;
  // The program sends a key with its IPAM read; keylessFetch responds to that read itself, so this word goes nowhere.
  process.env.SCW_SECRET_KEY = 'keyless';
  // One digest for every render, so the main job compares on its script and env: the image an apply builds is no code of the change.
  process.env.INFRA_ENGINE_IMAGE = `rg.keyless/engine/infra-engine@sha256:${'0'.repeat(64)}`;

  const { engineConfig: appConfig } = await import('../lib/description/app');
  const pulumi = await import('@pulumi/pulumi');
  const { installKeylessMocks, keylessFetch, settleRender } = await import('../lib/stack/keyless-render');
  const { declaredApplications } = await import('../lib/scaleway/declared-applications');

  globalThis.fetch = keylessFetch;
  const rendered = installKeylessMocks(pulumi, { project: 'infra', stack: mode, preview: false });
  await import('../resources/program');
  await settleRender(rendered);
  const { appDescriptionHash } = await import('../lib/deploy/app-description');

  const footprint: PrivilegedFootprint = {
    environment: mode,
    applications: declaredApplications(appConfig, { projectId: project, organizationId: organization }),
    description: await appDescriptionHash(),
    resources: rendered
      .map(({ type, name, inputs }) => ({ type, name, inputs }))
      .sort((a, b) => `${a.type} ${a.name}`.localeCompare(`${b.type} ${b.name}`)),
  };
  writeFileSync(out, `${JSON.stringify(footprint, null, 2)}\n`);
}
