// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { appBucketStatements, bucketRuntimeSecrets } from './app-buckets';
import { makerOf } from './runtime-secrets';

const bucket = 'app-telemetry';
const operators = ['application_id:op', 'user_id:person'];
const statements = appBucketStatements(bucket, operators, [
  { access: 'writer', applicationId: 'w-1', rights: ['read', 'write', 'delete'] },
  { access: 'reader', applicationId: 'r-1', rights: ['read'] },
]);
const accessStatements = statements.filter(({ Sid }) => Sid !== 'OperatorAccess');

describe('an app bucket policy', () => {
  it('must not admit the public: every statement names its principals', () => {
    for (const statement of statements) expect(JSON.stringify(statement.Principal)).not.toContain('*');
  });

  it("admits the operators, whose keys apply the stack, to the bucket's configuration and objects", () => {
    expect(statements[0]).toEqual({
      Sid: 'OperatorAccess',
      Effect: 'Allow',
      Principal: { SCW: operators },
      Action: ['s3:*'],
      Resource: [bucket, `${bucket}/*`],
    });
  });

  it('must not let an access reach another application, another bucket or a bucket setting', () => {
    const objectActions = [
      's3:ListBucket',
      's3:GetObject',
      's3:PutObject',
      's3:ListBucketMultipartUploads',
      's3:ListMultipartUploadParts',
      's3:DeleteObject',
      's3:AbortMultipartUpload',
    ];
    expect(accessStatements.map(({ Principal }) => Principal)).toEqual([{ SCW: 'application_id:w-1' }, { SCW: 'application_id:r-1' }]);
    for (const { Resource, Action } of accessStatements) {
      expect(Resource).toEqual([bucket, `${bucket}/*`]);
      expect(objectActions).toEqual(expect.arrayContaining(Action));
    }
  });

  it('must not let a read access write or delete: it lists and reads alone', () => {
    expect(accessStatements[1]?.Action).toEqual(['s3:ListBucket', 's3:GetObject']);
  });
});

describe("an app bucket's runtime secrets", () => {
  it('come in declaration order, the path an apply makes first, each key half identities writes in a container of its access', () => {
    const secrets = bucketRuntimeSecrets({
      ingest: {
        versioned: false,
        path: { variable: 'INGEST_PATH', services: ['api'] },
        access: { jobs: { rights: ['read'], services: ['jobs'], variables: { accessKey: 'JOBS_KEY_ID', secretKey: 'JOBS_KEY_SECRET' } } },
      },
    });
    expect(secrets.map((secret) => `${secret.envVar}=${secret.secretName} by ${makerOf(secret)}`)).toEqual([
      'INGEST_PATH=ingest-path by apply',
      'JOBS_KEY_ID=bucket-ingest-jobs-access-key by identities',
      'JOBS_KEY_SECRET=bucket-ingest-jobs-secret-key by identities',
    ]);
  });
});
