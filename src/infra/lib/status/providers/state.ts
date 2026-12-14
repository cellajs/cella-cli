// review:unreviewed

import { check, installAction, probed, unlockAction } from '../check';
import type { ScalewayFacts, StatusProvider } from '../types';

/** The state bucket's presence and the lease, from the shared read. */
export const stateProvider: StatusProvider<ScalewayFacts> = {
  domain: 'state',
  gather(session) {
    return session.scalewayFacts();
  },
  evaluate(facts, session) {
    const bucket = check('state.bucket', 'State bucket');
    const lock = check('state.lock', 'Lease');
    return [
      probed(bucket, session, facts?.stateBucketExists, 'could not read the state bucket', (exists) =>
        exists ? { ...bucket.ok('present'), headline: 'state bucket' } : bucket.missing('absent; run the install to create it', installAction),
      ),
      probed(lock, session, facts?.lock, 'could not read the lease', (held) => {
        if (!held.held) return { ...lock.ok('free'), headline: 'no run in progress' };
        const who = `${held.owner ?? 'unknown'} (${held.operation ?? 'unknown op'})`;
        return held.stale
          ? lock.warn(`stale lease held by ${who}, expired ${held.expiresAt ?? '?'}`, unlockAction)
          : lock.warn(`held by ${who} since ${held.acquiredAt ?? '?'} (a run may be in progress)`);
      }),
    ];
  },
};
