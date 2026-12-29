// review:unreviewed

import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { type ImportExport, resolveApp, resolveFile } from './resolve';
import type { descriptionSchema, engineConfigSchema } from './schema';

type File = z.input<typeof descriptionSchema>;
type AppConfig = z.output<typeof engineConfigSchema>;

const service = { startPeriod: '10s', replacementStrategy: 'start-first', instanceType: 'DEV1-S' } as const;

const baseFile = (): File => ({
  general: {
    compute: { image: 'docker' },
    database: { nodeType: 'DB-DEV-S', volumeSizeGb: 10 },
    assets: { retentionDays: 14 },
    schedule: { everyMinutes: 5 },
  },
  perProcessEnv: ['SERVICE'],
  services: {
    api: { ...service, port: 4000, dockerfile: 'Dockerfile', lbRoute: 'path', env: { WEB_URL: '@{web.url}' } },
    'bg-jobs': { ...service, port: 4006, reusesImageOf: 'api' },
    web: { ...service, dockerfile: 'engine:proxy', port: 80, lbRoute: 'default', headers: 'shared/csp.ts#headers' },
  },
  runtimeSecrets: {
    SIGNING_KEY: { secretName: 'signing-key', description: 'Signs tokens', images: ['api'], generation: 'random', rotatable: true },
    PUBLIC_KEY: { description: 'Verifies tokens', services: ['bg-jobs'], derivedFrom: { secret: 'SIGNING_KEY', with: 'shared/key.ts#publicKey' } },
    MAIL_API_KEY: { description: 'Sends mail', services: ['api'], group: 'Mail' },
  },
  database: { secretConsumers: { runtime: ['api'], admin: ['api'], cdc: [], yjs: [], ca: ['api'] } },
  managedKeys: {
    ai: {
      suffix: 'ai',
      label: 'AI',
      appDescription: 'AI principal',
      policyDescription: 'AI policy',
      permissionSets: [],
      prompt: { message: 'Create?', default: false },
      assign: { secretKey: 'MAIL_API_KEY' },
    },
  },
});

const baseAppConfig = (): AppConfig => ({
  slug: 'app',
  appSlug: 'app',
  mode: 'production',
  domain: 'example.com',
  frontendUrl: 'https://www.example.com',
  apiUrl: 'https://www.example.com/api',
  singleVM: false,
  s3: { region: 'nl-ams', host: 's3.example.com', publicBucketName: 'p', privateBucketName: 'q', publicCDNUrl: '', privateCDNUrl: '' },
  services: { api: { port: 4000, publicUrl: 'https://www.example.com/api' }, web: { port: 3000 } },
  retention: { backupDays: 7 },
});

const headers = { csp: "default-src 'self'", embedCsp: "frame-ancestors 'none'", permissionsPolicy: 'camera=()' };
const appExports: Record<string, Record<string, unknown>> = {
  'shared/csp.ts': {
    headers,
    placeholder: { ...headers, csp: "default-src 'self' {env.SIGNING_KEY}" },
    commented: { ...headers, permissionsPolicy: 'camera=() #microphone=()' },
    plain: 'x',
  },
  'shared/key.ts': {
    publicKey: (value: string) => `public:${value}`,
    throws: () => {
      throw new Error('no key');
    },
  },
  // Files a reference must not reach: the rows that name them fail on the reference's form, not on a missing export
  'backend/key.ts': { publicKey: (value: string) => value },
  '../key.ts': { publicKey: (value: string) => value },
};
const importExport: ImportExport = async (path, exportName) => appExports[path]?.[exportName];

/** One bucket access for the api, its variables named after `key`. */
const bucketAccess = (key: string, fields: object = {}) => ({
  rights: ['read', 'write'],
  services: ['api'],
  variables: { accessKey: `${key}_KEY_ID`, secretKey: `${key}_KEY_SECRET` },
  ...fields,
});

/** Declares the app's buckets, replacing any. */
const withBuckets = (buckets: object) => (f: File) => Object.assign(f, { buckets });

/** Declares one login of the app's on the database, its fields changed by `fields`. */
const withLogin =
  (name: string, fields: object = {}) =>
  (f: File) =>
    Object.assign(f.database, { logins: { [name]: { level: 'readwrite', variable: 'DATABASE_URL_TELEMETRY', services: ['api'], ...fields } } });

/** Both stages, the file's then the app's, for the production `APP_MODE` unless one is given. */
const resolveWith = async (edit: (file: File, appConfig: AppConfig) => void = () => {}, mode = 'production') => {
  const file = baseFile();
  const appConfig = baseAppConfig();
  edit(file, appConfig);
  const files = resolveFile(file, importExport);
  return { ...files, ...(await resolveApp(files, appConfig, mode, importExport)) };
};

describe('the description rejects', () => {
  const cases: [rejection: string, keyPath: string, edit: (file: File, appConfig: AppConfig) => void][] = [
    ['an unknown key', 'services.api.colour', (f) => Object.assign(f.services.api, { colour: 'red' })],
    ['a service without a port', 'services.bg-jobs.port', (f) => Object.assign(f.services['bg-jobs'], { port: undefined })],
    ['a port appConfig gives another', 'services.api.port', (_f, c) => Object.assign(c.services.api, { port: 4100 })],
    ['an internal port appConfig gives another', 'services.api.internalPort', (_f, c) => Object.assign(c.services.api, { internalPort: 4105 })],
    ['a path the file states', 'services.api.pathPrefix', (f) => Object.assign(f.services.api, { pathPrefix: '/api' })],
    ['a path route without a public URL', 'services.api.lbRoute', (_f, c) => delete c.services.api.publicUrl],
    // The load balancer matches the raw start of a request's path
    [
      'a path route appConfig serves under two segments',
      'services.api.lbRoute',
      (_f, c) => Object.assign(c.services.api, { publicUrl: 'https://www.example.com/api/v1' }),
    ],
    [
      'a path route under the path of another',
      'services.bg-jobs.lbRoute',
      (f, c) => {
        Object.assign(f.services['bg-jobs'], { lbRoute: 'path' });
        Object.assign(c.services, { 'bg-jobs': { port: 4006, publicUrl: 'https://www.example.com/api' } });
      },
    ],
    [
      'rotatable without generation: random',
      'runtimeSecrets.MAIL_API_KEY.rotatable',
      (f) => Object.assign(f.runtimeSecrets.MAIL_API_KEY, { rotatable: true }),
    ],
    [
      'rotatable: list without generation: random',
      'runtimeSecrets.MAIL_API_KEY.rotatable',
      (f) => Object.assign(f.runtimeSecrets.MAIL_API_KEY, { rotatable: 'list' }),
    ],
    [
      'a rotatable that is another word',
      'runtimeSecrets.SIGNING_KEY.rotatable',
      (f) => Object.assign(f.runtimeSecrets.SIGNING_KEY, { rotatable: 'lists' }),
    ],
    [
      'secret on a value the engine makes',
      'runtimeSecrets.SIGNING_KEY.secret',
      (f) => Object.assign(f.runtimeSecrets.SIGNING_KEY, { secret: false }),
    ],
    [
      'derivedFrom naming an unknown variable',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.secret',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'MISSING_KEY', with: 'shared/key.ts#publicKey' } }),
    ],
    [
      'a reference that leaves the app root',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.with',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'SIGNING_KEY', with: 'shared/../../key.ts#publicKey' } }),
    ],
    [
      'an export that is no function',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.with',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'SIGNING_KEY', with: 'shared/csp.ts#plain' } }),
    ],
    [
      'headers on a service that is not the proxy',
      'services.api.headers',
      (f) => Object.assign(f.services.api, { headers: 'shared/csp.ts#headers' }),
    ],
    ['the proxy without headers', 'services.web.headers', (f) => delete f.services.web.headers],
    ['a stores key, which database replaced', 'stores', (f) => Object.assign(f, { stores: { primary: { kind: 'postgres-managed' } } })],
    ["a login named as an engine role's SQL role", 'database.logins.runtime_role', withLogin('runtime_role')],
    ["a login named as an engine role's password key", 'database.logins.admin', withLogin('admin')],
    ['a login for an unknown service', 'database.logins.telemetry_writer.services.0', withLogin('telemetry_writer', { services: ['ingest'] })],
    [
      'a login on a variable runtimeSecrets declares',
      'database.logins.telemetry_writer.variable',
      withLogin('telemetry_writer', { variable: 'MAIL_API_KEY' }),
    ],
    [
      "a login on an engine connection string's variable",
      'database.logins.telemetry_writer.variable',
      withLogin('telemetry_writer', { variable: 'DATABASE_URL' }),
    ],
    [
      'assign naming an unknown variable',
      'managedKeys.ai.assign.secretKey',
      (f) => Object.assign(f.managedKeys.ai.assign, { secretKey: 'MISSING_KEY' }),
    ],
    [
      'two secrets with one stored name',
      'runtimeSecrets.MAIL_API_KEY.secretName',
      (f) => Object.assign(f.runtimeSecrets.MAIL_API_KEY, { secretName: 'signing-key' }),
    ],
    [
      "the repository read key's stored name",
      'runtimeSecrets.MAIL_API_KEY.secretName',
      (f) => Object.assign(f.runtimeSecrets.MAIL_API_KEY, { secretName: 'repository-read-key' }),
    ],
    [
      "the uploads key's stored name",
      'runtimeSecrets.MAIL_API_KEY.secretName',
      (f) => Object.assign(f.runtimeSecrets.MAIL_API_KEY, { secretName: 'uploads-access-key' }),
    ],
    ['a generated secret without its stored name', 'runtimeSecrets.SIGNING_KEY.secretName', (f) => delete f.runtimeSecrets.SIGNING_KEY.secretName],
    ['a secret that names no service and no image', 'runtimeSecrets.MAIL_API_KEY', (f) => delete f.runtimeSecrets.MAIL_API_KEY.services],
    [
      'an image no service builds, as one that reuses another',
      'runtimeSecrets.SIGNING_KEY.images.0',
      (f) => Object.assign(f.runtimeSecrets.SIGNING_KEY, { images: ['bg-jobs'] }),
    ],
    // A key holding a line break would add a key of its own to the rendered Compose file
    [
      'an env key that is no variable name',
      'services.api.env."X\\nprivileged: true"',
      (f) => Object.assign(f.services.api, { env: { 'X\nprivileged: true': 'x' } }),
    ],
    [
      'a release env key that is no variable name',
      'services.api.release.env.debug',
      (f) => Object.assign(f.services.api, { release: { env: { debug: '1' } } }),
    ],
    ['a per-process entry that is no variable name', 'perProcessEnv.1', (f) => f.perProcessEnv.push('service')],
    [
      'a runtime secret keyed by no variable name',
      'runtimeSecrets.mail-key',
      (f) => Object.assign(f.runtimeSecrets, { 'mail-key': { description: 'Mail', services: ['api'] } }),
    ],
    [
      "an env key that is a runtime secret's variable",
      'services.api.env.MAIL_API_KEY',
      (f) => Object.assign(f.services.api, { env: { MAIL_API_KEY: 'k' } }),
    ],
    [
      "a release env key that is a store's secret variable",
      'services.api.release.env.DATABASE_URL',
      (f) => Object.assign(f.services.api, { release: { env: { DATABASE_URL: 'postgres://elsewhere' } } }),
    ],
    [
      "a dockerfile naming the engine's proxy by its path",
      'services.api.dockerfile',
      (f) => Object.assign(f.services.api, { dockerfile: '/engine-assets/caddy/Dockerfile' }),
    ],
    [
      'a header value holding a Caddy placeholder',
      'services.web.headers: csp',
      (f) => Object.assign(f.services.web, { headers: 'shared/csp.ts#placeholder' }),
    ],
    [
      'a derivation that throws on the probe input',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.with',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'SIGNING_KEY', with: 'shared/key.ts#throws' } }),
    ],
    // The engine image copies shared/ and cella/infra/ alone: infra/ is a folder of the old layout
    [
      'a reference outside shared/ and cella/infra/',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.with',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'SIGNING_KEY', with: 'infra/key.ts#publicKey' } }),
    ],
    // The form passes the schema's pattern: the normalized path leaves shared/
    [
      'a reference that leaves shared/ through ..',
      'runtimeSecrets.PUBLIC_KEY.derivedFrom.with',
      (f) => Object.assign(f.runtimeSecrets.PUBLIC_KEY, { derivedFrom: { secret: 'SIGNING_KEY', with: 'shared/../backend/key.ts#publicKey' } }),
    ],
    // zod drops a record entry keyed __proto__, which the file still shows, and keeps one keyed constructor, which a lookup reads wrong
    ['a key named __proto__', 'services.__proto__', (f) => Object.defineProperty(f.services, '__proto__', { value: service, enumerable: true })],
    ['a key named constructor', 'services.constructor', (f) => Object.assign(f.services, { constructor: { ...service, port: 4010 } })],
    [
      "a slug ending in a release companion's suffix",
      'services.api-release',
      (f) => Object.assign(f.services, { 'api-release': { ...service, port: 4010 } }),
    ],
    ["the slug of the engine's agent", 'services.agent', (f) => Object.assign(f.services, { agent: { ...service, port: 4010 } })],
    // A build deletes every machine whose name starts with <prefix>-builder-
    ['a slug of the builder machines', 'services.builder-cache', (f) => Object.assign(f.services, { 'builder-cache': { ...service, port: 4010 } })],
    ["the slug of the builder's security group", 'services.compute', (f) => Object.assign(f.services, { compute: { ...service, port: 4010 } })],
    ['the slug of a bake group', 'services.services', (f) => Object.assign(f.services, { services: { ...service, port: 4010 } })],
    [
      "a slug ending in an internal pool's suffix",
      'services.api-internal',
      (f) => Object.assign(f.services, { 'api-internal': { ...service, port: 4010 } }),
    ],
    // The load balancer names the backend's resources api-*, and the default route's DNS record and certificate after its base name
    ["the slug the backend's resources are created under", 'services.api', (f) => Object.assign(f.services, { backend: { ...service, port: 4010 } })],
    ['apex on the default route', 'services.apex', (f) => Object.assign(f.services, { apex: { ...service, port: 4010, lbRoute: 'default' } })],
    ["a managed key's suffix of an engine principal", 'managedKeys.ai.suffix', (f) => Object.assign(f.managedKeys.ai, { suffix: 'ci-deploy' })],
    // On the single-process host the static env file serves every container: a binding there would move the proxy's origin
    ["an env key the engine's proxy takes", 'services.api.env.ORIGIN_HOST', (f) => Object.assign(f.services.api, { env: { ORIGIN_HOST: 'x' } })],
    ["an env key of the agent's", 'services.api.env.AGENT_DIR', (f) => Object.assign(f.services.api, { env: { AGENT_DIR: '/tmp' } })],
    [
      "a release env key of a service's release tag",
      'services.api.release.env.WEB_TAG',
      (f) => Object.assign(f.services.api, { release: { env: { WEB_TAG: 'old' } } }),
    ],
    // Compose would interpolate it from the static env file
    ['a Compose placeholder in an env value', 'services.api.env.WEB_URL', (f) => Object.assign(f.services.api, { env: { WEB_URL: '${WEB_URL}' } })],
    // The static env file cuts an unquoted value at a # after whitespace
    ['a # after whitespace in an env value', 'services.api.env.NOTE', (f) => Object.assign(f.services.api, { env: { NOTE: 'a #b' } })],
    [
      'a # after whitespace in a header value',
      'services.web.headers: permissionsPolicy',
      (f) => Object.assign(f.services.web, { headers: 'shared/csp.ts#commented' }),
    ],
    // The builder would bake from outside the checkout
    [
      'a dockerfile path with a .. segment',
      'services.api.dockerfile',
      (f) => Object.assign(f.services.api, { dockerfile: 'docker/../../Dockerfile' }),
    ],
    [
      'a default stored name that is no kebab-case name',
      'runtimeSecrets.MAIL__KEY.secretName',
      (f) => Object.assign(f.runtimeSecrets, { MAIL__KEY: { description: 'Mail', services: ['api'] } }),
    ],
    // Its path would fall to the proxy
    [
      'a service appConfig serves under a path, without lbRoute: path',
      'services.bg-jobs.lbRoute',
      (_f, c) => Object.assign(c.services, { 'bg-jobs': { port: 4006, publicUrl: 'https://www.example.com/jobs' } }),
    ],
    [
      'a managed key suffix an app bucket access takes',
      'managedKeys.ai.suffix',
      (f) => Object.assign(f.managedKeys.ai, { suffix: 'bucket-ingest-jobs' }),
    ],
    ['a bucket id a bucket name cannot end in', 'buckets.ingest-', withBuckets({ 'ingest-': { access: {} } })],
    ["a bucket id of one of the engine's buckets", 'buckets.boot-diag', withBuckets({ 'boot-diag': { access: {} } })],
    [
      'more accesses than a bucket policy has statements for',
      'buckets.ingest.access',
      withBuckets({ ingest: { access: Object.fromEntries([...'abcdefghij'].map((name) => [name, bucketAccess(name.toUpperCase())])) } }),
    ],
    [
      'an access for an unknown service',
      'buckets.ingest.access.jobs.services.0',
      withBuckets({ ingest: { access: { jobs: bucketAccess('JOBS', { services: ['ingest'] }) } } }),
    ],
    [
      'an access key on a variable runtimeSecrets declares',
      'buckets.ingest.access.jobs.variables.accessKey',
      withBuckets({ ingest: { access: { jobs: bucketAccess('JOBS', { variables: { accessKey: 'MAIL_API_KEY', secretKey: 'K' } }) } } }),
    ],
    [
      "a bucket path on a login's variable",
      'buckets.ingest.path.variable',
      (f) => {
        withLogin('telemetry_writer')(f);
        withBuckets({ ingest: { path: { variable: 'DATABASE_URL_TELEMETRY', services: ['api'] }, access: {} } })(f);
      },
    ],
    [
      'two accesses whose names make one application',
      'buckets.a.access.b-c',
      withBuckets({ 'a-b': { access: { c: bucketAccess('ONE') } }, a: { access: { 'b-c': bucketAccess('TWO') } } }),
    ],
    ['a bucket name over 63 characters', `buckets.${'x'.repeat(60)}`, withBuckets({ ['x'.repeat(60)]: { access: {} } })],
    [
      'an access whose IAM policy name passes 64 characters',
      `buckets.ingest.access.${'a'.repeat(40)}`,
      withBuckets({ ingest: { access: { ['a'.repeat(40)]: bucketAccess('LONG') } } }),
    ],
  ];

  it.each(cases)('%s at %s', async (_rejection, keyPath, edit) => {
    await expect(resolveWith(edit)).rejects.toThrow(`: ${keyPath}: `);
  });

  it('a variable whose id every JavaScript object has', async () => {
    const edit = (f: File) => Object.assign(f.runtimeSecrets, { TO_STRING: { description: 'Text', services: ['api'] } });
    await expect(resolveWith(edit)).rejects.toThrow("runtimeSecrets.TO_STRING: gives the id 'toString', a member every JavaScript object has");
  });

  it("an appConfig of another mode than APP_MODE's", async () => {
    await expect(resolveWith(undefined, 'staging')).rejects.toThrow("appConfig: mode 'production' loaded where APP_MODE is 'staging'");
  });
});

describe('the app stage reads appConfig', () => {
  it('the API URL under its former name backendUrl', async () => {
    const { apiUrl, ...appConfig } = baseAppConfig();
    const { engineConfig } = await resolveApp(
      resolveFile(baseFile(), importExport),
      { ...appConfig, backendUrl: apiUrl },
      'production',
      importExport,
    );
    expect(engineConfig.apiUrl).toBe(apiUrl);
  });

  it("each path route's path from its URL, and none for the default route", async () => {
    const { pathPrefixes } = await resolveWith();
    expect([...pathPrefixes]).toEqual([['api', '/api']]);
  });
});

describe('the description defaults', async () => {
  const { appServices, runtimeSecretsConfig, proxyHeaders } = await resolveWith();
  const { derivedFrom, ...derived } = runtimeSecretsConfig.publicKey;
  const listed = await resolveWith((f) => Object.assign(f.runtimeSecrets.SIGNING_KEY, { rotatable: 'list' }));

  const cases: [fact: string, actual: unknown, expected: unknown][] = [
    ['the image of a service that builds its own', appServices.api.image, '${REGISTRY}/api:${API_TAG:-latest}'],
    ['the image of a service that reuses another', appServices['bg-jobs'].image, '${REGISTRY}/api:${BG_JOBS_TAG:-latest}'],
    ['the stored name', runtimeSecretsConfig.mailApiKey.secretName, 'mail-api-key'],
    ['the id', Object.keys(runtimeSecretsConfig), ['signingKey', 'publicKey', 'mailApiKey']],
    ['the services of a secret by image, one that reuses the image included', runtimeSecretsConfig.signingKey.services, ['api', 'bg-jobs']],
    [
      'a generated secret',
      runtimeSecretsConfig.signingKey,
      expect.objectContaining({ valueSource: 'engine', generation: 'random', required: true, rotatable: true }),
    ],
    ['a generated list of keys', listed.runtimeSecretsConfig.signingKey, expect.objectContaining({ generation: 'random', rotatable: 'list' })],
    ['a derived secret', derived, expect.objectContaining({ valueSource: 'engine', generation: 'manual', required: true })],
    ['its derivation', { secretId: derivedFrom?.secretId, value: await derivedFrom?.derive('k') }, { secretId: 'signingKey', value: 'public:k' }],
    ['the proxy header values', proxyHeaders, appExports['shared/csp.ts']?.headers],
    [
      'an operator secret',
      runtimeSecretsConfig.mailApiKey,
      expect.objectContaining({ valueSource: 'operator', generation: 'manual', required: false }),
    ],
  ];

  it.each(cases)('%s', (_fact, actual, expected) => {
    expect(actual).toEqual(expected);
  });
});
