// review:unreviewed

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installPulumiMocks, type MockHarness } from '../tests/helpers/pulumi-mock';
import { databaseSecrets } from './stores/postgres-managed';

// Prime the runtime mocks first: importing database.ts pulls in the Pulumi resource graph (pulumi-context, network) and provisions the
// database at module load. Each render below provisions it again against the mocks.
let provisionDatabase: typeof import('./database').provisionDatabase;
let harness: MockHarness;

beforeAll(async () => {
  harness = await installPulumiMocks();
  ({ provisionDatabase } = await import('./database'));
  await harness.settle();
});

describe('the database public endpoint ACL', () => {
  const configKeys = ['infra:dbPublicAcl'];

  /** Renders the database with the given `infra:*` stack config and returns the ACL rules it declared, if any. */
  async function render(config: Record<string, string>) {
    for (const [key, value] of Object.entries(config)) harness.pulumi.runtime.setConfig(key, value);
    harness.resources.length = 0;
    provisionDatabase();
    await harness.settle();
    const instance = harness.oneOfType('scaleway:databases/instance:Instance');
    const acls = harness.byType('scaleway:databases/acl:Acl');
    return { instance, rules: acls[0]?.inputs.aclRules as { ip: string }[] | undefined };
  }

  afterEach(() => {
    const all = harness.pulumi.runtime.allConfig();
    for (const key of configKeys) delete all[key];
    harness.pulumi.runtime.setAllConfig(all);
  });

  it('keeps the database private by default: no public endpoint, no ACL', async () => {
    const { instance, rules } = await render({});
    expect(instance.inputs.loadBalancer).toBeUndefined();
    expect(instance.inputs.privateNetwork).toEqual({ pnId: 'main-private-network-id', enableIpam: true });
    expect(rules).toBeUndefined();
  });

  it('must not hold a database password in the state: the program declares no role, privilege or password', async () => {
    await render({});
    expect(harness.byType('scaleway:databases/user:User')).toEqual([]);
    expect(harness.byType('scaleway:databases/privilege:Privilege')).toEqual([]);
    expect(harness.byType('random:index/randomPassword:RandomPassword')).toEqual([]);
  });

  it('must not declare an ACL that names no address', async () => {
    await expect(render({ 'infra:dbPublicAcl': '' })).rejects.toThrow(/Security: infra:dbPublicAcl/);
  });

  it('must not expose the database to a wide range via a short prefix', async () => {
    await expect(render({ 'infra:dbPublicAcl': '198.51.0.0/16' })).rejects.toThrow(/wider than \/24/);
  });

  it('declares the operator ACL as canonical CIDRs, and leaves the endpoint to the CLI (positive control)', async () => {
    const { instance, rules } = await render({ 'infra:dbPublicAcl': '203.0.113.7, 198.51.100.0/24' });
    expect(instance.inputs.loadBalancer).toBeUndefined();
    expect(rules?.map((rule) => rule.ip)).toEqual(['203.0.113.7/32', '198.51.100.0/24']);
  });
});

// CDC reads the instance through logical replication: a connection limit must not take the place of its settings
it("sends the mode's connection limit beside the replication settings", async () => {
  harness.resources.length = 0;
  provisionDatabase();
  await harness.settle();
  expect(harness.oneOfType('scaleway:databases/instance:Instance').inputs.settings).toEqual({
    'rdb.enable_logical_replication': 'true',
    hot_standby_feedback: 'on',
    sync_replication_slots: 'on',
    max_connections: '200',
  });
});

describe('the database secret declarations', () => {
  it('declares no secret for a role no service reads, so an app without a cdc or yjs service still loads', async () => {
    const { buildRuntimeSecrets, validateRuntimeSecrets } = await import('../lib/runtime-secrets');
    const declared = databaseSecrets({ secretConsumers: { runtime: ['backend'], admin: ['backend'], cdc: [], yjs: [], ca: ['backend'] } });
    const secrets = buildRuntimeSecrets(declared, {});
    expect(secrets.map((secret) => secret.id)).toEqual(['databaseUrlRuntime', 'databaseUrlAdmin', 'databaseSslCa']);
    expect(() => validateRuntimeSecrets(secrets, new Set(['backend']))).not.toThrow();
  });
});
