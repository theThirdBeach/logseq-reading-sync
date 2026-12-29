# Contributing to Reading Sync

Thanks for helping improve Reading Sync for Logseq! Fetching, auth storage, HTTP safety, formatting, UI, runtime state, and graph writing are cleanly separated so new reading sources and fixes stay focused and verifiable.

## DB-First Support Policy

- **Logseq DB graphs are the primary target** for new features (typed metadata properties, `#Book`/`#Quote` classes, `createMissingMetadataProperties`, `createMissingColorTags`, DB tag-namespace collision guards, and Datalog starter queries).
- **Logseq Markdown graphs are stable and feature-frozen for compatibility:** Do not introduce DB-only assumptions that break Markdown graphs, and do not add complex Markdown-only schema features. Every change touching `index.js`, `src/**`, `scripts/**`, or `test/e2e/**` runs against the real classic **Logseq `0.10.9`** Markdown app in CI ([`.github/workflows/e2e-markdown.yml`](./.github/workflows/e2e-markdown.yml)).

## Project Architecture & Module Layout

Source files use native **ES modules (`"type": "module"`)** and are bundled by **`esbuild`** into a single unobfuscated IIFE (`dist/index.js`, `minify: false`) so Logseq Marketplace reviewers can inspect shipped code.

```text
index.html                 Dev entry point (loads @logseq/libs from node_modules/ + dist/index.js)
index.js                   Plugin runtime facade delegating to src/runtime/*
src/
  entry.js                 esbuild entrypoint (import order enforces readwise-csv.js strictly last)
  types.d.ts               Shared JSDoc/TypeScript declarations
  auth-store.js            Local session/token store (outside Logseq Settings & graph)
  model.js                 Pure normalization, URL guards, deterministic hashing (// @ts-check)
  formatter.js             Entry layout formatting & Logseq macro/link sanitization (// @ts-check)
  graph-writer.js          Logseq DB & Markdown graph read/write abstraction (// @ts-check)
  sync-engine.js           Public sync/preview facade re-exporting src/engine/*
  ui.js                    Panel HTML renderer + light/dark CSS styles
  engine/                  Modular sync-engine internals (read-only preview proxy, DB tag/property
                           provisioning & createMissingColorTags, DB tag-namespace template guard,
                           page resolution, block diffing, edit/tombstone checks, journal linking)
  runtime/                 Modular plugin runtime internals (dynamic settings schema & progressive
                           showAdvancedSettings disclosure, graph state & dedicated tombstone store,
                           timers/commands, preview/sync & file-drop controllers)
  adapters/
    registry.js            Adapter contract, validation & stability metadata (// @ts-check)
    http.js                Shared fetch, timeout, abort, byte cap, CORS & redaction helper (// @ts-check)
    grimmory.js            Grimmory / Booklore / Readest Reading Sync remote adapter
    readwise.js            Official Readwise API remote adapter
    kavita.js              Kavita digital library remote adapter
    wallabag.js            Wallabag read-it-later OAuth remote adapter
    karakeep.js            Karakeep / Hoarder bookmarks remote adapter
    webdav.js              WebDAV folder remote adapter
    kindle.js              Kindle My Clippings.txt, Notebook HTML & CSV adapter
    koreader.js            KOReader JSON export & .lua sidecar adapter
    kobo.js                Kobo .annot, XML, JSON, CSV & TXT adapter
    readest.js             Readest direct JSON & Markdown export adapter
    moonreader.js          Moon+ Reader .mrexpt & TXT adapter
    libby.js               Libby Reading Journey JSON/CSV adapter
    generic-json.js        Normalized JSON v1 & W3C Web Annotation JSON-LD adapter
    readwise-csv.js        Universal / Readwise CSV fallback adapter (strictly last!)
scripts/
  build.js                 esbuild IIFE bundle (minify: false) + vendored lsplugin.user.js -> dist/
test/                      node:test suites (auto-discovered by `npm test`)
  fixtures/                Sanitized real-world export & response fixtures (including grimmory/ & readwise/)
  e2e/
    real-logseq-graph.test.js        Headless Logseq CLI DB graph E2E suite
    electron-feature-matrix.test.js  Granular Phase A (Logseq 2.0.4 Electron DB) + Phase B (on-disk MD) matrix
    real-markdown-app.test.js        Classic Logseq 0.10.9 Electron Markdown graph E2E suite
    live-containers.test.js          Live Podman/Docker container drift tests (WebDAV, Kavita, Wallabag, Karakeep)
.github/
  workflows/ci.yml                  Node 20/22/24 matrix, typecheck, coverage gate, build, invariants, audit
  workflows/e2e-markdown.yml        Classic Logseq 0.10.9 Electron Markdown E2E under Xvfb
  workflows/nightly-containers.yml  Weekly & manual live self-hosted server container drift suite
  workflows/release.yml             Two-job least-privilege release zip build & GitHub Release publish
  dependabot.yml                    Weekly npm & github-actions dependency updates
```

*Run `ls src/adapters/` and `ls test/` as the source of truth rather than relying on a hard-coded list.*

### Export Conventions
- **Core modules & utilities** (`model.js`, `formatter.js`, `auth-store.js`, `graph-writer.js`, `sync-engine.js`, `ui.js`, `adapters/registry.js`, `adapters/http.js`, `index.js`): export both individual named exports and a default object containing all named exports.
- **Adapters** (`src/adapters/*.js` except `registry.js` and `http.js`):
  - Use explicit `.js` extensions on all relative ESM imports (e.g. `import model from "../model.js";`).
  - Self-register with `registry.registerAdapter(adapter)` on module load.
  - Export `export { adapter }; export default adapter;`.
- **Tests:** Use `.js` extensions on relative ESM imports. All `test/*.test.js` files are picked up automatically by `npm test` (do not hard-code test filenames in scripts or docs).

## Hard Safety Invariants (Automated in CI)

Every PR must pass these checks (enforced in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)):

1. **Zero destructive Logseq deletion API names** anywhere in `index.js` or `src/**` (including comments). *(Only `test/e2e/real-logseq-graph.test.js` may invoke Logseq's CLI deletion command to simulate a user deleting a block.)*
2. **Zero secret fields in `getSettingsSchema()`:** No key matching `password`, `token`, `apiKey`, `api_key`, `clientSecret`, `client_secret`, or `secret` (case-insensitive) in `SETTINGS_SCHEMA` or any adapter's `getSettingsSchema()`.
3. **Minimal runtime dependencies:** `package.json` `dependencies` stays strictly `{"@logseq/libs": "^0.3.6"}`. Build/test/typecheck tools belong in `devDependencies`.
4. **Unobfuscated bundle:** `minify: false` stays set in `scripts/build.js` for Logseq Marketplace reviewability.
5. **Self-contained `dist/`:** `dist/index.html` must contain zero `node_modules/` references.
6. **No real personal URLs, tokens, or credentials:** Use placeholders like `https://books.example.com` and `https://kavita.example.com`.
7. **Respect user edits & sanitize imported text:** Never overwrite blocks whose local hash diverges from `reading-sync-rendered-hash`, freeze items with `processedProperty` checked, and sanitize untrusted text in `src/formatter.js` and `src/ui.js`.

## Local Development Commands

```bash
npm ci --ignore-scripts   # Clean install matching CI
npm run typecheck         # tsc --noEmit (JSDoc + // @ts-check verification)
npm test                  # All node:test suites under test/*.test.js
npm run test:coverage     # Coverage report (CI Node 22 gate: >=85% lines, >=70% branches)
npm run build             # Bundles src/entry.js via esbuild into dist/
npm run test:real-graph   # Optional CLI E2E test against an isolated Logseq DB test graph
node --test test/e2e/live-containers.test.js              # Fast local WebDAV container test (Podman/Docker)
LIVE_CONTAINERS=all node --test test/e2e/live-containers.test.js  # All 4 live server containers
LOGSEQ_MD_BIN=/path/to/Logseq-0.10.9/Logseq node --test test/e2e/real-markdown-app.test.js
```

> **Never** point tests or scripts at `~/logseq`, `~/.logseq`, or your personal Logseq graphs. All E2E suites construct isolated temporary `HOME`, `XDG_CONFIG_HOME`, and `--user-data-dir` directories.

## Adding a New Reading Source Adapter

1. Create `src/adapters/<id>.js` importing `model.js`, `registry.js`, and (for remote sources) `http.js` for timeouts, aborts, `redirect: "error"`, streaming byte limits, CORS detection, and error redaction.
2. Include registry metadata so users understand support expectations:
   - `id`, `name`, `kind` (`"remote" | "file"`), `isConfigured(settings, session?)`, `fetch(ctx)`
   - Optional recommended metadata: `stability` (`"stable" | "beta" | "unofficial"`), `apiVersionTested`, `lastVerified` (`YYYY-MM-DD`).
3. Keep `getSettingsSchema()` strictly non-secret. For remote adapters, define `authType`, `quickSetup`, `signIn`, and `signOut` so credentials live in `src/auth-store.js`.
4. **Register the import in `src/entry.js`:** `scripts/build.js` bundles everything reachable from `src/entry.js`. **Always place `import "./adapters/readwise-csv.js";` strictly last** so reader-specific `canHandleFile()` detectors claim files before the generic CSV fallback runs.
5. Add sanitized real-world sample files (if applicable) under `test/fixtures/` and tests covering happy paths, malformed payloads, and HTTP error/retry/abort paths (401/403/404/429/5xx/timeout/oversized body).
6. Update [docs/sources.md](./docs/sources.md) with export/setup steps, stability tier, and `"Last verified"` date.

### Note on Adding Remote Adapters
Before adding a new self-hosted server adapter directly into the plugin iframe, consider whether it can instead emit **Normalized JSON v1** or **W3C Web Annotation JSON-LD** ([docs/architecture.md](./docs/architecture.md#normalized-json-v1--w3c-web-annotation-json-ld)) from an external script or CLI into a watched/WebDAV folder. External fetchers bypass browser CORS restrictions, run while Logseq is closed, and can use OS keychains.

## Quarterly Upstream API / OpenAPI Update Playbook

Once per quarter (or when a `[Source]` issue is filed):

1. **Check open `[Source]` issues** tagged `adapter` / `upstream-change` and review the weekly **[Nightly Live Containers](./.github/workflows/nightly-containers.yml)** workflow runs (`LIVE_CONTAINERS=webdav,kavita,wallabag,karakeep`).
2. **Inspect upstream API specs / release notes** for remote servers:
   - **Grimmory / Booklore:** Diff OpenAPI / REST endpoints (`/api/v1/auth/*`, `/api/v1/notebook*`, `/api/v1/books*`, `/api/v1/book-notes/*`).
   - **Kavita:** Check `/api/Plugin/authenticate` and `/api/Annotation/*` changes.
   - **Karakeep / Hoarder:** Check `/api/v1/highlights` and `/api/v1/bookmarks/*` pagination/schemas.
   - **Wallabag:** Check OAuth `/oauth/v2/token` and `/api/entries.json` annotation fields.
   - **Readwise:** Verify `/api/v2/export/` query params and rate-limit headers.
   - **WebDAV:** Re-check `PROPFIND` XML edge cases across Nextcloud/Synology/Koofr.
3. **Refresh e-reader export samples** (Kindle, Kobo, KOReader, Libby, Readest, Moon+ Reader) with sanitized fixtures when firmware/app versions introduce format changes.
4. **Update `apiVersionTested` & `lastVerified`** in affected adapters and update [docs/sources.md](./docs/sources.md).
5. **Run full verification** (`npm run typecheck`, `npm run test:coverage`, `npm run build`, and `npm run test:real-graph` when touching sync/writer code).

## Release & Tag Checklist

1. Confirm all PRs for the release are merged to `master`/`main` and CI is green on Node 20, 22, and 24.
2. Bump `"version"` in `package.json` (and lockfile if needed via `npm install --package-lock-only --ignore-scripts`).
3. Move release notes into a dated section in [CHANGELOG.md](./CHANGELOG.md), including any settings or `reading-sync-id` migration notes.
4. Run locally:
   ```bash
   npm ci --ignore-scripts
   npm run typecheck
   npm run test:coverage
   npm run build
   ```
5. Verify `dist/index.html` has zero `node_modules/` references, `dist/index.js` is unobfuscated, and `dist/package.json` matches the new version with no `dependencies`/`devDependencies`/`scripts`.
6. Create and push the annotated tag (maintainers only):
   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```
7. Wait for [`.github/workflows/release.yml`](./.github/workflows/release.yml) to verify the tag matches `package.json`, run typecheck + tests + build, stage `logseq-reading-sync/` inside `logseq-reading-sync-vX.Y.Z.zip`, and publish the GitHub Release.
8. Download the published zip and manually smoke-test **Load unpacked plugin** on **both** a throwaway Logseq DB graph and a throwaway Markdown graph (sign-in/import, preview, sync, idempotent re-sync, local edit preserved).
9. Capture/refresh README screenshots when UI changes materially.
10. For the initial Marketplace listing (subsequent releases are picked up automatically), fork `logseq/marketplace` and open a PR adding `packages/logseq-reading-sync/manifest.json` + `icon.svg`.

## Submitting a Pull Request

1. Fork the repository and create a focused feature branch.
2. Follow the checklist in [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md).
3. Ensure `npm run typecheck`, `npm test`, and `npm run build` pass before requesting review.
