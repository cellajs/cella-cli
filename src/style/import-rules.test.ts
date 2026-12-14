// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { check } from '../../tests/helpers/style-repo';
import { importExtensionRule } from './import-rules';

const terms = (source: string, file = 'shared/config/example.ts') => check([importExtensionRule], file, source).map(({ term }) => term);

describe('import-extension', () => {
  it('fails a relative import, export or import() without its extension in a file node runs', () => {
    const source = [
      "import { a } from './a';",
      "import type { B } from '../b';",
      "export * from './c';",
      "const d = await import('./d');",
      "import { e } from './e.ts';",
      "import data from '../data.json' with { type: 'json' };",
      "import { z } from 'zod';",
    ].join('\n');
    expect(terms(source)).toEqual(['./a', '../b', './c', './d']);
  });

  it('reads shared and the vite config only', () => {
    expect(terms("import { a } from './a';", 'frontend/vite/plugin.ts')).toEqual(['./a']);
    expect(terms("import { a } from './a';", 'frontend/src/modules/example/example.ts')).toEqual([]);
  });
});
