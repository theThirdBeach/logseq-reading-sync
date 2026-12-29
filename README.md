# Reading Sync for Logseq

[![CI](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/ci.yml)
[![Markdown E2E](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/e2e-markdown.yml/badge.svg)](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/e2e-markdown.yml)
[![Release](https://img.shields.io/github/v/release/theThirdBeach/logseq-reading-sync)](https://github.com/theThirdBeach/logseq-reading-sync/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

Bring highlights and reading notes from your e-readers, library servers, and export files straight into Logseq — safely, privately, and without duplicates. Built for **Logseq DB graphs** first, with full support for **Markdown graphs**. Every sync starts with a read-only preview, never deletes your blocks, and leaves your own Logseq edits intact.

<!-- Demo GIF & screenshots captured directly from Logseq Desktop 2.0.4 (DB graph) with built dist/ -->
![Reading Sync animated demo in Logseq 2.0.4 DB graph](./docs/assets/demo.gif)

---

## Screenshots *(Captured in Real Logseq 2.0.4 DB Graph)*

| Import Files Panel | Read-Only Preview Card |
| :---: | :---: |
| ![Reading Sync panel on the Import Files tab](./docs/assets/01-panel-import-files.png) | ![Read-only preview card showing sample formatted notes and book filter](./docs/assets/02-preview-card.png) |

| Library Server Sign-In Drawer | Synced *Meditations* Book Page (DB Graph) |
| :---: | :---: |
| ![Library Server tab with Grimmory Quick Sign-In drawer and trust note](./docs/assets/03-server-signin.png) | ![Meditations page in a Logseq 2.0.4 DB graph with Book properties, Synced Highlights, and Quote blocks](./docs/assets/04-synced-db-page.png) |

---

## Supported Sources (14 Total)

Click the **Reading Sync** book icon in Logseq's toolbar to choose between offline file imports and remote library servers. Bookmarks are off by default across supported sources.

### Offline File Imports (8 Sources · No Login Required)

Works completely offline via **Choose File(s) to Preview…**, **Choose Folder…** (automatically skips ebooks and images such as `.epub`, `.pdf`, `.mobi`, `.jpg`, `.png`), or **Drag-and-Drop** (up to 25 MB per file / 50 MB per batch).

| Source | Formats | Best For |
| :--- | :--- | :--- |
| **Kindle** | `My Clippings.txt`, Notebook `.html`, `.csv` | Kindle e-readers & Kindle app exports |
| **Libby** | Reading Journey `.json`, `.csv` | Library loans exported from Libby |
| **KOReader** | Export Highlights `.json`, `.lua` sidecar | KOReader devices & `.sdr` folders |
| **Kobo** | `.annot`, `.xml`, `.json`, `.csv`, `.txt` | Native Kobo/ADE files & Calibre exports |
| **Readest** | Exported `.json`, `.md` | Direct file exports from Readest |
| **Moon+ Reader** | `.mrexpt`, `.txt` | Moon+ Reader Android backups & exports |
| **Normalized JSON / W3C Web Annotation** | `.json`, `.jsonld` | Custom scripts, external fetchers, & W3C Web Annotation tools |
| **CSV / Universal Export** | Readwise-style or generic `.csv` | Fallback for Apple Books, Google Play Books, PocketBook, & spreadsheets |

### Remote Library Servers (6 Sources · Sign-In)

Connect directly from Logseq for one-click previews and optional startup or scheduled background syncing while desktop Logseq is open.

| Server | Auth Method | Notes |
| :--- | :--- | :--- |
| **Grimmory / Booklore** | Web login → revocable session token | Also syncs **Readest** Reading Sync EPUB highlights |
| **Readwise** | Readwise access token | Syncs highlights aggregated via the Readwise API |
| **Kavita** | Revocable API key | Digital library annotations & notes |
| **Wallabag** | OAuth Client ID + Secret + login → token | Saved article annotations |
| **Karakeep / Hoarder** | API key | Saved bookmark highlights & notes |
| **WebDAV Folder** | Username + App Password (session-only default) | Wireless folder sync via Nextcloud, Synology, Koofr, or LAN WebDAV |

See [docs/sources.md](./docs/sources.md) for step-by-step export instructions, stability tiers, verification dates, and CORS header snippets for self-hosted servers.

> **Bridging external or cross-platform fetchers:** Reading Sync accepts the documented **Normalized JSON v1** and **W3C Web Annotation JSON-LD** formats ([docs/architecture.md](./docs/architecture.md#normalized-json-v1--w3c-web-annotation-json-ld)). You can run your own script or scheduled fetcher outside Logseq (avoiding browser CORS limits and desktop-open requirements) and drop the output into a watched local folder or WebDAV folder for Reading Sync to preview and import cleanly.

---

## Installation

### Compatibility
- **Minimum Logseq version:** Logseq Desktop `0.10.x+` for Markdown graphs, or Logseq DB Desktop `0.11.x+` for DB graphs. *(Logseq DB graphs remain under active upstream development; see `test:real-graph` and [docs/troubleshooting.md](./docs/troubleshooting.md) if Logseq changes an internal API.)*
- **Runtime:** Desktop Electron app (iframe plugin).

### Option 1: Logseq Marketplace *(Pending Final Polish & Release)*
Once the `v0.3.0` release is published and merged into `logseq/marketplace`, install **Reading Sync** directly from **Plugins → Marketplace** inside Logseq.

### Option 2: Prebuilt Release Zip
1. Download `logseq-reading-sync-v0.3.0.zip` from [GitHub Releases](https://github.com/theThirdBeach/logseq-reading-sync/releases).
2. Unzip it so you have a `logseq-reading-sync/` folder containing `index.html`, `index.js`, `package.json`, `icon.svg`, and `vendor/`.
3. In Logseq, enable **Settings → Features → Developer mode**.
4. Open **Plugins → Load unpacked plugin** and select the unzipped `logseq-reading-sync/` folder.

### Option 3: Build from Source
```bash
git clone https://github.com/theThirdBeach/logseq-reading-sync.git
cd logseq-reading-sync
npm ci --ignore-scripts
npm run build
```
Then enable **Developer mode** in Logseq and load the generated `dist/` folder via **Plugins → Load unpacked plugin**.

---

## DB-First Support Policy & Graph Comparison

Reading Sync follows an explicit **DB-First Support Policy**:

- **Logseq DB graphs (Primary Target):** All new schema, tagging, query, and UX capabilities target Logseq DB graphs first — including typed properties (`Author`, `Year`, `URL`, `Citation`, `Status`, `ISBN`), `#Book` and `#Quote` classes, auto-created metadata properties (`createMissingMetadataProperties`) and highlight color tags (`createMissingColorTags`), DB tag-namespace collision guards (automatically falling back to `Title (Tag)` if a `Tag/{{title}}` page template collides with a DB tag), and progressive settings disclosure (`showAdvancedSettings`).
- **Logseq Markdown graphs (Stable / Frozen for Compatibility):** Classic file-based Markdown support is kept stable and feature-frozen for compatibility rather than receiving DB-only class features. Markdown graphs are continuously verified in CI against the real classic **Logseq Desktop `0.10.9`** application ([`.github/workflows/e2e-markdown.yml`](./.github/workflows/e2e-markdown.yml)) to guarantee safe `.md` disk writes, pre-block preservation, idempotent `reading-sync-*` properties, local-edit protection, and tombstones.

Reading Sync detects your active graph type automatically and routes all graph operations through a dedicated abstraction layer.

| Aspect | Logseq DB Graph (Primary) | Logseq Markdown Graph (Compatibility) |
| :--- | :--- | :--- |
| **Support tier** | **Primary** — receives all new capabilities | **Stable / Frozen** — CI-tested in Logseq `0.10.9` |
| **Storage format** | Built-in SQLite/DataScript database | Local `.md` files |
| **Book tag & metadata** | Typed `#Book` tag & properties (`Author`, `Year`, `URL`, `ISBN`, etc.) | Page properties (`author::`, `year::`, `url::`, `isbn::`, etc.) |
| **`#Quote` style mode** | Attaches `#Quote` tag + typed `Location` & `Source` properties (when present) | Adds inline `#Quote`, `location::`, and `source::` properties |
| **Highlight color tags** | Attaches `#Tag` classes & optionally auto-creates missing tags (`createMissingColorTags`) | Appends inline `#Tag` markers mapped via `colorTagMap` |
| **Tag-namespace guard** | Detects `Tag/{{title}}` collisions with DB `#Tag` entities and falls back safely | Allows standard `Folder/Title` namespace hierarchies |
| **Hidden tracking fields** | Stored as DB properties (`reading-sync-*`) | Stored as block properties; hide them via `logseq/config.edn` (see below) |
| **Duplicate / edit safety** | Identical `reading-sync-id` & content hash protection | Identical `reading-sync-id` & content hash protection |
| **Multi-author fallback** | Safely uses first author if DB `Author` property is single-value | Writes comma/link list on the page |

On **Markdown graphs**, add this to your `logseq/config.edn` to keep tracking properties tucked out of sight:

```clojure
:block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}
```

---

## Privacy, Network & CORS Summary

Reading Sync is built for direct, local-first reading workflows — **no developer server, no cloud middleman, no analytics, and no crash reporting.** It only talks to servers you explicitly configure (plus `https://readwise.io` if you enable Readwise), requires `https://` by default (loopback exempt), and rejects redirects (`redirect: "error"`) so tokens can never bounce to another site.

**Pick the privacy level you're comfortable with:**
- **Offline File Import (zero network, zero logins):** All 8 file adapters read files strictly in memory on your computer.
- **Library Server — Session-Only:** Uncheck **Keep me signed in on this computer** so tokens stay in memory only and disappear when Logseq closes.
- **Library Server — Keep Me Signed In:** Passwords, API keys, and tokens are **never** written to your Logseq graph or `settings.json` (so they cannot leak into Git, iCloud, Dropbox, or Logseq Sync). Because Logseq plugins don't have an OS keychain API, opted-in sessions are saved locally as plaintext JSON in Logseq's `window.localStorage` profile — readable only from your unlocked computer account or another plugin sharing Logseq's plugin origin. Prefer revocable API keys, revocable server sessions, or a read-only App Password for WebDAV (which defaults to session-only).

**Why this is safer than common alternatives:** Unlike cloud highlight aggregators (which store your library on vendor servers), browser cookie scrapers (which touch retail shopping sessions), or external sync binaries (which run outside Logseq's sandbox), Reading Sync talks directly to your files/server, ships readable unminified code with only `@logseq/libs` at runtime, previews changes read-only, sanitizes untrusted text against Logseq macro/embed/`javascript:` injection, and contains zero Logseq deletion API calls.

Self-hosted servers must send valid **CORS headers** (a standard browser security boundary for plugins inside an iframe) — see [docs/sources.md](./docs/sources.md#cors-configuration-for-self-hosted-servers) for copy-paste snippets.

Read the plain-English guide and full technical disclosure in [docs/privacy.md](./docs/privacy.md).

---

## Everyday Workflow & Safety

- **Read-only preview first:** Nothing is written until you click **Sync / Import N Notes**. Click **Discard Preview** to cancel cleanly.
- **Never deletes or overwrites your edits:** The plugin contains zero destructive Logseq deletion API calls. Every synced entry carries a fingerprint; edited blocks and checked `Processed?` items are left untouched.
- **Always-on tombstones (Inbox-Zero friendly):** Deleted synced entry IDs are remembered under a dedicated local storage key (separate from sync cursors) so notes you intentionally delete in Logseq won't silently reappear. Use **Forget deleted notes** in the panel if you want them re-imported.
- **Same-title protection:** Distinct books sharing a title (or colliding with an existing concept page) stay separated via `disambiguate` (default), `namespace`, or `attach` policies and customizable `{{title}}`, `{{author}}`, `{{year}}`, `{{source}}` templates.
- **Sync Current Book:** Run **Sync Current Book** from the Command Palette while viewing a book page.

---

## Starter Logseq Queries

Paste any of these into a Logseq page or dashboard (adjust tag/property names if you customized them under **Settings → Logseq Property Mapping**, with **Show advanced settings** enabled when customizing advanced property names). **Logseq DB queries are listed first** per the DB-First Support Policy, followed by classic Markdown queries.

### 1. All Synced Books — Datalog (Logseq DB)
```clojure
#+BEGIN_QUERY
{:title "All Synced Books (DB)"
 :query [:find (pull ?p [*])
         :where
         [?t :block/title "Book"]
         [?p :block/tags ?t]]}
#+END_QUERY
```

### 2. Unreviewed Synced Quotes — Datalog (Logseq DB, `#Quote` style)
```clojure
#+BEGIN_QUERY
{:title "Synced Quotes (DB)"
 :query [:find (pull ?b [*])
         :where
         [?t :block/title "Quote"]
         [?b :block/tags ?t]]}
#+END_QUERY
```

### 3. Simple Tag Queries (Logseq DB)
```clojure
{{query (page-tags #Book)}}
```
```clojure
{{query (and #Quote (property :Source))}}
```

### 4. Recent Synced Highlights (Markdown Compatibility)
```clojure
#+BEGIN_QUERY
{:title "Recent Reading Sync Highlights"
 :query [:find (pull ?b [*])
         :where
         [?b :block/properties ?p]
         [(get ?p :reading-sync-id)]
         [(get ?p :reading-sync-role "") ?role]
         [(not= ?role "synced-child")]]
 :result-transform (fn [result] (take 25 (reverse result)))}
#+END_QUERY
```

### 5. Unreviewed Highlights (Markdown Compatibility, with `Processed?` property enabled)
```clojure
#+BEGIN_QUERY
{:title "Unreviewed Highlights"
 :query [:find (pull ?b [*])
         :where
         [?b :block/properties ?p]
         [(get ?p :reading-sync-id)]
         [(get ?p :reading-sync-role "") ?role]
         [(not= ?role "synced-child")]
         [(get ?p :processed? false) ?done]
         [(not= ?done true)]]}
#+END_QUERY
```

*(For Logseq Markdown graphs using `tags:: Book`, `{{query (page-property :tags "Book")}}` lists your books.)*

---

## Documentation

| Document | Contents |
| :--- | :--- |
| [docs/sources.md](./docs/sources.md) | Setup & export guides for all 14 sources, verification dates, stability tiers, & CORS snippets |
| [docs/privacy.md](./docs/privacy.md) | Plain-English privacy guide, security paradigm comparison, credential/storage disclosure, endpoints, & safeguards |
| [docs/architecture.md](./docs/architecture.md) | Mermaid data-flow diagram, ESM/esbuild layout, `graph-writer.js`, identity/hashes, tombstones, & Normalized JSON v1 / W3C Web Annotation schemas |
| [docs/troubleshooting.md](./docs/troubleshooting.md) | CORS diagnostics, Logseq DB vs. MD quirks, DevTools logs, `MAX_PAGES` truncation, quota warnings, & resetting state |
| [CHANGELOG.md](./CHANGELOG.md) | Release history & upgrade notes (`0.3.0`, `0.2.0`) |
| [SECURITY.md](./SECURITY.md) | Supported versions, vulnerability reporting, & threat model summary |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Local dev setup, adapter contract, safety invariants, quarterly upstream playbook, & release checklist |

## Development

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
```

## License

MIT — see [LICENSE](./LICENSE).
