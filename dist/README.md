# Reading Sync for Logseq

[![CI](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/theThirdBeach/logseq-reading-sync/actions/workflows/ci.yml)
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

## DB vs. Markdown Graph Comparison

Reading Sync detects your active graph type automatically and routes all graph operations through a dedicated abstraction layer.

| Aspect | Logseq DB Graph (Primary) | Logseq Markdown Graph |
| :--- | :--- | :--- |
| **Storage format** | Built-in SQLite/DataScript database | Local `.md` files |
| **Book tag & metadata** | Typed `#Book` tag & properties (`Author`, `Year`, `URL`, `ISBN`, etc.) | Page properties (`author::`, `year::`, `url::`, `isbn::`, etc.) |
| **`#Quote` style mode** | Attaches `#Quote` tag + typed `Location` & `Source` properties (when present) | Adds inline `#Quote`, `location::`, and `source::` properties |
| **Hidden tracking fields** | Stored as DB properties (`reading-sync-*`) | Stored as block properties; hide them via `logseq/config.edn` (see below) |
| **Duplicate / edit safety** | Identical `reading-sync-id` & content hash protection | Identical `reading-sync-id` & content hash protection |
| **Multi-author fallback** | Safely uses first author if DB `Author` property is single-value | Writes comma/link list on the page |

On **Markdown graphs**, add this to your `logseq/config.edn` to keep tracking properties tucked out of sight:

```clojure
:block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}
```

---

## Privacy, Network & CORS Summary

Reading Sync is built for local-first reading workflows and follows a strict transparency policy:

- **Zero telemetry:** No analytics, crash reporting, tracking pixels, or calls to any author-controlled server.
- **Network destinations:** Reading Sync only contacts URLs you explicitly configure (plus `https://readwise.io` if you enable Readwise). All remote requests require `https://` by default (loopback addresses exempt; plain `http://` requires explicit opt-in) and reject HTTP redirects (`redirect: "error"`) so tokens cannot leak cross-origin.
- **Where credentials live (honest disclosure):** Logseq plugin settings (`settings.json`) are **never** used for passwords, tokens, API keys, or client secrets. Instead, tokens you choose to persist live as **plaintext JSON in `window.localStorage`** inside Logseq's local Electron profile (outside your synced graph folder). Because Electron plugins share an origin, uncheck **Keep me signed in on this computer** for memory-only sessions whenever you prefer zero disk persistence.
  - **Wallabag:** Exchanges your password once for tokens and stores `clientId` + `clientSecret` alongside them so automatic token renewal works.
  - **WebDAV:** Uses HTTP Basic auth over HTTPS and defaults to **session-only** (not persisted). Only persist WebDAV credentials if you use a dedicated read-only App Password.
- **CORS requirement for self-hosted servers:** Because Logseq runs plugins inside a browser iframe, self-hosted servers (Grimmory / Booklore, Kavita, Wallabag, Karakeep, WebDAV) must send valid **CORS headers** allowing requests from Logseq's plugin origin (or be accessed via a CORS-enabled reverse proxy or the offline WebDAV/Normalized JSON folder workflow).
- **Content safety:** Imported text is sanitized against Logseq macro/embed injection (`{{...}}`, `((uuid))`) and non-`http(s)` link schemes before writing blocks.

Read the full disclosure in [docs/privacy.md](./docs/privacy.md).

---

## Everyday Workflow & Safety

- **Read-only preview first:** Nothing is written until you click **Sync / Import N Notes**. Click **Discard Preview** to cancel cleanly.
- **Never deletes or overwrites your edits:** The plugin contains zero destructive Logseq deletion API calls. Every synced entry carries a fingerprint; edited blocks and checked `Processed?` items are left untouched.
- **Always-on tombstones (Inbox-Zero friendly):** Deleted synced entry IDs are remembered under a dedicated local storage key (separate from sync cursors) so notes you intentionally delete in Logseq won't silently reappear. Use **Forget deleted notes** in the panel if you want them re-imported.
- **Same-title protection:** Distinct books sharing a title (or colliding with an existing concept page) stay separated via `disambiguate` (default), `namespace`, or `attach` policies and customizable `{{title}}`, `{{author}}`, `{{year}}`, `{{source}}` templates.
- **Sync Current Book:** Run **Sync Current Book** from the Command Palette while viewing a book page.

---

## Starter Logseq Queries

Paste any of these into a Logseq page or dashboard (adjust tag/property names if you customized them under **Settings → Logseq Property Mapping**).

### All Synced Books (Logseq DB)
```clojure
{{query (page-tags #Book)}}
```

### All Synced Quotes (Logseq DB, when using `#Quote` style)
```clojure
{{query (and #Quote (property :Source))}}
```

### Recent Synced Highlights (Markdown & Datalog)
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

### Unreviewed Highlights (Markdown, with `Processed?` property enabled)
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
| [docs/privacy.md](./docs/privacy.md) | Full data-handling disclosure, plaintext `localStorage`, endpoints, credential wipe, & sanitizers |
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
