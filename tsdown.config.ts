// review:unreviewed

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Rolldown } from 'tsdown';
import { z } from 'zod';
// The build script loads this file through tsx: the schema's modules import each other without file extensions
import { descriptionSchema } from './src/infra/lib/description/schema';

const writeSchema = (file: string, schema: unknown) =>
  writeFileSync(resolve(import.meta.dirname, 'dist', file), `${JSON.stringify(schema, null, 2)}\n`);

/** The schema of the app's `description.app.yml`: an entry there states only the fields it changes. A property named `required` stays. */
const withoutRequired = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(withoutRequired);
  if (typeof node !== 'object' || node === null) return node;
  return Object.fromEntries(
    Object.entries(node).flatMap(([key, value]) => (key === 'required' && Array.isArray(value) ? [] : [[key, withoutRequired(value)]])),
  );
};

/** The license text of each package a build bundles from node_modules, which the MIT and ISC terms require beside the code. */
function bundledLicenses(fileName: string): Rolldown.Plugin {
  return {
    name: 'bundled-licenses',
    generateBundle(_, bundle) {
      const roots = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        for (const id of chunk.type === 'chunk' ? chunk.moduleIds : []) {
          const root = id.match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
          if (root) roots.add(root);
        }
      }
      const texts = [...roots].sort().map((root) => {
        const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        const file = readdirSync(root).find((entry) => /^licen[cs]e/i.test(entry));
        return `${name}@${version}\n\n${file ? readFileSync(join(root, file), 'utf8').trim() : 'no license file'}\n`;
      });
      this.emitFile({ type: 'asset', fileName, source: texts.join('\n') });
    },
  };
}

export default defineConfig([
  {
    entry: {
      index: 'src/cella-cli.ts',
      config: 'src/exports/config.ts',
      bench: 'src/exports/bench.ts',
      style: 'src/exports/style.ts',
      drive: 'src/exports/drive.ts',
      a11y: 'src/exports/a11y.ts',
      screenshots: 'src/exports/screenshots.ts',
      pentest: 'src/exports/pentest.ts',
      review: 'src/exports/review.ts',
      'page-editor': 'src/exports/page-editor.ts',
      'infra-program': 'src/infra/program.ts',
      'infra-contract': 'src/infra/contract.ts',
    },
    // The exports map names .js and .d.ts files
    fixedExtension: false,
    sourcemap: true,
    dts: true,
    // Declarations import playwright and typescript types from the app's own install. The prompts and the command line
    // parser ship inside the bundle: an app installs none of their packages
    deps: { alwaysBundle: ['commander', /^@inquirer\//], dts: { neverBundle: true } },
    // An unresolved import only warns, and the bundle then crashes at start
    failOnWarn: true,
    plugins: [bundledLicenses('bundled-licenses.txt')],
    // TypeScript 7 emits the declarations, and the dts plugin warns on every build that its API is new
    suppressWarnings: 'TypeScript Go is experimental',
    // The engine's build files, which the apply and the builder read beside the bundle (lib/utils/paths.ts)
    copy: [
      { from: 'src/infra/Dockerfile', to: 'dist/infra-assets' },
      { from: ['src/infra/agent/Dockerfile', 'src/infra/agent/docker.asc'], to: 'dist/infra-assets/agent' },
      { from: ['src/infra/caddy/Dockerfile', 'src/infra/caddy/Caddyfile'], to: 'dist/infra-assets/caddy' },
    ],
    // The JSON Schemas an app's editor validates cella/infra/description.yml and description.app.yml with, which their first line names
    onSuccess: () => {
      const schema = z.toJSONSchema(descriptionSchema);
      writeSchema('infra-description.schema.json', schema);
      writeSchema('infra-description-app.schema.json', withoutRequired(schema));
    },
  },
  {
    // The page editor's browser script: one file with its packages in it, which its Vite plugin serves to the app's pages
    entry: { 'page-editor-client': 'src/page-editor/client/main.ts' },
    platform: 'browser',
    // The browsers that have what the script uses
    target: ['chrome120', 'firefox121', 'safari17.4'],
    fixedExtension: false,
    deps: { alwaysBundle: [/./] },
    plugins: [bundledLicenses('page-editor-client-licenses.txt')],
    minify: true,
    clean: false,
    dts: false,
    sourcemap: false,
    failOnWarn: true,
  },
  {
    // The agent every machine runs: one CommonJS file its image copies, with no dependency to install
    entry: { entry: 'src/infra/agent/src/entry.ts' },
    outDir: 'dist/infra-assets/agent',
    format: 'cjs',
    platform: 'node',
    clean: false,
    dts: false,
    sourcemap: false,
    // The launcher on every machine runs agent.cjs: tsdown's advice to build ESM is a warning here, not a fault
    failOnWarn: false,
  },
]);
