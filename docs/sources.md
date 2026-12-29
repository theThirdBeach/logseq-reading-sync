# Reading Sources Guide (14 Sources)

This guide covers export and connection setup for all **14 supported sources** (8 offline file importers and 6 remote library servers), along with stability tiers and CORS configuration snippets for self-hosted servers.

---

## Stability Badges

| Badge | Meaning |
| :--- | :--- |
| **stable** | Official or well-documented format/API with low churn risk. |
| **beta** | Active, documented format/API that is still evolving; minor updates may be needed across upstream releases. |
| **unofficial** | Community-reverse-engineered or undocumented API/export shape; most likely to drift after upstream upgrades. |

> Found a broken source after an app or server upgrade? Open a **[Reading source broke](../.github/ISSUE_TEMPLATE/source_broke.md)** issue with a redacted snippet.

### Graph Support & Automated Drift Verification
- **DB-First Support Policy:** Every source below normalizes into the same internal book/entry model. **Logseq DB graphs** are the primary target for new capabilities (typed properties, `#Book`/`#Quote` classes, `createMissingColorTags`), while **Logseq Markdown graphs** remain stable/frozen for compatibility and are tested in CI against classic **Logseq Desktop `0.10.9`** ([`.github/workflows/e2e-markdown.yml`](../.github/workflows/e2e-markdown.yml)).
- **Scheduled Live Container & Recorded Fixture Checks:** Self-hosted adapters (**WebDAV**, **Kavita**, **Wallabag**, **Karakeep**) are verified on a weekly schedule against real official container images in [`.github/workflows/nightly-containers.yml`](../.github/workflows/nightly-containers.yml) (`test/e2e/live-containers.test.js`), while **Readwise** and **Grimmory** are continuously tested against sanitized multi-page recorded API payloads (`test/fixtures/readwise/`, `test/fixtures/grimmory/`).

---

## Offline File Imports (8 Sources · No Login Required)

Use **Reading Sync → Import Files** via **Choose File(s) to Preview…**, **Choose Folder…**, or **Drag-and-Drop** (25 MB per file / 50 MB per batch). Ebooks and images (`.epub`, `.pdf`, `.mobi`, `.jpg`, `.png`, etc.) are skipped automatically during folder imports.

### 1. Kindle
- **Formats:** `My Clippings.txt`, Notebook `.html`, `.csv`
- **Stability:** `stable` (HTML/CSV exports) / `beta` (`My Clippings.txt` locale variations)
- **Last verified:** 2026-12-26
- **Setup:**
  - *Kindle e-reader:* Connect via USB and select `Documents/My Clippings.txt`.
  - *Kindle mobile/desktop app:* Open a book → **Notebook → Export → Save** as `.html` or `.csv`.
- **Notes:** Re-importing skips duplicates automatically. Bookmarks are off by default.

### 2. Libby
- **Formats:** Reading Journey `.json`, `.csv`
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:** In **Libby**: **Shelf → [Book] → Reading Journey → Actions → Export Reading Data → JSON** (CSV also supported). Select one or several exported files.
- **Notes:** Bookmarks are off by default.

### 3. KOReader
- **Formats:** Export Highlights `.json`, `.lua` sidecar files
- **Stability:** `stable` (JSON export) / `beta` (`.lua` sidecars)
- **Last verified:** 2026-12-26
- **Setup:**
  - *Export Highlights plugin:* **Top menu → Tools → Export Highlights** → save as `.json`.
  - *Sidecar files:* Connect your device and select `metadata.epub.lua` (or similar `metadata.*.lua`) inside a book's `.sdr` folder, or use **Choose Folder…**.
- **Notes:** Bookmarks are off by default.

### 4. Kobo
- **Formats:** `.annot`, `.xml`, `.json`, `.csv`, `.txt`
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:**
  - *Native / Digital Editions:* Select `.annot` files from your Kobo or Adobe Digital Editions folder.
  - *Calibre:* **Kobo Utilities → Export Annotations** (or **Annotations** plugin) → save as `.json`, `.csv`, or `.txt`.
- **Notes:** `.annot` XML is parsed safely without `DOMParser`/DTD expansion. Bookmarks are off by default.

### 5. Readest
- **Formats:** Exported `.json`, `.md` / `.markdown`
- **Stability:** `stable`
- **Last verified:** 2026-12-26
- **Setup:** In **Readest**, open the book → **Notebook / Annotations → Export** → save as `.json` or `.md`.
- **Notes:** If you use Readest with Grimmory / Booklore Reading Sync, you can also sync EPUB highlights automatically through the Grimmory remote adapter below.

### 6. Moon+ Reader
- **Formats:** `.mrexpt`, `.txt`
- **Stability:** `stable`
- **Last verified:** 2026-12-26
- **Setup:** In **Moon+ Reader**, open **Bookmarks → Share / Export** and save as `.mrexpt` (or `.txt`).
- **Notes:** Bookmarks are off by default.

### 7. Normalized JSON / W3C Web Annotation
- **Formats:** `.json`, `.jsonld`
- **Stability:** `stable`
- **Last verified:** 2026-12-26
- **Setup:** Produce a **Normalized JSON v1** or **W3C Web Annotation JSON-LD** file using the schema in [docs/architecture.md](./architecture.md#normalized-json-v1--w3c-web-annotation-json-ld), then import it manually or drop it into a synced **WebDAV Folder**.
- **Best for:** Custom scripts, headless CLI fetchers, academic tools, or bridging readers without native Logseq adapters.

### 8. CSV / Universal Export (`readwise-csv`)
- **Formats:** `.csv`
- **Stability:** `stable`
- **Last verified:** 2026-12-26
- **Setup:** Export highlights from Apple Books, Google Play Books, PocketBook, or a spreadsheet as `.csv` with at least a book title column and a highlight/text column. Optional columns (author, note, chapter/location, color) are detected automatically.
- **Notes:** Loaded strictly **last** in auto-detect order so Kindle, Libby, and Kobo CSVs are claimed by their dedicated parsers first.

---

## Remote Library Servers (6 Sources · Sign-In)

Open **Reading Sync → Library Server**, choose a server, and review the trust note before signing in. All remote servers require `https://` by default (loopback addresses exempt; plain `http://` requires explicit opt-in under **Settings → Automatic Sync & Safety**).

### 9. Grimmory / Booklore
- **Auth:** Web login exchanged once for a revocable session token (`login-refresh`). Password is never saved.
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:**
  1. Enter your Server URL (e.g. `https://books.example.com`), **Web Username**, and **Web Password** (not your OPDS password).
  2. Optional: Add comma-separated shelf or tag names under **Settings → Library Server Sync**.
  3. *Readest Reading Sync:* In **Readest**, go to **Settings → Integrations → Reading Sync → Grimmory** and enter your server URL and Grimmory web login. Push/sync once inside a book. *(Note: Readest EPUB highlights sync; PDF highlights do not currently sync to Grimmory.)*

### 10. Readwise
- **Auth:** Personal access token (`api-token`)
- **Stability:** `stable`
- **Last verified:** 2026-12-27
- **Setup:**
  1. Copy your token from `https://readwise.io/access_token`.
  2. Paste it into the **Readwise** sign-in drawer.
  3. Optional: Filter synced categories under **Settings → Library Server Sync**.
- **Note:** Connects to the official Readwise v2 auth (`GET /api/v2/auth/` → `204 No Content`) and paginated export (`GET /api/v2/export/`) endpoints, verified against recorded multi-page fixtures (`test/fixtures/readwise/`) covering `books`, `articles`, `supplementals`, and `podcasts`.

### 11. Kavita
- **Auth:** Revocable API key (`api-token`)
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:**
  1. In **Kavita**, open **Account → API Key** and copy your key.
  2. Enter your Kavita Server URL (e.g. `https://kavita.example.com`) and API Key.
  3. Optional: Toggle bookmarks under **Settings → Library Server Sync**.

### 12. Wallabag
- **Auth:** OAuth Client ID + Client Secret + login exchanged for tokens (`oauth-password`). Password is discarded after login; `clientId` and `clientSecret` remain stored locally with the session so token renewal works.
- **Stability:** `stable`
- **Last verified:** 2026-12-26
- **Setup:**
  1. In **Wallabag**, open **Developer → Create a new client** to generate a **Client ID** and **Client Secret**.
  2. Enter your Wallabag URL (e.g. `https://wallabag.example.com`), Client ID, Client Secret, Username, and Password.
  3. Highlight text inside a saved article before syncing if preview shows 0 entries.

### 13. Karakeep / Hoarder
- **Auth:** API key (`api-token`)
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:**
  1. In **Karakeep** (formerly **Hoarder**), open **User Settings → API Keys** and create a key.
  2. Enter your Server URL (e.g. `https://karakeep.example.com`) and API Key.
  3. Create at least one highlight inside a saved bookmark before syncing.

### 14. WebDAV Folder (Nextcloud, Synology, Koofr, LAN WebDAV)
- **Auth:** HTTP Basic (`webdav`). **Session-only by default** — leave **Keep me signed in** unchecked unless using a dedicated read-only App Password.
- **Stability:** `beta`
- **Last verified:** 2026-12-26
- **Setup:**
  1. Create a dedicated read-only **App Password** (e.g., Nextcloud → Security → App passwords).
  2. Enter your full WebDAV folder URL (e.g. `https://cloud.example.com/remote.php/dav/files/user/ReadingExports/`), Username, and App Password.
  3. Reading Sync scans the **top level only** (subfolders are skipped) and automatically ignores ebooks and images. Upload any supported offline file format (including Normalized JSON v1 / W3C Web Annotation) and sync.

---

## CORS Configuration for Self-Hosted Servers

Because Logseq plugins run inside a browser iframe, self-hosted servers (Grimmory / Booklore, Kavita, Wallabag, Karakeep, WebDAV) must respond with valid CORS headers to allow cross-origin `fetch()` calls and `OPTIONS` preflight requests.

Replace `https://books.example.com` and the origin with your own values (prefer restricting `Access-Control-Allow-Origin` to the exact origin shown in Logseq DevTools if your setup uses a fixed origin).

### Caddy
```caddyfile
books.example.com {
    @options method OPTIONS
    handle @options {
        header Access-Control-Allow-Origin "*"
        header Access-Control-Allow-Methods "GET, POST, OPTIONS, PROPFIND"
        header Access-Control-Allow-Headers "Authorization, Content-Type, Depth"
        header Access-Control-Max-Age "86400"
        respond 204
    }

    header Access-Control-Allow-Origin "*"
    header Access-Control-Allow-Methods "GET, POST, OPTIONS, PROPFIND"
    header Access-Control-Allow-Headers "Authorization, Content-Type, Depth"

    reverse_proxy 127.0.0.1:8080
}
```

### Nginx
```nginx
location / {
    if ($request_method = 'OPTIONS') {
        add_header 'Access-Control-Allow-Origin' '*' always;
        add_header 'Access-Control-Allow-Methods' 'GET, POST, OPTIONS, PROPFIND' always;
        add_header 'Access-Control-Allow-Headers' 'Authorization, Content-Type, Depth' always;
        add_header 'Access-Control-Max-Age' 86400 always;
        return 204;
    }

    add_header 'Access-Control-Allow-Origin' '*' always;
    add_header 'Access-Control-Allow-Methods' 'GET, POST, OPTIONS, PROPFIND' always;
    add_header 'Access-Control-Allow-Headers' 'Authorization, Content-Type, Depth' always;

    proxy_pass http://127.0.0.1:8080;
}
```

### Traefik (Dynamic File / Labels Middleware)
```yaml
http:
  middlewares:
    reading-sync-cors:
      headers:
        accessControlAllowOriginList:
          - "*"
        accessControlAllowMethods:
          - GET
          - POST
          - OPTIONS
          - PROPFIND
        accessControlAllowHeaders:
          - Authorization
          - Content-Type
          - Depth
        accessControlMaxAge: 86400
```

> **Alternative if you cannot modify CORS headers:** Use an external script/CLI to fetch from your server outside the browser and drop a **Normalized JSON v1** or **W3C Web Annotation JSON-LD** file into a local folder for offline import.
