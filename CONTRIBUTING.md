# Contributing to Reading Sync

Thanks for helping improve Reading Sync for Logseq! This plugin keeps fetching, auth storage, formatting, UI, and graph syncing cleanly separated so new reading sources can be added with minimal code.

## Project Structure

```text
index.html                 Local unpacked entry point (loads from node_modules/)
index.js                   Plugin runtime, dynamic settings schema, timers, commands
src/
  auth-store.js            Local session/token store (outside Logseq Settings & graph)
  model.js                 Pure data normalization, URL guards, deterministic hashing
  formatter.js             Entry layout formatting & heading/text normalization
  sync-engine.js           Non-destructive DB & Markdown graph sync + preview planner
  ui.js                    Panel HTML renderer + light/dark CSS styles
  adapters/
    registry.js            Adapter contract & registration hub
    grimmory.js            Grimmory / Booklore / Readest Reading Sync remote adapter
    readwise.js            Official Readwise API remote adapter
    kavita.js              Kavita digital library remote adapter
    wallabag.js            Wallabag read-it-later OAuth remote adapter
    karakeep.js            Karakeep / Hoarder bookmarks remote adapter
    webdav.js              WebDAV folder remote adapter (Nextcloud, Synology, Koofr, LAN)
    libby.js               Libby Reading Journey JSON/CSV file import adapter
    kindle.js              Kindle My Clippings.txt, Notebook HTML & CSV adapter
    koreader.js            KOReader JSON export & .lua sidecar adapter
    kobo.js                Kobo .annot, JSON, CSV & TXT adapter
    readest.js             Readest direct JSON & Markdown export adapter
    moonreader.js          Moon+ Reader .mrexpt & TXT adapter
    readwise-csv.js        Universal / Readwise CSV fallback adapter (load strictly last)
scripts/
  build.js                 Produces self-contained dist/ (no node_modules/ refs)
.github/workflows/
  ci.yml                   Node 22 syntax check, tests, build & dist verification
  release.yml              Tag-triggered release zip build and GitHub Release upload
test/
  adapters.test.js                 Grimmory & Libby adapter suites
  adapters-kindle-koreader.test.js Kindle & KOReader adapter suites
  adapters-more-ereaders.test.js   Kobo, Readest, Moon+ Reader & CSV adapter suites
  adapters-remote-servers.test.js  Readwise, Kavita, Wallabag, Karakeep & WebDAV suites
  auth-store.test.js               Local session/token store & persistence suites
  formatter.test.js                Entry layout & formatting tests
  plugin.test.js                   Plugin runtime, settings & command tests
  sync-engine.test.js              DB & Markdown sync engine, preview & safety tests
  ui.test.js                       Panel rendering & UI tests
```

All source files use pure UMD wrappers so they work identically in Logseq's browser sandbox and in Node.js tests without a bundler.

## Safety Invariants

Every change must preserve these guarantees:

1. **Zero destructive API calls:** Never add or reference Logseq deletion APIs anywhere in code or comments.
2. **Zero secrets in `getSettingsSchema()`:** Never add password, API key, access token, client secret, or other credential fields to `getSettingsSchema()`. All credentials go through the remote auth contract and `src/auth-store.js`.
3. **Respect user edits:** Never overwrite blocks whose local content hash differs from `reading-sync-rendered-hash`, and freeze updates when the user's configured `processedProperty` is checked.
4. **Never duplicate:** Always look up books and entries by their stable `reading-sync-id` before creating anything.
5. **No leaked secrets or personal URLs:** Use placeholder examples like `https://books.example.com` and `https://kavita.example.com` in code, schemas, and docs.

## The `ReadingSourceAdapter` Contract

Register new sources via `ReadingSyncRegistry.registerAdapter(adapter)` in `src/adapters/registry.js`.

### Required fields
| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` | Unique identifier (e.g., `"kavita"`). |
| `name` | `string` | Human display name (e.g., `"Kavita"`). |
| `kind` | `"remote" \| "file"` | Scheduled HTTP sync vs. user-selected file import. |
| `isConfigured(settings, session?)` | `function` | Returns `true` when required settings or active auth session are present. |
| `fetch(ctx)` | `async function` | Returns `Array<{ book, entries }>` using `ReadingSyncModel.normalizeBook` and `normalizeEntry` (or `{ payloads, nextCursor }` when `ctx.returnEnvelope === true`). |

Context passed to `fetch(ctx)`:
- Remote adapters: `{ settings, session?, onSessionUpdated?, fetchFn?, logger?, signal?, cursor?, since?, fullResync?, returnEnvelope? }`
- File adapters: `{ settings, fileName, fileText, logger? }`

### Remote Auth Contract (`src/auth-store.js`)

**Hard rule:** Remote adapters must declare **zero secret/password fields in `getSettingsSchema()`**. Passwords, API keys, and OAuth client secrets are collected only through the interactive sign-in form described by `quickSetup` and exchanged or stored via `ReadingSyncAuthStore` (outside Logseq Settings and outside the user's synced graph).

| Field / Hook | Type | Description |
| :--- | :--- | :--- |
| `authType` | `"login-refresh" \| "api-token" \| "oauth-password" \| "webdav"` | Auth strategy used by the runtime and UI (e.g., `"login-refresh"` exchanges a password once for a revocable session token). |
| `signIn(ctx)` | `async function` | Performs interactive sign-in and returns `{ ok: boolean, session?: object, info?: object, error?: string }`. Never persists raw passwords in non-WebDAV strategies. |
| `signOut(ctx)` | `async function \| function` | Optional cleanup hook invoked when the user signs out (e.g., revoke server token or clear in-memory caches). |
| `quickSetup.fields` | `Array<object>` | Declarative form fields: `{ id, label, type, placeholder?, required?, secret?, helpText? }`. |
| `quickSetup.defaultKeepSignedIn` | `boolean` | Default checked state of **Keep me signed in on this computer** (e.g., `true` for revocable tokens, `false` for WebDAV App Passwords). |
| `quickSetup.trustNote` | `string` | Plain-English credential storage note shown directly in the sign-in form. |
| `ctx.session` | `object \| null` | Active auth session loaded from `ReadingSyncAuthStore` (persisted locally if opted in, or memory-only otherwise). |
| `ctx.onSessionUpdated` | `function` | Callback invoked with `nextSession` whenever an adapter rotates or refreshes tokens so the store stays up to date. |

### Optional incremental cursor contract (remote adapters)
Remote adapters may opt into incremental syncing by reading the optional fields on `ctx`:
- `cursor` / `since`: Optional ISO timestamp from the previous sync. Ignore when `fullResync === true`.
- `fullResync`: Optional boolean. When `true`, fetch all available entries regardless of `cursor` / `since`.
- `returnEnvelope`: Optional boolean. When `true`, adapters may return `{ payloads, nextCursor }` (where `nextCursor` is an ISO timestamp string for the next sync) instead of a plain `Array<{ book, entries }>`. Returning a plain array remains fully supported.

### Auto-detect ordering (file adapters)
When routing files via `canHandleFile(fileName, fileText)`, file adapters are checked in registration order (matching `<script>` order in `index.html`). **`src/adapters/readwise-csv.js` must always be loaded strictly last** so reader-specific formats (such as Kindle CSV, Libby CSV, and Kobo CSV) claim their files before the generic CSV fallback runs.

### Optional fields & hooks
| Field / Hook | Applies to | Description |
| :--- | :--- | :--- |
| `getSettingsSchema()` | Both | Returns non-secret Logseq setting schema objects dynamically appended under **Settings → Library Server Sync (Automatic)** (remote adapters) or **Settings → Offline File Imports (No Server Needed)** (file adapters). Zero secret/password fields allowed. |
| `onSettingsChanged()` | Both | Called (debounced) when plugin settings change — e.g., to clear cached non-secret metadata. |
| `testConnection(ctx)` | Remote | Connectivity check returning `{ ok, bookCount, entryCount, insecureHttp? }`. Respect `ctx.signal` for cancellation. |
| `emptyHint` | Remote | Friendly guidance shown when the remote source returns 0 highlights/notes. |
| `fileAccept` | File | HTML `<input type="file" accept="...">` value (e.g., `".json,.csv"`). |
| `multipleFiles` | File | When `true`, enables selecting multiple files in one import. |
| `exportGuide` | File | Compact helper line displayed under the adapter's import button. |
| `shortDescription` | Both | Concise one-line plain-English summary shown for the source in the UI. |
| `quickSetup` | Remote | Declarative sign-in form metadata (`title`, `fields`, `defaultKeepSignedIn`, `trustNote`). |
| `getSecurityWarnings(settings)` | Both | Optional function returning plain-English warning strings (e.g., insecure `http://` transport warnings) for the current settings. |
| `canHandleFile(fileName, content)` | File | Optional predicate returning `true` when the adapter can parse the given file (used for unified auto-detect import routing). |
| `readAsBinary` | File | When `true`, passes binary file bytes (instead of UTF-8 `fileText`) to `fetch(ctx)` for formats like SQLite or zipped archives. |

### Minimal Remote Adapter Example

```js
ReadingSyncRegistry.registerAdapter({
  id: "kavita",
  name: "Kavita",
  kind: "remote",
  authType: "api-token",
  emptyHint: "Create a highlight or annotation inside Kavita's reader first, then sync again.",
  quickSetup: {
    title: "Connect Kavita",
    defaultKeepSignedIn: true,
    trustNote: "Your API key is stored locally on this computer (outside your synced Logseq graph).",
    fields: [
      { id: "url", label: "Kavita Server URL", type: "url", placeholder: "https://kavita.example.com", required: true },
      { id: "apiKey", label: "API Key", type: "password", placeholder: "From Kavita → Account → API Key", required: true, secret: true }
    ]
  },
  isConfigured(settings, session) {
    return Boolean(settings.kavitaUrl && session && session.apiKey);
  },
  getSettingsSchema() {
    // Non-secret settings only — zero password/API key fields here.
    return [
      { key: "kavitaEnabled", type: "boolean", default: false, title: "Enable Kavita sync", description: "Sync highlights from Kavita." },
      { key: "kavitaUrl", type: "string", default: "", title: "Kavita URL", description: "e.g. https://kavita.example.com" }
    ];
  },
  async signIn({ fields, fetchFn, signal }) {
    // Validate credentials against the server and return a session object.
    return { ok: true, session: { apiKey: fields.apiKey } };
  },
  signOut() {
    // Clear any in-memory caches if needed.
  },
  async testConnection({ settings, session, fetchFn, signal }) {
    return { ok: true, bookCount: 0, entryCount: 0, insecureHttp: false };
  },
  async fetch({ settings, session, onSessionUpdated, fetchFn, logger, signal, cursor, since, fullResync, returnEnvelope }) {
    const payloads = [
      {
        book: ReadingSyncModel.normalizeBook({
          sourceId: "kavita",
          externalBookId: "kavita:book:123",
          title: "Meditations",
          authors: ["Marcus Aurelius"],
          year: "180"
        }),
        entries: [
          ReadingSyncModel.normalizeEntry({
            sourceId: "kavita",
            syncId: "kavita:HIGHLIGHT:99",
            entryType: "HIGHLIGHT",
            text: "You have power over your mind - not outside events.",
            note: "Core Stoic anchor.",
            locator: "Book IV"
          })
        ]
      }
    ];
    if (returnEnvelope) {
      return { payloads, nextCursor: new Date().toISOString() };
    }
    return payloads;
  }
});
```

Load your adapter script in `index.html` **before `src/adapters/readwise-csv.js`** (keep `readwise-csv.js` strictly last so auto-detect routing checks specific readers first). The runtime automatically discovers the adapter's sign-in drawer, non-secret settings schema, import options, command palette entries, read-only preview, and error handling.

## Build, Check & Test

```bash
npm install
node --check index.js src/*.js src/adapters/*.js scripts/build.js
npm test
npm run build
```

Verify that `dist/index.html` references `./vendor/lsplugin.user.js` and contains zero `node_modules/` paths.

Every push and pull request to `main` or `master` runs these same checks automatically in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) on Node.js 22. Tagged releases (`v*`) package `dist/` into a release zip via [`.github/workflows/release.yml`](./.github/workflows/release.yml).

## Submitting a Pull Request

1. Fork the repository and create a feature branch.
2. Keep changes focused and add/update tests in `test/`.
3. Run the syntax check, `npm test`, and `npm run build`.
4. Confirm no destructive API names, secret schema fields, tokens, or personal URLs were introduced.
5. Open a PR with a brief description of what changed and how you tested it.
