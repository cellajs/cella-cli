import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { canonicalJson } from '../deploy/applied-engine';
import { errorMessage } from '../utils/errors';
import { attributed, mergeDescription, type ReplacedValue } from './merge';
import { type ImportExport, resolveFile } from './resolve';

/** The fixture app's description, which every test runs beside: the template's file of these tests. */
const template = () => parse(readFileSync('cella/infra/description.yml', 'utf8'));

const importExport: ImportExport = async () => undefined;

/** A service of the app's own, beside the template's. */
const reports = {
  port: 4010,
  startPeriod: '15s',
  replacementStrategy: 'start-first',
  reusesImageOf: 'backend',
  instanceType: 'DEV1-S',
  coHosted: true,
  env: { SERVICE: 'reports' },
};

const reportsToken = { description: 'Signs report links', required: true, services: ['reports'], group: 'Reports' };

describe('the merge', () => {
  const cases: [rule: string, template: unknown, app: unknown, merged: unknown, replaced: ReplacedValue[]][] = [
    ["without the app's file, the template's description", { b: 1, a: 2 }, undefined, { b: 1, a: 2 }, []],
    ['a file of comments alone adds nothing', { b: 1, a: 2 }, null, { b: 1, a: 2 }, []],
    ["a new key follows the template's keys", { b: 1, a: 2 }, { c: 3 }, { b: 1, a: 2, c: 3 }, []],
    [
      'a map merges key by key at any depth',
      { s: { env: { A: '1' } }, t: 1 },
      { s: { env: { B: '2' } } },
      { s: { env: { A: '1', B: '2' } }, t: 1 },
      [],
    ],
    [
      'a scalar is replaced',
      { s: { size: 'S', port: 1 } },
      { s: { size: 'M' } },
      { s: { size: 'M', port: 1 } },
      [{ path: 's.size', template: 'S', app: 'M' }],
    ],
    [
      'a scalar is replaced by a per-mode map, whole',
      { size: 'S' },
      { size: { production: 'M' } },
      { size: { production: 'M' } },
      [{ path: 'size', template: 'S', app: { production: 'M' } }],
    ],
    [
      'one mode of a per-mode map is replaced',
      { size: { production: 'S', staging: 'S' } },
      { size: { production: 'M' } },
      { size: { production: 'M', staging: 'S' } },
      [{ path: 'size.production', template: 'S', app: 'M' }],
    ],
    ['a list gains each member it lacks, at its end', { l: ['a', 'b'] }, { l: ['b', 'c', 'c'] }, { l: ['a', 'b', 'c'] }, []],
    ['a list replaces a scalar', { l: 'a' }, { l: ['a'] }, { l: ['a'] }, [{ path: 'l', template: 'a', app: ['a'] }]],
  ];

  it.each(cases)('%s', (_rule, template, app, merged, replaced) => {
    const result = mergeDescription(template, app);
    // The JSON text keeps the key order, which the runtime secrets' order in the hash follows
    expect({ text: JSON.stringify(result.description), replaced: result.replaced }).toEqual({ text: JSON.stringify(merged), replaced });
  });
});

describe('the merge refuses', () => {
  const twice = 'is declared whole here and in cella/infra/description.yml: keep one declaration, or state here only the fields this file changes';
  const cases: [refusal: string, app: unknown, message: string][] = [
    ['a file that is no map', ['reports'], '(root): '],
    // yaml defines a __proto__ key as the object's own entry
    ['a key a JavaScript object reads from its prototype', parse('services:\n  __proto__: { port: 4010 }\n'), 'services.__proto__: '],
    ['a null, which would remove a value', { services: { jobs: { env: null } } }, 'services.jobs.env: is null'],
    ['a list member that is no plain value', { processIdentityEnv: [{ name: 'REPORT' }] }, 'processIdentityEnv.0: '],
    [
      'a service the template declares, declared whole',
      { services: { jobs: { port: 4006, startPeriod: '15s', replacementStrategy: 'start-first', instanceType: 'DEV1-S' } } },
      `services.jobs: ${twice}`,
    ],
    ['a secret the template declares, declared whole', { runtimeSecrets: { ADMIN_EMAIL: reportsToken } }, `runtimeSecrets.ADMIN_EMAIL: ${twice}`],
  ];

  it.each(cases)('%s', (_refusal, app, message) => {
    expect(() => mergeDescription(template(), app)).toThrow(`cella/infra/description.app.yml: ${message}`);
  });
});

// What an app relies on when it moves its lines out of description.yml: the engine resolves the same description
it("resolves a split description as the one file holding the app's lines at their ends", () => {
  const view = (file: unknown) => {
    const registries = resolveFile(file, importExport);
    return canonicalJson({ ...registries, order: [Object.keys(registries.appServices), Object.keys(registries.runtimeSecretsConfig)] });
  };
  const single = template();
  single.services.reports = reports;
  single.services.jobs.replacementStrategy = 'start-first';
  single.runtimeSecrets.REPORTS_TOKEN = reportsToken;
  single.runtimeSecrets.COOKIE_SECRET.services.push('reports');
  single.stores.primary.secretConsumers.runtime.push('reports');
  const app = {
    services: { reports, jobs: { replacementStrategy: 'start-first' } },
    runtimeSecrets: { COOKIE_SECRET: { services: ['reports'] }, REPORTS_TOKEN: reportsToken },
    stores: { primary: { secretConsumers: { runtime: ['reports'] } } },
  };
  expect(view(mergeDescription(template(), app).description)).toBe(view(single));
});

describe('a refusal of the merged description names', () => {
  const both = 'cella/infra/description.yml and cella/infra/description.app.yml';
  const cases: [file: string, app: unknown, line: string, edit?: (file: ReturnType<typeof template>) => void][] = [
    [
      "the app's file for an entry it added",
      { services: { reports: { ...reports, port: 'one' } } },
      'cella/infra/description.app.yml: services.reports.port: ',
    ],
    [
      "the app's file for a list member it added",
      { runtimeSecrets: { COOKIE_SECRET: { services: ['nowhere'] } } },
      'cella/infra/description.app.yml: runtimeSecrets.COOKIE_SECRET.services.4: ',
    ],
    [
      "the app's file for a value it replaced",
      { services: { jobs: { replacementStrategy: 'last-first' } } },
      'cella/infra/description.app.yml: services.jobs.replacementStrategy: ',
    ],
    [
      'both files for a path that holds lines of both',
      { services: { reports: { ...reports, lbRoute: 'path', pathPrefix: '/api' } } },
      `${both}: services: `,
    ],
    [
      "the template's file for a line the app's file did not write",
      { services: { reports } },
      'cella/infra/description.yml: services.backend.port: ',
      (file) => Object.assign(file.services.backend, { port: 'one' }),
    ],
  ];

  it.each(cases)('%s', (_file, app, line, edit) => {
    const file = template();
    edit?.(file);
    const { description, written } = mergeDescription(file, app);
    let message = 'no refusal';
    try {
      resolveFile(description, importExport);
    } catch (error) {
      message = errorMessage(attributed(error, written));
    }
    expect(message.slice(0, line.length)).toBe(line);
  });
});
