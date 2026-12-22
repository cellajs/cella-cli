// review:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { castRules } from './cast-rules';

const found = (source: string, file = 'frontend/src/modules/example/example.tsx') => check(castRules, file, source).map(({ rule }) => rule);

const cases: { rule: string; file?: string; reported: string[]; passing: string[] }[] = [
  {
    rule: 'json-parse-cast',
    reported: ["const a = JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8')) as Config;", 'const b = JSON.parse(\n  text,\n) as Row[];'],
    passing: ['const a: unknown = JSON.parse(text);', '// JSON.parse(text) as Config', "const s = 'JSON.parse(text) as Config';"],
  },
  {
    rule: 'record-cast',
    reported: ['const r = value as Record<string, unknown>;'],
    passing: ['const r: Record<string, unknown> = {};', 'const m = value as Record<string, number>;'],
  },
  {
    rule: 'css-properties-cast',
    reported: ["<div style={{ '--x': 1 } as CSSProperties} />", "const s = { '--y': 2 } as React.CSSProperties;"],
    passing: ["const s: CSSProperties = { color: 'red' };"],
  },
  {
    rule: 'object-keys-cast',
    reported: ['const k = Object.keys(map) as Key[];', 'const e = Object.entries(map) as [Key, number][];'],
    passing: ['const k = objectKeys(map);', 'const v = Object.values(map) as number[];'],
  },
  {
    rule: 'i18n-key-cast',
    reported: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture line is TSX source holding a template literal
      '<Trans i18nKey={`c:${key}` as never} />',
      '<Trans t={t} i18nKey={key as never} values={{ n }} />',
    ],
    passing: ['<KeyedTrans i18nKey={key} />'],
  },
  {
    rule: 'test-cast',
    file: 'frontend/src/modules/example/example.test.tsx',
    reported: [
      'const user = { id: 1 } as never;',
      'const row = mock as unknown as Row;',
      '// Seeded rows\n\nconst row = {\n  id: 1,\n} as unknown as Row;',
      'const body = (await res.json()) as HealthResponse;',
      'const rows = res.json() as Promise<Row[]>;',
    ],
    passing: [
      '// The mock leaves out the relations\nconst row = mock as unknown as Row;',
      '// The mock leaves out the relations\nconst row = {\n  id: 1,\n} as unknown as Row;',
      'const user = {} as never; // read for its id alone',
      '<p>Saved as never before</p>',
      'const body = zHealthResponse.parse(await res.json());',
      '// The launch route has no zod.gen schema\nconst body = (await res.json()) as Launch;',
    ],
  },
  {
    rule: 'keyof-object-cast',
    reported: ['target[key as keyof object];'],
    passing: ['target[key as keyof typeof target];'],
  },
];

describe('cast rules', () => {
  it.each(cases)('$rule reports the cast in code, never in a comment or a string', ({ rule, file, reported, passing }) => {
    for (const source of reported) expect(found(source, file), source).toEqual([rule]);
    for (const source of passing) expect(found(source, file), source).toEqual([]);
  });

  it('skips the files that define a replacement and alignments, and reads a test cast in test files alone', () => {
    expect(found('const r = value as Record<string, unknown>;', 'shared/src/utils/as-record.ts')).toEqual([]);
    expect(found('const k = Object.keys(map) as Key[];', 'cella/alignments/x/codemod.ts')).toEqual([]);
    expect(found('const user = {} as never;', 'backend/src/modules/example/example.ts')).toEqual([]);
    expect(found('const user = {} as never;', 'backend/tests/fixtures.ts')).toEqual(['test-cast']);
  });

  it('leaves a parsed fixture to a test, a story and a build script', () => {
    const parsed = 'const a = JSON.parse(text) as Config;';
    for (const file of ['backend/tests/health.test.ts', 'frontend/src/modules/example/stories/example.stories.tsx', 'frontend/vite/index-html.ts']) {
      expect(found(parsed, file), file).toEqual([]);
    }
    const record = 'const r = body as Record<string, unknown>;';
    expect(found(record, 'backend/tests/request-id.test.ts')).toEqual([]);
    expect(found(record, 'shared/scripts/write-config.ts')).toEqual(['record-cast']);
  });
});
