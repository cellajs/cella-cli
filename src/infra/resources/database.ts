// review status:unreviewed

import * as pulumi from '@pulumi/pulumi';
import * as scaleway from '@pulumiverse/scaleway';
import { parseAclInput } from '../lib/db-exposure-acl';
import { generalConfig } from '../lib/description';
import { engineConfig } from '../lib/description/app';
import { resolvePerMode } from '../lib/general-config';
import { mode, naming, region } from '../pulumi-context';
import { privateNetworkId } from './network';
import { dbInstanceResource } from './stores/postgres-managed';

/**
 * The managed PostgreSQL instance with logical replication on, the operator's ACL when the stack opens its public endpoint, and the app
 * database. The roles, their passwords and privileges, and the connection strings are made by the operator task ensure-database through
 * the database API, so no password passes through the state (tasks/ensure-database.ts).
 * @returns the database's outputs, and the CA secret's value
 * @throws for an `infra:dbPublicAcl` the ACL rules refuse
 */
export function provisionDatabase() {
  const infraConfig = new pulumi.Config('infra');

  // Opt-in public access for scoped operator tasks: `infra:dbPublicEndpoint` turns on the ACL of `infra:dbPublicAcl`, and unsetting both removes
  // it. The CLI makes and deletes the endpoint itself (`openEndpoint` in cli/actions/db-exposure.ts).
  const dbPublicEndpoint = infraConfig.getBoolean('dbPublicEndpoint') ?? false;

  // Checked here too, not only in the CLI prompt: a hand-set config reaches this resource directly, and without an ACL the endpoint opens on Scaleway's default rule 0.0.0.0/0. `infra:dbPublicAclAllowWide` admits prefixes wider than /24, never the whole internet.
  const acl = dbPublicEndpoint
    ? parseAclInput(infraConfig.get('dbPublicAcl') ?? '', infraConfig.getBoolean('dbPublicAclAllowWide') ?? false)
    : undefined;
  if (acl && !acl.ok) throw new Error(`Security: infra:dbPublicAcl is refused: ${acl.reason}.`);

  // Scaleway exposes logical replication only as vendor settings; feedback and synchronized slots preserve CDC across managed HA failovers.
  const replicationSettings = { 'rdb.enable_logical_replication': 'true', hot_standby_feedback: 'on', sync_replication_slots: 'on' };

  const instance = new scaleway.databases.Instance(
    dbInstanceResource,
    {
      name: naming.resource('postgres'),
      region,
      nodeType: resolvePerMode(generalConfig.database.nodeType, mode),
      engine: 'PostgreSQL-17',
      volumeType: 'sbs_5k',
      volumeSizeInGb: resolvePerMode(generalConfig.database.volumeSizeGb, mode),
      isHaCluster: false,
      // Every environment keeps the same daily backups, stored in another region so a region loss spares them.
      disableBackup: false,
      backupScheduleFrequency: 24,
      backupScheduleRetention: engineConfig.retention.backupDays,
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

  const database = new scaleway.databases.Database('main-database', { instanceId: instance.id, name: naming.dbName, region }, { protect: true });

  // The instance is created with a privateNetwork block; this only trips when Scaleway returns one without it, and names the cause where an undefined-property crash would not.
  const privateNetwork = instance.privateNetwork.apply((pn) => {
    if (!pn) throw new Error('database: main-postgres has no private network endpoint');
    return pn;
  });

  return {
    outputs: {
      instanceId: instance.id,
      host: privateNetwork.hostname,
      databaseName: database.name,
      // The private endpoint the operator task assembles the connection strings from.
      privateIp: privateNetwork.ip,
      port: privateNetwork.port.apply(String),
      // Instance CA certificate (PEM) for verifying the TLS connection, also base64-encoded into the CA runtime secret. It is public.
      caCertificate: instance.certificate,
    },
    // Base64-encoded for line-based `.env.runtime` delivery; clients decode it back to PEM.
    sslCa: instance.certificate.apply((pem) => Buffer.from(pem, 'utf-8').toString('base64')),
  };
}

const provisioned = provisionDatabase();

/** The `database` stack output, which ensure-database and the database exposure actions read. */
export const database = provisioned.outputs;

/** The values the program writes of the database's runtime secrets, by secret id. */
export const databaseSecretValues: Record<string, pulumi.Input<string>> = { databaseSslCa: provisioned.sslCa };
