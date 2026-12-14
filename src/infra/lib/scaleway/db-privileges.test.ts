// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { postgresRoleNames } from '../stores';
import { expectedDbPrivileges } from './db-privileges';

describe('expectedDbPrivileges', () => {
  it('declares every role on the app database, and `all` for the migration role alone', () => {
    expect(expectedDbPrivileges('cella').map((p) => `${p.user}@${p.database}:${p.level}`)).toEqual([
      `${postgresRoleNames.admin}@cella:all`,
      `${postgresRoleNames.runtime}@cella:readonly`,
      `${postgresRoleNames.yjs}@cella:readonly`,
    ]);
  });
});
