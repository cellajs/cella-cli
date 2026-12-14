// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { appConfigSchema as a11yConfigSchema } from '../a11y/scope';
import { appConfigSchema as testbedConfigSchema } from '../testbed';

const a11yConfig = {
  name: 'App',
  slug: 'app',
  description: 'An app',
  supportEmail: 'support@example.com',
  frontendUrl: 'http://localhost:3000',
  company: { name: 'Company' },
  languageCodes: ['en'],
  defaultLanguageCode: 'en',
};
const testbedConfig = { frontendUrl: 'http://localhost:3000', devPortOffset: 0, services: {} };

// An app on the template before a key's rename gives it under the former name
describe('an app config reader takes a renamed key under either name', () => {
  const readers = [
    ['the a11y audit', a11yConfigSchema, a11yConfig, 'enabledAuthMethods', 'enabledAuthStrategies', ['passkey', 'totp']],
    ['the testbed', testbedConfigSchema, testbedConfig, 'apiUrl', 'backendUrl', 'http://localhost:4000/api'],
  ] as const;

  it.each(readers)('%s', (_reader, schema, config, key, formerKey, value) => {
    expect(schema.parse({ ...config, [key]: value })).toMatchObject({ [key]: value });
    expect(schema.parse({ ...config, [formerKey]: value })).toMatchObject({ [key]: value });
  });
});
