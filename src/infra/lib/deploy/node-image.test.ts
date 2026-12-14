// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { rootToolchain } from '../../../utils/app';
import { repoRoot } from '../utils/paths';
import { pinnedNodeImage } from './node-image';

describe('the node images a key meets', () => {
  it('are pinned by digest at the Node the root engines.node names: a Node bump adds them', () => {
    for (const variant of ['alpine', 'bookworm', 'bookworm-slim'] as const) {
      expect(pinnedNodeImage(rootToolchain(repoRoot).nodeVersion, variant)).toMatch(
        /^docker\.io\/library\/node:[\d.]+-(alpine|bookworm|bookworm-slim)@sha256:[0-9a-f]{64}$/,
      );
    }
  });
});
