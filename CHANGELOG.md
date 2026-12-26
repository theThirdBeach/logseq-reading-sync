# Changelog

All notable changes to **Reading Sync for Logseq** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-26

### Added
- **ESM + `esbuild` single-bundle architecture:** Replaced 21 hand-ordered UMD `<script>` tags with ES modules bundled via `esbuild` (`minify: false` for Marketplace reviewability) into a self-contained `dist/index.js`.
- **Shared HTTP utility (`src/adapters/http.js`):** Centralized timeout handling, `AbortSignal` propagation, `redirect: "error"`, same-origin checks, streaming byte-limit enforcement (`readResponseTextWithLimit`), `Retry-After` parsing, CORS error detection, and error-log redaction.
- **Type checking (`tsconfig.json`, `src/types.d.ts`):** Added `// @ts-check` + JSDoc typedefs across core modules and `npm run typecheck` (`tsc --noEmit`).
- **Adapter metadata & stability tiers:** Added optional `apiVersionTested`, `stability` (`"stable" | "beta" | "unofficial"`), and `lastVerified` metadata support in `src/adapters/registry.js`.
- **Normalized JSON v1 & W3C Web Annotation JSON-LD support:** Documented open import seam enabling custom scripts and external headless fetchers to feed Reading Sync via local folders or WebDAV (14 total sources: 8 offline file importers + 6 remote servers).
- **DB/Markdown graph-writer seam (`src/graph-writer.js`):** Isolated Logseq graph read/write operations behind a dedicated DB/Markdown abstraction layer.
- **Documentation suite:** Added `docs/sources.md`, `docs/privacy.md`, `docs/architecture.md`, `docs/troubleshooting.md`, `SECURITY.md`, and `CHANGELOG.md`; expanded `CONTRIBUTING.md` with quarterly upstream playbook and release checklist; added DB vs. Markdown table, privacy/CORS summary, and starter Logseq queries to `README.md`.
- **CI, release & governance hardening:** Added Node `[20, 22, 24]` CI matrix, `--ignore-scripts`, coverage threshold gate (Node 22: ≥85% lines, ≥70% branches), automated safety-invariant checks (zero destructive deletion API names, zero secret schema fields, zero `node_modules/` in `dist/index.html`), `npm audit --omit=dev`, SHA-pinned GitHub Actions, two-job least-privilege release workflow with named top-level zip directory (`logseq-reading-sync/`), Dependabot config, PR template, and bug/source-broke issue templates.

### Changed
- **Always-on tombstones & separate storage key:** Recorded synced entry IDs persistently in a dedicated storage key separate from sync cursors and activity history, surfacing storage quota warnings instead of silently dropping cursors or resurrecting deleted notes.
- **WebDAV credential posture:** Emphasized session-only default and dedicated read-only App Password guidance.
- **Release zip layout:** Staged release archives under `logseq-reading-sync/` at the top level for Logseq Marketplace compatibility.
- **Documentation neutrality:** Positioned Reading Sync neutrally for all e-reader users, self-hosters, and cloud-sync users without favoring any single provider.

### Security
- **Logseq content sanitization:** Hardened `src/formatter.js` handling for untrusted imported text against Logseq macro/embed injection (`{{...}}`, `((uuid))`) and non-`http(s)` link schemes.
- **Streaming response byte caps:** Replaced reliance on server-declared `Content-Length` headers with streaming read limits and explicit `RESPONSE_TOO_LARGE` errors.
- **Redacted error logging:** Ensured logged errors strip sensitive credentials, tokens, and authorization headers.
- **Supply-chain hardening:** Pinned all workflow actions to full commit SHAs, enabled `--ignore-scripts` in CI/release installs, and restricted `contents: write` exclusively to the release publish job.

### Fixed
- Avoided V8 call-stack overflow risk from spreading large `syncedEntryIds` arrays at ~100k+ entries.
- Eliminated silent `MAX_PAGES` truncation ambiguity by documenting and surfacing truncation warnings.

## [0.2.0] - 2026-12-23

### Added
- Wave 4 remote server adapters: **Readwise**, **Kavita**, **Wallabag**, **Karakeep / Hoarder**, and **WebDAV Folder** alongside **Grimmory / Booklore**.
- Local session/token store (`src/auth-store.js`) keeping credentials outside Logseq Settings (`settings.json`) and outside the synced graph folder.
- Interactive sign-in drawers with **Keep me signed in on this computer** toggle (session-only option) and sign-out support.
- Additional offline file adapters: **Kindle**, **KOReader**, **Kobo**, **Readest**, **Moon+ Reader**, **Libby**, and **Readwise / Universal CSV** (13 adapters total).
- Read-only preview proxy (`createReadOnlyLogseqProxy`) validated against real `@logseq/libs` `LSPluginUser` in a `node:vm` contract test.
- Inbox-Zero deletion tracking (`skipDeletedEntries` + **Forget deleted notes** control), incremental sync cursors, **Full Resync**, and **Sync Current Book** command.
- `scripts/build.js` generating self-contained `dist/` with vendored `lsplugin.user.js` and zero `node_modules/` references.
- Initial `ci.yml` and `release.yml` workflows.

### Security
- Enforced `redirect: "error"` across remote adapter `fetch()` calls.
- Enforced `http:`/`https:`-only URL validation and rejected embedded URL credentials in `normalizeBaseUrl`.
- Added WebDAV same-origin filtering on `PROPFIND` `href` entries and DTD stripping without `DOMParser`.
- Migrated and scrubbed legacy Grimmory password fields out of Logseq settings.

[0.3.0]: https://github.com/theThirdBeach/logseq-reading-sync/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/theThirdBeach/logseq-reading-sync/releases/tag/v0.2.0
