# Privacy, Network & Data Handling

Reading Sync discloses every piece of data it reads, stores, and sends. This page starts with what those details **actually mean for you** so you can choose how to use the plugin comfortably, followed by the full technical reference for auditors and self-hosters.

---

## At a Glance: What This Means for You

- **Who sees my reading history and notes?**
  Only you, your computer, and any library server you explicitly choose to connect. There is **no developer server, no cloud middleman, no analytics, and no crash reporting**.
- **Can the plugin corrupt or delete my Logseq notes?**
  No. Imports are previewed read-only before anything is written, your manual edits are preserved, and automated CI checks verify that the plugin contains **zero Logseq block or page deletion API calls**.
- **Are my logins and API keys safe from accidental leaks?**
  Yes. Passwords, API keys, tokens, and OAuth secrets are **never** written to your Logseq graph folder or Logseq's `settings.json`, so they cannot accidentally end up in Git, iCloud, Dropbox, OneDrive, or Logseq Sync. You also control whether a server session stays in memory only or persists on this computer.
- **Can a highlight from an untrusted book or file harm Logseq?**
  No. All imported text is treated as untrusted and sanitized before being written so embedded macros, queries, unsafe links, or oversized files cannot run code or freeze Logseq.

---

## Choose Your Privacy Comfort Level

Reading Sync gives you three straightforward ways to balance convenience and privacy. Pick the one that matches your device and threat model:

| Mode | Best For | Network Traffic | Saved Credentials |
| :--- | :--- | :--- | :--- |
| **1. Offline File Import** *(highest privacy)* | Anyone who wants zero network activity and zero logins | **None** — files are read locally in memory | **None** |
| **2. Library Server — Session-Only** *(high privacy + auto-sync)* | Shared or work computers, or users who install many third-party Logseq plugins | Only to servers you configure (HTTPS required by default) | **None on disk** — cleared when Logseq closes |
| **3. Library Server — Keep Me Signed In** *(everyday convenience)* | Personal, password-protected, disk-encrypted computers with trusted plugins | Only to servers you configure (HTTPS required by default) | Local browser profile on this computer only (never in your graph or `settings.json`) |

### Choosing Between Them
- **Offline File Import:** Use the 8 offline adapters (Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, JSON/W3C, and CSV). Pick files via the file picker, folder picker, or drag-and-drop. Nothing ever leaves your computer.
- **Session-Only Sign-In:** When connecting a library server, **uncheck "Keep me signed in on this computer."** Your session lives strictly in memory and disappears as soon as Logseq closes.
- **Keep Me Signed In (What "plaintext `localStorage`" actually means):**
  Logseq plugins run inside a browser-like sandbox that does not expose an OS keychain (like macOS Keychain, Windows Credential Manager, or Secret Service). When you opt in to staying signed in, Reading Sync saves your session token as readable JSON inside `window.localStorage` in Logseq's local Electron profile.
  - **What it does NOT mean:** Your tokens are **not** sent over the internet to third parties, **not** placed inside your Logseq graph, and **not** synced via Git, iCloud, Dropbox, or Logseq Sync.
  - **What it DOES mean:** Anyone who already has access to your unlocked computer user account — or another malicious Logseq plugin sharing Logseq's plugin origin — could read those stored tokens.
  - **How to keep that risk small:** Use revocable API keys (Readwise, Kavita, Karakeep), revocable server sessions (Grimmory), or a dedicated **read-only** App Password if you choose to persist WebDAV (which defaults to session-only for this reason). If you want zero disk persistence, uncheck **Keep me signed in on this computer**.

---

## Why This Architecture Is Safer Than Other E-Reader Sync Paradigms

Most ways to move e-reader highlights into a note-taking app come with quiet tradeoffs. Reading Sync was built specifically to avoid them:

| Approach | Typical Risks | How Reading Sync Compares |
| :--- | :--- | :--- |
| **Hosted cloud sync aggregators (SaaS middlemen)** | Require uploading your entire reading library, personal notes, and third-party logins to a vendor's cloud — creating a central breach target, vendor lock-in, and ongoing data retention outside your control. | **Direct local-first connection.** Your data travels only from your local files or your chosen server directly into Logseq. No middleman ever sees your notes. |
| **Browser extensions scraping retail accounts** *(e.g., Amazon/Kindle cookie scrapers)* | Often request broad permissions across websites and reuse full retail session cookies tied to your shopping, billing, and account-recovery settings. | **No storefront passwords or browser cookies.** Kindle, Kobo, and Libby work strictly from exported files you select yourself. |
| **Plugins storing secrets in `settings.json` or graph folders** | Quietly write passwords or API keys into files that people routinely commit to Git, share for troubleshooting, or sync via iCloud/Dropbox/OneDrive/Logseq Sync. | **Zero secrets in settings or graph.** Automated CI checks verify that `settings.json` and plugin settings schemas contain zero password, token, API-key, or secret fields. |
| **External sync daemons, native binaries, or two-way destructive scripts** | Run outside Logseq with unrestricted filesystem access, ship opaque binaries, and can corrupt an open Logseq DB graph or silently overwrite/delete your notes. | **Sandboxed, readable, and non-destructive.** Runs through Logseq's official plugin API, ships readable unminified code (`dist/index.js` is not minified) with only `@logseq/libs` as a runtime dependency, previews changes read-only, and contains zero deletion API calls. |

---

## How the Built-In Safeguards Protect You

Every technical control below exists to defend against a specific, everyday failure mode:

### Network & Transport Protections
- **Stops Wi-Fi eavesdropping (`HTTPS required by default`):** Non-loopback plain `http://` servers are blocked unless you explicitly opt in under **Settings → Automatic Sync & Safety**.
- **Stops token leaks across domains (`redirect: "error"`):** If a server is misconfigured or compromised and tries to redirect a request elsewhere, the browser blocks it instead of forwarding your auth token or password to another site.
- **Keeps credentials out of URLs and logs (`no embedded user:pass@`):** `normalizeBaseUrl` rejects URLs with embedded credentials and allows only `http:` and `https:` schemes.
- **Prevents WebDAV redirection attacks (`same-origin check`):** `PROPFIND` directory entries that point to a different domain than your configured WebDAV folder are ignored.
- **Prevents hung syncs (`bounded timeouts & cancellation`):** Requests time out (default 20 s) and honor sync cancellation cleanly.
- **Why CORS headers are required (a browser safety feature, not a weakness):** Because Logseq runs plugins inside a browser iframe, the browser blocks cross-origin server requests unless your server explicitly allows them via CORS headers. See [docs/sources.md](./sources.md#cors-configuration-for-self-hosted-servers) for copy-paste server snippets or the offline file/WebDAV alternative.

### Content & Import Protections
- **Stops imported notes from running Logseq commands (`src/formatter.js`):** Untrusted highlight text has Logseq macro/embed syntax (`{{...}}`, `((uuid))`) neutralized, `[[`/`]]` stripped in link targets, and dangerous non-`http(s)` links (such as `javascript:`) rejected before anything is written.
- **Stops malicious HTML inside the plugin panel (`src/ui.js`):** Dynamic text is HTML-escaped before rendering.
- **Prevents XML entity attacks (`no DOMParser / DTD stripping`):** WebDAV `PROPFIND` and Kobo `.annot` parsers avoid `DOMParser` and strip `<!DOCTYPE ...>` declarations to prevent XXE/DTD expansion.
- **Prevents huge files from freezing Logseq (`size caps`):** Local imports are capped at **25 MB per file** and **50 MB per batch**. Remote HTTP responses use a **25 MB streaming byte cap** (`readResponseTextWithLimit` in `src/adapters/http.js`) that cancels oversized streams instead of trusting server-declared `Content-Length`.
- **Keeps tokens out of DevTools logs (`redactError`):** Logged errors are scrubbed to avoid printing bearer tokens, API keys, passwords, or authorization headers.

---

## Technical Reference (For Auditors & Self-Hosters)

### What Is Stored Locally (and Where)

All plugin state lives in Logseq's Electron Chromium `window.localStorage` (outside your synced graph folder) unless noted otherwise:

| Storage Key | Contents | Persisted? |
| :--- | :--- | :--- |
| `logseq-reading-sync:auth:v1:<adapterId>` | Auth session object for that remote adapter (see breakdown below) | Only if **Keep me signed in on this computer** is checked |
| `logseq-reading-sync:state:<graphKey>` | Non-secret sync state: per-source incremental cursors, ignored books, recent activity summary | Yes (local to this machine) |
| `logseq-reading-sync:tombstones:v1:<graphKey>` | Synced/deleted entry IDs used by always-on tombstone tracking to prevent resurrecting notes you deleted in Logseq | Yes (isolated from cursors so quota pressure won't silently erase cursors) |
| `logseq-reading-sync:ui:v1:activeTab` | Last selected panel tab (`files` or `server`) | Yes |
| Logseq plugin `settings.json` | Non-secret preferences only (URLs, toggles, formatting, property mappings). Verified in CI to contain zero secret/password/token/API-key fields. | Yes (managed by Logseq) |

### Per-Adapter Credential Breakdown (`window.localStorage`)

| Remote Adapter | Auth Flow | What Is Kept in Memory / `localStorage` | Notes |
| :--- | :--- | :--- | :--- |
| **Grimmory / Booklore** | `login-refresh` | Access & refresh session tokens (web password is exchanged once and discarded) | Revocable server session |
| **Readwise** | `api-token` | Readwise access token | Revocable at `readwise.io/access_token` |
| **Kavita** | `api-token` | Kavita API key | Revocable under Account → API Key |
| **Wallabag** | `oauth-password` | OAuth access/refresh tokens **plus `clientId` and `clientSecret`** (password itself is discarded after login) | `clientSecret` is kept so token renewal works without re-entering your password |
| **Karakeep / Hoarder** | `api-token` | Karakeep API key | Revocable under User Settings → API Keys |
| **WebDAV Folder** | `webdav` (HTTP Basic) | Username + password / App Password | **Session-only by default** (`defaultKeepSignedIn: false`). Only check **Keep me signed in** if you created a dedicated read-only App Password. |

### Network Endpoints Contacted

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

---

## How to Sign Out, Revoke Access, or Clear Local Data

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
