# Reading Sync for Logseq

Bring highlights and reading notes from your favorite e-readers and library servers straight into Logseq — safely, privately, and without duplicates. Works with both **Logseq DB** and **Markdown** graphs, never deletes your blocks, and keeps any edits you make in Logseq intact.

---

## Two Ways to Sync (13 Sources)

Open the **Reading Sync** book icon in Logseq's toolbar and pick either tab:

### Tab 1: Import Files *(Offline · No login needed)*
Works completely offline with zero account setup. Supports **Choose File(s) to Preview…**, **Choose Folder…** (automatically skips ebooks and images like `.epub`, `.pdf`, `.mobi`, `.jpg`, `.png`), and **Drag-and-Drop**.

| Source | Supported Formats | Notes |
| :--- | :--- | :--- |
| **Kindle** | `My Clippings.txt`, Notebook `.html`, `.csv` | Devices & Kindle app (bookmarks off by default) |
| **Libby** | Reading Journey `.json`, `.csv` | Pick one or several exported files (bookmarks off by default) |
| **KOReader** | JSON export & `.lua` sidecar files | From Export Highlights plugin or `.sdr` folder (bookmarks off by default) |
| **Kobo** | `.annot`, `.json`, `.csv`, `.txt` | Native `.annot` or Calibre exports (bookmarks off by default) |
| **Readest** | Exported `.json` / `.md` files | Direct file exports from Readest (bookmarks off by default) |
| **Moon+ Reader** | `.mrexpt` & `.txt` | Pick your exported file(s) (bookmarks off by default) |
| **CSV / Universal Export** | Readwise CSV or any spreadsheet export | Fallback for Apple Books, Google Play Books, PocketBook, etc. |

### Tab 2: Library Server *(Automatic sync · Sign-in)*
Connect once for one-click previews and optional background syncing on startup or on a schedule.

| Server | What It Syncs | Sign-In Method |
| :--- | :--- | :--- |
| **Grimmory / Booklore** | Self-hosted ebook highlights & notes (also supports **Readest** Reading Sync) | Web login exchanged for a session token |
| **Readwise** | Official Readwise API (Kindle, Kobo, Apple Books, Libby & web highlights) | Readwise access token |
| **Kavita** | Self-hosted Kavita digital library annotations & notes | Revocable Kavita API key |
| **Wallabag** | Self-hosted or hosted Wallabag article annotations | Client ID and Client Secret + login exchanged for a token |
| **Karakeep / Hoarder** | Saved bookmark highlights & notes | API key |
| **WebDAV Folder** | Nextcloud, Synology, Koofr, LAN WebDAV — automatically pulls highlight files wirelessly! | Username + dedicated App Password (session-only by default) |

Bookmarks are **off by default** across supported sources. Adjust per-source options under **Settings → Offline File Imports (No Server Needed)** or **Settings → Library Server Sync (Automatic)**.

More reading sources can be added cleanly through the adapter contract in [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## Security & Sign-In

Reading Sync is designed to keep your credentials off your synced notes and out of Logseq's settings file:

- **Passwords are never saved** to Logseq Settings or your graph folder — when you sign in to a server like Grimmory or Wallabag, your password is exchanged once for a revocable session token stored locally on your computer (outside your synced Logseq graph).
- **Session-only mode:** Uncheck **Keep me signed in on this computer** when signing in if you want nothing saved to disk. The session stays in memory until you close Logseq (WebDAV defaults to session-only).
- **API tokens & App Passwords:** Readwise, Kavita, Karakeep, and WebDAV work cleanly with revocable API tokens or dedicated read-only App Passwords, so you never have to share your main account password.
- **Sign out anytime:** Signing out clears the stored token for that server immediately.
- **Use HTTPS whenever possible:** Remote URLs must use `https://` by default. Only turn on **Allow insecure HTTP connections** under **Settings → Automatic Sync & Safety (Library Servers Only)** for a trusted home network, VPN, or Tailscale connection.

---

## Preview Only (Read-Only Before Anything Is Written)

Every import and server sync starts with a **read-only preview**:

- Nothing is created or modified in your Logseq graph until you click **Sync / Import N Notes**.
- The preview shows which books and notes are new or updated, lets you select or skip individual books, and displays **sample formatted notes** so you can verify your layout before writing.
- Changed your mind? Click **Discard Preview** to cancel cleanly with zero changes to your graph.

---

## What Your Notes Look Like in Logseq

Reading Sync adapts to how you already take notes. Here are the most common styles:

### Note + Quote (default `note-first` layout)
```markdown
## Synced Highlights
- Ch. 4 — Good reminder to focus only on what I can control.
  > You have power over your mind - not outside events. Realize this, and you will find strength.
```

### Highlight Only (`blockquote` mode)
```markdown
## Synced Highlights
- > We suffer more often in imagination than in reality.

  — Ch. 2
```

### `#Quote` Mode (`quote-tag`) — DB & Markdown Graphs
When you switch **Quote formatting style** to `quote-tag`, passages are saved as clean `#Quote`-tagged blocks instead of `> ` blockquotes — on **both Logseq Database and Markdown graphs**:

- **Logseq DB graphs** (when the `#Quote` tag exists): attaches `#Quote` and populates typed `Location` and `Source` properties when those exist in your graph.
- **Markdown graphs:** adds inline `#Quote`, `location::`, and `source::` properties directly on the block.

```text
## Synced Highlights
- You have power over your mind - not outside events. Realize this, and you will find strength. #Quote
    location:: Ch. 4
    source:: [[Meditations]]
```

> **Tip:** Prefer seeing the quote first? Switch **Highlight & note block layout** to `quote-first` or `flat`. Customize property and tag names under **Settings → Logseq Property Mapping (Optional / Advanced)**, or change **Section heading for synced notes** under **Settings → Note Layout & Organization**.

---

## Quick Start

### 1. Install the plugin in Logseq
- **Prebuilt package (no coding needed):** Download the latest release zip, unzip it, turn **ON** **Settings → Features → Developer mode**, then go to **Plugins → Load unpacked plugin** and choose the unzipped folder.
- **For developers (from source):** Run `npm install` (and optionally `npm run build` to create a self-contained `dist/` folder), turn on **Developer mode**, and load the `logseq-reading-sync` folder (or `dist/`) as an unpacked plugin.

### 2. Open Reading Sync and choose your tab
Click the **Reading Sync** book icon in Logseq's toolbar:

- **Import Files *(Offline · No login needed)*:** Click **Choose File(s) to Preview…**, click **Choose Folder…** (automatically skips ebooks/images like `.epub`/`.pdf`), or **drag and drop** files right into the panel (up to 25 MB per file, 50 MB per batch). Review the preview and sample formatted notes, click **Sync / Import N Notes** to write them, or click **Discard Preview** to cancel cleanly.
- **Library Server *(Automatic sync · Sign-in)*:** Pick a server (Grimmory / Booklore, Readwise, Kavita, Wallabag, Karakeep / Hoarder, or WebDAV Folder), fill in your connection details, choose whether to keep **Keep me signed in on this computer** checked, and sign in. Review the read-only preview, then click **Sync / Import N Notes** (or **Discard Preview**).

> Automatic background sync on startup is **off by default** until you finish your first manual sync and enable it under **Settings → Automatic Sync & Safety (Library Servers Only)**.

---

## Settings Overview

All plugin options are organized under 5 clear headings in Logseq Settings:

1. **Settings → Library Server Sync (Automatic)** — Enable/disable each server, set server URLs, and toggle server-specific filters (such as Grimmory shelves/tags, Readwise categories, or bookmarks). Passwords and API tokens are **never** stored here.
2. **Settings → Offline File Imports (No Server Needed)** — Choose whether bookmarks are included when importing files from each offline reader.
3. **Settings → Automatic Sync & Safety (Library Servers Only)** — Auto-sync on startup, sync interval, target graph limit, whether to update entries edited in your reader, Inbox-Zero mode (**Don't re-import notes you delete in Logseq**), and **Allow insecure HTTP connections**.
4. **Settings → Note Layout & Organization** — Book page title template, duplicate-name handling, highlight & note layout, quote formatting style, section heading, chapter grouping, processed checkbox property, journal logging, color-to-tag mapping, and notes-only filter.
5. **Settings → Logseq Property Mapping (Optional / Advanced)** — Custom names for `Book` tag, `Author`, `Year`, `URL`, `Citation`, `Status`, `ISBN`, `#Quote`, `Location`, `Source`, and creating missing metadata properties in DB graphs.

---

## Everyday Controls & Power Features

- **Choose which books to sync / Ignore list:** From the Reading Sync panel, skip books you don't want in Logseq (like sample ebooks or reference manuals) and manage your ignored books list anytime.
- **Sync Current Book:** Open the Command Palette while viewing a book page and run **Sync Current Book** to check for new notes on just that book without running a full library sync.
- **Recent Sync Activity:** Open the Reading Sync panel to see a friendly history of your latest imports and syncs, including how many books and notes were added.
- **Full Resync:** Connected to a library server? Incremental sync normally checks only what changed since your last sync. Use **Full Resync** when you want to re-check every book from the start — already synced notes won't duplicate.
- **Inbox-Zero mode (Don't re-import deleted notes):** Under **Settings → Automatic Sync & Safety (Library Servers Only)**, turn on **Don't re-import notes you delete in Logseq** if you like deleting highlights after processing them into your own notes. Use **Forget deleted notes** in the **Reading Sync** panel if you ever want a previously deleted note to be imported again.

---

## Source-Specific Setup Guides

### Library Servers *(Automatic sync · Sign-in)*

<details>
<summary><strong>Grimmory / Booklore (+ Readest Reading Sync)</strong></summary>

1. In Logseq, open **Reading Sync → Library Server**, choose **Grimmory / Booklore**, and enter your **Server URL** (e.g. `https://books.example.com`), **Web Username**, and **Web Password** (not your OPDS password).
2. Your password is never saved — sign-in exchanges it once for a revocable session token stored locally outside your graph.
3. Optional: Under **Settings → Library Server Sync (Automatic)**, add comma-separated shelf or tag names to limit which books sync.

If you read in **Readest** and connect it to Grimmory / Booklore, make sure **Reading Sync** is enabled (OPDS alone only downloads ebooks):
1. In **Readest**: **Settings → Integrations → Reading Sync → Grimmory**.
2. Enter your server URL (e.g. `https://books.example.com`) and your **Grimmory web login** (not OPDS).
3. Open a book, add a highlight or note, and push/sync once to confirm.

*Good to know:* Readest does not currently sync PDF highlights to Grimmory (EPUB highlights sync normally). If a specific book's notes are missing, confirm Reading Sync / Notebook sync is toggled on for that book in Readest.

</details>

<details>
<summary><strong>Readwise</strong></summary>

1. Copy your personal access token from `https://readwise.io/access_token`.
2. In Logseq, open **Reading Sync → Library Server**, choose **Readwise**, and paste your **Readwise Access Token**.
3. Optional: Limit synced categories (e.g., books, articles, podcasts) under **Settings → Library Server Sync (Automatic)**.

</details>

<details>
<summary><strong>Kavita</strong></summary>

1. In **Kavita**, open **Account → API Key** and copy your revocable API key.
2. In Logseq, open **Reading Sync → Library Server**, choose **Kavita**, and enter your **Kavita Server URL** (e.g. `https://kavita.example.com`) and **API Key**.
3. Create a highlight or annotation inside Kavita's reader first if your preview shows 0 entries. Optional: toggle bookmarks under **Settings → Library Server Sync (Automatic)**.

</details>

<details>
<summary><strong>Wallabag</strong></summary>

1. In **Wallabag**, open **Developer → Create a new client** to generate a **Client ID** and **Client Secret**.
2. In Logseq, open **Reading Sync → Library Server**, choose **Wallabag**, and enter your **Wallabag Server URL** (e.g. `https://wallabag.example.com`), **Client ID**, **Client Secret**, **Username**, and **Password**.
3. Your password is exchanged once for a revocable sign-in token and is never saved. Your Client ID and Client Secret are stored locally alongside the sign-in token so automatic token renewal works (outside your synced Logseq graph). Highlight a passage in a saved Wallabag article before syncing.

</details>

<details>
<summary><strong>Karakeep / Hoarder</strong></summary>

1. In **Karakeep** (formerly **Hoarder**), open **User Settings → API Keys** and create an API key.
2. In Logseq, open **Reading Sync → Library Server**, choose **Karakeep / Hoarder**, and enter your **Server URL** (e.g. `https://karakeep.example.com`) and **API Key**.
3. Highlight text inside a saved bookmark first if your preview shows 0 entries.

</details>

<details>
<summary><strong>WebDAV Folder (Nextcloud, Synology, Koofr, LAN WebDAV)</strong></summary>

Pull highlight files wirelessly from any WebDAV folder — ideal for keeping exports synced from your phone or e-reader without plugging in a USB cable.

1. Create a dedicated read-only **App Password** in your cloud service (recommended — e.g., Nextcloud → Security → App passwords).
2. In Logseq, open **Reading Sync → Library Server**, choose **WebDAV Folder**, and enter your **WebDAV Folder URL** (e.g. `https://cloud.example.com/remote.php/dav/files/user/ReadingExports/`), **Username**, and **Password / App Password**.
3. Leave **Keep me signed in on this computer** unchecked for session-only access (the default for WebDAV), or check it if you used a dedicated read-only App Password.
4. Reading Sync reads files in the top level of that folder (subfolders aren't scanned) and skips ebooks and images (`.epub`, `.pdf`, `.mobi`, `.jpg`, `.png`, etc.) automatically. Upload any supported export (`My Clippings.txt`, KOReader JSON, Kobo, Readwise CSV, etc.) and sync.

</details>

### Offline File Imports *(Offline · No login needed)*

<details>
<summary><strong>Kindle (My Clippings.txt, Notebook HTML, or CSV)</strong></summary>

- **Kindle e-reader:** Connect your Kindle via USB and pick `Documents/My Clippings.txt`.
- **Kindle app:** In **Kindle**: **Notebook → Export → Save** (`.html` or `.csv`).
- Import via **Choose File(s) to Preview…**, **Choose Folder…**, or **Drag-and-Drop** — auto-detect recognizes all three formats. Re-importing safely skips duplicates.

</details>

<details>
<summary><strong>Libby (Reading Journey JSON or CSV)</strong></summary>

1. In **Libby**: **Shelf → [Book] → Reading Journey → Actions → Export Reading Data → JSON** (CSV also works).
2. Open **Reading Sync → Import Files**, select one or several exported files (or drag and drop them), review the read-only preview, and click **Sync / Import N Notes**.

</details>

<details>
<summary><strong>KOReader (JSON export or .lua sidecar file)</strong></summary>

- **JSON export:** In **KOReader**: **Top menu → Tools → Export Highlights** (via the Export Highlights plugin) and save as `.json`.
- **Sidecar file:** Connect your device and select a book's `metadata.epub.lua` (or similar `metadata.*.lua`) sidecar file from its `.sdr` folder — or use **Choose Folder…** to scan a folder automatically.

</details>

<details>
<summary><strong>Kobo (.annot, JSON, CSV, or TXT)</strong></summary>

- **Kobo / Digital Editions:** Pick your book's `.annot` file from your Kobo or Digital Editions folder.
- **Calibre:** In **Calibre**: **Kobo Utilities → Export Annotations** (or the **Annotations** plugin) and save as `.json`, `.csv`, or `.txt`.
- Review the read-only preview and click **Sync / Import N Notes** when ready.

</details>

<details>
<summary><strong>Readest (exported .json or .md files)</strong></summary>

1. In **Readest**: open your book, go to **Notebook / Annotations → Export**, and save as `.json` or `.md`.
2. In Logseq, open **Reading Sync → Import Files** and add one or more exported files via **Choose File(s) to Preview…**, **Choose Folder…**, or **Drag-and-Drop**.
3. Check the read-only preview and sample formatted notes, then click **Sync / Import N Notes**.

</details>

<details>
<summary><strong>Moon+ Reader (.mrexpt or TXT)</strong></summary>

1. In **Moon+ Reader**: **Bookmarks → Share / Export** and save as a `.mrexpt` file (`.txt` exports also work).
2. Open **Reading Sync → Import Files** and pick or drag in your exported file(s).

</details>

<details>
<summary><strong>CSV / Universal Export (Readwise, Apple Books, Google Play Books, PocketBook, etc.)</strong></summary>

1. In your reader or spreadsheet app, export your highlights as `.csv`.
2. Any `.csv` with a book title column and a highlight/text column works — optional columns for author, note, chapter/location, and color are picked up automatically.
3. Because **CSV / Universal Export** acts as a universal fallback, reader-specific formats are always detected first.

</details>

---

## Book Page Naming & Same-Title Protection

Your book pages stay organized even when two titles overlap:

- **Two different books with the same title:** Reading Sync keeps them separate instead of mixing highlights onto one page — creating distinct pages such as `[[From Here to Eternity (James Jones)]]` and `[[From Here to Eternity (Caitlin Doughty)]]`.
- **A book title that matches an existing concept note:** Under **Settings → Note Layout & Organization**, **When a book shares a name with an existing note page** lets you choose:
  - **`disambiguate` (default):** Create a separate page like `[[Flow (Book)]]` (customize the label via **Extra label for duplicate book names**).
  - **`namespace`:** Put the book under a prefix like `[[Books/Flow]]`.
  - **`attach`:** Add the book's highlights directly to the existing `[[Flow]]` page.
- **Custom naming templates:** Change **Book page title template** using `{{title}}`, `{{author}}`, `{{year}}`, and `{{source}}` — for example `{{title}} (Book)`, `Book - {{title}}`, or `Books/{{title}}`.

---

## Markdown Graph Tip

Reading Sync stores a few tiny hidden tracking properties on synced blocks so it never duplicates or overwrites your edits. On **Markdown graphs**, add this line to your `logseq/config.edn` file so those properties stay tucked out of sight:

```clojure
:block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}
```

---

## Optional Workflow Tweaks

Find these under **Settings → Note Layout & Organization**:

- **Section heading for synced notes:** Keep `Synced Highlights` as a two-stage inbox, set it to `Reference Jots` to match an existing template, or leave it blank to append at the bottom of each book page. Leading `#` markers are ignored when matching.
- **Link quotes back to the book page:** Adds a link back to the book page (or fills the `Source` property in `#Quote` mode) on each synced quote.
- **Processed checkbox property (optional):** Set a checkbox property like `Processed?` to attach an unchecked box to each new entry. Checking it in Logseq freezes that block from future sync updates.
- **Group entries by chapter:** Creates one sub-heading per chapter and nests its highlights underneath.
- **Log newly synced books in today's journal:** Appends a grouped `Reading Sync` parent block to today's journal (or a concise summary line when more than 10 books update in one sync).
- **Highlight color to tag mapping (optional):** Map highlight colors to existing Logseq tags, e.g. `yellow=Reference, pink=Question`.
- **Only sync entries that have a note:** Skip bare highlights that have no written comment.
- **Multiple authors in DB graphs:** If your DB graph's `Author` property only allows a single value, Reading Sync safely saves the first author page instead of erroring.

---

## Plain-English FAQ

### Will this overwrite or delete notes I edited in Logseq?
No. The plugin never deletes pages or blocks from your graph. Every synced note keeps a lightweight fingerprint of what was originally written; if you edit the text in Logseq (or check your `Processed?` box), future syncs leave your version alone. If you use Inbox-Zero mode (**Don't re-import notes you delete in Logseq** under **Settings → Automatic Sync & Safety (Library Servers Only)**), notes you remove in Logseq stay removed unless you click **Forget deleted notes**.

### Are my server passwords saved?
No. Passwords are never saved to Logseq Settings or your graph folder. Sign-in exchanges them once for a revocable session token stored locally on your computer outside your synced graph. Uncheck **Keep me signed in on this computer** for session-only mode with nothing written to disk. For Readwise, Kavita, Karakeep, and WebDAV, revocable API tokens or dedicated read-only App Passwords are supported directly.

### What is the difference between a Logseq DB graph and a Markdown graph?
- **Markdown graph:** Stores your notes as standard `.md` files in a folder on your computer. Use the `:block-hidden-properties` snippet above to keep tracking lines hidden.
- **Logseq DB graph:** Stores your notes in Logseq's built-in database with structured tags (like `#Book` and `#Quote`) and typed properties (like `Author`, `Year`, and `Location`). Reading Sync automatically detects which graph type you have open and adapts.

### How do I avoid duplicate syncs across multiple computers?
Each synced item carries a unique ID so re-syncing won't create duplicates. When using Logseq Sync across multiple devices, open **Settings → Automatic Sync & Safety (Library Servers Only)** and either enable **Auto-sync on Logseq startup** on only one primary computer, or set **Target graph for auto-sync (optional)**. Startup sync also waits a random 8–15 seconds before running so two computers are less likely to write at the exact same moment.

---

## Troubleshooting

| Problem | What Usually Causes It | How to Fix It |
| :--- | :--- | :--- |
| **Sign-in fails (401 / 403)** | Wrong token, expired session, or using an OPDS password for Grimmory | Re-enter your credentials or create a fresh API key / App Password. For Grimmory, use your regular web login, not OPDS. |
| **Can't reach the server / timed out** | VPN or Tailscale is off, or the server is asleep | Connect your VPN/Tailscale on this computer and make sure the server URL opens in your browser. |
| **Blocked `http://` or bad web address** | Missing `https://` or redirect to a different server | Use the full `https://` address (e.g. `https://books.example.com`). Only allow `http://` on a trusted home network under **Settings → Automatic Sync & Safety (Library Servers Only)**. |
| **Connected, but 0 highlights found** | No highlights saved on the server yet, or a shelf/category filter hides all books | Check the server-specific guide above and verify any filter under **Settings → Library Server Sync (Automatic)**. |
| **A warning says the same note appeared twice** | A synced block was copied in Logseq, duplicating its hidden tracking ID | Reading Sync safely reuses the first match and never deletes anything. Review the warning and merge manually if you want. |
| **`Author` or another property is missing in Preview** | That property doesn't exist in your DB graph yet | Match the exact property name under **Settings → Logseq Property Mapping (Optional / Advanced)**, or turn on **Create missing metadata properties**. |
| **A deleted note won't come back on re-sync** | **Don't re-import notes you delete in Logseq** (Inbox-Zero mode) is turned on | Click **Forget deleted notes** in the **Reading Sync** panel, or turn that setting off and run **Full Resync**. |
| **Folder import skipped my ebooks** | Expected behavior — Reading Sync skips ebooks/images like `.epub` and `.pdf` | Export or include supported highlight files (`.txt`, `.json`, `.md`, `.html`, `.csv`, `.lua`, `.annot`, `.mrexpt`). |

---

## Development

```bash
npm install
npm test
npm run build
```

Want to add a new reading source or contribute a fix? See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT
