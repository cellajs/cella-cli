<!-- review:unreviewed -->
# @cellajs/cli

CLI to ease development & deployment of web apps using [cella](https://github.com/cellajs/cella). 

## Usage

From repo root, run `pnpm cella` for a menu of commands. Or directly include command: `pnpm cella upgrade`. More info: `pnpm cella <command> --help`

The CLI runs on macOS and Linux with Node 26 or later. It assumes it can call `git` and `pnpm`.

| Group | Command | What it does |
|-------|---------|--------------|
| Develop | `testbed` | A throwaway copy of the app on its own seeded database and ports, beside `pnpm dev` |
| | `bench` | Load-test your local app using scenarios in your repo |
| | `a11y` | Audit app against WCAG 2.2 AA and keep conformance ledger |
| | `shoot` | Shoot marketing screenshots |
| | `brand` | Write branding CSS, config values, logo components and images |
| | `i18n` | Translation status, unused keys and renames |
| | `stats` | Count files and LOC in repo or in specific branch |
| Security | `audit` | A pnpm audit with a better dx |
| | `pentest` | Scan a throwaway testbed using an access probe, Nuclei and ZAP, and the workflows with zizmor |
| Operate | `infra` | Install, apply and deploy the app's environments on Scaleway: [src/infra](src/infra/README.md) |
| Upstream | `analyze` | A dry run of the next upgrade |
| | `upgrade` | Merge upstream onto a fresh branch and open a squash-merge PR |
| | `align` | The upstream alignments this app has not handled yet |
| | `adopt` | Pull and adopt changes from local forks |
| Gate | `style` | The style check: terminology, docs, comments and frontend code |

## Testbed

`pnpm testbed` starts a complete copy of the app on a database and ports of its own. The database is seeded once and migrated on every start, and ctrl-c stops it
all. It needs Docker and a `db_testbed` service in `backend/compose.yaml`. Its API skips the checks development runs on every response, as production does.

`pnpm testbed -- <command>` runs a command against a testbed, with its ports and database URLs in the environment.
`pnpm testbed stop` stops one that was left behind.

## Tools

cella-cli ships a collection of tools that are configured in the `cella/` folder of the repo: `cella/<tool>.ts`.  The tools that open pages use Playwright, with Chromium installed once: `pnpm --filter frontend exec playwright install chromium`.

### Bench

`pnpm cella bench` load-tests the running app or a [testbed](#testbed) with `--isolated`. Scenarios, checks and baselines:
[backend/bench](https://github.com/cellajs/cella/blob/main/backend/bench/README.md) in the template.

### a11y

`pnpm cella a11y` audits the app against WCAG 2.2 AA on a testbed and fills the conformance ledger,
`cella/a11y-ledger.json`. A row becomes Supports when all its checks ran and none is manual; the rest stay open for
a reviewer, who records each decision with `a11y decide`. `a11y report` renders the ledger as a draft VPAT. More info: [src/a11y](src/a11y/README.md).

### Screenshots

`pnpm cella shoot` shoots the marketing screenshots `cella/screenshots.ts` lists on a testbed, a light and a dark file
each. A shot shows the whole window, or with a `frame` one part of it.

### Brand

`pnpm cella brand` writes what the app derives from its brand folder, `brand/` at the root. Run it when the brand
changes and commit what it writes.

### Pentest

`pnpm cella pentest` scans a throwaway testbed of your app before a release: a probe that calls every scoped read route
signed out, as an outsider and as the least role. Then it uses Nuclei and ZAP, and zizmor reads the GitHub Actions
workflows. `cella/pentest.ts` describes the app and the findings it accepts. `pnpm cella pentest report` prints the last
run. `--pdf` writes it for a customer. Checks and results: [src/pentest](src/pentest/README.md).

### Page editor

`@cellajs/cli/page-editor` edits the Markdown and MDX pages of your app in the browser tab that shows them, on the Vite
dev server: hold ⌥ (Alt) and click a text, type, and leaving the text writes it to its source file. The template turns
it on with `VITE_PAGE_EDITOR=true` in `frontend/.env`. More info: [src/page-editor](src/page-editor/README.md).

### Translations

`pnpm cella i18n` checks the locale files against English, `i18n unused` lists the keys no code names. 
`i18n rename <ns:old> <ns:new>` renames a key in every language and in the code. More info:
[src/i18n](src/i18n/README.md).


## Style

`pnpm cella style` is the style check an app runs. In `pnpm check` and in CI: terminology, docs, comments and
frontend code that Biome cannot check. `--fix` rewrites what a rule can settle by itself. The rules and what they skip:
[src/style](src/style/README.md).

## Upgrades

`cella/cella.config.ts` says how upgrades treat the app's files.

```typescript
import { defineConfig } from '@cellajs/cli/config';

export default defineConfig({
  upstreamUrl: 'https://github.com/cellajs/cella.git',
  ignored: ['README.md', 'shared/config'],
  pinned: ['backend/src/modules.ts'],
});
```

A file no entry names follows upstream. `ignored` keeps a path out of upgrades. `pinned` keeps the app's version
whole, dropping upstream's changes to it: `analyze` lists those for you to adopt by hand. `unrelated` lists folders of
other software in the repository, which hold no template file: no upgrade and no word rename of an alignment touches them.

A name protects a file without an entry. `.app.` in a name (ie `env.app.ts`) marks a file the app controls: its stub arrives once, and from then on your copy wins. Generated output and module folders with `maintainer: 'app'` never merge. You typically use `ignored` for brand, content and deploy files. `pinned` for a template file you chose to override and a marker `// fork` is insufficient protection.

`pnpm cella analyze` is a dry run of the next upgrade. `pnpm cella upgrade` merges the latest cella release on a fresh
branch, one stage per run, and never commits to the trunk:

1. The first run merges and stops with the merge staged. Read what arrived and resolve the conflicts.
2. The second run installs, takes security fixes that fit your version ranges, runs `pnpm check`, commits and stops
   for follow-up commits.
3. The third run pushes and opens a squash-merge PR.

An [alignment](https://github.com/cellajs/cella/blob/main/cella/alignments/README.md) is used to suggest pattern changes into app-owned modules.
`pnpm cella align` lists the ones the app has not handled, `align run <id>` runs a codemod, `align rename <id>` applies a
rename table, `align mark <id> --outcome <list>` records one as handled. `align report` prints the outcome table for the
upgrade PR.

Tracking modes, merge rules, file statuses, the package.json merge and adopting from forks:
[src/upstream](src/upstream/README.md).

## Audit

`pnpm cella audit` reports outdated packages, runtime pins (Node, pnpm, Docker images), the tools on this machine and
open advisories. `pnpm cella audit fix` asks which to update, then keeps only the security overrides a current advisory
needs, asking before a breaking fix. An override without a version selector (`pkg`, not `pkg@<1.2.3`) is yours and
stays. More info: [src/audit](src/audit/README.md).

## Stats

`pnpm cella stats --since origin/main --md` prints what the branch committed by kind of file. A single `pnpm cella stats` counts the whole repository (include `-V` to list every file), with a row for each workspace package, or for each folder in a repository that declares none. `pnpm cella stats ../cella-cli` counts another repository, and `--since` works there too. In an app, an `app` column shows the share of each kind's and package's lines in files the template lacked at the last upgrade.

Each file that takes a comment opens with a review line: `review:unreviewed`, or the status, reviewers, date and fingerprint once a person reviewed it. `pnpm cella stats` counts those lines by package or folder, and a reviewed file whose text no longer has that fingerprint counts as changed since review until a person types its status again. The template's commit hook writes them through `@cellajs/cli/review`: it adds a missing line, stamps a person's review, and rewrites the README's count block. `pnpm check` adds missing lines and the count too, and stamps no review: a review is stamped against the commit that records it.

## AI policy

Last updated Dec 14, 2026

AI agents write most new code and docs in this repository. People make every decision.

This CLI changes your checkout and your cloud environments, so you should be able to see what a person has read. Source files and docs say it at the top:

```ts
// review:reviewed by:flipvanhaaren (2026-12-14, 12847b41)
```

A reviewer sets the status: `unreviewed`, `partly` or `reviewed`. The commit adds the reviewer's name, the date and a fingerprint of the file.

<!-- review-count -->
<details>
<summary>Reviewed so far: 0 files fully and 0 partly out of about 680 (0%), 0 changed since review</summary>

| Folder | Files | Reviewed | Partly | Share | Changed since |
| :-- | --: | --: | --: | --: | --: |
| src/infra | 400 | 0 | 0 | 0% | 0 |
| src/upstream | 49 | 0 | 0 | 0% | 0 |
| src/style | 34 | 0 | 0 | 0% | 0 |
| src/utils | 24 | 0 | 0 | 0% | 0 |
| src/page-editor | 22 | 0 | 0 | 0% | 0 |
| src/a11y | 20 | 0 | 0 | 0% | 0 |
| src/audit | 19 | 0 | 0 | 0% | 0 |
| src/bench | 19 | 0 | 0 | 0% | 0 |
| tests | 17 | 0 | 0 | 0% | 0 |
| src/pentest | 12 | 0 | 0 | 0% | 0 |
| (root) | 11 | 0 | 0 | 0% | 0 |
| src/exports | 9 | 0 | 0 | 0% | 0 |
| src/i18n | 9 | 0 | 0 | 0% | 0 |
| src/brand | 8 | 0 | 0 | 0% | 0 |
| src/stats | 6 | 0 | 0 | 0% | 0 |
| src/config | 5 | 0 | 0 | 0% | 0 |
| src/review | 5 | 0 | 0 | 0% | 0 |
| src | 4 | 0 | 0 | 0% | 0 |
| src/screenshots | 3 | 0 | 0 | 0% | 0 |
| .github | 2 | 0 | 0 | 0% | 0 |
| scripts | 1 | 0 | 0 | 0% | 0 |
| src/testbed | 1 | 0 | 0 | 0% | 0 |
| **total** | **680** | **0** | **0** | **0%** | **0** |

</details>
<!-- /review-count -->
