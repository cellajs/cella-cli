// review:unreviewed

import { databaseSecrets } from '../resources/stores/postgres-managed';
import { bucketRuntimeSecrets } from './app-buckets';
import { appBuckets, databaseConfig, runtimeSecretsConfig } from './description';
import type { ServiceName } from './description/schema';
import { type RuntimeSecretDefinition, uploadsKeySecrets } from './runtime-secrets-config';
import { type ServiceDefinition, serviceNames } from './services';
import type { StoreSecretContribution } from './stores';

export const runtimeSecretConsumers = serviceNames;

export type { RuntimeSecretDefinition, RuntimeSecretId } from './runtime-secrets-config';

/** Pure merge of the database's secret declarations with the `runtimeSecrets` of `cella/infra/description.yml`, the database's first. */
export function buildRuntimeSecrets(
  database: readonly StoreSecretContribution[],
  appSecrets: Record<string, Omit<RuntimeSecretDefinition, 'id'>>,
): RuntimeSecretDefinition[] {
  const databaseDefinitions: RuntimeSecretDefinition[] = database.map((contribution) => ({
    id: contribution.id,
    secretName: contribution.secretName,
    description: contribution.description,
    envVar: contribution.envVar,
    required: contribution.required,
    valueSource: contribution.valueSource,
    generation: 'manual' as const,
    secret: true,
    services: contribution.services,
    ...(contribution.database ? { database: contribution.database } : {}),
  }));
  return [...databaseDefinitions, ...Object.entries(appSecrets).map(([id, definition]) => ({ id, ...definition }))];
}

/** Fail fast on a misconfiguration that would produce a missing container at deploy time or a missing variable at runtime, including clashes between the database's and the app config. */
export function validateRuntimeSecrets(secrets: readonly RuntimeSecretDefinition[], knownServices: ReadonlySet<string>): void {
  const seenIds = new Set<string>();
  const seenEnvVars = new Set<string>();
  const seenSecretNames = new Set<string>();
  for (const secret of secrets) {
    if (seenIds.has(secret.id)) {
      throw new Error(`runtime-secrets: duplicate secret id '${secret.id}': a database secret clashes with the app config.`);
    }
    seenIds.add(secret.id);
    if (secret.services.length === 0) {
      throw new Error(`runtimeSecrets: secret '${secret.id}' has no services: assign at least one consumer or remove it.`);
    }
    for (const service of secret.services) {
      if (!knownServices.has(service)) {
        throw new Error(
          `runtimeSecrets: secret '${secret.id}' targets unknown service '${service}'. Known services: ${[...knownServices].join(', ')}.`,
        );
      }
    }
    if (seenEnvVars.has(secret.envVar)) {
      throw new Error(`runtimeSecrets: duplicate envVar '${secret.envVar}' (secret '${secret.id}').`);
    }
    seenEnvVars.add(secret.envVar);
    if (seenSecretNames.has(secret.secretName)) {
      throw new Error(`runtimeSecrets: duplicate secretName '${secret.secretName}' (secret '${secret.id}').`);
    }
    seenSecretNames.add(secret.secretName);
  }
  for (const secret of secrets) {
    if (!secret.derivedFrom) continue;
    const source = secrets.find((candidate) => candidate.id === secret.derivedFrom?.secretId);
    // Only Pulumi writes both values, so the derived one can never drift from an out-of-band rotation of its source.
    if (source?.valueSource !== 'engine' || source.derivedFrom || secret.valueSource !== 'engine') {
      throw new Error(`runtimeSecrets: secret '${secret.id}' must be pulumi-owned and derive from a pulumi-owned, non-derived secret.`);
    }
  }
}

/**
 * Flattened runtime secret definitions for this app: store contributions, the description's `runtimeSecrets`, then the app buckets' values,
 * validated at load time.
 */
export const runtimeSecrets: RuntimeSecretDefinition[] = [
  ...buildRuntimeSecrets(databaseSecrets(databaseConfig), runtimeSecretsConfig),
  ...bucketRuntimeSecrets(appBuckets),
];
validateRuntimeSecrets(runtimeSecrets, new Set<string>(serviceNames));

/**
 * The runtime secrets whose values the operator task ensure-secrets makes straight into Secret Manager: generated ones, and the ones derived
 * from another runtime secret. Their versions never pass through the Pulumi state.
 */
export function generatedRuntimeSecrets(definitions: readonly RuntimeSecretDefinition[] = runtimeSecrets): RuntimeSecretDefinition[] {
  return definitions.filter((secret) => secret.valueSource === 'engine' && (secret.generation === 'random' || secret.derivedFrom !== undefined));
}

/** The database connection strings, which the operator task ensure-database assembles; a deploy only fills an empty copy from another. */
export function databaseRuntimeSecrets(definitions: readonly RuntimeSecretDefinition[] = runtimeSecrets): RuntimeSecretDefinition[] {
  return definitions.filter((secret) => secret.database !== undefined);
}

/** Every runtime secret whose value the engine makes outside the Pulumi state: the generated, the derived and the database ones. */
export function engineMadeRuntimeSecrets(definitions: readonly RuntimeSecretDefinition[] = runtimeSecrets): RuntimeSecretDefinition[] {
  return [...generatedRuntimeSecrets(definitions), ...databaseRuntimeSecrets(definitions)];
}

/** The runtime secrets whose value is a list of keys, which `rotate-data-keys` rotates. */
export function keyListRuntimeSecrets(definitions: readonly RuntimeSecretDefinition[] = runtimeSecrets): RuntimeSecretDefinition[] {
  return definitions.filter((secret) => secret.rotatable === 'list');
}

/** A generated value that protects stored data: `rotate-secrets` leaves it, and a teardown keeps its container beside the final dump. */
export function protectsStoredData(definition: Pick<RuntimeSecretDefinition, 'valueSource' | 'generation' | 'rotatable'>): boolean {
  return definition.valueSource === 'engine' && definition.generation === 'random' && definition.rotatable !== true;
}

export const operatorManagedRuntimeSecrets: RuntimeSecretDefinition[] = runtimeSecrets.filter((secret) => secret.valueSource === 'operator');

/**
 * The runtime secrets one service receives, in registry order.
 * @throws for a slug `cella/infra/description.yml` names no service by
 */
export function runtimeSecretsForConsumer(consumer: ServiceName): RuntimeSecretDefinition[] {
  if (!serviceNames.includes(consumer)) throw new Error(`runtime secrets: cella/infra/description.yml names no service '${consumer}'`);
  return runtimeSecrets.filter((secret) => secret.services.some((service) => service === consumer));
}

/** Union of runtime-secret definitions across consumers, deduplicated by id in per-consumer registry order: the order of a machine's env file. */
function unionRuntimeSecrets(consumers: readonly ServiceName[]): RuntimeSecretDefinition[] {
  const seen = new Set<string>();
  return consumers
    .flatMap((consumer) => runtimeSecretsForConsumer(consumer))
    .filter((definition) => {
      if (seen.has(definition.id)) return false;
      seen.add(definition.id);
      return true;
    });
}

/** The actions that store a required value, in the order to run them: an apply stops while an IAM update is owed. */
const valueMakers = ['iam', 'apply', 'env'] as const;
export type ValueMaker = (typeof valueMakers)[number];

/** The action that stores a runtime secret's value: `env` what an operator sets, `iam` a key's halves, `apply` all else. */
export function makerOf({ valueSource, bucket }: Pick<RuntimeSecretDefinition, 'valueSource' | 'bucket'>): ValueMaker {
  if (valueSource === 'operator') return 'env';
  return bucket?.key ? 'iam' : 'apply';
}

const makers = new Map<string, ValueMaker>([
  ...runtimeSecrets.map((secret) => [secret.envVar, makerOf(secret)] as const),
  ...uploadsKeySecrets.map(({ envVar }) => [envVar, 'iam'] as const),
]);

/** The env vars by the action that stores their value, in the order to run the actions. One this checkout does not declare is left out. */
export function byMaker(envVars: readonly string[]): { maker: ValueMaker; envVars: string[] }[] {
  return valueMakers
    .map((maker) => ({ maker, envVars: envVars.filter((envVar) => makers.get(envVar) === maker) }))
    .filter((group) => group.envVars.length > 0);
}

/** One name a machine's env file carries: its env var, the runtime-folder container it is read from, and whether a missing value stops a deploy. */
export interface RuntimeEnvEntry {
  envVar: string;
  secretName: string;
  required: boolean;
}

/**
 * The names one machine's env file carries: every runtime secret the services it carries consume, in registry order, and the uploads key when
 * one of them signs uploads. Nothing else: a value no service on the machine reads stays off it.
 */
export function runtimeEnvEntries(carried: readonly Pick<ServiceDefinition, 'slug' | 's3Access'>[]): RuntimeEnvEntry[] {
  const secrets = unionRuntimeSecrets(carried.map((service) => service.slug)).map(({ envVar, secretName, required }) => ({
    envVar,
    secretName,
    required,
  }));
  const uploads = carried.some((service) => service.s3Access)
    ? uploadsKeySecrets.map(({ envVar, secretName }) => ({ envVar, secretName, required: true }))
    : [];
  return [...secrets, ...uploads];
}
