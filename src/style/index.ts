// review:unreviewed

import type { Command } from '../command';
import type { StyleOptions } from './run';

export const styleCommand: Command<StyleOptions> = {
  name: 'style',
  group: 'gate',
  description: 'the style check: terminology, docs, comments and frontend code; exits 1 on any finding',
  summary: 'check terminology, docs, comments and frontend code',
  jobs: [],
  operands: ['[paths...]', 'limit the files the in-file rules read to these repo-relative paths'],
  parse: ({ operands }) => ({ paths: operands }),
  // The rules load the TypeScript parser: only a style run imports them
  run: async (root, options) => (await import('./run')).runStyle(root, options),
};
