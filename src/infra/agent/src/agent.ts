// review:unreviewed

import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { errorMessage } from '../../lib/utils/errors';
import { appDir, boot, profileArgs } from './boot';
import { execCommand, mustExec } from './exec';
import { type AgentState, serveHealth } from './health';
import { type RestartRecord, watchContainers } from './liveness';
import { createJsonLogger } from './logger';
import { readManifest } from './manifest';
import { parseBootPlanJson } from './plan';

/** How often the agent reads its manifest: a drain order shows up within about three seconds of the deploy's write. */
const manifestPollMs = 2_000;

/** Manifest reads between two watch rounds: about ten seconds, the longest Docker takes between two checks of a container. */
const watchEveryRounds = 5;

/** Ceiling on stopping the app containers: Compose waits each one's stop grace period before it kills it. */
const stopTimeoutMs = 120_000;

/**
 * The agent's life on a machine, for the boot plan at `planPath`. It responds to the load balancer at once, 503 until the release booted. A
 * manifest that already says drain, as after a reboot of a drained machine, starts nothing. It then reads the manifest every two seconds:
 * on `drain` it responds with 503, waits the role's drain seconds while the load balancer lets connections finish, and stops the app containers.
 * A boot that failed leaves it responding with 503 until the deploy deletes the machine. Resolves once it drained; the health ports keep the
 * process alive until the machine goes.
 *
 * Once the boot completed, every fifth read that orders no drain is followed by a watch round, which restarts an app container that stopped
 * responding (liveness.ts). Reads and rounds take turns in this one loop: a drain never begins while a restart is under way.
 */
export async function runAgent(planPath: string): Promise<AgentState> {
  const plan = parseBootPlanJson(await readFile(planPath, 'utf-8'), planPath);
  const logger = createJsonLogger({ service: plan.service, release: plan.releaseSha });
  const log = (step: string, fields?: Record<string, string | number | boolean>) => logger.log('info', step, fields);
  const state: AgentState = { booted: false, draining: false };
  serveHealth({ ports: plan.agent.ports, release: plan.releaseSha, state: () => state, log: (message) => logger.log('warn', 'health', { message }) });
  const read = () =>
    readManifest().catch((error: unknown) => {
      log('manifest-unread', { message: errorMessage(error) });
      return undefined;
    });
  const drain = async () => {
    state.draining = true;
    log('drain', { seconds: plan.agent.drainSeconds });
    await sleep(plan.agent.drainSeconds * 1000);
    await mustExec(execCommand, 'docker', ['compose', ...profileArgs(plan), 'stop', ...plan.services], {
      cwd: appDir,
      timeoutMs: stopTimeoutMs,
    }).catch((error: unknown) => log('stop-failed', { message: errorMessage(error) }));
    log('drained');
  };
  if ((await read())?.drain) {
    await drain();
    return state;
  }
  const booting = boot(plan).then(
    () => {
      state.booted = true;
      log('serving');
    },
    (error: unknown) => log('boot-failed', { message: errorMessage(error) }),
  );
  const records = new Map<string, RestartRecord>();
  for (let round = 0; ; round++) {
    await sleep(manifestPollMs);
    if ((await read())?.drain) {
      await drain();
      break;
    }
    if (state.booted && (round + 1) % watchEveryRounds === 0) await watchContainers(plan, records, log);
  }
  await booting;
  return state;
}
