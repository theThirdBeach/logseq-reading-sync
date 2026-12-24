# Reading Sync for Logseq

Bring highlights and reading notes from your favorite e-readers straight into Logseq — safely, privately, and without duplicates. Works with both **Logseq DB** and **Markdown** graphs, never deletes your blocks, and keeps any edits you make in Logseq intact.

---

## Supported E-Readers & Apps

| Source | Type | Supported Formats | Setup Needed |
| :--- | :--- | :--- | :--- |
| **Kindle** | File Import | Devices & Kindle App: `My Clippings.txt`, Notebook `.html`, `.csv` | None — pick your file (bookmarks off by default) |
| **Libby** | File Import | Reading Journey `.json`, `.csv` | None — pick your exported file (bookmarks off by default) |
| **KOReader** | File Import | JSON export & `.lua` sidecar files | None — pick your export or sidecar file (bookmarks off by default) |
| **Kobo** | File Import | `.annot`, `.json`, `.csv`, `.txt` | None — pick your exported file (bookmarks off by default) |
| **Readest** | File Import / Remote | Direct `.json` / `.md` export, plus remote sync via Grimmory | None for file export; server login for remote sync (bookmarks off by default) |
| **Moon+ Reader** | File Import | `.mrexpt` & `.txt` | None — pick your exported file (bookmarks off by default) |
| **Grimmory / Booklore** | Remote Server | Remote server sync, incl. **Readest** Reading Sync (`v3.7.0+`) | Server URL + web login (**Settings → Remote Server Connections**) |
| **CSV / Universal Export** | File Import | Readwise CSV or any spreadsheet export — works with Apple Books, Google Play Books, PocketBook, etc. | None — pick any `.csv` with book title & highlight columns |

Bookmarks are **off by default** across all readers. Turn them on for any reader under **Settings → File Import Sources** (or **Settings → Remote Server Connections** for Grimmory).

More reading sources can be added cleanly through the adapter contract in [CONTRIBUTING.md](./CONTRIBUTING.md).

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

> **Tip:** Prefer seeing the quote first? Switch **Highlight & note block layout** to `quote-first` or `flat`. You can also customize the **Quote tag name**, **Location property name**, and **Source property name** under **Settings → Logseq Property Mapping (Optional / Advanced)**. Want highlights to go straight into an existing section like `Reference Jots`? Change **Section heading for synced notes** in **Settings → Note Layout & Organization**.

---

## Quick Start (3 Steps)

### First, install the plugin in Logseq
- **Prebuilt package (no coding needed):** Download the latest release zip, unzip it, turn **ON** **Settings → Features → Developer mode**, then go to **Plugins → Load unpacked plugin** and choose the unzipped folder.
- **For developers (from source):** Run `npm install` (and optionally `npm run build` to create a self-contained `dist/` folder), turn on **Developer mode**, and load the `logseq-reading-sync` folder (or `dist/`) as an unpacked plugin.

Then pick **either** path below:

### Option A: Import from a file (no server setup needed)
1. Export your reading notes from your e-reader or app (see [Source-Specific Setup Guides](#source-specific-setup-guides) below).
2. Click the **Reading Sync** book icon in Logseq's toolbar.
3. In the **Import Reading Notes** dropdown, leave **Auto-detect (all supported readers)** selected (or pick your specific reader), then click **Import Reading Notes…** and choose one or more files (up to 25 MB each, 50 MB per batch).
4. Review the **Preview Changes** summary to see which books and notes will be added, then click **Confirm & Import**.

### Option B: Connect a remote library server
1. Click the **Reading Sync** book icon in Logseq's toolbar and choose **Set Up Grimmory**.
2. Enter your **Server URL** (e.g. `https://books.example.com`), **Web Username**, and **Web Password**, then click **Save & Test**.
   - Want only certain books? Add comma-separated names to **Limit to shelves / tags (optional)** under **Settings → Remote Server Connections**.
3. Click **Preview Changes** to see which books and properties will be touched before anything is written, then click **Confirm & Sync**.

> Automatic background sync on startup is **off by default** until you finish your first manual sync and turn it on under **Settings → Automatic Sync & Safety**.

---

## Everyday Controls & Power Features

- **Choose which books to sync / Ignore list:** From the Reading Sync panel, skip books you don't want in Logseq (like sample ebooks or reference manuals) and manage your ignored books list anytime.
- **Sync Current Book:** Open the Command Palette while viewing a book page and run **Sync Current Book** to check for new notes on just that book without running a full library sync.
- **Recent Sync Activity:** Open the Reading Sync panel to see a plain-English history of your latest imports and syncs, including how many books and notes were added.
- **Full Resync:** Connected to a remote server? Incremental sync normally checks only what changed since your last sync. Use **Full Resync** when you want to re-check every book from the start — already synced notes won't duplicate.
- **Inbox-Zero mode (Don't re-import deleted notes):** Under **Settings → Automatic Sync & Safety**, turn on **Don't re-import notes you delete in Logseq** if you like deleting highlights after processing them into your own notes. Use **Forget deleted notes** in the **Reading Sync** panel if you ever want a previously deleted note to be imported again.

---

## Book Page Naming & Same-Title Protection

Your book pages stay organized even when two titles overlap:

- **Two different books with the same title:** If you read both *From Here to Eternity* by James Jones and *From Here to Eternity* by Caitlin Doughty, Reading Sync keeps them separate instead of mashing their highlights onto one page — creating distinct pages such as `[[From Here to Eternity (James Jones)]]` and `[[From Here to Eternity (Caitlin Doughty)]]`.
- **A book title that matches an existing concept note:** If you already have a personal note page called `[[Flow]]` (not tagged as a book), Reading Sync won't clutter it with highlights by default. Under **When a book shares a name with an existing note page**, you can choose:
  - **`disambiguate` (default):** Create a separate page like `[[Flow (Book)]]` (customize the label via **Extra label for duplicate book names**).
  - **`namespace`:** Put the book under a prefix like `[[Books/Flow]]`.
  - **`attach`:** Add the book's highlights directly to the existing `[[Flow]]` page.
- **Custom naming templates:** Change **Book page title template** using `{{title}}`, `{{author}}`, `{{year}}`, and `{{source}}` — for example `{{title}} (Book)`, `Book - {{title}}`, or `Books/{{title}}`.

---

## Markdown Graph Tip

Reading Sync stores a few tiny hidden tracking properties on synced blocks so it never duplicates or overwrites your edits. On **Markdown graphs**, add this line to your `logseq/config.edn` file so those properties stay tucked out of sight and your pages look crisp and clean:

```clojure
:block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}
```

---

## Source-Specific Setup Guides

<details>
<summary><strong>Kindle (My Clippings.txt, Notebook HTML, or CSV)</strong></summary>

- **Kindle e-reader:** Connect your Kindle via USB and pick `Documents/My Clippings.txt`.
- **Kindle app:** In **Kindle**: **Notebook → Export → Save** (`.html` or `.csv`).
- Import via **Import Reading Notes…** — **Auto-detect (all supported readers)** recognizes all three formats automatically. Re-importing later safely skips duplicates.

</details>

<details>
<summary><strong>Libby (Reading Journey JSON or CSV)</strong></summary>

1. In **Libby**: **Shelf → [Book] → Reading Journey → Actions → Export Reading Data → JSON** (CSV also works).
2. In Logseq, click the **Reading Sync** toolbar icon, leave **Import Reading Notes** on **Auto-detect (all supported readers)** (or choose **Libby**), and click **Import Reading Notes…**.
3. Pick one or several exported files at once, check **Preview Changes**, and click **Confirm & Import**.

</details>

<details>
<summary><strong>KOReader (JSON export or .lua sidecar file)</strong></summary>

- **JSON export:** In **KOReader**: **Top menu → Tools → Export Highlights** (via the Export Highlights plugin) and save as `.json`.
- **Sidecar file:** Connect your device and pick a book's `metadata.epub.lua` (or similar `metadata.*.lua`) sidecar file from its `.sdr` folder.
- Import one or many files at once using **Import Reading Notes…**.

</details>

<details>
<summary><strong>Kobo (.annot, JSON, CSV, or TXT)</strong></summary>

- **Kobo / Digital Editions:** Export your book's `.annot` file from your Kobo or Digital Editions folder.
- **Calibre:** In **Calibre**: **Kobo Utilities → Export Annotations** (or the **Annotations** plugin) and save as `.json`, `.csv`, or `.txt`.
- Import with **Import Reading Notes…** and review **Preview Changes** before confirming.

</details>

<details>
<summary><strong>Readest (direct JSON or Markdown export)</strong></summary>

1. In **Readest**: **Book → Notebook / Annotations → Export** and save as `.json` or `.md`.
2. In Logseq, click **Import Reading Notes…** and select one or more exported files.
3. Want automatic background syncing instead of manual exports? Use **Grimmory / Booklore + Readest** below.

</details>

<details>
<summary><strong>Moon+ Reader (.mrexpt or TXT)</strong></summary>

1. In **Moon+ Reader**: **Bookmarks → Share / Export** and save as a `.mrexpt` file (`.txt` exports also work).
2. In Logseq, click **Import Reading Notes…** and pick your exported file(s).

</details>

<details>
<summary><strong>Grimmory / Booklore + Readest (OPDS vs. Reading Sync)</strong></summary>

If you read in **Readest** and connect it to **Grimmory** or **Booklore**, make sure **Reading Sync** is enabled — OPDS alone only downloads ebook files.

| Feature | What It Does | Syncs Highlights to Logseq? |
| :--- | :--- | :--- |
| **OPDS** | Downloads ebooks from your library into Readest | **No** — books only |
| **Reading Sync** | Uploads highlights, notes, and reading progress to Grimmory | **Yes** |

To turn it on in Readest:
1. In **Readest**: **Settings → Integrations → Reading Sync → Grimmory**.
2. Enter your server URL (for example, `https://books.example.com`) and your **Grimmory web login** (not your OPDS password).
3. Open a book, add a highlight or note, and push/sync once to confirm.

Good to know:
- **PDF highlights:** Readest does not currently sync PDF highlights to Grimmory (EPUB highlights and notes sync normally).
- **Per-book Notebook toggle:** If a specific book's notes aren't showing up, check that Reading Sync / Notebook sync is toggled on for that book in Readest.
- **Shelf / tag filtering:** Under **Settings → Remote Server Connections**, you can enter comma-separated shelf or tag names in **Limit to shelves / tags (optional)** to sync only selected books.

</details>

<details>
<summary><strong>CSV / Universal Export (Readwise, Apple Books, Google Play Books, PocketBook, etc.)</strong></summary>

1. In **Readwise** (or your reader/spreadsheet app): **Export → CSV**.
2. Any `.csv` file with a book title column and a highlight/text column works — optional columns for author, note, chapter/location, and color are picked up automatically.
3. In Logseq, click **Import Reading Notes…** and pick your `.csv` file. (Because **CSV / Universal Export** acts as a universal fallback, reader-specific formats are always detected first.)

</details>

---

## Optional Workflow Tweaks

Find these under **Settings → Note Layout & Organization**:

- **Section heading for synced notes:** Keep `Synced Highlights` as a two-stage inbox, set it to `Reference Jots` to match an existing template, or leave it blank to append at the bottom of each book page. Leading `#` markers are ignored when matching.
- **Link quotes back to the book page:** Adds a link back to the book page (or fills the `Source` property in `#Quote` mode) on each synced quote.
- **Processed checkbox property (optional):** Set a checkbox property like `Processed?` to attach an unchecked box to each new entry. Checking it in Logseq freezes that block from future sync updates.
- **Group entries by chapter:** Creates one sub-heading per chapter and nests its highlights underneath.
- **Log newly synced books in today's journal:** Appends a grouped `Reading Sync` parent block to today's journal with child entries such as:
  ```markdown
  - Reading Sync
    - [[Meditations]] (+2 highlights, 1 note)
  ```
  When more than 10 books receive new entries in a single sync, it writes a concise summary line instead (for example, `Imported notes from 12 books (+34 highlights, 8 notes)`).
- **Highlight color to tag mapping (optional):** Map highlight colors to existing Logseq tags, e.g. `yellow=Reference, pink=Question`.
- **Only sync entries that have a note:** Skip bare highlights that have no written comment.
- **Multiple authors in DB graphs:** If your DB graph's `Author` property only allows a single value, Reading Sync safely saves the first author page instead of erroring. Switch `Author` to allow multiple values in Logseq if you want every co-author linked.

Need different tag or property names (such as **Book tag**, **Quote tag name**, **Location property name**, or **Source property name**)? Customize them under **Settings → Logseq Property Mapping (Optional / Advanced)**.

---

## Plain-English FAQ

### Will this overwrite or delete notes I edited in Logseq?
No. The plugin never deletes pages or blocks from your graph. Every synced note keeps a lightweight fingerprint of what was originally written; if you edit the text in Logseq (or check your `Processed?` box), future syncs leave your version alone. If you use Inbox-Zero mode (**Don't re-import notes you delete in Logseq** under **Settings → Automatic Sync & Safety**), notes you remove in Logseq stay removed unless you click **Forget deleted notes**.

### Where is my server password stored?
Your password stays on your own computer — it is never sent anywhere except the server URL you configured. Because it is saved unencrypted on this computer in Logseq's plugin settings, we recommend using `https://` (or a private VPN/Tailscale connection) and, if possible, a dedicated account.

### What is the difference between a Logseq DB graph and a Markdown graph?
- **Markdown graph:** Stores your notes as plain `.md` files in a folder on your computer. Use the `:block-hidden-properties` snippet above to keep tracking lines hidden.
- **Logseq DB graph:** Stores your notes in Logseq's built-in database with structured tags (like `#Book` and `#Quote`) and typed properties (like `Author`, `Year`, and `Location`). Reading Sync automatically detects which graph type you have open and adapts.

### Why did a book get renamed to `Title (Book)` or `Title (Author)`?
To protect your existing notes from being mixed together. `Title (Book)` happens when you already had a non-book page with that exact name (like `[[Flow]]`). `Title (Author)` happens when two different books share the same title (like the two *From Here to Eternity* books). You can customize both the naming template and collision behavior in Settings.

### How do I avoid duplicate syncs across multiple computers?
Each synced item carries a unique ID so re-syncing on one computer won't create duplicates. When using Logseq Sync across multiple devices, open **Settings → Automatic Sync & Safety** and either leave **Auto-sync on Logseq startup** enabled on only one primary computer, or set **Target graph for auto-sync (optional)** to limit background syncing to one graph. Startup sync also waits a random 8–15 seconds before running so two computers are less likely to write at the exact same moment.

---

## Troubleshooting

| Problem | What Usually Causes It | How to Fix It |
| :--- | :--- | :--- |
| **Sign-in fails (401 / 403)** | Using your OPDS password instead of your main web login | Enter your regular **Grimmory web username and password**, not the OPDS credentials. |
| **Can't reach the server / timed out** | VPN or Tailscale is off, or the server is asleep | Connect your VPN/Tailscale on this computer and make sure the server URL opens in your browser. |
| **Blocked `http://` or bad web address** | Missing `https://` or redirect to a different server | Use the full `https://` address (e.g. `https://books.example.com` — trailing slashes are cleaned up automatically). Only allow plain `http://` on a trusted home network under **Settings → Automatic Sync & Safety**. |
| **Connected, but 0 highlights found** | Readest only has OPDS set up, not Reading Sync — or your shelf/tag filter excludes all books | Turn on **Settings → Integrations → Reading Sync → Grimmory** in Readest and push a highlight or note. Also check **Limit to shelves / tags (optional)** under **Settings → Remote Server Connections**. PDF highlights don't sync from Readest yet. |
| **A warning says the same note appeared twice** | A synced block was copied in Logseq, duplicating its hidden tracking ID | Reading Sync safely reuses the first match and never deletes anything. Check the warning and merge manually if you want. |
| **`Author` or another property is missing in Preview** | That property doesn't exist in your DB graph yet | Match the exact property name under **Settings → Logseq Property Mapping (Optional / Advanced)**, or turn on **Create missing metadata properties** so the plugin can create and attach it. |
| **A deleted note won't come back on re-sync** | **Don't re-import notes you delete in Logseq** (Inbox-Zero mode) is turned on | Open the **Reading Sync** panel and click **Forget deleted notes** (only shown when that setting is turned on), or turn that setting off and run **Full Resync**. |
| **Imported file wasn't recognized or looks cut off** | File export was incomplete, or a different reader format was picked manually | Leave **Import Reading Notes** on **Auto-detect (all supported readers)**, or re-export the file from your reader and try again. |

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
