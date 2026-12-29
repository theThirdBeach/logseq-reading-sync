# Architecture

Reading Sync is a single-bundle Logseq iframe plugin built with vanilla ES modules, `// @ts-check` JSDoc types, and `esbuild`. Its core design principle is **non-destructive, idempotent writing** with clean seams between source ingestion, formatting, and Logseq graph APIs.

---

## Data-Flow Diagram

```mermaid
flowchart LR
  subgraph Sources["14 Reading Sources"]
    Files["8 Offline File Adapters\n(Kindle, Libby, KOReader, Kobo,\nReadest, Moon+, Normalized JSON, CSV)"]
    Remote["6 Remote Server Adapters\n(Grimmory, Readwise, Kavita,\nWallabag, Karakeep, WebDAV)"]
  end

  HTTP["src/adapters/http.js\n(timeout, abort, redirect error,\nstreaming byte cap, CORS, redact)"]
  Auth["src/auth-store.js\n(memory or localStorage)"]
  Model["src/model.js\n(normalizeBook, normalizeEntry,\nURL guard, stableHash)"]
  Formatter["src/formatter.js\n(layout styles, macro/embed\n& link sanitization)"]
  Runtime["index.js + src/runtime/*\n(progressive settings, state &\ntombstone store, timers, controller)"]
  Engine["src/sync-engine.js + src/engine/*\n(read-only proxy, DB schema/tags,\ncollision guard, diff & edit checks)"]
  Writer["src/graph-writer.js\n(DB & Markdown read/write seam)"]
  Logseq["Logseq Graph\n(DB Primary · Markdown Frozen)"]
  UI["src/ui.js\n(panel & read-only preview)"]

  Remote --> HTTP
  Remote --> Auth
  HTTP --> Model
  Files --> Model
  Model --> Formatter
  Formatter --> Engine
  Runtime <--> UI
  Runtime --> Engine
  Engine -->|"Dry-run read-only proxy"| UI
  UI -->|"User confirms Sync / Import"| Runtime
  Engine --> Writer
  Writer --> Logseq
```

---

## DB-First Support Policy

Reading Sync enforces an explicit **DB-First Support Policy**:

- **Logseq DB graphs are the primary target** for all new features: typed metadata properties, `#Book` and `#Quote` classes, auto-provisioning of missing metadata properties (`createMissingMetadataProperties`) and highlight color tags (`createMissingColorTags`), DB tag-namespace collision guards (detecting when a `Tag/{{title}}` page title template collides with an existing DB tag entity and falling back cleanly to `Title (Tag)` with an actionable warning), and Datalog-first starter queries.
- **Logseq Markdown graphs are stable and feature-frozen for compatibility:** Existing Markdown behavior (page/block properties, pre-block preservation on handwritten pages, collision disambiguation, local-edit protection, and tombstones) is actively protected on every relevant PR/push via a headless classic **Logseq Desktop `0.10.9`** Electron E2E workflow (`.github/workflows/e2e-markdown.yml`), without adding DB-only schema constructs to Markdown files.

---

## ESM & `esbuild` Bundle Layout

All source code lives as native ES modules (`"type": "module"` in `package.json`). There are no hand-ordered `<script>` tags in the shipped bundle.

- **Entrypoint:** `src/entry.js` imports:
  1. Core modules (`model.js`, `auth-store.js`, `formatter.js`, `adapters/registry.js`)
  2. Remote adapters (`grimmory.js`, `readwise.js`, `kavita.js`, `wallabag.js`, `karakeep.js`, `webdav.js`)
  3. File adapters (`kindle.js`, `koreader.js`, `kobo.js`, `readest.js`, `moonreader.js`, `libby.js`, `generic-json.js`, and **`readwise-csv.js` strictly last** so reader-specific auto-detection always runs before the generic CSV fallback)
  4. `sync-engine.js` (backed by focused `src/engine/*` modules), `ui.js`, and `../index.js` (backed by focused `src/runtime/*` modules), then wires `logseq.ready(...)`.
- **Modular decomposition (`src/engine/*` & `src/runtime/*`):**
  - `src/engine/*` splits read-only preview proxying, DB tag/property schema provisioning (`createMissingMetadataProperties`, `createMissingColorTags`), page resolution & DB tag-namespace template collision guards, block tree indexing/diffing, and journal linking into cohesive modules re-exported via `src/sync-engine.js`.
  - `src/runtime/*` splits dynamic settings schema generation (including `showAdvancedSettings` progressive disclosure so everyday settings stay uncluttered), persistent graph state & separate tombstone storage, background timers, and UI/file-drop controllers (such as skipping redundant preview cards when 100% of dropped file entries are already synced) behind `index.js`.
- **Build (`scripts/build.js`):**
  - Runs `esbuild` targeting `es2022`, `platform: "browser"`, `format: "iife"`, **`minify: false`** → `dist/index.js`.
  - Vendors `@logseq/libs/dist/lsplugin.user.js` (+ license) into `dist/vendor/`.
  - Generates `dist/index.html` with zero `node_modules/` references.
  - Emits a stripped `dist/package.json` (no `dependencies`, `devDependencies`, or `scripts`).
- **Type checking (`tsconfig.json`, `src/types.d.ts`):** `tsc --noEmit` verifies JSDoc types across `// @ts-check` modules without emitting build artifacts.

---

## Graph-Writer & Engine Seams (`src/graph-writer.js`, `src/engine/*`)

Logseq DB graphs and Markdown graphs expose different page, tag, property, and query semantics. Isolating low-level Logseq API calls inside `src/graph-writer.js` and schema/diffing rules inside `src/engine/*` keeps planning, deduplication, and safety guarantees modular and testable:

- Detects whether the active graph is **DB** or **Markdown**.
- Resolves book pages (`reading-sync-id` lookup before creating a page), respects page-title collision policies (`disambiguate`, `namespace`, `attach`), and guards against DB tag-namespace collisions (when a template like `Book/{{title}}` shares a prefix with an existing DB `#Book` tag, falls back cleanly to `Title (Book)` with an explanatory warning).
- Maps metadata (`Author`, `Year`, `URL`, `Citation`, `Status`, `ISBN`), `#Quote` mode fields (`Location`, `Source`), and highlight color tags (`colorTagMap` + `createMissingColorTags`) to typed DB classes/properties or inline Markdown properties.
- Handles single-value DB `Author` properties gracefully (keeps first author instead of throwing).
- Never calls any destructive Logseq deletion API.

---

## Identity, Content Hash & Edit-Protection Scheme

Every synced book and entry carries lightweight tracking properties:

| Property | Purpose |
| :--- | :--- |
| `reading-sync-id` | Stable, source-scoped deterministic identifier (e.g. `kindle:HIGHLIGHT:<hash>` or `grimmory:HIGHLIGHT:42`). Used for idempotent lookup before creating blocks so re-syncs never duplicate. |
| `reading-sync-hash` | Hash of the normalized **source** payload from the reader/server (detects upstream edits). |
| `reading-sync-rendered-hash` | Hash of the block text **as originally written** to Logseq (detects user edits made in Logseq). |
| `reading-sync-role` | Marks nested child blocks as `"synced-child"` (top-level highlight/note blocks omit this property). |

### Hashing Algorithm (`src/model.js`)
`stableHash(input)` computes a pure-JS **dual-32-bit FNV-1a** digest formatted as **16 lowercase hex characters**. It produces identical outputs in Logseq's browser sandbox and Node.js with zero external dependencies.

### Non-Destructive Update Rules
1. If a block with `reading-sync-id` already exists in Logseq:
   - If the block's current text hash **differs** from `reading-sync-rendered-hash`, the user edited it → **skip (preserve local edit)**.
   - If the user's configured `processedProperty` (e.g. `Processed?`) is checked → **skip (frozen)**.
   - If `reading-sync-hash` matches the incoming source payload → **skip (unchanged)**.
   - Only when unchanged locally, unprocessed, updated at source, and `updateEditedEntries` is enabled does the plugin update the block in place.
2. During **read-only preview**, `sync-engine.js` runs against a read-only proxy (`createReadOnlyLogseqProxy`) that blocks all graph mutations until the user clicks **Sync / Import N Notes**.

---

## Always-On Tombstones & Separate Storage Key

In v0.3.0, tombstone tracking is designed to prevent deleted highlights from silently reappearing ("Inbox-Zero" workflows) without risking sync-state loss:

- **Always recorded:** Synced entry IDs are tracked persistently rather than silently lost when a user toggles deletion protection on later.
- **Dedicated storage key:** Tombstones are stored separately from `logseq-reading-sync:state:<graphKey>` so large tombstone sets cannot wipe incremental sync cursors, ignored-book lists, or recent sync history if `window.localStorage` hits its ~5 MB browser quota.
- **Quota error surfacing:** Write failures surface a clear warning in the UI/logs instead of failing silently.
- **User reset:** Users can clear tombstones anytime with **Forget deleted notes** in the Reading Sync panel if they intentionally want previously deleted entries re-imported.

---

## Normalized JSON v1 & W3C Web Annotation JSON-LD

To avoid cramming every niche server or OS-specific reader into Logseq's CORS-constrained browser iframe, Reading Sync exposes two open, file-importable formats. Any external script, cron job, or headless CLI fetcher can emit either format into a local folder or WebDAV folder and let Reading Sync handle previewing, deduplication, and safe DB/Markdown writing.

### Normalized JSON v1 (`.json`)

Either a single `{ book, entries }` object or a `{ "schemaVersion": 1, "payloads": [...] }` envelope matching `src/model.js` (handled by `src/adapters/generic-json.js`):

```json
{
  "schemaVersion": 1,
  "payloads": [
    {
      "book": {
        "sourceId": "custom-fetcher",
        "externalBookId": "isbn:9780140449334",
        "title": "Meditations",
        "authors": ["Marcus Aurelius"],
        "year": "180",
        "isbn": "9780140449334",
        "url": "https://books.example.com/books/meditations"
      },
      "entries": [
        {
          "sourceId": "custom-fetcher",
          "syncId": "custom-fetcher:HIGHLIGHT:ch4-001",
          "entryType": "HIGHLIGHT",
          "text": "You have power over your mind - not outside events.",
          "note": "Focus on what I can control.",
          "chapter": "Book IV",
          "locator": "Ch. 4",
          "color": "yellow",
          "createdAt": "2026-12-20T10:15:00Z",
          "updatedAt": "2026-12-20T10:15:00Z"
        }
      ]
    }
  ]
}
```

**Recommended fields:**
- `book`: `sourceId`, `externalBookId`, `title` (required); `authors` (string array), `year`, `isbn`, `url`, `citation`, `status` (optional).
- `entries[]`: `sourceId`, `syncId` (stable unique ID), `entryType` (`"HIGHLIGHT" | "NOTE" | "BOOKMARK"`), `text` and/or `note` (required); `chapter`, `locator`, `color`, `createdAt`, `updatedAt` (optional).

### W3C Web Annotation JSON-LD (`.json`, `.jsonld`)

Standard W3C Web Annotation Data Model objects (single `Annotation`, array of `Annotation`s, or `AnnotationCollection` / `AnnotationPage` with `items` / `first.items`):

```json
{
  "@context": "http://www.w3.org/ns/anno.jsonld",
  "type": "Annotation",
  "id": "https://books.example.com/annotations/123",
  "motivation": "highlighting",
  "created": "2026-12-20T10:15:00Z",
  "body": [
    {
      "type": "TextualBody",
      "value": "Focus on what I can control.",
      "purpose": "commenting"
    }
  ],
  "target": {
    "source": "https://books.example.com/books/meditations",
    "meta": {
      "title": "Meditations",
      "authors": ["Marcus Aurelius"]
    },
    "selector": [
      {
        "type": "TextQuoteSelector",
        "exact": "You have power over your mind - not outside events."
      }
    ]
  }
}
```

- `target.selector` (`TextQuoteSelector.exact`) maps to highlight `text`.
- `body` (`TextualBody` with `purpose: "commenting"` or plain note body) maps to `note`.
- `id` produces a deterministic `syncId` so repeated imports never duplicate.
- `target.source` and `created`/`modified` map to book URL and entry timestamps.
- All imported `text`, `note`, and URLs still pass through `src/model.js` URL guards and `src/formatter.js` sanitization before writing to Logseq.

---

## Verification & Upstream Drift Architecture

Reading Sync layers four complementary test tiers so both graph modes and all 14 sources stay verified without touching personal `~/logseq` data:

1. **Fast Unit, Fuzz & Recorded-Fixture Suite (`test/*.test.js`, `.github/workflows/ci.yml`):** Exercises normalization, formatting/sanitization, read-only preview proxy contracts against real `@logseq/libs`, all 8 file parsers (including fuzz inputs), and recorded multi-page remote payloads (`test/fixtures/grimmory/`, `test/fixtures/readwise/`).
2. **Granular Logseq `2.0.4` Electron DB & On-Disk Markdown Matrix (`test/e2e/electron-feature-matrix.test.js`):** Launches an isolated Logseq `2.0.4` Electron DB graph via CDP across 12 independent feature tests (all 6 remote adapters, all 8 offline formats, strict `createJournalPage` linking, `preserveUserEdits`, tombstones, `colorTagMap`, and DB tag-namespace fallback) plus 4 on-disk Markdown graph tests.
3. **Classic Logseq `0.10.9` Markdown App E2E (`test/e2e/real-markdown-app.test.js`, `.github/workflows/e2e-markdown.yml`):** Runs the built plugin inside an isolated classic Logseq `0.10.9` Electron instance under Xvfb and verifies real `.md` files written to disk by Logseq `0.10.9` itself.
4. **Scheduled Live Self-Hosted Containers (`test/e2e/live-containers.test.js`, `.github/workflows/nightly-containers.yml`):** Boots real container images for **Apache `mod_dav` WebDAV**, **Kavita**, **Wallabag**, and **Karakeep** on loopback ports to detect upstream authentication or API schema drift early.
