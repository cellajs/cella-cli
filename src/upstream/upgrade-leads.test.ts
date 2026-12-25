// review:unreviewed

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commitAll, createRepo, exec, write } from '../../tests/helpers/test-env';
import { removedLocaleKeysStillNamed } from './upgrade-leads';

describe('removedLocaleKeysStillNamed', () => {
  // The range removed `dialog` from common.json, and every app got 12 to 80 hits on `role="dialog"` and the like
  it('finds a removed key only in its key form, with the prefix namespaces.json gives or the file name', async () => {
    const repo = createRepo('upgrade-leads-', {
      'shared/locales/namespaces.json': JSON.stringify({ c: ['common', 'common.app'] }),
      'shared/locales/en/common.json': JSON.stringify({ dialog: 'Dialog', dialogs: 'Dialogs' }),
      'shared/locales/en/about.json': JSON.stringify({ intro: 'Intro' }),
    });
    try {
      const from = exec('git rev-parse HEAD', repo);
      write(repo, {
        'shared/locales/en/common.json': JSON.stringify({ dialogs: 'Dialogs' }),
        'shared/locales/en/about.json': '{}',
        'app.tsx': [
          '<div role="dialog" aria-haspopup="dialog" />',
          "t('c:dialog.title'); t('c:dialogs'); t('abc:dialog');",
          "t('c:dialog');",
          'const dialog = open;',
          "t('about:intro');",
        ].join('\n'),
      });
      const ref = commitAll(repo, 'remove keys');
      expect(await removedLocaleKeysStillNamed(repo, from, ref, () => true)).toEqual([
        { name: 'intro', hits: [{ file: 'app.tsx', line: 5 }] },
        { name: 'dialog', hits: [{ file: 'app.tsx', line: 3 }] },
      ]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
