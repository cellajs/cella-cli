// review:unreviewed

import { spawnSync } from 'node:child_process';
import { checkMark, crossMark, pc, warningMark } from '../../lib/utils/cli-output';
import { errorMessage } from '../../lib/utils/errors';
import { repoRoot } from '../../lib/utils/paths';
import { Interrupted, shieldInterrupt } from '../prompts/abort';
import { confirm } from '../prompts/back';
import { endAction, endsAction, type InfraContext, pointTo } from '../shared';
import { endOnApplicationChanges } from './applications';
import { detectPublicIp, openEndpoint, prepareClose, prepareExpose, readDbCa, readPublicDsn, removeExposureOverlay } from './db-exposure';
import { acquireAdmittedOperatorKey, runOperatorApply } from './operator-apply';

/**
 * Demo data on a non-production environment: expose the database to THIS machine's IP, run the backend seeds, and close the endpoint again, including on failure.
 * Will not run against production.
 */
export async function runSeedDatabase(context: InfraContext): Promise<void> {
  if (context.environment === 'production') {
    console.error(`${crossMark} Seeding will not run against production.`);
    endAction(1);
  }

  const detected = await detectPublicIp();
  if (!detected) {
    console.error(`${crossMark} Could not detect your public IP; use ${pointTo('db-open')} + manual seeding instead.`);
    endAction(1);
  }
  console.info(pc.dim(`\ndb-seed: open the endpoint to ${detected}/32, run the backend seeds, close it.\n`));
  if (!(await confirm({ message: `Seed the ${context.environment} database now?`, default: false }))) {
    console.info('Aborted; no changes made.');
    return;
  }

  const operator = await acquireAdmittedOperatorKey(context);
  await endOnApplicationChanges(context, operator);
  // Exposure keys go into the gitignored overlay, never the committed stack config; see db-exposure.ts.
  const { env, stack, completed } = await runOperatorApply(context, operator, {
    operation: 'seed-db',
    prepare: prepareExpose(context, `${detected}/32`),
  }).catch((error: unknown) => {
    if (endsAction(error)) throw error;
    console.error(`${crossMark} exposing the database stopped: ${errorMessage(error)}`);
    endAction(1);
  });
  if (!completed) {
    console.error(`${crossMark} converge did not complete; run ${pointTo('db-close')} to ensure it is closed.`);
    endAction(1);
  }

  try {
    const dsn = await readPublicDsn(env, stack, context, await openEndpoint(context, env));
    if (!dsn) throw new Error('no admin connection string: the stack has no database output, or the engine folder no admin password');
    // Pin the instance CA so the seed's admin-role connection verifies the server; backend's verifiedPostgresSsl upgrades to verify-full with hostname pinning when DATABASE_SSL_CA is set.
    const dbCa = readDbCa(env, stack);
    if (!dbCa) console.warn(`${warningMark} DB CA output unavailable; seeding over encrypt-only TLS.`);
    console.info(pc.dim('\n-> Running backend seeds against the temporary endpoint...\n'));
    // Dev-mode env from the repo-root .env supplies everything except the database target.
    // A Ctrl-C stops the seed child alone, so the finally below still closes the endpoint.
    const result = await shieldInterrupt(() =>
      spawnSync('pnpm', ['--filter', 'backend', 'seed'], {
        cwd: repoRoot,
        stdio: 'inherit',
        env: { ...process.env, DATABASE_URL: dsn, DATABASE_ADMIN_URL: dsn, ...(dbCa ? { DATABASE_SSL_CA: dbCa } : {}) },
      }),
    );
    if (result.signal === 'SIGINT' || result.status === 130) throw new Interrupted();
    if (result.status !== 0) throw new Error(`backend seed exited ${result.status}`);
    console.info(`\n${checkMark} ${pc.bold('Seeds completed.')}`);
  } finally {
    console.info(pc.dim('\n-> Closing the public endpoint...\n'));
    const closed = await runOperatorApply(context, operator, { operation: 'unseed-db', prepare: prepareClose(context) }).then(
      (result) => {
        if (!result.completed) return false;
        removeExposureOverlay(context.environment);
        return true;
      },
      (err) => {
        // A close that ended itself already printed why; a Ctrl-C during it leaves the endpoint open, which the line below says.
        if (!endsAction(err)) console.error(`${warningMark} closing the endpoint failed: ${errorMessage(err)}`);
        return false;
      },
    );
    if (closed) console.info(`${checkMark} Public endpoint closed; database is private-only again.`);
    else console.error(`${crossMark} Run ${pointTo('db-close')} to close it manually.`);
  }
}
