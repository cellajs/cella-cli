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
  options: [['--fix', 'first rewrite the files by the rules that can settle their own findings (function-declaration, helper-order)']],
  parse: ({ operands, opts }) => ({ paths: operands, fix: opts.fix === true }),
  // The rules load the TypeScript parser: only a style run imports them
  run: async (root, options) => (await import('./run')).runStyle(root, options),
};
