// review:unreviewed

import { commandTitle } from '../../../utils/display';
import { bootDiagOn } from '../../lib/deploy/boot-diag';
import {
  databaseRuntimeSecrets,
  generatedRuntimeSecrets,
  keyListRuntimeSecrets,
  protectsStoredData,
  type RuntimeSecretDefinition,
  runtimeSecrets,
} from '../../lib/runtime-secrets';
import { type KeyPair, resolveOperatorKeys } from '../../lib/scaleway/operator-keys';
import { stateKeyOf } from '../../lib/scaleway/s3-client';
import { controlActor, type RotationRecord, readRotations, recordRotation } from '../../lib/stack/control-store';
import { checkMark, pc, warningMark } from '../../lib/utils/cli-output';
import { ensureDatabaseForStack } from '../../tasks/ensure-database';
import { ensureSecrets } from '../../tasks/ensure-secrets';
import { rememberedOperatorKey } from '../session';
import { acquireStackLockOrEnd, confirmOrDefault, environmentSecrets, type InfraContext, openStack, pointTo, stackNameFor } from '../shared';
import { acquireAdmittedOperatorKey } from './operator-apply';
import { shortDate } from './secrets-table';
import { redeployAfterRotation } from './start-deploy';

/** A rotation's record as the actions show it: `Oct 6 by you`. */
export function rotatedBy({ at, by }: RotationRecord): string {
  return `${shortDate(at)} by ${by === controlActor() ? 'you' : by.replace(/^operator:/, '')}`;
}

/**
 * The last rotation of the values infra makes, read with `key`: `Oct 6 by you`, null before the first, undefined when the record cannot be
 * read. The date is a courtesy: a key the control bucket rejects leaves it out.
 */
export async function lastSecretsRotation(context: InfraContext, key: KeyPair): Promise<string | null | undefined> {
  try {
    const { control, bucket } = await bootDiagOn(context, key);
    const { rotations } = await readRotations(control, bucket, stackNameFor(context));
    return rotations.secrets ? rotatedBy(rotations.secrets) : null;
  } catch {
    return undefined;
  }
}

/** `names` joined by commas, in lines of at most 60 characters. */
function wrapNames(names: readonly string[]): string[] {
  const lines: string[][] = [];
  for (const name of names) {
    const line = lines.at(-1);
    if (line && [...line, name].join(', ').length < 60) line.push(name);
    else lines.push([name]);
  }
  return lines.map((line, index) => `${line.join(', ')}${index < lines.length - 1 ? ',' : ''}`);
}

/** What a rotation changes and keeps, by env var, under dim headings. */
function rotationPlan(): string[] {
  const generated = generatedRuntimeSecrets(runtimeSecrets);
  const rotated = generated.filter((definition) => !definition.derivedFrom && definition.rotatable === true);
  const follows = generated.filter((definition) => rotated.some((source) => source.id === definition.derivedFrom?.secretId));
  const sections: Array<[string, RuntimeSecretDefinition[]]> = [
    ['Passwords', databaseRuntimeSecrets(runtimeSecrets)],
    ['Values', rotated],
    ['Follows', follows],
    ['Kept', runtimeSecrets.filter(protectsStoredData)],
  ];
  return sections
    .filter(([, members]) => members.length > 0)
    .flatMap(([heading, members]) =>
      wrapNames(members.map((definition) => definition.envVar)).map((line, index) => `  ${pc.dim((index === 0 ? heading : '').padEnd(10))}  ${line}`),
    );
}

/**
 * Rotate the secrets the engine checks, on the operator key: a fresh password for every database role (set on the live role through the
 * database API) and a fresh value for every rotatable generated secret, in the runtime folder. A key that protects stored data is
 * not rotatable here (lib/runtime-secrets.ts). The rotation is recorded beside the live record, and its counter makes the deploys it starts
 * at its end (the live release again, then the target) replace every machine. Third-party keys are pasted anew in `env`.
 * @returns Whether it rotated: false when the operator declined.
 */
export async function runRotateSecrets(context: InfraContext): Promise<boolean> {
  const { appConfig, projectId } = context;
  const reader = resolveOperatorKeys().observer ?? rememberedOperatorKey();
  const last = reader ? await lastSecretsRotation(context, reader) : undefined;
  console.info(`\n${commandTitle('infra', 'rotate-secrets')}`);
  if (last !== undefined) console.info(pc.dim(last === null ? 'Never rotated.' : `Last rotation ${last}.`));
  console.info();
  for (const line of rotationPlan()) console.info(line);
  console.info(`  ${pc.dim('Then'.padEnd(10))}  this action deploys the live release again, which replaces every machine\n`);
  console.warn(
    `${warningMark} Until that deploy ends, the running machines hold the old values, and the database rejects the new connections they open with the old passwords.`,
  );
  if (!(await confirmOrDefault({ message: `Rotate the secrets of ${context.environment}?`, default: false }))) return false;

  const operator = await acquireAdmittedOperatorKey(context);
  const { stack, env } = openStack(context, operator);

  const state = stateKeyOf(operator, projectId);
  const lock = await acquireStackLockOrEnd({ appConfig, ...state, stack, operation: 'rotate-secrets' });
  try {
    const log = (message: string) => console.info(pc.dim(message));
    await ensureDatabaseForStack({
      env,
      stack,
      region: appConfig.s3.region,
      projectId,
      secretKey: operator.secretKey,
      rotate: true,
      log,
    });
    const client = environmentSecrets(context, operator.secretKey);
    const rotated = await ensureSecrets({ client, rotate: true, log });
    const { control, bucket } = await bootDiagOn(context, operator);
    const rotations = await recordRotation({ s3: control, bucket, stack, kind: 'secrets', by: controlActor() });
    const lists = keyListRuntimeSecrets().map((definition) => definition.envVar);
    const pointer = lists.length > 0 ? ` ${pointTo('rotate-data-keys')} rotates ${lists.join(', ')}.` : '';
    console.info(
      `\n${checkMark} Database role passwords and ${rotated.length} generated secret(s) rotated; rotation ${rotations.counter} recorded. Keys that protect stored data were left as they are.${pointer}`,
    );
    console.info(`  Third-party keys are pasted anew in ${pointTo('env')}.`);
  } finally {
    await lock.release();
  }
  await redeployAfterRotation(context, operator);
  return true;
}
