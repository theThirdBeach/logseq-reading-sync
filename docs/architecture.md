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
  Engine["src/sync-engine.js\n(preview planner, diffing,\nedit & tombstone checks)"]
  Writer["src/graph-writer.js\n(DB & Markdown abstraction)"]
  Logseq["Logseq Graph\n(DB or Markdown)"]
  UI["src/ui.js\n(panel & read-only preview)"]

  Remote --> HTTP
  Remote --> Auth
  HTTP --> Model
  Files --> Model
  Model --> Formatter
  Formatter --> Engine
  Engine -->|"Dry-run read-only proxy"| UI
  UI -->|"User confirms Sync / Import"| Engine
  Engine --> Writer
  Writer --> Logseq
```

---

## ESM & `esbuild` Bundle Layout

All source code lives as native ES modules (`"type": "module"` in `package.json`). There are no hand-ordered `<script>` tags in the shipped bundle.

- **Entrypoint:** `src/entry.js` imports:
  1. Core modules (`model.js`, `auth-store.js`, `formatter.js`, `adapters/registry.js`)
  2. Remote adapters (`grimmory.js`, `readwise.js`, `kavita.js`, `wallabag.js`, `karakeep.js`, `webdav.js`)
  3. File adapters (`kindle.js`, `koreader.js`, `kobo.js`, `readest.js`, `moonreader.js`, `libby.js`, `generic-json.js`, and **`readwise-csv.js` strictly last** so reader-specific auto-detection always runs before the generic CSV fallback)
  4. `sync-engine.js`, `ui.js`, and `../index.js`, then wires `logseq.ready(...)`.
- **Build (`scripts/build.js`):**
  - Runs `esbuild` targeting `es2022`, `platform: "browser"`, `format: "iife"`, **`minify: false`** → `dist/index.js`.
  - Vendors `@logseq/libs/dist/lsplugin.user.js` (+ license) into `dist/vendor/`.
  - Generates `dist/index.html` with zero `node_modules/` references.
  - Emits a stripped `dist/package.json` (no `dependencies`, `devDependencies`, or `scripts`).
- **Type checking (`tsconfig.json`, `src/types.d.ts`):** `tsc --noEmit` verifies JSDoc types across `// @ts-check` modules without emitting build artifacts.

---

## Graph-Writer Seam (`src/graph-writer.js`)

Logseq DB graphs and Markdown graphs expose different page, tag, property, and query semantics. Isolating those calls inside `src/graph-writer.js` keeps `sync-engine.js` focused on planning, deduplication, and safety guarantees:

- Detects whether the active graph is **DB** or **Markdown**.
- Resolves book pages (`reading-sync-id` lookup before creating a page) and respects page-title collision policies (`disambiguate`, `namespace`, `attach`).
- Maps metadata (`Author`, `Year`, `URL`, `Citation`, `Status`, `ISBN`) and `#Quote` mode fields (`Location`, `Source`) to typed DB properties or inline Markdown properties.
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
