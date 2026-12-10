import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultRule, environmentsFile, parseEnvironmentsFile } from '../../lib/deploy/target';
import { changeMark, checkMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { repoRoot } from '../../lib/utils/paths';
import { ActionEnded, confirmOrDefault, type InfraContext, pointTo } from '../shared';
import { defaultBranch, environmentsTarget, gitFileState, newestReleaseTag, printLaunchChecklist } from './install-checklist';
import { runStartDeploy } from './start-deploy';

/** Give an environment that deploys a branch its line in the environments file, unless it has one or the file does not parse. */
function addEnvironmentsLine(environment: string, branch: string): void {
  if (defaultRule(environment)) return;
  const path = join(repoRoot, environmentsFile);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  try {
    if (parseEnvironmentsFile(text).has(environment)) return;
  } catch (error) {
    console.warn(`${warningMark} ${errorMessage(error)}: ${environment} gets no line there.`);
    return;
  }
  const line = `${environment} branch:${branch}`;
  writeFileSync(path, `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`);
  console.info(`  ${changeMark} ${environmentsFile}: ${line}`);
}

/**
 * Name the files the operator commits to the default branch while the stack file is not pushed: the stack file, and the environments line
 * of an environment that deploys a branch. Every checkout and the scheduled runs read the environment from there. The CLI runs no git command
 * here, as a protected default branch refuses a push and a commit belongs to the operator's branch and checks.
 */
export function printConnectStep(environment: string): void {
  const stackFile = `cella/infra/Pulumi.${environment}.yaml`;
  const state = gitFileState(stackFile);
  if (state === 'pushed' || state === 'missing') return;
  const base = defaultBranch();
  addEnvironmentsLine(environment, base);
  const files = [stackFile, ...(defaultRule(environment) ? [] : [environmentsFile])].filter(
    (file) => !['pushed', 'missing'].includes(gitFileState(file)),
  );
  console.info(`\n${changeMark} Connect: commit ${files.join(' and ')} to ${base}, through a pull request where ${base} is protected.`);
  console.info(pc.dim(`  The scheduled runs and every other checkout read ${environment} from ${base}.`));
}

/**
 * The end of an install of an environment that never deployed. Production deploys releases: without one it waits for the first. With one,
 * or for an environment that deploys a branch, the install offers the first deploy and follows it. The checklist closes it.
 */
export async function offerFirstDeploy(context: InfraContext): Promise<void> {
  const { environment } = context;
  const releases = defaultRule(environment)?.kind === 'releases';
  const target = releases ? await newestReleaseTag() : environmentsTarget(environment)?.replace(/^branch:/, '');
  if (releases && target === null) {
    console.info(
      `\n${checkMark} ${environment} is installed. Publish your first release: merge the release PR; the first scheduled run deploys it within a minute, and ${pc.cyan('pnpm cella infra')} shows how it went.`,
    );
  } else if (target && (await confirmOrDefault({ message: `Deploy ${target} now and follow it?`, default: true }))) {
    try {
      await runStartDeploy(context, { asked: true });
    } catch (error) {
      // A first deploy that ends blocked or failed is read in `logs`; the install itself is done.
      if (!(error instanceof ActionEnded)) throw error;
      console.warn(`${warningMark} The first deploy did not end deployed: ${pointTo('logs')} says why. The install itself is done.`);
    }
  }
  await printLaunchChecklist(context);
}
