// review status:unreviewed

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { environmentsFile, parseEnvironmentsFile } from '../../deploy/target';
import { errorMessage } from '../../utils/errors';
import { infraDir, repoRoot } from '../../utils/paths';
import { check } from '../check';
import type { StatusProvider } from '../types';

/** This checkout's environments file ('' without one), and the environments whose `cella/infra/Pulumi.<environment>.yaml` exists. */
export type EnvironmentsFacts = { text: string; stacks: string[] };

/**
 * Whether the environments file and the stacks installed agree, the same in every mode: a stack other than production that has no line deploys
 * nothing and still costs, and a line without a stack deploys nowhere. It reads this checkout; a scheduled run reads the file once it is merged.
 */
export const environmentsProvider: StatusProvider<EnvironmentsFacts> = {
  domain: 'environments',
  async gather() {
    const file = join(repoRoot, environmentsFile);
    const stacks = readdirSync(infraDir).flatMap((name) => /^Pulumi\.([a-z][a-z0-9-]*)\.yaml$/.exec(name)?.[1] ?? []);
    return { text: existsSync(file) ? readFileSync(file, 'utf8') : '', stacks };
  },
  evaluate(facts) {
    const environments = check('environments.lines', 'Environments');
    if (!facts) return [environments.unknown(`could not read ${environmentsFile} or the stack files`)];
    let lines: string[];
    try {
      lines = [...parseEnvironmentsFile(facts.text).keys()];
    } catch (error) {
      return [environments.error(`a scheduled run refuses the whole file: ${errorMessage(error)}`)];
    }
    const findings = [
      ...facts.stacks
        .filter((name) => name !== 'production' && !lines.includes(name))
        .map((name) => `${name} is installed but not deployed: it still costs; add \`${name} branch:main\`, or tear it down`),
      ...lines
        .filter((name) => !facts.stacks.includes(name))
        .map((name) => `${name} has a line but is not installed (no cella/infra/Pulumi.${name}.yaml): install it, or remove the line`),
    ];
    if (findings.length > 0) return [environments.warn(findings.join('; '))];
    const stacks = facts.stacks.join(', ') || 'none';
    return [{ ...environments.ok(`installed and deployed: ${stacks}`), headline: `${stacks} installed` }];
  },
};
