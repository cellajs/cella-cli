<!-- review:unreviewed -->
# Page editor

The page editor changes the text of an app's Markdown and MDX pages from the page itself, on the Vite dev server. You
read a page in the browser, hold ⌥ (Alt) and click a paragraph, heading, list or table cell, and type. Leaving the text
writes that block to the file it came from: the page's own file or a document the page imports.

A plain click does what the page does, so links keep working. While the key is held and no text is open, every text
the editor opens gets an outline. A hint tells how to open a text until you have done it once. On a Linux desktop that
moves a window with Alt and a drag, the click may not reach the page.

## Adding it to an app

`pageEditor()` returns a remark plugin, which marks each text with its place in its source file, and a Vite plugin,
which serves the editor to the page and writes the saves.

```ts
import { pageEditor } from '@cellajs/cli/page-editor';
import { createProcessor } from '@mdx-js/mdx';

const syntaxPlugins = [remarkFrontmatter, remarkGfm];
const editor = pageEditor({ repoRoot, routeOf, createProcessor, syntaxPlugins });

mdx({ remarkPlugins: [...syntaxPlugins, editor.remarkPlugin, ...pluginsThatChangeTheTree] });
defineConfig({ plugins: [editor.vitePlugin] });
```

- `routeOf` takes a file's path from the repository and returns the route of the page that shows it. A file it returns
  `undefined` for stays closed, such as a changelog a release tool writes.
- `createProcessor` and `syntaxPlugins` are the app's own: the editor reads a file with the parser that renders it.
- The remark plugin goes after the syntax plugins and before any plugin that changes the tree.

Both plugins work on the dev server alone: a build marks no text and holds none of the editor. The template adds the
editor only in development and only with `VITE_PAGE_EDITOR=true` in `frontend/.env`.

## What a save does

The file is the only stored copy. A save compares the block as it was opened, as it was left and as it is on disk now.
Changes to different lines both stay. When both changed the same text, nothing is written and the page shows the two
versions to pick from.

Every save is read back first. It is rejected when Markdown would not hold the text as typed, or when anything else in
the file would change. A save shows where it went, with an Undo, and names the links that pointed at a heading whose
text changed.

While a text holds a change, the page holds back Vite's updates and reloads, and they run once the text is left. A text
without a change closes for them.

## What stays closed

The editor opens paragraphs, headings, lists and table cells. Code blocks and text with an image or JSX in it stay
closed: those change in the source file. A file with Windows line endings or a byte order mark stays closed too: the
editor writes neither.

## Who can write

The editor's endpoints respond only to the app's own page, open at a `localhost` address on the machine that runs the
dev server. A request from another site is rejected, and so is one from another machine when the dev server listens on
the network, and one that came through a tunnel or a proxy. A path outside the repository, or a file no page shows, is
rejected too. An app's own dev endpoint that writes source files can take the same check, `requireOwnPage`.
