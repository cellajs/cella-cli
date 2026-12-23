// review:unreviewed

import { readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Root } from 'mdast';
import type { Plugin } from 'vite';
import { type OpenedBlock, openRequestSchema, type SaveResponse, saveRequestSchema, type UndoResponse, undoRequestSchema } from './blocks';
import { linksToAnchor } from './server/links';
import { fileOfRef, findBlock, formatOf, type ParsePage, remarkDocBlocks } from './server/markdown';
import { saveEdit, undoEdit } from './server/save';

export interface PageEditorOptions<TSyntaxPlugins> {
  /** Absolute path of the repository: a file is named by its path from there. */
  repoRoot: string;
  /** The route of the page that shows a file. Undefined for a file the editor leaves alone: one no page shows, or one a tool writes, such as a changelog. */
  routeOf: (file: string) => string | undefined;
  /** `createProcessor` of the app's `@mdx-js/mdx`: the editor reads a page with the MDX that renders it. */
  createProcessor: (options: { format: 'md' | 'mdx'; remarkPlugins: TSyntaxPlugins }) => { parse: (source: string) => Root };
  /** The remark plugins that decide how a page parses, such as front matter and GFM. */
  syntaxPlugins: TSyntaxPlugins;
}

export interface PageEditor {
  /** Goes after the syntax plugins and before any plugin that changes the tree: a block's place is that of its source file. */
  remarkPlugin: () => (tree: Root, file: { path?: string; value: unknown }) => void;
  vitePlugin: Plugin;
}

const moduleId = 'virtual:page-editor';

const loopbackAddresses = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

const loopbackHostnames = ['localhost', '127.0.0.1', '[::1]'];

/**
 * @throws for a request that came through a tunnel or a proxy, which passes anyone's request on from this machine, for one
 * from another machine, and for one from another site: only the app's own page sends JSON from the same origin.
 */
export function requireOwnPage({ headers, socket }: Pick<IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }) {
  const hostname = URL.parse(`http://${headers.host ?? headers[':authority']}`)?.hostname ?? '';
  const isForwarded = Object.keys(headers).some((name) => name === 'forwarded' || name.startsWith('x-forwarded-'));
  if (!(loopbackHostnames.includes(hostname) || hostname.endsWith('.localhost')) || isForwarded) {
    throw new Error('Pages are edited at a localhost address of the dev server, not through a tunnel or a proxy');
  }
  if (!loopbackAddresses.includes(socket.remoteAddress ?? '')) throw new Error('Pages are edited on the machine that runs the dev server');
  const isOwnPage = headers['sec-fetch-site'] === 'same-origin' && !!headers['content-type']?.startsWith('application/json');
  if (!isOwnPage) throw new Error('Pages are edited from the app itself');
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    // Decodes across chunks: a character can span two of them
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** Saves of which the replaced text is kept: each holds two copies of a file. */
const maxUndos = 20;

/**
 * The in-page editor of an app's Markdown and MDX pages, for its Vite dev server: hold ⌥ (Alt) and click a text of a
 * rendered page to edit it in place, and leaving it writes that block to its source file.
 */
export function pageEditor<TSyntaxPlugins>({ repoRoot, routeOf, createProcessor, syntaxPlugins }: PageEditorOptions<TSyntaxPlugins>): PageEditor {
  const processors = {
    md: createProcessor({ format: 'md', remarkPlugins: syntaxPlugins }),
    mdx: createProcessor({ format: 'mdx', remarkPlugins: syntaxPlugins }),
  };
  const parse: ParsePage = (file, source) => processors[formatOf(file)].parse(source);

  // A build marks no text, however an app adds the remark plugin
  let isServing = false;

  /** The text before and after each save, by its version. */
  const undos = new Map<string, { file: string; previous: string; next: string }>();

  /** @throws for a path outside the repository and for a file no page shows. */
  const sourceOf = (file: string): { filePath: string; route: string } => {
    const filePath = path.resolve(repoRoot, file);
    const route = filePath.startsWith(repoRoot + path.sep) ? routeOf(path.relative(repoRoot, filePath).replaceAll(path.sep, '/')) : undefined;
    if (!route) throw new Error(`Not a page file: ${file}`);
    return { filePath, route };
  };

  /** @throws for a file the editor would damage: it writes `\n` line ends and no byte order mark. */
  const readPage = (file: string, filePath: string): string => {
    const source = readFileSync(filePath, 'utf8');
    if (/^\uFEFF|\r/.test(source)) throw new Error(`${file} has Windows line endings or a byte order mark, which the editor cannot write`);
    return source;
  };

  const openBlock = (body: unknown): OpenedBlock => {
    const { ref } = openRequestSchema.parse(body);
    const file = fileOfRef(ref);
    if (!file) throw new Error('Not a page block');
    const base = readPage(file, sourceOf(file).filePath);
    const found = findBlock(parse, ref, base);
    if (!found) throw new Error(`This text just changed in ${file}. Try again once the page shows it.`);
    return { target: { file, base, start: found.start, end: found.end }, block: found.block };
  };

  const saveBlocks = (body: unknown): SaveResponse => {
    const request = saveRequestSchema.parse(body);
    const { file } = request.target;
    const { filePath, route } = sourceOf(file);
    const links = (anchor: string) => linksToAnchor(repoRoot, file, anchor, route);
    let previous = readPage(file, filePath);
    let { response, next } = saveEdit(parse, previous, request, links);
    // Working a save out takes a while, in which another writer can save the file: theirs is then merged too
    while (readFileSync(filePath, 'utf8') !== previous) {
      previous = readPage(file, filePath);
      ({ response, next } = saveEdit(parse, previous, request, links));
    }
    if (response.status === 'saved' && next !== undefined) {
      writeFileSync(filePath, next, 'utf8');
      undos.set(response.version, { file, previous, next });
      const [oldest] = undos.keys();
      if (undos.size > maxUndos && oldest) undos.delete(oldest);
    }
    return response;
  };

  const undoSave = (body: unknown): UndoResponse => {
    const { version } = undoRequestSchema.parse(body);
    const undo = undos.get(version);
    if (!undo) throw new Error('The dev server no longer holds the text from before this save');
    const { filePath } = sourceOf(undo.file);
    writeFileSync(filePath, undoEdit(readFileSync(filePath, 'utf8'), undo.previous, undo.next), 'utf8');
    undos.delete(version);
    return { file: undo.file };
  };

  const vitePlugin: Plugin = {
    name: 'page-editor',
    apply: 'serve',
    resolveId: (id) => (id === moduleId ? `\0${moduleId}` : undefined),
    // The browser script is built beside this file, with its packages in it
    load: (id) => (id === `\0${moduleId}` ? readFileSync(new URL('./page-editor-client.js', import.meta.url), 'utf8') : undefined),
    transformIndexHtml: {
      // Before Vite's own transform, which resolves the import
      order: 'pre',
      handler: () => [{ tag: 'script', attrs: { type: 'module' }, children: `import '${moduleId}';`, injectTo: 'body' }],
    },
    configureServer(server) {
      isServing = true;
      const handleRoute = (route: string, handle: (body: unknown) => object) => {
        server.middlewares.use(`/__page-editor/${route}`, async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
          if (req.method !== 'POST') return next();
          let status = 200;
          let result: object;
          try {
            requireOwnPage(req);
            const body: unknown = JSON.parse(await readBody(req));
            result = handle(body);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            server.config.logger.error(`[page-editor] ${message}`);
            status = 400;
            result = { error: message };
          }
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(result));
        });
      };
      handleRoute('open', openBlock);
      handleRoute('save', saveBlocks);
      handleRoute('undo', undoSave);
    },
  };

  return { remarkPlugin: () => remarkDocBlocks(repoRoot, (file) => isServing && routeOf(file) !== undefined), vitePlugin };
}
