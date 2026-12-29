// review:unreviewed

import { commandTitle } from '../../../utils/display';
import { escaped, type MenuChoice, menuSelect, rule } from '../../../utils/menu';
import { bootDiagOn, liveCommit } from '../../lib/deploy/boot-diag';
import { blockedValues } from '../../lib/deploy/failure-class';
import { type ManagedKeyDefinition, managedKeys } from '../../lib/managed-keys';
import { byMaker, type RuntimeSecretDefinition, runtimeSecrets } from '../../lib/runtime-secrets';
import { type KeyPair, resolveOperatorKeys } from '../../lib/scaleway/operator-keys';
import type { SecretManagerClient, SecretManagerSecret } from '../../lib/scaleway/scaleway-secret-manager';
import { checkMark, pc, tildeMark, warningMark } from '../../lib/utils/cli-output';
import { envFileFault } from '../../lib/utils/compose-env-value';
import { errorMessage } from '../../lib/utils/errors';
import { provisionManagedKey } from '../../tasks/provision-managed-key';
import { backChoice } from '../menu';
import { confirm, input, PromptBack } from '../prompts/back';
import { maskedSecret } from '../prompts/masked-secret';
import { leaveRow } from '../prompts/what-now';
import { asksPerson, confirmOrDefault, endsAction, environmentSecrets, type InfraContext, pointTo } from '../shared';
import { acquireOperatorKey, type OperatorKey } from './operator-key';
import { acquireOwnerKey, type OwnerKey, printRevokeReminder } from './owner-key';
import { lastSecretsRotation, runRotateSecrets } from './rotate-secrets';
import { formatSecretsTable, type RuntimeContainer, readContainers, type SecretRow, secretRow, secretsTable, setValue } from './secrets-table';
import { recordRotationUnderLease, redeployAfterRotation, startBlockedTarget } from './start-deploy';

/** The keys the table runs on. */
export interface SecretsKeys {
  /** The key the table is read with: the observer key, or the operator key on a machine without one. */
  read: KeyPair;
  /** The operator key, which every write runs on: asked for at the first write. */
  write: () => Promise<KeyPair>;
  /** The Owner API key that creates a managed key, which writes IAM, with its organization: asked for when the creation is confirmed. */
  owner: () => Promise<{ secretKey: string; organizationId: string }>;
}

/** Esc at either value prompt rejects with `PromptBack`, which steps back to the list the value was opened from. */
interface ValuePromptOptions {
  message: string;
  validate?: (value: string) => true | string;
}

/** Everything the per-action handlers need; `writer` is the client on the operator key, made at the first write. */
interface MenuContext {
  context: InfraContext;
  keys: SecretsKeys;
  writer: () => Promise<SecretManagerClient>;
  /** Values written or deleted so far, counted at each write: a pick Esc ends half-way keeps the writes it made. */
  writes: number;
}

const infra = 'made-by-infra';
const setAll = 'set-all';

const takesEffect = 'New values reach the machines at the next deploy.';

/** Pulumi owns a container: one made here would make the next `pulumi up` fail with "secret already exists". */
export function applyFirst(secret: RuntimeSecretDefinition, then: string): void {
  console.info(
    `${warningMark} ${secret.envVar} has no secret in Secret Manager yet. Apply first (${pointTo('apply')}), which creates it, then ${then}.`,
  );
}

/** A machine's env file is line-based and the deploy checks presence only: the form is checked here, where the value is written. */
function checkValue(input: string): true | string {
  const fault = envFileFault(input.trim());
  if (!fault) return true;
  if (fault === 'empty') return 'Value is required';
  if (fault === 'quote')
    return "No single quote (') and no backslash at the end: the env file quotes each value with single quotes. Choose another value";
  return 'One line only: base64-encode a multi-line value and decode it in the service';
}

async function write(ctx: MenuContext, secret: RuntimeSecretDefinition, container: SecretManagerSecret, value: string): Promise<void> {
  await setValue(await ctx.writer(), container, value);
  ctx.writes += 1;
  console.info(`${checkMark} Updated ${secret.envVar}`);
}

/** Esc at a prompt of a pick steps back to the list it was opened from. */
function stepBack(error: unknown): void {
  if (!(error instanceof PromptBack)) throw error;
}

async function handleDelete(ctx: MenuContext, secret: RuntimeSecretDefinition, container: SecretManagerSecret | undefined): Promise<void> {
  if (!container) {
    console.info(`${tildeMark} ${secret.envVar} has no secret in Secret Manager.`);
    return;
  }
  const confirmed = await confirm({
    message: `${warningMark} Delete ${secret.envVar} with every version? ${secret.services.join(', ')} go without it from the next deploy.`,
    default: false,
  });
  if (!confirmed) {
    console.info(`${tildeMark} Deletion cancelled.`);
    return;
  }
  await (await ctx.writer()).deleteSecret(container.id);
  ctx.writes += 1;
  console.info(`${checkMark} Deleted ${secret.envVar}`);
}

/** Ask one value, masked unless the description marks it as no secret; trimmed, so whitespace a paste brings is never stored. */
async function askValue(secret: RuntimeSecretDefinition, options: ValuePromptOptions): Promise<string> {
  // A value that is no secret is typed in plain sight.
  const ask = secret.secret ? maskedSecret : input;
  return (await ask(options)).trim();
}

async function handleSet(ctx: MenuContext, secret: RuntimeSecretDefinition, container: SecretManagerSecret | undefined): Promise<void> {
  if (!container) return applyFirst(secret, 'set it here');
  const value = await askValue(secret, {
    message: `New value for ${secret.envVar} ${pc.dim('(empty or Esc goes back)')}`,
    validate: (typed) => typed.trim() === '' || checkValue(typed),
  });
  if (!value) return console.info(`${tildeMark} ${secret.envVar} unchanged.`);
  await write(ctx, secret, container, value);
}

/** Ask each value in turn and set the ones given: an empty input leaves its value as it is, and Esc ends the walk with the values set so far. */
async function handleSetAll(ctx: MenuContext, definitions: readonly RuntimeSecretDefinition[], containers: ReadonlyMap<string, RuntimeContainer>) {
  for (const [index, secret] of definitions.entries()) {
    const container = containers.get(secret.secretName);
    if (!container) {
      applyFirst(secret, 'set it here');
      continue;
    }
    const value = await askValue(secret, {
      message: `New value for ${secret.envVar} ${pc.dim(`(${index + 1} of ${definitions.length}: empty skips, Esc stops)`)}`,
      validate: (typed) => typed.trim() === '' || checkValue(typed),
    });
    if (value) await write(ctx, secret, container, value);
  }
}

/** Create (or rotate) a managed key, a scoped Scaleway IAM key, with an Owner API key and write it into the runtime secrets it fills. */
async function handleCreateKey(ctx: MenuContext, key: ManagedKeyDefinition): Promise<void> {
  const confirmed = await confirm({
    message: `${warningMark} Create a new key for ${key.label}? It takes your Owner key.`,
    default: false,
  });
  if (!confirmed) {
    console.info(`${tildeMark} Key creation cancelled.`);
    return;
  }
  try {
    const owner = await ctx.keys.owner();
    await provisionManagedKey({
      definition: key,
      auth: owner,
      organizationId: owner.organizationId,
      projectId: ctx.context.projectId,
      region: ctx.context.appConfig.s3.region,
      slug: ctx.context.appConfig.slug,
      mode: ctx.context.environment,
    });
    ctx.writes += 1;
    console.info(`${checkMark} Created a new key for ${key.label}`);
  } catch (error) {
    // Esc or Ctrl-C at the Owner key prompt leaves the key creation as at any other prompt.
    if (endsAction(error)) throw error;
    console.info(`${warningMark} Key creation failed: ${errorMessage(error)}`);
  }
}

type ValueAction = 'set' | 'delete' | 'create' | typeof backChoice;

/** The pick one value opens: set it, delete it, or create the managed key written into it. */
async function handleValue(ctx: MenuContext, secret: RuntimeSecretDefinition, container: SecretManagerSecret | undefined): Promise<void> {
  const managedKey = managedKeys.find((key) => Object.values(key.assign).includes(secret.id));
  const actions: Array<MenuChoice<ValueAction>> = [
    { name: 'Set a new value', value: 'set', description: "Write a new version: the next deploy's machines get it." },
    { name: 'Delete', value: 'delete', description: 'Delete the secret with every version, after a confirmation.' },
    ...(managedKey
      ? [
          {
            name: 'Create key',
            value: 'create' as const,
            description: `Create a scoped Scaleway key (${ctx.context.appConfig.slug}-${ctx.context.environment}-${managedKey.suffix}) and write it here: it takes an Owner API key.`,
          },
        ]
      : []),
  ];
  const action = await menuSelect<ValueAction>({
    message: secret.envVar,
    items: [...actions, rule, { name: '← Back', value: backChoice, description: 'Return to the list.' }],
  });
  if (action === 'set') return handleSet(ctx, secret, container);
  if (action === 'delete') return handleDelete(ctx, secret, container);
  if (action === 'create' && managedKey) return handleCreateKey(ctx, managedKey);
}

/** The pick a row of several values opens: each value with its own pick, and one entry that asks them all; it closes after a write. */
async function handleGroup(ctx: MenuContext, row: SecretRow, containers: ReadonlyMap<string, RuntimeContainer>): Promise<void> {
  const lines = formatSecretsTable(row.definitions.map((definition) => secretRow(definition.envVar, [definition], containers)));
  const names = row.definitions.map((definition) => definition.envVar);
  let picked: string | undefined;
  while (true) {
    const choice = await menuSelect<string>({
      message: row.label,
      items: [
        ...row.definitions.map((definition, index) => ({
          name: lines[index] ?? definition.envVar,
          value: definition.id,
          description: definition.description,
        })),
        rule,
        {
          name: names.length === 2 ? 'Set both' : `Set all ${names.length}`,
          value: setAll,
          description: `Asks ${names.slice(0, -1).join(', ')}, then ${names.at(-1)}.`,
        },
        { name: '← Back', value: backChoice, description: 'Return to the table.' },
      ],
      default: picked,
    });
    if (choice === escaped || choice === backChoice) return;
    if (choice === setAll) return handleSetAll(ctx, row.definitions, containers);
    picked = choice;
    const secret = row.definitions.find((definition) => definition.id === choice);
    if (!secret) throw new Error(`secrets: prompt returned unknown secret id '${choice}'`);
    const before = ctx.writes;
    await handleValue(ctx, secret, containers.get(secret.secretName)).catch(stepBack);
    if (ctx.writes !== before) return;
  }
}

/** The line under the table for a row: what its one value is for, or the env vars of its group. */
function rowDescription(row: SecretRow): string {
  const [only, ...others] = row.definitions;
  if (!only || others.length > 0) return row.definitions.map((definition) => definition.envVar).join(', ');
  return only.envVar === row.label ? only.description : `${only.envVar}: ${only.description}`;
}

/**
 * The operator values of one environment as one table, a row per group, read with `readKey`; a picked row opens its values, and the first
 * write asks for the operator key. The values infra makes are one row, which opens `rotate-secrets` and shows when it last ran. Esc or the
 * last row ends the table, as does a rotation.
 * @param pick False under `--defaults` or without a TTY: the table is printed and nothing is picked.
 * @param notice A line printed above the table, read while the table is: a deploy waiting for a value.
 * @returns Whether a value changed, and whether the secrets were rotated.
 */
export async function secretsMenu(
  context: InfraContext,
  keys: SecretsKeys,
  pick: boolean,
  notice: Promise<string | undefined> | undefined,
): Promise<{ changed: boolean; rotated: boolean }> {
  const reader = environmentSecrets(context, keys.read.secretKey);
  let writer: SecretManagerClient | undefined;
  const ctx: MenuContext = {
    context,
    keys,
    writer: async () => {
      writer ??= environmentSecrets(context, (await keys.write()).secretKey);
      return writer;
    },
    writes: 0,
  };

  const [read, noticeLine, rotation] = await Promise.all([readContainers(reader), notice, lastSecretsRotation(context, keys.read)]);
  console.info(commandTitle('infra', 'env'));
  console.info(pc.dim(takesEffect));
  console.info('');
  if (noticeLine) console.info(`${noticeLine}\n`);
  const infraLabel = `Made by infra (${runtimeSecrets.filter((definition) => definition.valueSource !== 'operator').length})`;
  const note = rotation === null ? 'not rotated yet' : rotation && `rotated ${rotation}`;
  let containers = read;
  let picked: string | undefined;
  while (true) {
    const rows = secretsTable(runtimeSecrets, containers);
    if (!pick) {
      for (const line of formatSecretsTable(rows, { label: infraLabel, note })) console.info(line);
      return { changed: false, rotated: false };
    }
    const lines = formatSecretsTable(rows, { label: `${infraLabel} ›`, note });
    const leave = leaveRow();
    const choice = await menuSelect<string>({
      message: '',
      items: [
        ...rows.map((row, index) => ({ name: lines[index] ?? row.label, value: row.label, description: rowDescription(row) })),
        rule,
        {
          name: lines.at(-1) ?? infraLabel,
          value: infra,
          description: 'Database passwords and generated keys. Enter lists them and rotates all but the data keys.',
        },
        rule,
        { name: leave.label, value: backChoice, description: leave.description },
      ],
      default: picked,
    });
    if (choice === escaped || choice === backChoice) return { changed: ctx.writes > 0, rotated: false };
    picked = choice;
    if (choice === infra) {
      const rotated = await runRotateSecrets(context).catch((error: unknown) => {
        stepBack(error);
        return false;
      });
      if (rotated) return { changed: ctx.writes > 0, rotated };
      continue;
    }
    const row = rows.find((candidate) => candidate.label === choice);
    if (!row) throw new Error(`secrets: prompt returned unknown row '${choice}'`);
    const before = ctx.writes;
    const [only, ...others] = row.definitions;
    const opened = only && others.length === 0 ? handleValue(ctx, only, containers.get(only.secretName)) : handleGroup(ctx, row, containers);
    await opened.catch(stepBack);
    if (ctx.writes !== before) containers = await readContainers(reader);
  }
}

/** The newest deploy when it ended blocked on values no secret holds, read on the observer key: its target and those env vars. */
async function blockedOnValues(context: InfraContext, observer: KeyPair): Promise<{ target: string; values: string[] } | undefined> {
  const { store } = await bootDiagOn(context, observer);
  const [run] = await store.listRuns(1);
  const record = run ? (await store.readRecord(run))?.newest : undefined;
  const values = record?.outcome === 'blocked' ? blockedValues(record.error) : [];
  return record && values.length > 0 ? { target: record.target, values } : undefined;
}

/** The line above the table: every value a blocked deploy waits for, which of them are set here, and the actions that store the others. */
function blockedNotice({ target, values }: { target: string; values: readonly string[] }): string {
  const groups = byMaker(values);
  const here = groups.find((group) => group.maker === 'env')?.envVars;
  const others = groups.filter((group) => group.maker !== 'env').map((group) => pointTo(group.maker));
  return [
    `A deploy of ${target.slice(0, 10)} waits for ${values.join(', ')}.`,
    ...(here ? [`Setting ${here.join(', ')} here starts it again.`] : []),
    ...(others.length > 0 ? [`${here ? 'The others are' : 'They are'} made by ${others.join(', then ')}.`] : []),
  ].join(' ');
}

/** Run a deploy that ended blocked, on a missing secret among others, once more: true when it started. */
async function restartBlocked(context: InfraContext, operator: OperatorKey): Promise<boolean> {
  return startBlockedTarget(context, operator, 'env').catch((error) => {
    console.warn(`${warningMark} Could not start the blocked deploy again (${errorMessage(error)}): ${pointTo('deploy-now')} does.`);
    return false;
  });
}

/**
 * After a write: the change is recorded as a rotation, then a blocked deploy is started again, or the live release is offered a deploy on
 * new machines. Creating a managed key wrote on the Owner key alone, and the record asks for the operator key. Without a change, a blocked
 * deploy is looked for only when the operator key is in hand.
 */
export async function offerDeploy(context: InfraContext, operator: OperatorKey | undefined, changed: boolean): Promise<void> {
  if (!changed) {
    if (operator) await restartBlocked(context, operator);
    return;
  }
  const key = operator ?? (await acquireOperatorKey(context));
  // A machine keeps the env file of its first boot, and a deploy replaces only machines booted under another commit, retry counter or
  // rotation: the raised counter makes the next one replace them all.
  const rotations = await recordRotationUnderLease(
    context,
    key,
    'values',
    'The values are written, but no rotation is recorded: a deploy of the same commit keeps the machines on their old values.',
  );
  console.info(pc.dim(`\nRotation ${rotations.counter} recorded: the next deploy replaces every machine.`));
  if (await restartBlocked(context, key)) return;
  const live = await bootDiagOn(context, key)
    .then((diag) => liveCommit(context, diag))
    .catch(() => 'unread');
  if (!live) {
    console.info(`No release serves yet: the next deploy boots with the new values, and ${pointTo('deploy-now')} starts one.`);
    return;
  }
  console.info('The running machines keep the values they booted with until a deploy replaces them.');
  if (!(await confirmOrDefault({ message: 'Deploy the live release again, so the machines get the new values?', default: false }))) return;
  await redeployAfterRotation(context, key);
}

/**
 * This environment's operator values as one table, read with the observer key: a picked row sets or deletes its values, or creates a managed
 * key, and the row of the values infra makes rotates them. A deploy blocked on missing values is named above the table. A write takes the
 * operator key, asked for at the first one, or up front on a machine without an observer key. Creating a managed key writes IAM, which takes
 * an Owner API key, asked for when the creation is confirmed.
 */
export async function runSecrets(context: InfraContext): Promise<void> {
  let operator: OperatorKey | undefined;
  const operatorKey = async () => {
    operator ??= await acquireOperatorKey(context);
    return operator;
  };
  const observer = resolveOperatorKeys().observer;
  const reader = observer ?? (await operatorKey());
  // The notice is a courtesy: a bucket that admits no version read by the observer yet leaves it out.
  const notice = observer
    ? blockedOnValues(context, observer).then(
        (blocked) => blocked && blockedNotice(blocked),
        () => undefined,
      )
    : undefined;
  let ownerKey: OwnerKey | undefined;
  const pick = asksPerson();

  const keys: SecretsKeys = {
    read: reader,
    write: operatorKey,
    owner: async () => {
      ownerKey ??= await acquireOwnerKey(context, 'Creating a managed key writes an IAM application, a policy and a key.');
      return ownerKey;
    },
  };
  const outcome = await secretsMenu(context, keys, pick, notice);
  // A rotation ends on a redeploy of every machine, which carries the values set before it.
  if (outcome.rotated) return;
  // Esc on a table that took no key leaves the action: the menu comes back at once.
  if (pick && !outcome.changed && !operator && !ownerKey) throw new PromptBack();
  if (ownerKey) printRevokeReminder();
  await offerDeploy(context, operator, outcome.changed);
}
