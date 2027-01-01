# R4 + UMRS Documentation Manual

A curated, framework-free manual for R4 + UMRS, suitable for Vercel and a later Next.js frontend. The function catalogue is one reference module inside the manual—not the whole documentation site.

## What the site contains

The current build generates **55 pages**:

- **45 Markdown chapters**, converted from the repository's manuals and canonical references;
- **8 section guides**: Get started, Concepts & architecture, Researcher guide, Research & knowledge, CLI/SDK/API, Operations & deployment, Architecture & contributors, and Current state & gaps;
- the role/task-oriented manual home;
- the interactive **112-entry function catalogue**.

The companion deck contains **130 slides**: seven orientation/navigation slides, ten section guides, all 112 function details and one reproducibility/source slide. The opening includes a six-command first run and a task-oriented comparison; the F-01–F-32 index is split into two 16-entry guides.

Every chapter has breadcrumbs, previous/next links, on-page heading anchors, an original-source link and a visible freshness/rollout warning where needed. The site also provides full-manual search, function-specific filters, mobile navigation, print styles, copyable code blocks and direct PPTX/PDF downloads.

Mermaid fences become labelled, horizontally scrollable diagrams in both languages, with fit-width/readable-size/full-screen controls and an expandable source fallback. A vendored, pinned Mermaid bundle keeps rendering offline and avoids third-party browser requests; pages without diagrams do not load it. Validation requires a figure and source fallback for each language, the per-page renderer invocation, the local bundle and its licence. Print output retains source only when no SVG rendered. `visual_guides.py` also injects bilingual, numbered orientation maps into the introduction, quickstart and workflows chapters without altering their canonical translation sources.

R4 branding uses the reference image's dominant gold (`#FFBA41`) with near-black text. UMRS blue, Scientific Catalog orange and distinct implementation-status colors remain separate.

## Build and validate locally

`build_manual.py` requires Python 3.11+ and `markdown-it-py`. Node.js is also required for the catalogue's JSON snapshot.

From the repository root:

```bash
python3 website/build_manual.py
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/website/`. Do not open `index.html` through `file://`: interactive JSON content must be served over HTTP.

The build:

1. loads and validates every English/Japanese chapter pair before writing output, failing closed on missing, conflicting, stale or structurally divergent translations;
2. prunes routes removed from the publication whitelist;
3. regenerates canonical `catalogue.json` and validated, merged `catalogue.ja.json` from the shared function records and Japanese locale JSON;
4. renders both language bodies at the same chapter URL and rewrites both sets of links from the canonical English source location;
5. generates bilingual search fields and a Next.js-friendly manifest with translation provenance;
6. runs `validate_manual.py`, failing on incomplete locale coverage, duplicate IDs, broken local links/assets, missing whitelisted pages or locale sources, retired fallback claims, invalid language boundaries, or inconsistent search/manifest data.

Run validation and its renderer-wiring regression tests independently with:

```bash
python3 website/validate_manual.py
python3 website/test_validate_manual.py
```

To rebuild the slide deck too, run:

```bash
NODE_PATH=/path/to/pptxgenjs/node_modules node website/slides/build_r4_umrs_function_catalogue.js
```

The repository includes `website/slides/apply_r4_theme.js`, so the deck build does not need a host-specific pptx-skill path. `PPTX_APPLY_THEME` can override the helper for another environment. Re-export the PDF after rebuilding the deck.

### Reproducibility and status review dates

`BUILD_META` separates automatic build provenance from the curated **status review** date. Rebuilding changes the generated date/source-tree labels but does not claim a new content/status review. `sourceTree.parent` is the build-time parent `HEAD`; `sourceTree.umrs` comes from that parent commit's `HEAD:umrs` gitlink, even when the submodule is not initialized. Update `verifiedOn` in `r4_umrs_function_catalogue_meta.js` only as part of an actual review; `R4_MANUAL_STATUS_VERIFIED_ON` can override it for a controlled build.

For a repeatable release check, pin the build date:

```bash
export R4_MANUAL_BUILD_DATE=2026-11-20
python3 -B website/build_manual.py
node website/slides/build_r4_umrs_function_catalogue.js
python3 -B website/slides/validate_r4_function_catalogue.py
```

With unchanged sources, source-tree commits and date, the generated HTML/JSON and PPTX are byte-identical. The PPTX normalizer replaces creation timestamps and ZIP member timestamps with the build date, and derives stable section IDs from section names. The deck validator checks those invariants, all exact D/F function IDs and all field shapes, rather than only a slide count. LibreOffice re-exports the PDF, whose 130-page structure, text bounds and representative rendered slides are checked independently; PDF bytes are not claimed to be reproducible across office-suite versions.

`.gitignore` excludes `.vercel/`, `.env*` and Python cache files. CI packaging fails closed if local configuration, `.env*` files or cache directories enter the static artifact. All three later Python build/validation steps use the virtual environment registered through `GITHUB_PATH`; Python commands use `-B` so validation cannot reintroduce bytecode caches after cleanup.

## Vercel — continuous publication

`website/` is a self-contained Vercel application: the generated manual, slide files, deck generators and shared content records live below this single root. It is intentionally separate from the many source-manual directories under `docs/`.

`website/vercel.json` declares `framework: null` (**Other**) and serves the current directory as static output. No repository-level Next.js application is detected during import.

`.github/workflows/docs-vercel.yaml` builds and validates the manual and deck, then assembles the official Vercel Build Output API tree:

```text
.vercel/output/
├── config.json  (version 3)
└── static/
    ├── index.html
    ├── functions.html
    ├── start/ … developers/ … status/
    ├── slides/  (PPTX, PDF and generator files)
    ├── app.js, manual.js, diagrams.js, i18n.js, styles.css, manual.css
    ├── vendor/  (pinned Mermaid bundle + licence)
    ├── locales/ja/  (public documentation translation sources)
    └── catalogue.json, catalogue.ja.json, manual-manifest.json, search-index.json
```

Every build validates local links, generated-page counts, source provenance and deck content. The job also rebuilds the PDF and refreshes date/commit metadata from Git. `R4_MANUAL_EXTERNAL_SOURCES=1` makes source fallbacks point to public raw GitHub files during CI publication without uploading the development tree. Local preview builds keep their hermetic relative links by default.

### One-time setup

1. Commit and push `website/`, `.github/workflows/docs-vercel.yaml`, and the related source changes to `main`. Vercel sees only committed files, so committing is required before the directory appears in the importer.
2. In Vercel, create a project from `mnagaso/r4` and select **`website`** as **Root Directory** and **Other** as **Framework Preset**. This bypasses the monorepo’s multiple-application detection.
3. For the validated production build, create a Vercel access token and store these as GitHub Actions secrets in `mnagaso/r4`: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID`.
4. In **Actions → R4 documentation Vercel**, choose **Run workflow**. After the build passes, the CLI deploys `.vercel/output/static` with `vercel deploy --prebuilt --prod`. No hardcoded project URL or token is kept in source.
5. Inspect the deployment: manual home, one chapter, both languages, and both slide downloads.

Vercel’s Git integration also provides previews for branches and pull requests and production deployment on updates to the production branch. The CI build and deploy stages must succeed before the live site changes. Private-repository deploys additionally require a commit author recognized by the connected Vercel project.

### Subsequent updates

After setup, every commit to `main` continues to regenerate the manual, search data, function catalogue, date/commit provenance and deck downloads. Add or change Markdown, `manual_routes.py`, shared function data or deck sources; there is no second documentation branch or public-history export required just for publishing.

Useful routes after publication:

- `/` — manual home;
- `/start/` — install and first tasks;
- `/guide/` — researcher workflows;
- `/research/` — knowledge and autonomous research;
- `/reference/` — CLI, SDK, API and function references;
- `/functions.html` — interactive function catalogue;
- `/operations/standalone.html` — one-host deployment.

A later Next.js frontend can live under the same `website/` root and replace the static framework preset without changing the generated content APIs.

## Curated rather than a raw docs dump

`manual_routes.py` is the publication whitelist and navigation order. It carries source paths, short descriptions and dated/rollout warnings. It deliberately does **not** present the following as current user guidance:

- the retired JS/Ink TUI chapter and old glossary;
- the older undated platform quickstart;
- the pre-consolidation separate-A2L-sidecar guide;
- unvalidated demo tours;
- maintainer/private operational runbooks or other internal repository state;
- retired `docs/history`, `docs/development/archive` and `docs/loop-engineering` content.

Dated operational chapters may remain when their content is still useful, but they carry a visible warning. The 2026-09-22 platform overview is labeled as an implementation snapshot, not a live audit. Always resolve conflicts in the order specified by `docs/README.md`: code and validators, newest dated ADR rollout, gap rows, overview, then plans.

Generated HTML and JSON should be regenerated rather than hand-edited. Change the source Markdown, `manual_routes.py`, or the bespoke home/catalogue shells as appropriate. For a function catalogue entry, change `slides/r4_umrs_function_catalogue_data.js` (English) and `locales/ja/functions/<section-key>.json` (Japanese), then rebuild; never edit `catalogue.json` or `catalogue.ja.json` alone. `tests/test_website_catalogue_sources.py` rebuilds both and fails when they differ from these sources.

## English / Japanese (EN / 日本語)

Every page has an **EN / 日本語** switch in its header. The selection is persisted in `localStorage` under `r4-manual-language`. Direct links can also force a view:

- `?lang=en` — English interface, home, chapter bodies and catalogue records;
- `?lang=ja` — Japanese interface, home, chapter bodies and catalogue records.

All 45 chapter URLs contain independent English and Japanese `<article>` bodies. Breadcrumbs, source notes, sidebar titles, on-page TOCs, previous/next links and section-guide cards switch with the body. Japanese headings use language-specific DOM IDs so English/Japanese markup has unique IDs; same-page links and direct fragments are aligned when the language changes. Printing includes only the selected language.

### Chapter translation contract

For route `research/hpc-accounts.html`, provide either:

- `locales/ja/chapters/research/hpc-accounts.md`; or
- numerically named `*.md` fragments under `locales/ja/chapters/research/hpc-accounts/`, concatenated in lexicographic filename order.

The two forms are mutually exclusive. The first content must begin with `<!-- r4-source-sha256: HEX -->`, where `HEX` is SHA256 of the exact canonical English source bytes. The builder strips this comment before rendering. Translation freshness and structure are release gates: headings, paragraphs, lists and tables must match; fenced and inline code, link destinations, image sources and HTML are checked. Link titles and image alt prose may be translated. A source `Status:` HTML comment has a narrow text-translation exception with its comment shape, line count and backtick spans checked; other HTML must remain exact.

Source notes link both the English original and every Japanese source file. They state that Japanese is a translation, English wins on conflicts, and build gating does **not** claim independent human translation review. Dated and rollout notices have explicit Japanese text as well.

### Function translation contract

`locales/ja/functions/<section-key>.json` supplies each section's translated `title`, `subtitle`, and a `functions` object keyed by stable ID. Every record supplies `title`, `summary`, `now`, `next`, `flow` and `qualifier` (qualifier may be empty). All 112 IDs and all canonical section keys are required. Array lengths must match English, while IDs, statuses, owners, surfaces and ranges remain canonical. `build.js` validates all inputs before writing either catalogue, then merges the Japanese prose into `catalogue.ja.json`; `app.js` fetches both files and never falls back to an English-only record.

The slide deck remains English, so its downloads are explicitly labeled in both languages. Translation coverage, array shapes and stable identifiers are build-gated, but this does not claim independent human translation review.

## Next.js migration

Keep Markdown and the shared slide/function data as editing sources. The build emits framework-neutral hand-off files:

| File | Purpose |
|------|---------|
| `manual-manifest.json` | Route manifest (`schemaVersion: 1.0`) with English/Japanese titles, source, descriptions, dated/rollout notices and per-chapter translation source/SHA provenance |
| `search-index.json` | Full-manual English/Japanese search fields, titles, sections, URLs and previews |
| `catalogue.json` | Canonical 112 English function entries with owner, status, summary, Current, Target, flow, surface and qualifier fields |
| `catalogue.ja.json` | All 112 merged Japanese records, preserving canonical stable fields and carrying translation provenance |
| `locales/ja/` | Public documentation sources for chapter and function translations; included in the static artifact |
| `manual_routes.py` | Curated source-to-route whitelist and section order |

A Next.js data layer can use the manifest to generate static paths, reuse section navigation, render Markdown/MDX content, and build a server-side search API. Preserve the route URLs to avoid breaking existing links. The static frontend needs no runtime package installation, external network requests, analytics or hosted fonts; its pinned Mermaid browser bundle and licence are vendored locally. It contains no credentials or application secrets, and catalogue values are rendered as text rather than injected as HTML. Third-party provenance is recorded in `vendor/README.md`.
