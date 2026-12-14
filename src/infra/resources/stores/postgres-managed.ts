// review status:unreviewed

import { parseAclInput } from '../../lib/db-exposure-acl';
import type { LoginLevel } from '../../lib/description/schema';
import { secretIdOf, storedNameOf } from '../../lib/runtime-secrets-config';
import {
  type DatabaseLogin,
  type ProvisionContext,
  type ProvisionedStore,
  postgresRoleNames,
  type StoreProvisioner,
  type StoreSecretContribution,
} from '../../lib/stores';

/** Pulumi resource name of the managed PostgreSQL instance, which the database exposure actions address by URN. */
export const dbInstanceResource = 'main-postgres';

/** The secret that carries the database's CA certificate, base64 of its PEM text. */
export const databaseSslCaSecretName = 'database-ssl-ca';

/** A login of the app's own: the runtime secret its connection string fills under `variable`, its stored name the variable in kebab-case. */
export interface PostgresLoginConfig {
  level: LoginLevel;
  variable: string;
  services: readonly string[];
}

/** Configuration for a managed Scaleway PostgreSQL store. */
export interface PostgresManagedConfig {
  /** Services consuming each role's DSN and the instance CA. The store owns these secret declarations; an empty list declares none. */
  secretConsumers: { runtime: readonly string[]; admin: readonly string[]; cdc: readonly string[]; yjs: readonly string[]; ca: readonly string[] };
  /** The app's own logins by SQL role name. Absent when the description declares none, which keeps the applied description as it was. */
  logins?: Readonly<Record<string, PostgresLoginConfig>>;
}

/**
 * Managed Scaleway PostgreSQL store: an RDB instance with logical replication on, binding the runtime/admin/cdc/yjs DSNs and the instance CA
 * to their runtime secrets. Its roles are fixed: `admin` has REPLICATION and owns the RLS tables (Scaleway grants no BYPASSRLS), `runtime`
 * and `yjs` are RLS-subject, and `cdc` connects as the admin role for the replication slot. Each of the app's `logins` adds a connection
 * string. Pure at import time.
 */
export function postgresManaged(config: PostgresManagedConfig): StoreProvisioner {
  const consumers = config.secretConsumers;

  return {
    kind: 'postgres-managed',
    settings: config,

    secrets(): StoreSecretContribution[] {
      const contributions: StoreSecretContribution[] = [
        {
          id: 'databaseUrlRuntime',
          secretName: 'database-url-runtime',
          envVar: 'DATABASE_URL',
          description: 'PostgreSQL runtime_role connection string (backend API, subject to RLS)',
          required: true,
          valueSource: 'engine',
          services: consumers.runtime,
          database: { login: postgresRoleNames.runtime },
        },
        {
          id: 'databaseUrlAdmin',
          secretName: 'database-url-admin',
          envVar: 'DATABASE_ADMIN_URL',
          description: 'PostgreSQL admin_role connection string (migrations, seeds, owner of the RLS tables)',
          required: true,
          valueSource: 'engine',
          services: consumers.admin,
          database: { login: postgresRoleNames.admin },
        },
        {
          id: 'databaseUrlCdc',
          secretName: 'database-url-cdc',
          envVar: 'DATABASE_CDC_URL',
          description: 'PostgreSQL CDC worker connection string (admin_role with replication access)',
          required: true,
          valueSource: 'engine',
          services: consumers.cdc,
          database: { login: postgresRoleNames.admin },
        },
        {
          id: 'databaseUrlYjs',
          secretName: 'database-url-yjs',
          envVar: 'DATABASE_YJS_URL',
          description: 'PostgreSQL yjs_role connection string (the Yjs relay, subject to RLS)',
          required: true,
          valueSource: 'engine',
          services: consumers.yjs,
          database: { login: postgresRoleNames.yjs },
        },
        {
          id: 'databaseSslCa',
          secretName: databaseSslCaSecretName,
          envVar: 'DATABASE_SSL_CA',
          description:
            'base64-encoded PEM CA cert of the Scaleway RDB instance, used by services to verify the PostgreSQL TLS connection (derived by pulumi from the database instance; base64 keeps the multi-line PEM deliverable through the line-based .env.runtime)',
          required: true,
          valueSource: 'engine',
          services: consumers.ca,
        },
        ...Object.entries(config.logins ?? {}).map(([name, login]) => ({
          id: secretIdOf(login.variable),
          secretName: storedNameOf(login.variable),
          envVar: login.variable,
          description: `PostgreSQL ${name} connection string (a login of the app's own, level ${login.level})`,
          required: true,
          valueSource: 'engine' as const,
          services: login.services,
          database: { login: name },
        })),
      ];
      // A secret no service reads fails validateRuntimeSecrets, so an app without a cdc or yjs service passes `cdc: []` or `yjs: []`.
      return contributions.filter((contribution) => contribution.services.length > 0);
    },

    logins(): DatabaseLogin[] {
      return Object.entries(config.logins ?? {}).map(([name, { level }]) => ({ name, level, key: name.replaceAll('_', '-'), isAdmin: false }));
    },

    provision(ctx: ProvisionContext): ProvisionedStore {
      const { pulumi, scaleway, naming, region, backupDays, sizing, privateNetworkId } = ctx;

      const infraConfig = new pulumi.Config('infra');

      const dbNodeType = sizing.dbNodeType;
      const dbVolumeSize = sizing.dbVolumeSize;

      // Shared with the reset task via `naming`.
      const dbSlug = naming.dbName;

      // Opt-in public access for scoped operator tasks: `infra:dbPublicEndpoint` turns on the ACL of `infra:dbPublicAcl`, and unsetting both removes
      // it. The CLI makes and deletes the endpoint itself (`openEndpoint` in cli/actions/db-exposure.ts).
      const dbPublicEndpoint = infraConfig.getBoolean('dbPublicEndpoint') ?? false;

      // Checked here too, not only in the CLI prompt: a hand-set config reaches this resource directly, and without an ACL the endpoint opens on Scaleway's default rule 0.0.0.0/0. `infra:dbPublicAclAllowWide` admits prefixes wider than /24, never the whole internet.
      const acl = dbPublicEndpoint
        ? parseAclInput(infraConfig.get('dbPublicAcl') ?? '', infraConfig.getBoolean('dbPublicAclAllowWide') ?? false)
        : undefined;
      if (acl && !acl.ok) throw new Error(`Security: infra:dbPublicAcl is refused: ${acl.reason}.`);

      // PostgreSQL Instance

      // Scaleway exposes logical replication only as vendor settings; feedback and synchronized slots preserve CDC across managed HA failovers.
      const replicationSettings = { 'rdb.enable_logical_replication': 'true', hot_standby_feedback: 'on', sync_replication_slots: 'on' };

      const instance = new scaleway.databases.Instance(
        dbInstanceResource,
        {
          name: naming.resource('postgres'),
          region,
          nodeType: dbNodeType,
          engine: 'PostgreSQL-17',
          volumeType: 'sbs_5k',
          volumeSizeInGb: dbVolumeSize,
          isHaCluster: false,
          // Every environment keeps the same daily backups, stored in another region so a region loss spares them.
          disableBackup: false,
          backupScheduleFrequency: 24,
          backupScheduleRetention: backupDays,
          backupSameRegion: false,
          privateNetwork: { pnId: privateNetworkId, enableIpam: true },
          settings: replicationSettings,
        },
        // A replace deletes the instance before its successor exists, and the data with it. Protected, a plan that replaces or deletes it
        // fails and names it; `pulumi state unprotect <urn>` before the apply is the deliberate way through, and a teardown lifts every
        // protection itself.
        // The provider applies an `engine` change as Scaleway's major upgrade: a clone from a snapshot takes the endpoints, the provider
        // deletes this instance, and every write between the snapshot and the switch is lost. The engine above is a new instance's alone.
        { deleteBeforeReplace: true, protect: true, ignoreChanges: ['engine'] },
      );

      if (acl?.ok) {
        new scaleway.databases.Acl('main-postgres-acl', {
          instanceId: instance.id,
          region,
          aclRules: acl.cidrs.map((cidr) => ({ ip: cidr, description: 'operator (temporary)' })),
        });
      }

      const database = new scaleway.databases.Database('main-database', { instanceId: instance.id, name: dbSlug, region }, { protect: true });

      // The roles, their passwords and privileges, and the connection strings are made by the operator task ensure-database through the
      // database API, so no password passes through the state (tasks/ensure-database.ts).

      // The instance is created with a privateNetwork block; this only trips when Scaleway returns one without it, and names the cause where an undefined-property crash would not.
      const privateNetwork = instance.privateNetwork.apply((pn) => {
        if (!pn) throw new Error('database: main-postgres has no private network endpoint');
        return pn;
      });

      const host = privateNetwork.hostname;
      const ip = privateNetwork.ip;
      const port = privateNetwork.port;

      return {
        outputs: {
          instanceId: instance.id,
          host,
          databaseName: database.name,
          // The private endpoint the operator task assembles the connection strings from.
          privateIp: ip,
          port: port.apply(String),
          // Instance CA certificate (PEM) for verifying the TLS connection, also base64-encoded into the CA runtime secret below. It is public.
          caCertificate: instance.certificate,
        },
        secretValues: {
          // Base64-encoded for line-based `.env.runtime` delivery; clients decode it back to PEM.
          databaseSslCa: instance.certificate.apply((pem) => Buffer.from(pem, 'utf-8').toString('base64')),
        },
      };
    },
  };
}
