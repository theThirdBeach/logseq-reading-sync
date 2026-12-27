# Privacy, Network & Data Handling

Reading Sync is designed to be transparent about every byte it reads, stores, and sends over the network.

## Summary

- **Zero telemetry:** Reading Sync sends no analytics, crash reports, usage metrics, or pings to any author-controlled server.
- **No graph pollution with credentials:** Passwords, tokens, API keys, and OAuth client secrets are **never** written to your Logseq graph folder or to Logseq's plugin `settings.json`.
- **Plaintext local storage disclosure:** When you opt in to **Keep me signed in on this computer**, session tokens (and the specific exceptions listed below) are stored as **plaintext JSON in `window.localStorage`** inside Logseq's local Electron profile.
- **Strict network destinations:** The plugin only contacts URLs you explicitly configure (plus `https://readwise.io` if you enable the Readwise adapter).

---

## What Is Stored Locally (and Where)

All plugin state lives in Logseq's Electron Chromium `window.localStorage` (outside your synced graph folder) unless noted otherwise:

| Storage Key | Contents | Persisted? |
| :--- | :--- | :--- |
| `logseq-reading-sync:auth:v1:<adapterId>` | Auth session object for that remote adapter (see breakdown below) | Only if **Keep me signed in on this computer** is checked |
| `logseq-reading-sync:state:<graphKey>` | Non-secret sync state: per-source incremental cursors, ignored books, recent activity summary | Yes (local to this machine) |
| `logseq-reading-sync:tombstones:v1:<graphKey>` | Synced/deleted entry IDs used by always-on tombstone tracking to prevent resurrecting notes you deleted in Logseq | Yes (isolated from cursors so quota pressure won't silently erase cursors) |
| `logseq-reading-sync:ui:v1:activeTab` | Last selected panel tab (`files` or `server`) | Yes |
| Logseq plugin `settings.json` | Non-secret preferences only (URLs, toggles, formatting, property mappings). Verified in CI to contain zero secret/password/token/API-key fields. | Yes (managed by Logseq) |

### Honest Credential Breakdown (`window.localStorage`)

Because Logseq iframe plugins do not have access to an OS keychain API (like Electron `safeStorage`), persisted sessions are **unencrypted plaintext JSON** in Logseq's local Electron profile and are readable by any other plugin sharing Logseq's plugin origin.

| Remote Adapter | Auth Flow | What Is Kept in Memory / `localStorage` | Notes |
| :--- | :--- | :--- | :--- |
| **Grimmory / Booklore** | `login-refresh` | Access & refresh session tokens (web password is exchanged once and discarded) | Revocable server session |
| **Readwise** | `api-token` | Readwise access token | Revocable at `readwise.io/access_token` |
| **Kavita** | `api-token` | Kavita API key | Revocable under Account → API Key |
| **Wallabag** | `oauth-password` | OAuth access/refresh tokens **plus `clientId` and `clientSecret`** (password itself is discarded after login) | `clientSecret` is kept so token renewal works without re-entering your password |
| **Karakeep / Hoarder** | `api-token` | Karakeep API key | Revocable under User Settings → API Keys |
| **WebDAV Folder** | `webdav` (HTTP Basic) | Username + password / App Password | **Session-only by default** (`defaultKeepSignedIn: false`). Only check **Keep me signed in** if you created a dedicated read-only App Password. |

> **Recommendation:** Uncheck **Keep me signed in on this computer** whenever you want strictly memory-only sessions (nothing saved to disk; cleared when Logseq closes).

---

## Network Endpoints Contacted

Reading Sync never makes background calls to unconfigured domains.

| Source | Method & Endpoints |
| :--- | :--- |
| **Offline file adapters (8)** | **Zero network requests.** Files are read locally in memory via user-initiated file picker, folder picker, or drag-and-drop. |
| **Grimmory / Booklore** | `<your-url>/api/v1/auth/login`, `/api/v1/auth/refresh`, `/api/v1/books`, `/api/v1/books/batch`, `/api/v1/notebook`, `/api/v1/notebook/export`, `/api/v1/notebook/books`, `/api/v1/book-notes/book/{id}` |
| **Readwise** | `https://readwise.io/api/v2/auth/`, `https://readwise.io/api/v2/export/` |
| **Kavita** | `<your-url>/api/Plugin/authenticate`, `/api/Annotation/all-filtered`, `/api/Annotation/all` |
| **Wallabag** | `<your-url>/oauth/v2/token`, `/api/entries.json` |
| **Karakeep / Hoarder** | `<your-url>/api/v1/highlights`, `/api/v1/bookmarks/{id}` |
| **WebDAV Folder** | `<your-folder-url>` (`PROPFIND` top-level listing + `GET` for supported export files; cross-origin `href` entries are dropped) |

### Transport & Request Protections
- **HTTPS required by default:** Non-loopback `http://` URLs are blocked unless you explicitly opt in under **Settings → Automatic Sync & Safety**.
- **No redirects (`redirect: "error"`):** Prevents Bearer tokens or Basic auth headers from being bounced to another origin.
- **No embedded URL credentials:** `normalizeBaseUrl` rejects URLs containing `user:pass@` and restricts schemes strictly to `http:` and `https:`.
- **Same-origin WebDAV check:** `PROPFIND` entries referencing a different origin than your configured WebDAV URL are ignored.
- **CORS requirement:** Browser iframes enforce Cross-Origin Resource Sharing. Self-hosted servers must allow requests from Logseq's origin (see [docs/sources.md](./sources.md#cors-configuration-for-self-hosted-servers)).
- **Timeouts & abort propagation:** Requests use bounded timeouts (default 20 s) and support cancelling an active sync cleanly.

---

## Sanitizer & Content Protections

Because highlights and notes originate from external files and servers, Reading Sync treats all imported text as untrusted:

- **Logseq macro, embed & link sanitization (`src/formatter.js`):** Neutralizes untrusted Logseq macro/embed syntax (`{{...}}`, `((uuid))`), strips `[[`/`]]` in link targets, and rejects dangerous non-`http(s)` link schemes (such as `javascript:`) when writing blocks.
- **Panel HTML escaping (`src/ui.js`):** User-facing dynamic strings are HTML-escaped before rendering inside the plugin panel.
- **XML safety without `DOMParser`:** WebDAV `PROPFIND` and Kobo `.annot` parsers avoid `DOMParser` and strip `<!DOCTYPE ...>` declarations to prevent XXE/DTD expansion.
- **File & response size limits:**
  - Local file imports: **25 MB per file**, **50 MB per batch**.
  - Remote HTTP responses: **Streaming byte cap** (default 25 MB via `readResponseTextWithLimit` in `src/adapters/http.js`), cancelling oversized streams rather than trusting server-declared `Content-Length`.
- **Error-log redaction:** Logged errors pass through redaction (`redactError`) to avoid leaking bearer tokens, API keys, passwords, or auth headers into DevTools logs.

---

## How to Remove Credentials & Local Data

1. **Single server (recommended):** Open **Reading Sync → Library Server**, select the server, and click **Sign out**. This clears both in-memory credentials and the `logseq-reading-sync:auth:v1:<adapterId>` entry from `localStorage`.
2. **Revoke at the server:** Revoke the API key, App Password, or OAuth client inside your server's account settings (Readwise, Kavita, Karakeep, Wallabag, Nextcloud, etc.).
3. **Clear all plugin local storage manually:**
   - Open Logseq DevTools: **Help → Toggle Developer Tools → Console**.
   - Run:
     ```js
     Object.keys(localStorage)
       .filter((k) => k.startsWith("logseq-reading-sync:"))
       .forEach((k) => localStorage.removeItem(k));
     ```
   - Reload Logseq. *(This does **not** touch any notes or pages inside your Logseq graph.)*
