# Troubleshooting

Most issues fall into four categories: **CORS / network**, **Logseq DB vs. Markdown quirks**, **pagination / storage limits**, or **upstream format drift**.

---

## Where to Find Logs

1. In Logseq Desktop, open **Help → Toggle Developer Tools**.
2. Switch to the **Console** tab.
3. Type `[Reading Sync]` in the filter box to isolate plugin logs.
4. Check the **Network** tab if a remote request fails with a CORS or HTTP error.

> Reading Sync redacts credentials from logged errors, but **always inspect and redact personal URLs, usernames, tokens, or private notes** before sharing logs in an issue.

---

## CORS & Remote Network Errors

Because Logseq plugins run inside a browser iframe, a self-hosted server can work fine in your browser tab yet fail inside Reading Sync if it omits CORS headers.

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| **`Failed to fetch` / CORS error hint** | Server or reverse proxy doesn't return `Access-Control-Allow-Origin` or fails `OPTIONS` preflight (or omits `PROPFIND` / `Depth` for WebDAV) | Add CORS headers on your reverse proxy (see [docs/sources.md](./sources.md#cors-configuration-for-self-hosted-servers)), or bridge via a local Normalized JSON v1 file |
| **Sign-in fails (`401` / `403`)** | Wrong API key, expired session, or using an OPDS password for Grimmory | Sign out and re-enter credentials. For Grimmory, use your **web login**, not OPDS. For Readwise/Kavita/Karakeep, generate a fresh API key. |
| **Rate limited (`429`) or `502`/`503`/`504`** | Server busy or temporarily unreachable | Wait and retry; Reading Sync respects `Retry-After` headers with bounded backoff |
| **Blocked `http://` or redirect error** | Non-HTTPS URL or server redirecting `http://` → `https://` / another origin (`redirect: "error"`) | Use the exact final `https://` URL (e.g. `https://books.example.com`). Only enable **Allow insecure HTTP connections** for trusted LAN/VPN/Tailscale hosts. |
| **Response too large (`RESPONSE_TOO_LARGE`)** | Remote response exceeded the streaming byte safety cap (25 MB) | Export a smaller date range / shelf filter, or import the file locally (up to 25 MB/file, 50 MB/batch) |
| **Connected, but 0 highlights found** | No highlights saved on the server yet, or a shelf/category filter excludes them | Confirm highlights exist in the server's UI and check filters under **Settings → Library Server Sync** |
| **Timed out / can't reach server** | VPN/Tailscale disconnected or server sleeping | Verify the URL loads in a regular browser tab on the same machine |

---

## Logseq DB vs. Markdown Quirks

| Symptom | Graph Type | Fix |
| :--- | :--- | :--- |
| **`Author` or metadata property missing in preview** | DB | Create the property in your DB graph, adjust its name under **Settings → Logseq Property Mapping**, or enable **Create missing metadata properties**. |
| **Multiple authors only show one author** | DB | Your DB graph's `Author` property is configured as single-value. Reading Sync intentionally saves the first author rather than failing. |
| **`reading-sync-*` lines visible under blocks** | Markdown | Add `:block-hidden-properties #{:reading-sync-id :reading-sync-hash :reading-sync-rendered-hash :reading-sync-role}` to `logseq/config.edn`. |
| **Duplicate `reading-sync-id` warning** | Both | A synced block was copied inside Logseq, duplicating its tracking ID. Reading Sync reuses the first match safely and never deletes anything — merge or keep manually. |
| **Plugin API mismatch after a Logseq DB update** | DB | Logseq DB APIs can shift between desktop builds. Check for a newer Reading Sync release and include your exact Logseq DB version when filing a bug report. |

---

## `MAX_PAGES` Truncation Warnings

To prevent infinite pagination loops against broken APIs, paginated remote adapters (Grimmory, Readwise, Wallabag, Karakeep) stop after **`MAX_PAGES = 500` pages**:
- Karakeep (page size 100): up to 50,000 highlights per run.
- Wallabag (page size 50): up to 25,000 entries per run.
- Grimmory (page size 500): up to 250,000 items per run.

If you see a truncation warning in the panel or Console, narrow your sync scope (shelf/tag/category filter) or rely on incremental syncs after the initial pass.

---

## `window.localStorage` Quota Warnings

Browser `localStorage` typically allows ~5 MB per origin. Reading Sync isolates tombstones under a dedicated key separate from sync cursors so quota pressure won't silently erase your incremental cursors or sync history.

If you see a storage quota warning:
1. Check how many entries are stored in `localStorage` via DevTools → **Application → Local Storage**.
2. Clear old unrelated plugin caches if needed.
3. If desired, reset Reading Sync's deleted-note tombstones (below) or remove stale state keys for deleted test graphs.

---

## Resetting Tombstones & Sync Cursors

### Reset Deleted-Note Tombstones (Re-import Deleted Notes)
In the **Reading Sync** panel, click **Forget deleted notes**. On the next sync (or **Full Resync**), previously deleted entries can be imported again without duplicating notes that still exist in Logseq.

### Force a Full Resync (Reset Incremental Cursor)
In **Reading Sync → Library Server**, click **Full Resync** to ignore the saved incremental cursor and re-check all books from the beginning. Existing blocks won't duplicate because lookups use `reading-sync-id`.

### Clear All Local Plugin State via DevTools (Non-Destructive to Graph)
Open **Help → Toggle Developer Tools → Console** and inspect keys before removing:
```js
// List Reading Sync keys (read-only)
Object.keys(localStorage).filter((k) => k.startsWith("logseq-reading-sync:"));

// Remove ONLY sync state/cursors (keeps auth sessions):
Object.keys(localStorage)
  .filter((k) => k.startsWith("logseq-reading-sync:state:"))
  .forEach((k) => localStorage.removeItem(k));
```
Reload Logseq afterward. Your Logseq pages and highlights are untouched.

---

## Offline File Import Issues

- **Folder import skipped my ebooks:** Expected behavior — `.epub`, `.pdf`, `.mobi`, `.jpg`, `.png`, etc. are ignored automatically. Select or include highlight export files (`.txt`, `.json`, `.jsonld`, `.md`, `.html`, `.csv`, `.lua`, `.annot`, `.mrexpt`).
- **CSV picked up as generic instead of Kindle/Libby/Kobo:** Ensure the file retains its original header row. Check `docs/sources.md` or file a `[Source]` issue with a redacted 5-line header+sample snippet.
- **File exceeds size limit:** Local imports are capped at **25 MB per file** and **50 MB per batch**. Split very large exports into smaller files.

---

## How to Report a Bug or Broken Source

- **General bug / crash / formatting issue:** Open a [Bug report](../.github/ISSUE_TEMPLATE/bug_report.md) with Reading Sync version, Logseq version, DB vs. Markdown graph, steps to reproduce, and redacted `[Reading Sync]` Console logs.
- **Reader export or server API stopped working:** Open a [Reading source broke](../.github/ISSUE_TEMPLATE/source_broke.md) issue with the source name, app/server version, DB vs. Markdown graph, and a **redacted** sample payload.
- **Security issue:** Do **not** file a public issue — follow [SECURITY.md](../SECURITY.md).
