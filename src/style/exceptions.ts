// review:unreviewed

/** What `cella style` exempts: the files and folders each rule skips, and class names no stylesheet selects. */
interface StyleExceptions {
  /** Repo-relative files and folders each rule skips, by rule id. */
  exempt: { [ruleId: string]: string[] };
  /** Class names kept as hooks with no Tailwind utility or stylesheet rule behind them. */
  markerClasses: string[];
}

/** The exceptions of the template's own code, which every app inherits; an app has none of its own. */
export const templateExceptions: StyleExceptions = {
  exempt: {
    'source-control-term': [
      // release-please copies merged commit titles verbatim, so a title with the CLI's term must not fail the release PR
      'CHANGELOG.md',
      'cella/CHANGELOG.md',
      'cella/cella.config.ts',
      // The cella-upgrade skill documents the CLI's upgrade workflow and the app-side marker, both in the CLI's term; it
      // stays byte-identical with the apps' copies, so `pnpm cella upgrade` reports it as identical
      'cella/skills/cella-upgrade/SKILL.md',
      // Alignment READMEs address app maintainers pulling template changes, whom the CLI's term describes precisely
      'cella/alignments/',
      // The CLI writes this file, and `align mark --missed` copies a maintainer's note into it word for word
      'cella/cella.alignments.json',
    ],
    'replaced-word': [
      // release-please copies merged commit titles verbatim
      'CHANGELOG.md',
      'cella/CHANGELOG.md',
      // An alignment describes a rename, the old words included
      'cella/alignments/',
      // The CLI writes this file: alignment ids and a maintainer's notes, word for word
      'cella/cella.alignments.json',
      // Applied migrations are history: databases already ran their SQL as written
      'backend/drizzle/',
      // The lockfile lists packages by their own names
      'pnpm-lock.yaml',
      // The guidelines list each replaced word beside the word to write
      'cella/AGENTS.md',
      // Dated audit decisions, kept word for word
      'cella/a11y-ledger.json',
    ],
    // The marketing site and the docs content are the template's own voice
    'product-name': ['frontend/src/modules/marketing/', 'frontend/src/content/'],
    // Agent-associated wording, skipped in cella/infra/ and in alignments, which address app maintainers
    'load-bearing': ['cella/alignments/', 'cella/infra/'],
    authoritative: ['cella/alignments/', 'cella/infra/'],
    'consequence-tail': ['cella/alignments/', 'backend/drizzle/'],
    // Alignments address an upgrade's maintainer once, skills address an agent
    'long-paragraph': ['cella/alignments/', 'cella/skills/'],
    // Palette colors that carry meaning the theme does not
    'raw-color': [
      // Syntax, HTTP method and status colors
      'frontend/src/modules/docs/',
      // Syntax colors of the code on the hero phone, an editor that stays dark in both modes
      'frontend/src/modules/marketing/about/hero-stack.tsx',
      // Device bezels and buttons take hardware colors, in the mockups and on the thumbnail page
      'frontend/src/modules/marketing/device-mockup-frame.tsx',
      'frontend/src/modules/common/thumbnail-page.tsx',
      // The hero's gradient when the app sets no theme color
      'frontend/src/modules/marketing/about/hero.tsx',
      // The fallback beside appConfig.placeholderColors, a palette by design
      'frontend/src/utils/placeholder-color-class.ts',
      // Status and category hues of the sync devtools, which only a build with __DEV_TOOLS__ shows
      'frontend/src/modules/common/devtools/',
    ],
    // Class constants a primitive's or component's contract shares across files
    'class-constant': [
      'frontend/src/modules/common/data-grid/utils/style-utils.ts',
      'frontend/src/modules/common/page/tab-nav-shell.tsx',
      'frontend/src/modules/common/resizable-panels/resizable-panels.tsx',
      'frontend/src/modules/common/row-expand-toggle.tsx',
      'frontend/src/modules/common/spotlighter/use-spotlighter.ts',
      'frontend/src/modules/docs/sidebar/docs-sidebar-section.tsx',
    ],
    // The editor's block handle moves blocks from its own menu
    'reorder-grip': ['frontend/src/modules/common/blocknote/custom-side-menu/side-menu.tsx'],
    // App-owned paths with nothing template code depends on: content, brand files and generated output. `shared/config`
    // is here too, because the config type already reports a key an app's config lacks.
    'owed-alignment': [
      'README.md',
      '.github/',
      'cella/a11y-ledger.json',
      'frontend/public/',
      'frontend/src/content',
      'frontend/src/routes/routeTree.gen.ts',
      'frontend/src/styling/gradients.app.css',
      'cella/infra/',
      'sdk/gen',
      'shared/config',
      'shared/json/',
      'shared/locales/',
    ],
  },
  markerClasses: [
    // BoardPanel state for apps whose board selects items (hasSelection), a hook for their styles
    'is-selected',
    // The backdrop of the auth, marketing and thumbnail pages, which an app's gradients.app.css styles or leaves bare
    'rich-gradient',
    'rich-veil-gradient',
    'rich-veil-background',
    'dark-gradient',
  ],
};
