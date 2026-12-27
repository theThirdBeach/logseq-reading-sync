/**
 * Logseq Plugin: Reading Sync
 *
 * Extensible, non-destructive reading highlights and notes sync for
 * Logseq DB and Markdown graphs.
 */

import registry from "./src/adapters/registry.js";
import model from "./src/model.js";
import authStore from "./src/auth-store.js";
import { redactError, detectCorsError } from "./src/adapters/http.js";

const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap per file
const MAX_IMPORT_BATCH_BYTES = 50 * 1024 * 1024; // 50 MB safety cap per import batch
const MIN_AUTO_SYNC_MINUTES = 1;
const MAX_AUTO_SYNC_MINUTES = 10080; // 1 week (prevents 32-bit setInterval overflow)
const MAX_BACKOFF_MULTIPLIER = 8;
const STARTUP_JITTER_MIN_MS = 8000;
const STARTUP_JITTER_MAX_MS = 15000;
const SETTINGS_DEBOUNCE_MS = 500;
const STORAGE_KEY_PREFIX = "logseq-reading-sync:state:";
const TOMBSTONES_KEY_PREFIX = "logseq-reading-sync:tombstones:v1:";
const ACTIVE_TAB_STORAGE_KEY = "logseq-reading-sync:ui:v1:activeTab";
const SESSION_ONLY_TRUST_NOTE =
  "Session-only: nothing is saved to disk. You'll sign in again after restarting Logseq.";
const DEFAULT_PERSIST_TRUST_NOTE =
  (authStore && authStore.DEFAULT_PERSIST_TRUST_NOTE) ||
  "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plaintext browser storage (localStorage) in Logseq's local Electron profile on this computer (outside your synced graph folder).";
const AUTO_DETECT_ORDER = [
  "kindle",
  "koreader",
  "kobo",
  "readest",
  "moonreader",
  "libby",
  "generic-json",
  "readwise-csv"
];
const NON_HIGHLIGHT_EXTENSIONS = new Set([
  ".epub",
  ".pdf",
  ".mobi",
  ".azw3",
  ".azw",
  ".fb2",
  ".cbz",
  ".cbr",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".svg",
  ".webp",
  ".css",
  ".js",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".opf",
  ".ncx",
  ".ds_store",
  ".zip",
  ".mp3",
  ".m4b"
]);
const MAX_TOMBSTONES = 100000;
const MAX_SYNC_HISTORY = 10;
const MAX_MANIFEST_BOOKS = 20;
const MAX_CREATED_BLOCKS = 500;
const UNIFIED_DEFAULT_ACCEPT =
  ".txt,.html,.htm,.csv,.json,.jsonld,.lua,.annot,.xml,.md,.markdown,.mrexpt";
const SECRET_FIELD_KEY_RE = /password|token|apikey|api_key|clientsecret|client_secret|secret/i;

const STARTER_QUERIES = [
  ";; Reading Sync — All Synced Books (Logseq DB)",
  "{{query (page-tags #Book)}}",
  "",
  ";; Reading Sync — All Synced Quotes (Logseq DB, when using #Quote style)",
  "{{query (and #Quote (property :Source))}}",
  "",
  ";; Reading Sync — Recent Synced Highlights (Markdown & Datalog)",
  "#+BEGIN_QUERY",
  '{:title "Recent Reading Sync Highlights"',
  " :query [:find (pull ?b [*])",
  "         :where",
  "         [?b :block/properties ?p]",
  "         [(get ?p :reading-sync-id)]",
  '         [(get ?p :reading-sync-role "") ?role]',
  '         [(not= ?role "synced-child")]]',
  " :result-transform (fn [result] (take 25 (reverse result)))}",
  "#+END_QUERY",
  "",
  ";; Reading Sync — Unreviewed Highlights (Markdown, with Processed? property enabled)",
  "#+BEGIN_QUERY",
  '{:title "Unreviewed Highlights"',
  " :query [:find (pull ?b [*])",
  "         :where",
  "         [?b :block/properties ?p]",
  "         [(get ?p :reading-sync-id)]",
  '         [(get ?p :reading-sync-role "") ?role]',
  '         [(not= ?role "synced-child")]',
  "         [(get ?p :processed? false) ?done]",
  "         [(not= ?done true)]]}",
  "#+END_QUERY",
  "",
  ";; Reading Sync — All Synced Books (Logseq Markdown)",
  '{{query (page-property :tags "Book")}}'
].join("\n");

const FALLBACK_CONNECTION_SCHEMA = [
  {
    key: "grimmoryEnabled",
    type: "boolean",
    default: false,
    title: "Enable Grimmory sync",
    description: "When enabled, Grimmory highlights and notes are synced automatically and on demand."
  },
  {
    key: "grimmoryUrl",
    type: "string",
    default: "",
    title: "Grimmory server URL",
    description: "The web address of your Grimmory library (e.g., https://books.example.com)."
  },
  {
    key: "grimmoryUsername",
    type: "string",
    default: "",
    title: "Grimmory username",
    description: "The username you use to sign in to Grimmory in a web browser (not your OPDS e-reader download login)."
  },
  {
    key: "grimmoryIncludeBookmarks",
    type: "boolean",
    default: false,
    title: "Include bookmarks from Grimmory",
    description: "When enabled, plain bookmarks are also synced alongside highlights and notes."
  },
  {
    key: "grimmoryIncludeBookNotes",
    type: "boolean",
    default: false,
    title: "Include general book notes from Grimmory",
    description: "When enabled, also syncs book-level notebook entries alongside highlights and reading notes."
  }
];

function buildAutoSyncSafetySchema() {
  return [
    {
      key: "autoSyncSafetyHeading",
      type: "heading",
      title: "Automatic Sync & Safety (Library Servers Only)",
      default: null,
      description:
        "Background auto-sync applies only to connected Library Servers. Offline file imports are always manual and previewed first."
    },
    {
      key: "autoSyncOnStartup",
      type: "boolean",
      default: false,
      title: "Auto-sync on Logseq startup",
      description: "Runs a quiet sync 8–15 seconds after Logseq opens. Off by default until you complete your first manual sync."
    },
    {
      key: "autoSyncIntervalMinutes",
      type: "number",
      default: 0,
      title: "Auto-sync interval (minutes)",
      description: "How often to check remote sources in the background (up to 1 week / 10,080 minutes). Set to 0 to turn off."
    },
    {
      key: "targetGraph",
      type: "string",
      default: "",
      title: "Target graph for auto-sync (optional)",
      description: "When set, automatic background sync runs only while this graph name is open. Manual sync still works in any graph."
    },
    {
      key: "updateEditedEntries",
      type: "boolean",
      default: true,
      title: "Update entries edited in your reader",
      description:
        "Updates previously synced highlights and notes if you edit them in your reader and have not edited them in Logseq."
    },
    {
      key: "skipDeletedEntries",
      type: "boolean",
      default: true,
      title: "Don't re-import notes you delete in Logseq",
      description:
        "Remembers notes that have already been synced so deleting one in Logseq won't bring it back on the next sync."
    },
    {
      key: "allowInsecureHttp",
      type: "boolean",
      default: false,
      title: "Allow insecure HTTP connections",
      description:
        "Allow connecting to http:// servers outside this computer (like on your home Wi-Fi). Warning: your password and highlights travel unencrypted and can be intercepted on the network. Use https:// whenever possible."
    }
  ];
}

function buildNoteLayoutSchema() {
  return [
    {
      key: "noteLayoutHeading",
      type: "heading",
      title: "Note Layout & Organization",
      default: null,
      description: "Control how book pages are named and how your highlights and notes appear on each page."
    },
    {
      key: "bookPageTitleTemplate",
      type: "string",
      default: "{{title}}",
      title: "Book page title template",
      description:
        "Pattern for new book page names. Supports {{title}}, {{author}}, {{year}}, and {{source}} (for example, '{{title}} (Book)' or 'Books/{{title}}')."
    },
    {
      key: "pageTitleCollisionPolicy",
      type: "enum",
      default: "disambiguate",
      enumChoices: ["disambiguate", "attach", "namespace"],
      enumPicker: "select",
      title: "When a book shares a name with an existing note page",
      description:
        "Choose what happens if a book title matches a non-book page like 'Flow'. 'disambiguate' creates a separate book page (e.g., 'Flow (Book)'). 'attach' adds highlights to the existing page. 'namespace' creates 'Books/Flow'."
    },
    {
      key: "collisionSuffix",
      type: "string",
      default: "Book",
      title: "Extra label for duplicate book names",
      description:
        "Added in parentheses when a book has the same name as an existing note page (for example, 'Book' turns 'Flow' into 'Flow (Book)')."
    },
    {
      key: "entryLayout",
      type: "enum",
      default: "note-first",
      enumChoices: ["note-first", "quote-first", "flat"],
      enumPicker: "select",
      title: "Highlight & note block layout",
      description:
        "'note-first' puts your note on top with the quote nested below. 'quote-first' puts the quote on top with your note nested below. 'flat' keeps both together in one block."
    },
    {
      key: "quoteStyle",
      type: "enum",
      default: "blockquote",
      enumChoices: ["blockquote", "quote-tag"],
      enumPicker: "select",
      title: "Quote formatting style",
      description:
        "'blockquote' prefixes quotes with '> ' so they stand out visually. 'quote-tag' creates plain blocks tagged with your #Quote tag (works in both Logseq Database and Markdown graphs)."
    },
    {
      key: "includeSourceLink",
      type: "boolean",
      default: false,
      title: "Link quotes back to the book page",
      description: "When enabled, adds a link or Source property pointing back to the book page on synced quotes."
    },
    {
      key: "syncSectionHeading",
      type: "string",
      default: "Synced Highlights",
      title: "Section heading for synced notes",
      description:
        "Heading block on each book page where synced highlights are placed (for example, 'Synced Highlights'). Leave blank to append directly to the bottom of the page."
    },
    {
      key: "groupByChapter",
      type: "boolean",
      default: false,
      title: "Group entries by chapter",
      description: "When enabled, adds a sub-heading for each chapter and groups highlights underneath it."
    },
    {
      key: "insertAt",
      type: "enum",
      default: "bottom",
      enumChoices: ["bottom", "top"],
      enumPicker: "select",
      title: "Insert new entries at",
      description: "Choose whether newly synced highlights appear at the bottom or top of the section."
    },
    {
      key: "onlyEntriesWithNotes",
      type: "boolean",
      default: false,
      title: "Only sync entries that have a note",
      description: "Skip highlights that don't have a written note attached."
    },
    {
      key: "processedProperty",
      type: "string",
      default: "",
      title: "Processed checkbox property (optional)",
      description:
        "Optional checkbox property name (for example, 'Processed?'). Once you check it on a block, future syncs leave that block alone."
    },
    {
      key: "linkNewHighlightsInJournal",
      type: "boolean",
      default: false,
      title: "Log newly synced books in today's journal",
      description:
        "When enabled, adds a short summary link (like '[[Meditations]] (+2 new notes)') nested under a grouped 'Reading Sync' parent block on today's journal page."
    },
    {
      key: "colorTagMap",
      type: "string",
      default: "",
      title: "Highlight color to tag mapping (optional)",
      description: "Optionally tag highlights by color using comma-separated pairs (for example, 'yellow=Reference, pink=Question')."
    }
  ];
}

function buildPropertyMappingSchema() {
  return [
    {
      key: "propertyMappingHeading",
      type: "heading",
      title: "Logseq Property Mapping (Optional / Advanced)",
      default: null,
      description: "Most users don't need to change these. Adjust only if your graph uses different tag or property names."
    },
    {
      key: "bookTag",
      type: "string",
      default: "Book",
      title: "Book tag",
      description: "Tag applied to created or matched book pages (for example, Book or Reference)."
    },
    {
      key: "authorProperty",
      type: "string",
      default: "Author",
      title: "Author property name",
      description: "Existing property name to fill with the book's author(s)."
    },
    {
      key: "yearProperty",
      type: "string",
      default: "Year",
      title: "Year property name",
      description: "Existing property name to fill with the publication year."
    },
    {
      key: "urlProperty",
      type: "string",
      default: "External URL",
      title: "URL property name",
      description: "Existing property name to fill with the book link."
    },
    {
      key: "citationProperty",
      type: "string",
      default: "Citation",
      title: "Citation property name",
      description: "Existing property name to fill with an auto-generated citation when blank."
    },
    {
      key: "statusProperty",
      type: "string",
      default: "Status",
      title: "Status property name",
      description: "Existing property name to fill when a default book status is set."
    },
    {
      key: "defaultBookStatus",
      type: "string",
      default: "",
      title: "Default status for new books (optional)",
      description: "Leave blank to leave Status untouched on new book pages."
    },
    {
      key: "isbnProperty",
      type: "string",
      default: "",
      title: "ISBN property name (optional)",
      description: "Optional existing property name to fill with the book's ISBN-13 or ISBN-10 when available."
    },
    {
      key: "quoteTag",
      type: "string",
      default: "Quote",
      title: "Quote tag name",
      description: "Tag name used when quote formatting style is set to 'quote-tag' in a Logseq Database graph."
    },
    {
      key: "locationProperty",
      type: "string",
      default: "Location",
      title: "Location property name",
      description: "Existing property name to fill with chapter or location info on #Quote blocks."
    },
    {
      key: "sourceProperty",
      type: "string",
      default: "Source",
      title: "Source property name",
      description: "Existing property name to fill with the book page link on #Quote blocks."
    },
    {
      key: "createMissingMetadataProperties",
      type: "boolean",
      default: false,
      title: "Create missing metadata properties",
      description: "When off (recommended), only existing Database properties are filled. Turn on to create missing properties and attach them to your book tag."
    }
  ];
}

function isSecretSchemaItem(item) {
  if (!item || !item.key) return false;
  return SECRET_FIELD_KEY_RE.test(String(item.key));
}

function collectAdapterSchemaItems(adapters, seenKeys, opts = {}) {
  const skipHeadings = Boolean(opts.skipHeadings);
  const normalizeFileBookmarkTitle = Boolean(opts.normalizeFileBookmarkTitle);
  const collected = [];
  for (const adapter of adapters) {
    if (!adapter || typeof adapter.getSettingsSchema !== "function") continue;
    let items;
    try {
      items = adapter.getSettingsSchema();
    } catch (_) {
      items = null;
    }
    if (!Array.isArray(items)) continue;
    for (const rawItem of items) {
      if (!rawItem || !rawItem.key || seenKeys.has(rawItem.key)) continue;
      if (isSecretSchemaItem(rawItem)) continue;
      if (skipHeadings && rawItem.type === "heading") continue;
      let item = rawItem;
      if (normalizeFileBookmarkTitle && /IncludeBookmarks$/i.test(String(rawItem.key))) {
        const readerLabel = String(adapter.name || "")
          .replace(/\s*\([^)]*\)\s*/g, " ")
          .replace(/\s+Import$/i, "")
          .trim();
        if (readerLabel) {
          item = {
            ...rawItem,
            title: `Include bookmarks: ${readerLabel}`
          };
        }
      }
      seenKeys.add(item.key);
      collected.push(item);
    }
  }
  return collected;
}

function buildSettingsSchema(registry) {
  const seenKeys = new Set();
  const remoteAdapters =
    registry && typeof registry.getRemoteAdapters === "function"
      ? registry.getRemoteAdapters()
      : [];
  const fileAdapters =
    registry && typeof registry.getFileAdapters === "function"
      ? registry.getFileAdapters()
      : [];

  const remoteSectionHeading = {
    key: "remoteConnectionsHeading",
    type: "heading",
    title: "Library Server Sync (Automatic)",
    default: null,
    description:
      "Non-secret preferences for connected library servers. Sign in and manage tokens from the Reading Sync toolbar panel — passwords and API keys are never stored in Logseq settings."
  };
  seenKeys.add(remoteSectionHeading.key);
  let remoteSchema = collectAdapterSchemaItems(remoteAdapters, seenKeys, { skipHeadings: true });
  if (remoteSchema.length === 0) {
    remoteSchema = [];
    for (const item of FALLBACK_CONNECTION_SCHEMA) {
      if (!seenKeys.has(item.key) && !isSecretSchemaItem(item) && item.type !== "heading") {
        seenKeys.add(item.key);
        remoteSchema.push(item);
      }
    }
  }

  const fileSectionHeading = {
    key: "fileSourcesHeading",
    type: "heading",
    title: "Offline File Imports (No Server Needed)",
    default: null,
    description: "Choose whether plain bookmarks are included when importing exported files from each reader."
  };
  seenKeys.add(fileSectionHeading.key);
  const fileSchema = collectAdapterSchemaItems(fileAdapters, seenKeys, {
    skipHeadings: true,
    normalizeFileBookmarkTitle: true
  });

  return [
    remoteSectionHeading,
    ...remoteSchema,
    fileSectionHeading,
    ...fileSchema,
    ...buildAutoSyncSafetySchema(),
    ...buildNoteLayoutSchema(),
    ...buildPropertyMappingSchema()
  ];
}

const initialRegistry = registry;

const SETTINGS_SCHEMA = buildSettingsSchema(initialRegistry);

function getModelHelper() {
  return model;
}

function getDefaultAuthStore() {
  return authStore;
}

function isNonHighlightFileName(fileName) {
  const lower = String(fileName || "").trim().toLowerCase();
  if (!lower) return false;
  if (lower === ".ds_store" || lower.endsWith("/.ds_store") || lower.endsWith("\\.ds_store")) {
    return true;
  }
  const base = lower.split(/[\\/]/).pop() || lower;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx === -1) return false;
  const ext = base.slice(dotIdx);
  return NON_HIGHLIGHT_EXTENSIONS.has(ext);
}

function filterFolderFiles(files) {
  const list = Array.from(files || []).filter(Boolean);
  const kept = [];
  let skippedCount = 0;
  for (const file of list) {
    const name = (file && (file.webkitRelativePath || file.name)) || "";
    if (isNonHighlightFileName(name)) {
      skippedCount++;
    } else {
      kept.push(file);
    }
  }
  return { kept, skippedCount };
}

function extractConnectionLabel(adapter, settings, session) {
  if (!adapter) return "";
  if (adapter.id === "readwise") return "readwise.io";
  const urlProp = `${adapter.id}Url`;
  const rawUrl =
    (session && session.baseUrl) ||
    (settings && settings[urlProp]) ||
    "";
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    return parsed.host || trimmed;
  } catch (_) {
    return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}

function formatConfirmActionLabel(sourceType, noteCount, bookCount) {
  const verb = sourceType === "file" ? "Import" : "Sync";
  const n = Math.max(0, Number(noteCount) || 0);
  const m = Math.max(0, Number(bookCount) || 0);
  return `${verb} ${n} ${n === 1 ? "Note" : "Notes"} (${m} ${m === 1 ? "Book" : "Books"})`;
}

function computeAutoSyncNotice(settings) {
  const s = settings || {};
  const minutes = Number(s.autoSyncIntervalMinutes);
  const hasInterval = Number.isFinite(minutes) && minutes > 0;
  const onStartup = s.autoSyncOnStartup === true;
  if (onStartup && hasInterval) {
    return `Background auto-sync is on (startup + every ${minutes} min)`;
  }
  if (hasInterval) {
    return `Background auto-sync is on (every ${minutes} min)`;
  }
  if (onStartup) {
    return "Startup auto-sync is on";
  }
  return "";
}

function buildNonSecretSettingsPatch(adapterId, values) {
  const v = values && typeof values === "object" ? values : {};
  const id = String(adapterId || "").trim();
  const patch = {};
  if (id === "grimmory") {
    patch.grimmoryEnabled = true;
    if (v.url) patch.grimmoryUrl = String(v.url);
    if (v.username) patch.grimmoryUsername = String(v.username);
  } else if (id === "readwise") {
    patch.readwiseEnabled = true;
  } else if (id === "kavita") {
    patch.kavitaEnabled = true;
    if (v.url) patch.kavitaUrl = String(v.url);
  } else if (id === "wallabag") {
    patch.wallabagEnabled = true;
    if (v.url) patch.wallabagUrl = String(v.url);
  } else if (id === "karakeep") {
    patch.karakeepEnabled = true;
    if (v.url) patch.karakeepUrl = String(v.url);
  } else if (id === "webdav") {
    patch.webdavEnabled = true;
    if (v.url) patch.webdavUrl = String(v.url);
  } else if (id) {
    patch[`${id}Enabled`] = true;
    if (v.url) patch[`${id}Url`] = String(v.url);
    if (v.username) patch[`${id}Username`] = String(v.username);
  }
  for (const key of Object.keys(patch)) {
    if (SECRET_FIELD_KEY_RE.test(key)) {
      delete patch[key];
    }
  }
  return patch;
}

function isSessionExpiredError(err) {
  return Boolean(err && (err.code === "SESSION_EXPIRED" || err.sessionExpired === true));
}

function getUtf8ByteLength(str) {
  const value = String(str || "");
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(value).length;
  }
  if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
    return Buffer.byteLength(value, "utf8");
  }
  return value.length;
}

function createAbortControllerSafe() {
  if (typeof AbortController === "function") {
    return new AbortController();
  }
  return null;
}

function isAbortError(err) {
  return Boolean(err && err.name === "AbortError");
}

function checkInsecureHttp(url) {
  const modelHelper = getModelHelper();
  if (modelHelper && typeof modelHelper.isInsecureHttpUrl === "function") {
    return modelHelper.isInsecureHttpUrl(url);
  }
  try {
    const parsed = new URL(String(url || "").trim());
    if (parsed.protocol !== "http:") return false;
    const host = String(parsed.hostname || "").toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && host !== "[::1]";
  } catch (_) {
    return false;
  }
}

function getSafeLocalStorage() {
  try {
    if (typeof globalThis === "undefined") return null;
    const isNode =
      typeof process !== "undefined" &&
      process &&
      process.versions &&
      Boolean(process.versions.node);
    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (!desc) return null;
    if (isNode && typeof desc.get === "function" && !("value" in desc)) {
      const hasFileFlag =
        Array.isArray(process.execArgv) &&
        process.execArgv.some((a) => String(a).startsWith("--localstorage-file"));
      if (!hasFileFlag) return null;
    }
    const ls = "value" in desc ? desc.value : globalThis.localStorage;
    if (!ls || typeof ls.getItem !== "function" || typeof ls.setItem !== "function") {
      return null;
    }
    return ls;
  } catch (_) {
    return null;
  }
}

function getOrderedFileAdapters(registry) {
  const files =
    registry && typeof registry.getFileAdapters === "function" ? registry.getFileAdapters() : [];
  const rank = (adapter) => {
    if (!adapter || !adapter.id) return 500;
    if (adapter.id === "readwise-csv") return 1000;
    if (adapter.id === "libby") return 900;
    const idx = AUTO_DETECT_ORDER.indexOf(adapter.id);
    return idx !== -1 ? idx : 500;
  };
  return files.slice().sort((a, b) => rank(a) - rank(b));
}

function normalizeBookId(raw) {
  return String(raw == null ? "" : raw).trim();
}

function normalizeIsbnValue(raw) {
  const modelHelper = getModelHelper();
  if (modelHelper && typeof modelHelper.normalizeIsbn13 === "function") {
    const normalized = modelHelper.normalizeIsbn13(raw);
    if (normalized) return normalized;
  }
  return String(raw == null ? "" : raw)
    .replace(/[^0-9a-zA-Z]/g, "")
    .toUpperCase();
}

function unwrapPropValue(val, depth = 0) {
  if (val === undefined || val === null || depth > 5) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      const s = unwrapPropValue(item, depth + 1);
      if (s) return s;
    }
    return "";
  }
  if (typeof val === "object") {
    for (const field of ["title", "block/title", "value", "content", "name", "block/name"]) {
      if (val[field] !== undefined && val[field] !== null) {
        const s = unwrapPropValue(val[field], depth + 1);
        if (s) return s;
      }
    }
  }
  return "";
}

function normalizePropSuffix(raw) {
  const stripped = String(raw == null ? "" : raw).replace(/^:+/, "").trim();
  const slashIdx = stripped.lastIndexOf("/");
  const tail = slashIdx !== -1 ? stripped.slice(slashIdx + 1) : stripped;
  return tail.replace(/[-_\s]+/g, "").toLowerCase();
}

function findPagePropValue(pageProps, candidateNames) {
  if (!pageProps || typeof pageProps !== "object") return "";
  const targets = new Set(
    (candidateNames || []).map((n) => normalizePropSuffix(n)).filter(Boolean)
  );
  for (const name of candidateNames || []) {
    if (!name) continue;
    if (Object.prototype.hasOwnProperty.call(pageProps, name)) {
      const val = unwrapPropValue(pageProps[name]);
      if (val) return val;
    }
  }
  for (const [k, v] of Object.entries(pageProps)) {
    if (targets.has(normalizePropSuffix(k))) {
      const val = unwrapPropValue(v);
      if (val) return val;
    }
  }
  return "";
}

function formatBookTitlesHint(books, maxTitles = 3) {
  if (!Array.isArray(books) || books.length === 0) return "";
  const changed = books.filter((b) => (Number(b.added) || 0) > 0 || (Number(b.updated) || 0) > 0);
  const source = changed.length > 0 ? changed : books;
  const titles = source.map((b) => String(b.title || b.pageName || "").trim()).filter(Boolean);
  if (titles.length === 0) return "";
  const shown = titles.slice(0, maxTitles);
  const remaining = titles.length - shown.length;
  return remaining > 0 ? `${shown.join(", ")} +${remaining} more` : shown.join(", ");
}

function createRuntime(deps) {
  const api = deps.logseq;
  const registry = deps.registry;
  const engine = deps.engine;
  const ui = deps.ui;
  const fetchFn = deps.fetchFn;
  const authStore =
    deps && Object.prototype.hasOwnProperty.call(deps, "authStore")
      ? deps.authStore
      : getDefaultAuthStore();

  function getAuthSession(adapterId) {
    if (!authStore || typeof authStore.getSession !== "function" || !adapterId) return null;
    try {
      return authStore.getSession(adapterId) || null;
    } catch (_) {
      return null;
    }
  }

  function setAuthSession(adapterId, session, opts) {
    if (!authStore || typeof authStore.setSession !== "function" || !adapterId) return null;
    try {
      return authStore.setSession(adapterId, session, opts);
    } catch (_) {
      return null;
    }
  }

  function updateAuthSessionTokens(adapterId, next) {
    if (!authStore || typeof authStore.updateSessionTokens !== "function" || !adapterId) return null;
    try {
      return authStore.updateSessionTokens(adapterId, next);
    } catch (_) {
      return null;
    }
  }

  function clearAuthSession(adapterId) {
    if (!authStore || typeof authStore.clearSession !== "function" || !adapterId) return;
    try {
      authStore.clearSession(adapterId);
    } catch (_) {
      // Ignore cleanup errors
    }
  }

  function clearAllAuthMemory() {
    if (!authStore || typeof authStore.clearAllMemory !== "function") return;
    try {
      authStore.clearAllMemory();
    } catch (_) {
      // Ignore cleanup errors
    }
  }

  let syncInProgress = false;
  let graphEpoch = 0;
  let activeAbortController = null;
  let startupTimer = null;
  let intervalTimer = null;
  let settingsChangeTimer = null;
  let selfSettingsUpdateUntil = 0;
  let pendingSettingsPatch = null;
  let pendingFilePayloads = null;
  let pendingPreviewCache = null;
  let hasCompletedManualSync = false;
  let selectedBookIds = new Set();
  let ignoredBooks = [];
  let adapterCursors = {};
  let sessionExpiredMap = {};
  let legacyMigrationPromise = null;
  let tombstoneSyncIds = [];
  let tombstoneSet = new Set();
  let storageWarnings = [];
  let autoSyncConsecutiveFailures = 0;
  let autoSyncSkipTicksRemaining = 0;
  let syncHistory = [];
  let panelOpen = false;
  let keydownBound = false;
  let currentGraphName = "";
  let activeTabInitialized = false;
  const disposers = [];

  let uiState = {
    busy: false,
    activeTab: "files",
    selectedServerId: "",
    statusText: "Ready to sync.",
    statusLevel: "info",
    lastSummary: "",
    lastSyncedAt: "",
    recentBooks: [],
    warnings: [],
    errors: [],
    preview: null,
    previewFilterQuery: "",
    hasCompletedManualSync: false,
    selectedFileSource: "auto",
    ignoredBooks: [],
    hasCursor: false,
    skipDeletedEntries: true,
    tombstoneCount: 0,
    syncHistory: [],
    autoSyncNotice: "",
    showQuickSetup: false,
    quickSetupAdapterId: "",
    quickSetupValues: { url: "", username: "" },
    quickSetupKeepSignedIn: true,
    keepSignedIn: true,
    quickSetupError: "",
    quickSetupTargetName: "",
    quickSetup: null,
    hasSavedPassword: false,
    remoteAdapters: [],
    fileAdapters: []
  };

  function safeLogError(prefix, err) {
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error(prefix, redactError(err));
    }
  }

  function safeLogWarn(prefix, err) {
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(prefix, redactError(err));
    }
  }

  function formatErrorWithCorsHint(err, url) {
    const rawMsg = err && err.message ? String(err.message) : String(err || "");
    if (!url || /cors|cross-origin/i.test(rawMsg)) {
      return rawMsg;
    }
    const hint = detectCorsError(err, url);
    if (!hint) return rawMsg;
    return rawMsg ? `${rawMsg} ${hint}` : hint;
  }

  function appendAll(target, source) {
    if (!Array.isArray(target) || !Array.isArray(source)) return;
    for (let i = 0; i < source.length; i++) {
      target.push(source[i]);
    }
  }

  function addStorageWarning(msg) {
    const clean = String(msg || "").trim();
    if (!clean) return;
    if (!storageWarnings.includes(clean)) {
      storageWarnings.push(clean);
    }
    if (!Array.isArray(uiState.warnings)) {
      uiState.warnings = [];
    }
    if (!uiState.warnings.includes(clean)) {
      uiState.warnings.push(clean);
    }
  }

  function mergeStorageWarnings(warnings) {
    const out = [];
    if (Array.isArray(warnings)) {
      for (let i = 0; i < warnings.length; i++) {
        const w = String(warnings[i] || "").trim();
        if (w && !out.includes(w)) out.push(w);
      }
    }
    for (let i = 0; i < storageWarnings.length; i++) {
      const w = storageWarnings[i];
      if (w && !out.includes(w)) out.push(w);
    }
    return out;
  }

  function clearPendingPreviewCache() {
    pendingPreviewCache = null;
  }

  function computeSettingsHash(settings) {
    const s = settings && typeof settings === "object" ? settings : {};
    const keys = Object.keys(s)
      .filter((k) => !SECRET_FIELD_KEY_RE.test(k))
      .sort();
    const normalized = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      normalized[k] = s[k];
    }
    try {
      return JSON.stringify(normalized);
    } catch (_) {
      return String(keys.length);
    }
  }

  function hasAnyCursor() {
    return Object.keys(adapterCursors).some((k) => Boolean(adapterCursors[k]));
  }

  function getIgnoredBookIdSet() {
    return new Set(ignoredBooks.map((b) => normalizeBookId(b && b.id)).filter(Boolean));
  }

  function getTombstoneSetForSettings(settings) {
    if (!settings || settings.skipDeletedEntries !== true) return null;
    if (tombstoneSet.size === 0) return null;
    return tombstoneSet;
  }

  function recordTombstones(entryIds) {
    if (!Array.isArray(entryIds) || entryIds.length === 0) return false;
    let added = false;
    for (let i = 0; i < entryIds.length; i++) {
      const raw = entryIds[i];
      const id = String(raw == null ? "" : raw).trim();
      if (!id || tombstoneSet.has(id)) continue;
      tombstoneSet.add(id);
      tombstoneSyncIds.push(id);
      added = true;
    }
    if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
      const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
      const evicted = tombstoneSyncIds.splice(0, overflow);
      for (let i = 0; i < evicted.length; i++) {
        tombstoneSet.delete(evicted[i]);
      }
      const warnMsg = `Deleted-note memory reached ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${
        evicted.length === 1 ? "ID" : "IDs"
      }. Older deleted notes could reappear on a full resync.`;
      safeLogWarn("[Reading Sync]", warnMsg);
      addStorageWarning(warnMsg);
    }
    uiState.tombstoneCount = tombstoneSet.size;
    return added;
  }

  function buildHistoryManifest(stats) {
    const s = stats && typeof stats === "object" ? stats : {};
    const createdBlocks = Array.isArray(s.createdBlocks) ? s.createdBlocks : [];
    const totalFromStats = Number(s.createdBlocksTotal);
    const createdCount =
      Number.isFinite(totalFromStats) && totalFromStats > 0
        ? totalFromStats
        : createdBlocks.length;
    if (createdCount <= 0 && createdBlocks.length === 0) {
      return null;
    }
    const byBook = new Map();
    for (let i = 0; i < createdBlocks.length; i++) {
      const block = createdBlocks[i];
      if (!block || typeof block !== "object") continue;
      const label = String(block.bookTitle || block.pageName || "Untitled").trim();
      if (!label) continue;
      byBook.set(label, (byBook.get(label) || 0) + 1);
    }
    let bookCount = byBook.size;
    if (bookCount === 0 && Array.isArray(s.syncedBooks)) {
      bookCount = s.syncedBooks.filter((b) => (Number(b && b.added) || 0) > 0).length;
    }
    const manifestSummary =
      bookCount > 0
        ? `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added across ${bookCount} ${
            bookCount === 1 ? "book" : "books"
          }`
        : `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added`;
    const details = [];
    for (const [title, added] of byBook.entries()) {
      details.push({ title, added });
      if (details.length >= MAX_MANIFEST_BOOKS) break;
    }
    return { createdCount, manifestSummary, details };
  }

  function recordSyncHistory(entry) {
    if (!entry || typeof entry !== "object") return;
    const rec = {
      timestamp: entry.timestamp || new Date().toISOString(),
      source: String(entry.source || "Sync"),
      added: Number(entry.added) || 0,
      updated: Number(entry.updated) || 0,
      unchanged: Number(entry.unchanged) || 0,
      skippedLocalEdit: Number(entry.skippedLocalEdit) || 0,
      skippedDeleted: Number(entry.skippedDeleted) || 0,
      bookCount: Number(entry.bookCount) || 0,
      ok: Boolean(entry.ok)
    };
    if (entry.error) {
      rec.error = String(entry.error);
    }
    if (Number.isFinite(Number(entry.createdCount)) && Number(entry.createdCount) > 0) {
      rec.createdCount = Number(entry.createdCount);
    }
    if (typeof entry.manifestSummary === "string" && entry.manifestSummary.trim()) {
      rec.manifestSummary = entry.manifestSummary.trim();
    }
    if (Array.isArray(entry.details) && entry.details.length > 0) {
      rec.details = entry.details.slice(0, MAX_MANIFEST_BOOKS);
    }
    syncHistory.unshift(rec);
    if (syncHistory.length > MAX_SYNC_HISTORY) {
      syncHistory.length = MAX_SYNC_HISTORY;
    }
    uiState.syncHistory = syncHistory.slice();
  }

  function getSettings() {
    const base = (api && api.settings) || {};
    return pendingSettingsPatch ? { ...base, ...pendingSettingsPatch } : base;
  }

  function getStorageKey(graphName) {
    const suffix = String(graphName || currentGraphName || "default").trim().toLowerCase() || "default";
    return `${STORAGE_KEY_PREFIX}${suffix}`;
  }

  function getTombstonesStorageKey(graphName) {
    const suffix = String(graphName || currentGraphName || "default").trim().toLowerCase() || "default";
    return `${TOMBSTONES_KEY_PREFIX}${suffix}`;
  }

  function loadTombstoneArray(rawList) {
    tombstoneSyncIds = [];
    tombstoneSet = new Set();
    if (!Array.isArray(rawList)) return;
    for (let i = 0; i < rawList.length; i++) {
      const id = String(rawList[i] == null ? "" : rawList[i]).trim();
      if (!id || tombstoneSet.has(id)) continue;
      tombstoneSet.add(id);
      tombstoneSyncIds.push(id);
    }
    if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
      const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
      const evicted = tombstoneSyncIds.splice(0, overflow);
      for (let i = 0; i < evicted.length; i++) {
        tombstoneSet.delete(evicted[i]);
      }
      addStorageWarning(
        `Deleted-note memory exceeded ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${
          evicted.length === 1 ? "ID" : "IDs"
        }.`
      );
    }
  }

  function saveTombstones() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(
        getTombstonesStorageKey(currentGraphName),
        JSON.stringify(tombstoneSyncIds)
      );
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not save deleted-note memory:", err);
      addStorageWarning(
        "Browser storage is full — deleted-note memory could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
      );
    }
  }

  function loadPersistedState(graphName) {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      const tombRaw = ls.getItem(getTombstonesStorageKey(graphName));
      let hasDedicatedTombstones = false;
      if (tombRaw !== null && tombRaw !== undefined) {
        try {
          const parsedTomb = JSON.parse(tombRaw);
          if (Array.isArray(parsedTomb)) {
            loadTombstoneArray(parsedTomb);
            hasDedicatedTombstones = true;
          }
        } catch (err) {
          safeLogWarn("[Reading Sync] Could not parse stored tombstones:", err);
        }
      }

      const raw = ls.getItem(getStorageKey(graphName));
      let migratedLegacyTombstones = false;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.lastSyncedAt === "string") uiState.lastSyncedAt = parsed.lastSyncedAt;
          if (typeof parsed.lastSummary === "string") uiState.lastSummary = parsed.lastSummary;
          if (typeof parsed.hasCompletedManualSync === "boolean") {
            hasCompletedManualSync = parsed.hasCompletedManualSync;
          }
          if (Array.isArray(parsed.lastSyncedBooks)) {
            uiState.recentBooks = parsed.lastSyncedBooks.slice(0, 12);
          }
          if (Array.isArray(parsed.ignoredBooks)) {
            const seen = new Set();
            ignoredBooks = [];
            for (const item of parsed.ignoredBooks) {
              if (!item || typeof item !== "object") continue;
              const id = normalizeBookId(item.id);
              if (!id || seen.has(id)) continue;
              seen.add(id);
              ignoredBooks.push({ id, title: String(item.title || id).trim() });
            }
          }
          if (parsed.adapterCursors && typeof parsed.adapterCursors === "object" && !Array.isArray(parsed.adapterCursors)) {
            adapterCursors = {};
            for (const [k, v] of Object.entries(parsed.adapterCursors)) {
              if (typeof k === "string" && typeof v === "string" && v.trim()) {
                adapterCursors[k] = v.trim();
              }
            }
          }
          if (!hasDedicatedTombstones && Array.isArray(parsed.tombstoneSyncIds)) {
            loadTombstoneArray(parsed.tombstoneSyncIds);
            migratedLegacyTombstones = true;
          }
          if (Array.isArray(parsed.syncHistory)) {
            syncHistory = parsed.syncHistory
              .filter((item) => item && typeof item === "object")
              .slice(0, MAX_SYNC_HISTORY);
          }
        }
      }

      uiState.ignoredBooks = ignoredBooks.slice();
      uiState.hasCursor = hasAnyCursor();
      uiState.tombstoneCount = tombstoneSet.size;
      uiState.syncHistory = syncHistory.slice();

      if (migratedLegacyTombstones) {
        saveTombstones();
        savePersistedState();
      }
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not load persisted state:", err);
    }
  }

  function savePersistedState() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(
        getStorageKey(currentGraphName),
        JSON.stringify({
          lastSyncedAt: uiState.lastSyncedAt || "",
          lastSummary: uiState.lastSummary || "",
          hasCompletedManualSync: Boolean(hasCompletedManualSync),
          lastSyncedBooks: Array.isArray(uiState.recentBooks) ? uiState.recentBooks.slice(0, 12) : [],
          ignoredBooks: ignoredBooks.slice(),
          adapterCursors: { ...adapterCursors },
          syncHistory: syncHistory.slice(0, MAX_SYNC_HISTORY)
        })
      );
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not save sync state:", err);
      addStorageWarning(
        "Browser storage is full — sync cursors and history could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
      );
    }
  }

  async function refreshCurrentGraphName() {
    if (api && api.App && typeof api.App.getCurrentGraph === "function") {
      try {
        const g = await api.App.getCurrentGraph();
        currentGraphName = g && g.name ? String(g.name) : "";
      } catch (_) {
        currentGraphName = "";
      }
    }
    return currentGraphName;
  }

  function getRemoteAdapterById(id) {
    const target = String(id || "").trim();
    if (!target || !registry || typeof registry.getRemoteAdapters !== "function") return null;
    return registry.getRemoteAdapters().find((a) => a && a.id === target) || null;
  }

  function getPreferredRemoteAdapter() {
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
    return (
      getRemoteAdapterById(uiState.quickSetupAdapterId) ||
      remotes.find((a) => a && a.id === "grimmory") ||
      remotes.find((a) => a && a.quickSetup) ||
      remotes[0] ||
      null
    );
  }

  function loadPersistedActiveTab() {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return "";
      const raw = ls.getItem(ACTIVE_TAB_STORAGE_KEY);
      if (raw === "files" || raw === "server") return raw;
    } catch (_) {
      // Ignore storage errors
    }
    return "";
  }

  function persistActiveTab(tab) {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      ls.setItem(ACTIVE_TAB_STORAGE_KEY, tab === "server" ? "server" : "files");
    } catch (_) {
      // Ignore storage errors
    }
  }

  function setActiveTab(tab, opts = {}) {
    const next = tab === "server" ? "server" : "files";
    uiState.activeTab = next;
    activeTabInitialized = true;
    persistActiveTab(next);
    if (opts.render !== false) {
      renderPanel();
    }
  }

  function isAdapterConfigured(adapter, settings) {
    if (!adapter || typeof adapter.isConfigured !== "function") return false;
    const session = getAuthSession(adapter.id);
    try {
      return Boolean(adapter.isConfigured(settings, session));
    } catch (_) {
      return false;
    }
  }

  function formatAuthStatusLabel(adapter, configured, session, sessionExpired, settings) {
    if (sessionExpired) return "Session expired — sign in again";
    if (!configured) return "Not connected";
    if (session) {
      if (adapter && adapter.authType === "api-token") return "API key saved";
      return "Signed in";
    }
    if (adapter && adapter.id === "grimmory" && settings && settings.grimmoryPassword) {
      return "Old saved login — will update automatically";
    }
    return "Connected";
  }

  function refreshAdapterDescriptors() {
    const settings = getSettings();
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
    const files = getOrderedFileAdapters(registry);

    uiState.remoteAdapters = remotes.map((a) => {
      const session = getAuthSession(a.id);
      const configured = isAdapterConfigured(a, settings);
      const expired = Boolean(sessionExpiredMap[a.id]);
      return {
        id: a.id,
        name: a.name,
        shortDescription: a.shortDescription || "",
        configured,
        emptyHint: a.emptyHint || "",
        quickSetup: a.quickSetup || null,
        authType: a.authType || "",
        stability: a.stability || "",
        apiVersionTested: a.apiVersionTested || "",
        lastVerified: a.lastVerified || "",
        connectionLabel: extractConnectionLabel(a, settings, session),
        authStatusLabel: formatAuthStatusLabel(a, configured, session, expired, settings),
        sessionExpired: expired,
        hasCursor: Boolean(adapterCursors[a.id])
      };
    });
    uiState.fileAdapters = files.map((a) => ({
      id: a.id,
      name: a.name,
      shortDescription: a.shortDescription || "",
      fileAccept: a.fileAccept || ".json,.csv",
      multipleFiles: Boolean(a.multipleFiles),
      exportGuide: a.exportGuide || "",
      stability: a.stability || "",
      apiVersionTested: a.apiVersionTested || "",
      lastVerified: a.lastVerified || ""
    }));

    if (!activeTabInitialized) {
      const savedTab = loadPersistedActiveTab();
      if (savedTab === "files" || savedTab === "server") {
        uiState.activeTab = savedTab;
      } else {
        uiState.activeTab = uiState.remoteAdapters.some((r) => r.configured) ? "server" : "files";
      }
      activeTabInitialized = true;
    }

    if (
      !uiState.selectedServerId ||
      !remotes.some((a) => a && a.id === uiState.selectedServerId)
    ) {
      const firstUnconfigured = uiState.remoteAdapters.find((r) => !r.configured);
      uiState.selectedServerId =
        (firstUnconfigured && firstUnconfigured.id) ||
        (remotes[0] && remotes[0].id) ||
        "";
    }

    const activeSetupAdapter =
      getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
    uiState.quickSetupTargetName = (activeSetupAdapter && activeSetupAdapter.name) || "Remote Source";
    uiState.quickSetup = (activeSetupAdapter && activeSetupAdapter.quickSetup) || null;
    uiState.hasCompletedManualSync = Boolean(hasCompletedManualSync);
    const hasLegacyGrimmoryPassword = Boolean(
      activeSetupAdapter && activeSetupAdapter.id === "grimmory" && settings.grimmoryPassword
    );
    uiState.hasSavedPassword = Boolean(
      hasLegacyGrimmoryPassword || getAuthSession(activeSetupAdapter && activeSetupAdapter.id)
    );
    uiState.keepSignedIn = uiState.quickSetupKeepSignedIn !== false;
    uiState.autoSyncNotice = computeAutoSyncNotice(settings);
    uiState.ignoredBooks = ignoredBooks.slice();
    uiState.hasCursor = hasAnyCursor();
    uiState.skipDeletedEntries = settings.skipDeletedEntries === true;
    uiState.tombstoneCount = tombstoneSet.size;
    uiState.syncHistory = syncHistory.slice();
  }

  function getUnifiedAcceptString(selectedSource) {
    const src = String(selectedSource || "auto").trim() || "auto";
    const files = getOrderedFileAdapters(registry);
    if (src !== "auto") {
      const adapter = files.find((a) => a && a.id === src);
      return (adapter && adapter.fileAccept) || ".json,.csv,.txt";
    }
    const tokens = [];
    const seen = new Set();
    for (const adapter of files) {
      const accept = String((adapter && adapter.fileAccept) || "");
      for (const raw of accept.split(",")) {
        const tok = raw.trim().toLowerCase();
        if (!tok || seen.has(tok)) continue;
        seen.add(tok);
        tokens.push(tok);
      }
    }
    return tokens.length > 0 ? tokens.join(",") : UNIFIED_DEFAULT_ACCEPT;
  }

  function getImportGuideForSource(selectedSource) {
    const src = String(selectedSource || "auto").trim() || "auto";
    const files = getOrderedFileAdapters(registry);
    if (src !== "auto") {
      const adapter = files.find((a) => a && a.id === src);
      return (adapter && adapter.exportGuide) || "";
    }
    const names = [];
    const seen = new Set();
    for (const adapter of files) {
      const rawName = String((adapter && adapter.name) || "").trim();
      if (!rawName) continue;
      let label = rawName.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
      if (/^CSV\s*\/\s*Universal Export$/i.test(label)) {
        label = "CSV spreadsheets";
      }
      if (!label || seen.has(label)) continue;
      seen.add(label);
      names.push(label);
    }
    if (names.length === 0) {
      return "Select one or more exported highlight files to import.";
    }
    const listText =
      names.length === 1
        ? names[0]
        : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
    return `Auto-detects files from ${listText}. Pick one or more files to preview.`;
  }

  function formatSupportedAppsList() {
    const files = getOrderedFileAdapters(registry);
    const names = files.map((a) => a && a.name).filter(Boolean);
    if (names.length === 0) return "Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, Readwise CSV";
    return names.join(", ");
  }

  function formatStats(label, stats) {
    const parts = [
      `${stats.added} added`,
      `${stats.updated} updated`,
      `${stats.unchanged} unchanged`
    ];
    if (stats.skippedLocalEdit > 0) {
      parts.push(`${stats.skippedLocalEdit} local edits kept`);
    }
    if (stats.skippedDeleted > 0) {
      parts.push(`${stats.skippedDeleted} deleted notes skipped`);
    }
    const base = `${label}: ${parts.join(", ")}`;
    return stats.errors && stats.errors.length > 0
      ? `${base} (${stats.errors.length} error${stats.errors.length === 1 ? "" : "s"})`
      : base;
  }

  function collectInsecureHttpWarnings(settings, remotes) {
    const warnings = [];
    for (const adapter of remotes || []) {
      if (!adapter || typeof adapter.getSecurityWarnings !== "function") continue;
      let result;
      try {
        result = adapter.getSecurityWarnings(settings);
      } catch (_) {
        result = null;
      }
      if (!result) continue;
      const list = Array.isArray(result) ? result : [result];
      for (const item of list) {
        const msg = String(item || "").trim();
        if (msg && !warnings.includes(msg)) {
          warnings.push(msg);
        }
      }
    }
    return warnings;
  }

  function ensureLiveRegion() {
    if (typeof document === "undefined") return null;
    let live = document.getElementById("lrs-live-region");
    if (live) return live;
    if (typeof document.createElement !== "function") return null;
    const parent =
      document.body && typeof document.body.appendChild === "function" ? document.body : null;
    if (!parent) return null;
    live = document.createElement("div");
    live.id = "lrs-live-region";
    live.className = "lrs-sr-only";
    if (typeof live.setAttribute === "function") {
      live.setAttribute("aria-live", "polite");
      live.setAttribute("aria-atomic", "true");
    }
    parent.appendChild(live);
    return live;
  }

  function announceStatus(text) {
    const live = ensureLiveRegion();
    if (live) {
      live.textContent = String(text || "");
    }
  }

  function updateStatusInPlace(text, level) {
    const msg = String(text || "");
    uiState.statusText = msg;
    if (level) uiState.statusLevel = level;
    if (typeof document !== "undefined") {
      const statusTextEl = document.getElementById("lrs-status-text");
      if (statusTextEl) {
        statusTextEl.textContent = msg;
      }
      const statusEl = document.getElementById("lrs-status");
      if (statusEl) {
        if (level && typeof statusEl.setAttribute === "function") {
          statusEl.setAttribute("data-level", level);
        }
        if (!statusTextEl) {
          statusEl.textContent = msg;
        }
      }
    }
    announceStatus(msg);
  }

  function createProgressHandler(prefix) {
    const verb = prefix || "Syncing";
    return (info) => {
      if (!info || typeof info !== "object") return;
      const rawPhase = info.phase ? String(info.phase) : "";
      if (rawPhase === "schema") {
        updateStatusInPlace("Checking your graph…", "info");
        return;
      }
      if (rawPhase === "done") {
        updateStatusInPlace("Finishing up…", "info");
        return;
      }
      const completed = Number(info.completed);
      const total = Number(info.total);
      const currentBook = info.currentBook ? String(info.currentBook).trim() : "";
      let msg = rawPhase === "book" ? verb : rawPhase || verb;
      if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
        const displayIndex =
          rawPhase === "book" ? Math.min(total, Math.max(1, completed + 1)) : completed;
        msg = `${msg} (${displayIndex}/${total})`;
      }
      if (currentBook) {
        msg = `${msg}: ${currentBook}…`;
      }
      updateStatusInPlace(msg, "info");
    };
  }

  function focusElementById(id) {
    if (typeof document === "undefined" || !id) return false;
    const el = document.getElementById(id);
    if (el && typeof el.focus === "function") {
      el.focus();
      return true;
    }
    return false;
  }

  function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    const selector = [
      "button:not([disabled])",
      "[href]",
      'input:not([disabled]):not([type="hidden"])',
      "select:not([disabled])",
      "textarea:not([disabled])",
      '[tabindex]:not([tabindex="-1"])'
    ].join(", ");
    const nodes = Array.from(container.querySelectorAll(selector));
    return nodes.filter((el) => {
      if (!el) return false;
      if (el.hidden) return false;
      if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
        return false;
      }
      if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) {
        return false;
      }
      return true;
    });
  }

  function focusPrimaryPanelControl() {
    if (uiState.showQuickSetup) {
      const adapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
      const firstField =
        adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
          ? adapter.quickSetup.fields[0]
          : null;
      if (firstField && firstField.id && focusElementById(`lrs-setup-field-${firstField.id}`)) return;
      if (focusElementById("lrs-setup-url")) return;
    }
    if (focusElementById(`lrs-tab-${uiState.activeTab || "files"}`)) return;
    if (focusElementById("lrs-close-btn")) return;
    if (typeof document === "undefined") return;
    const panel = document.getElementById("lrs-panel");
    const focusables = getFocusableElements(panel);
    if (focusables.length > 0 && typeof focusables[0].focus === "function") {
      focusables[0].focus();
    }
  }

  function recomputePreviewTotals(preview) {
    if (!preview) return;
    const books = Array.isArray(preview.syncedBooks) ? preview.syncedBooks : [];
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let skippedLocalEdit = 0;
    let skippedDeleted = 0;
    let selectedAdded = 0;
    let selectedUpdated = 0;
    let selectedCount = 0;
    let selectedChangedBookCount = 0;
    for (const b of books) {
      const bAdd = Number(b && b.added) || 0;
      const bUpd = Number(b && b.updated) || 0;
      added += bAdd;
      updated += bUpd;
      unchanged += Number(b && b.unchanged) || 0;
      skippedLocalEdit += Number(b && b.skippedLocalEdit) || 0;
      skippedDeleted += Number(b && b.skippedDeleted) || 0;
      if (b && b.selected !== false) {
        selectedAdded += bAdd;
        selectedUpdated += bUpd;
        selectedCount++;
        if (bAdd + bUpd > 0) selectedChangedBookCount++;
      }
    }
    preview.booksProcessed = books.length;
    preview.added = added;
    preview.updated = updated;
    preview.unchanged = unchanged;
    preview.skippedLocalEdit = skippedLocalEdit;
    preview.skippedDeleted = skippedDeleted;
    preview.totalAdded = selectedAdded;
    preview.totalUpdated = selectedUpdated;
    preview.selectedCount = selectedCount;
    preview.selectedChangedBookCount = selectedChangedBookCount;
  }

  function formatPreviewTotalsText(preview) {
    const books = Array.isArray(preview && preview.syncedBooks) ? preview.syncedBooks : [];
    const count = books.length;
    const hasSelectable = books.some((b) => Boolean(b && b.externalBookId));
    const selectedCount = Number(preview && preview.selectedCount) || 0;
    const bookLabel =
      hasSelectable && selectedCount < count
        ? `${selectedCount} of ${count} books selected`
        : `${count} ${count === 1 ? "book" : "books"}`;
    let totalUnchanged = 0;
    let totalSkipped = 0;
    let totalSkippedDeleted = 0;
    for (const b of books) {
      if (!b || b.selected === false) continue;
      totalUnchanged += Number(b.unchanged) || 0;
      totalSkipped += Number(b.skippedLocalEdit) || 0;
      totalSkippedDeleted += Number(b.skippedDeleted) || 0;
    }
    const parts = [bookLabel, `${Number(preview && preview.totalAdded) || 0} new`];
    const totalUpdated = Number(preview && preview.totalUpdated) || 0;
    if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
    parts.push(`${totalUnchanged} already synced`);
    if (totalSkipped > 0) parts.push(`${totalSkipped} local kept`);
    if (totalSkippedDeleted > 0) parts.push(`${totalSkippedDeleted} deleted notes skipped`);
    return parts.join(" · ");
  }

  function updateConfirmButtonInPlace() {
    if (typeof document === "undefined" || !uiState.preview) return;
    recomputePreviewTotals(uiState.preview);
    const totalsEl =
      typeof document.querySelector === "function"
        ? document.querySelector(".lrs-preview-totals")
        : null;
    if (totalsEl) {
      totalsEl.textContent =
        typeof ui.formatPreviewImpactSummary === "function"
          ? ui.formatPreviewImpactSummary(uiState.preview)
          : formatPreviewTotalsText(uiState.preview);
    }
    const selectAllEl = document.getElementById("lrs-preview-select-all");
    if (selectAllEl) {
      const allBooks = Array.isArray(uiState.preview.syncedBooks) ? uiState.preview.syncedBooks : [];
      const selectableBooks = allBooks.filter((b) => Boolean(b && b.externalBookId));
      const selCount = selectableBooks.filter((b) => b.selected !== false).length;
      const totalSelectable = selectableBooks.length;
      selectAllEl.checked = totalSelectable > 0 && selCount === totalSelectable;
      selectAllEl.indeterminate = selCount > 0 && selCount < totalSelectable;
      const labelText = `Select all (${selCount} of ${totalSelectable})`;
      if (
        selectAllEl.parentElement &&
        typeof selectAllEl.parentElement.querySelector === "function"
      ) {
        const spanEl = selectAllEl.parentElement.querySelector("span");
        if (spanEl) spanEl.textContent = labelText;
      } else if (typeof document.querySelector === "function") {
        const spanEl = document.querySelector(".lrs-preview-select-all-row span");
        if (spanEl) spanEl.textContent = labelText;
      }
    }
    const confirmBtn = document.getElementById("lrs-confirm-sync-btn");
    if (!confirmBtn) return;
    const selectedCount = Number(uiState.preview.selectedCount) || 0;
    const noteCount =
      (Number(uiState.preview.totalAdded) || 0) + (Number(uiState.preview.totalUpdated) || 0);
    const changedBooks = Number(uiState.preview.selectedChangedBookCount) || 0;
    const hasSelectedChanges = noteCount > 0;
    confirmBtn.disabled = Boolean(uiState.busy || selectedCount === 0 || !hasSelectedChanges);
    if (selectedCount === 0) {
      confirmBtn.textContent = "No books selected";
    } else if (!hasSelectedChanges) {
      confirmBtn.textContent = "No changes selected";
    } else {
      confirmBtn.textContent = formatConfirmActionLabel(
        uiState.preview.sourceType,
        noteCount,
        changedBooks || selectedCount
      );
    }
  }

  function buildPreviewState(stats, extras = {}) {
    uiState.previewFilterQuery = "";
    const rawBooks = Array.isArray(stats && stats.syncedBooks) ? stats.syncedBooks : [];
    selectedBookIds = new Set();
    let changedBookCount = 0;
    const syncedBooks = rawBooks.map((book) => {
      const extId = normalizeBookId(book && book.externalBookId);
      if (extId) selectedBookIds.add(extId);
      if ((Number(book && book.added) || 0) + (Number(book && book.updated) || 0) > 0) {
        changedBookCount++;
      }
      return {
        ...book,
        selected: true
      };
    });
    const added = Number(stats && stats.added) || 0;
    const updated = Number(stats && stats.updated) || 0;
    const noteCount = added + updated;
    const sourceType = extras.sourceType || "remote";
    const defaultConfirmLabel = formatConfirmActionLabel(
      sourceType,
      noteCount,
      changedBookCount || syncedBooks.length
    );
    return {
      ...(stats || {}),
      syncedBooks,
      totalAdded: added,
      totalUpdated: updated,
      selectedCount: syncedBooks.length,
      selectedChangedBookCount: changedBookCount,
      graphName: currentGraphName || "",
      sampleNotes: Array.isArray(stats && stats.sampleNotes) ? stats.sampleNotes : [],
      confirmLabel: extras.confirmLabel || defaultConfirmLabel,
      ...extras
    };
  }

  function getRemoteEmptyHint(remotes) {
    const withHint = (remotes || []).find((r) => r && r.emptyHint);
    return (withHint && withHint.emptyHint) || "No highlights or notes were returned by this source yet.";
  }

  function captureQuickSetupInputs() {
    if (typeof document === "undefined" || !uiState.showQuickSetup) return { secrets: {} };
    const adapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
    const fields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : null;
    const secrets = {};
    if (fields) {
      for (const field of fields) {
        if (!field || !field.id) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (!el) continue;
        if (field.secret || field.type === "password" || SECRET_FIELD_KEY_RE.test(field.id)) {
          secrets[field.id] = el.value || "";
        } else {
          uiState.quickSetupValues[field.id] = el.value || "";
        }
      }
    }
    const urlInput = document.getElementById("lrs-setup-url");
    const userInput = document.getElementById("lrs-setup-username");
    const passInput = document.getElementById("lrs-setup-password");
    if (urlInput) uiState.quickSetupValues.url = urlInput.value;
    if (userInput) uiState.quickSetupValues.username = userInput.value;
    if (passInput && !secrets.password) secrets.password = passInput.value || "";
    const keepEl = document.getElementById("lrs-setup-keep-signed-in");
    if (keepEl && typeof keepEl.checked === "boolean") {
      uiState.quickSetupKeepSignedIn = keepEl.checked;
      uiState.keepSignedIn = keepEl.checked;
    }
    return { secrets, password: secrets.password || "" };
  }

  function readQuickSetupFormValues(adapter) {
    const values = {};
    const fields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : [];
    if (typeof document !== "undefined") {
      for (const field of fields) {
        if (!field || !field.id) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (el) {
          values[field.id] = el.value != null ? String(el.value) : "";
        }
      }
      const urlInput = document.getElementById("lrs-setup-url");
      const userInput = document.getElementById("lrs-setup-username");
      const passInput = document.getElementById("lrs-setup-password");
      if (urlInput && values.url === undefined) values.url = urlInput.value || "";
      if (userInput && values.username === undefined) values.username = userInput.value || "";
      if (passInput && values.password === undefined) values.password = passInput.value || "";
    }
    const keepEl =
      typeof document !== "undefined" ? document.getElementById("lrs-setup-keep-signed-in") : null;
    const defaultKeep =
      adapter && adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    const keepSignedIn =
      keepEl && typeof keepEl.checked === "boolean" ? keepEl.checked : defaultKeep;
    return { values, keepSignedIn };
  }

  function openSetupForAdapter(adapterId) {
    const settings = getSettings();
    const adapter =
      getRemoteAdapterById(adapterId) ||
      getRemoteAdapterById(uiState.selectedServerId) ||
      getPreferredRemoteAdapter();
    if (!adapter) return;
    const isSameOpen = uiState.showQuickSetup && uiState.quickSetupAdapterId === adapter.id;
    uiState.showQuickSetup = !isSameOpen;
    uiState.quickSetupAdapterId = adapter.id;
    uiState.selectedServerId = adapter.id;
    uiState.quickSetupError = "";
    const urlProp = `${adapter.id}Url`;
    const userProp = `${adapter.id}Username`;
    uiState.quickSetupValues = {
      url: (settings && settings[urlProp]) || "",
      username: (settings && settings[userProp]) || ""
    };
    uiState.quickSetupKeepSignedIn =
      adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    uiState.keepSignedIn = uiState.quickSetupKeepSignedIn;
    uiState.hasSavedPassword = Boolean(
      getAuthSession(adapter.id) || (adapter.id === "grimmory" && settings.grimmoryPassword)
    );
    renderPanel();
    if (uiState.showQuickSetup) {
      focusPrimaryPanelControl();
    } else {
      focusElementById("lrs-open-setup-btn");
    }
  }

  async function readEntryFilesRecursive(entry, out) {
    if (!entry) return;
    if (entry.isFile && typeof entry.file === "function") {
      await new Promise((resolve) => {
        entry.file(
          (file) => {
            if (file) out.push(file);
            resolve();
          },
          () => resolve()
        );
      });
      return;
    }
    if (entry.isDirectory && typeof entry.createReader === "function") {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((resolve) => {
          reader.readEntries(
            (entries) => resolve(Array.isArray(entries) ? entries : []),
            () => resolve([])
          );
        });
        for (const child of batch) {
          await readEntryFilesRecursive(child, out);
        }
      } while (batch.length > 0);
    }
  }

  async function extractFilesFromDataTransfer(dt) {
    if (!dt) return { files: [], hasDirectory: false };
    const items = dt.items ? Array.from(dt.items) : [];
    const entries = items
      .map((item) => (item && typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (entries.length > 0) {
      const hasDirectory = entries.some((e) => Boolean(e && e.isDirectory));
      const collected = [];
      for (const entry of entries) {
        await readEntryFilesRecursive(entry, collected);
      }
      return { files: collected, hasDirectory };
    }
    return { files: Array.from(dt.files || []).filter(Boolean), hasDirectory: false };
  }

  async function handleFolderOrDropImport(files, opts = {}) {
    const rawFiles = Array.from(files || []).filter(Boolean);
    if (rawFiles.length === 0) return null;
    const shouldFilter = Boolean(opts.fromFolder || opts.filterNoise);
    let targetFiles = rawFiles;
    let skippedCount = 0;
    if (shouldFilter) {
      const filtered = filterFolderFiles(rawFiles);
      targetFiles = filtered.kept;
      skippedCount = filtered.skippedCount;
      if (targetFiles.length === 0) {
        const msg =
          skippedCount > 0
            ? `No supported highlight files found in folder (skipped ${skippedCount} non-highlight file${skippedCount === 1 ? "" : "s"}).`
            : "No highlight files found in folder.";
        uiState.statusText = msg;
        uiState.statusLevel = "info";
        renderPanel();
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          skippedNoiseFiles: skippedCount,
          errors: []
        };
      }
    }
    const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
    const result =
      selected !== "auto"
        ? await importFilesWithAdapter(selected, targetFiles, { dryRun: true, fromPanel: true })
        : await autoDetectAndImportFiles(targetFiles, { dryRun: true, fromPanel: true });
    if (result && typeof result === "object" && skippedCount > 0) {
      result.skippedNoiseFiles = skippedCount;
    }
    return result;
  }

  function applyTheme(mode) {
    if (typeof document === "undefined" || !document.documentElement) return;
    document.documentElement.setAttribute("data-theme", mode === "light" ? "light" : "dark");
  }

  async function syncThemeFromHost() {
    if (!api || !api.App || typeof api.App.getUserConfigs !== "function") return;
    try {
      const cfg = await api.App.getUserConfigs();
      if (cfg && cfg.preferredThemeMode) {
        applyTheme(cfg.preferredThemeMode);
      }
    } catch (_) {
      // Keep default dark theme
    }
  }

  function bindPanelEvents() {
    if (typeof document === "undefined") return;

    const backdrop = document.getElementById("lrs-backdrop");
    const closeBtn = document.getElementById("lrs-close-btn");
    const settingsBtn = document.getElementById("lrs-settings-btn");
    const cancelBtn = document.getElementById("lrs-cancel-btn");
    const openSetupBtn = document.getElementById("lrs-open-setup-btn");
    const setupSaveBtn = document.getElementById("lrs-setup-save-btn");
    const setupCancelBtn = document.getElementById("lrs-setup-cancel-btn");
    const previewBtn = document.getElementById("lrs-preview-btn");
    const previewDismissBtn = document.getElementById("lrs-preview-dismiss-btn");
    const confirmSyncBtn = document.getElementById("lrs-confirm-sync-btn");
    const testBtn = document.getElementById("lrs-test-btn");

    if (backdrop) backdrop.addEventListener("click", () => closePanel());
    if (closeBtn) closeBtn.addEventListener("click", () => closePanel());
    if (cancelBtn) cancelBtn.addEventListener("click", () => cancelActiveSync());

    const tabFilesBtn = document.getElementById("lrs-tab-files");
    const tabServerBtn = document.getElementById("lrs-tab-server");
    const onTabKeyDown = (e) => {
      if (!e) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (typeof e.preventDefault === "function") e.preventDefault();
        const nextTab = uiState.activeTab === "files" ? "server" : "files";
        setActiveTab(nextTab);
        focusElementById(`lrs-tab-${nextTab}`);
      }
    };
    if (tabFilesBtn) {
      tabFilesBtn.addEventListener("click", () => setActiveTab("files"));
      tabFilesBtn.addEventListener("keydown", onTabKeyDown);
    }
    if (tabServerBtn) {
      tabServerBtn.addEventListener("click", () => setActiveTab("server"));
      tabServerBtn.addEventListener("keydown", onTabKeyDown);
    }

    const serverPicker = document.getElementById("lrs-server-picker");
    if (serverPicker) {
      serverPicker.addEventListener("change", () => {
        const nextId = String(serverPicker.value || "").trim();
        uiState.selectedServerId = nextId;
        const selected = uiState.remoteAdapters.find((a) => a && a.id === nextId);
        const descEl = document.getElementById("lrs-server-picker-desc");
        if (descEl && selected) {
          descEl.textContent = selected.shortDescription || "";
        }
        const setupBtn = document.getElementById("lrs-open-setup-btn");
        if (setupBtn && selected) {
          setupBtn.textContent = `Connect ${selected.name}`;
          if (typeof setupBtn.setAttribute === "function") {
            setupBtn.setAttribute("data-setup-adapter-id", selected.id);
          }
        }
      });
    }

    if (openSetupBtn) {
      openSetupBtn.addEventListener("click", () => {
        const attrAdapterId =
          typeof openSetupBtn.getAttribute === "function"
            ? openSetupBtn.getAttribute("data-setup-adapter-id") || ""
            : "";
        openSetupForAdapter(attrAdapterId || uiState.selectedServerId);
      });
    }

    const setupAdapterButtons = document.querySelectorAll("[data-setup-adapter-id]");
    setupAdapterButtons.forEach((btn) => {
      if (btn === openSetupBtn) return;
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-setup-adapter-id") || "";
        if (adapterId) openSetupForAdapter(adapterId);
      });
    });

    const signOutButtons = document.querySelectorAll("[data-signout-adapter-id]");
    signOutButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-signout-adapter-id") || "";
        if (adapterId) {
          signOutAdapter(adapterId).catch((e) => safeLogError("[Reading Sync]", e));
        }
      });
    });

    if (setupCancelBtn) {
      setupCancelBtn.addEventListener("click", () => {
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
        renderPanel();
        focusElementById("lrs-open-setup-btn");
      });
    }

    const setupKeepEl = document.getElementById("lrs-setup-keep-signed-in");
    if (setupKeepEl) {
      setupKeepEl.addEventListener("change", () => {
        const checked = Boolean(setupKeepEl.checked);
        uiState.quickSetupKeepSignedIn = checked;
        uiState.keepSignedIn = checked;
        const trustNoteEl = document.getElementById("lrs-setup-trust-note");
        if (trustNoteEl) {
          const activeAdapter =
            getRemoteAdapterById(uiState.quickSetupAdapterId) ||
            getRemoteAdapterById(uiState.selectedServerId) ||
            getPreferredRemoteAdapter();
          const qs = (activeAdapter && activeAdapter.quickSetup) || uiState.quickSetup || {};
          trustNoteEl.textContent = checked
            ? qs.trustNote || qs.note || DEFAULT_PERSIST_TRUST_NOTE
            : SESSION_ONLY_TRUST_NOTE;
        }
      });
    }

    const triggerQuickSetupSave = () => {
      const activeAdapter =
        getRemoteAdapterById(uiState.quickSetupAdapterId) ||
        getRemoteAdapterById(uiState.selectedServerId) ||
        getPreferredRemoteAdapter();
      const adapterId = activeAdapter ? activeAdapter.id : "grimmory";
      const { values, keepSignedIn } = readQuickSetupFormValues(activeAdapter);
      saveQuickSetup(adapterId, values, keepSignedIn).catch((e) =>
        safeLogError("[Reading Sync]", e)
      );
    };

    const setupForm = document.getElementById("lrs-setup-form");
    if (setupForm) {
      setupForm.addEventListener("submit", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (!uiState.busy) {
          triggerQuickSetupSave();
        }
      });
    }

    if (setupSaveBtn && (!setupForm || setupSaveBtn.type !== "submit")) {
      setupSaveBtn.addEventListener("click", triggerQuickSetupSave);
    }

    if (!setupForm) {
      const setupInputs = [
        document.getElementById("lrs-setup-url"),
        document.getElementById("lrs-setup-username"),
        document.getElementById("lrs-setup-password")
      ];
      for (const input of setupInputs) {
        if (!input) continue;
        input.addEventListener("keydown", (e) => {
          if (e && e.key === "Enter") {
            e.preventDefault();
            if (!uiState.busy) {
              triggerQuickSetupSave();
            }
          }
        });
      }
    }

    const syncButtons = document.querySelectorAll("[data-remote-sync-id], #lrs-sync-btn");
    const seenSyncBtns = new Set();
    syncButtons.forEach((btn) => {
      if (seenSyncBtns.has(btn)) return;
      seenSyncBtns.add(btn);
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-sync-id") || undefined;
        runRemoteSync({ silent: false, adapterId, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    });

    const previewButtons = document.querySelectorAll("[data-remote-preview-id]");
    previewButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-preview-id") || undefined;
        runRemoteSync({ silent: false, dryRun: true, adapterId, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    });

    if (previewBtn) {
      previewBtn.addEventListener("click", () => {
        runRemoteSync({ silent: false, dryRun: true, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    }

    if (previewDismissBtn) {
      previewDismissBtn.addEventListener("click", () => {
        uiState.preview = null;
        uiState.previewFilterQuery = "";
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        selectedBookIds = new Set();
        uiState.statusText = "Preview discarded — no changes were made to Logseq.";
        uiState.statusLevel = "info";
        renderPanel();
      });
    }

    if (confirmSyncBtn) {
      confirmSyncBtn.addEventListener("click", () => {
        confirmPendingPreview({ fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    const previewFilterInput = document.getElementById("lrs-preview-filter");
    if (previewFilterInput) {
      previewFilterInput.addEventListener("input", () => {
        const rawQuery = String(previewFilterInput.value || "");
        uiState.previewFilterQuery = rawQuery;
        const query = rawQuery.trim().toLowerCase();
        const items = document.querySelectorAll(".lrs-preview-item");
        items.forEach((item) => {
          if (!item) return;
          const titleAttr =
            typeof item.getAttribute === "function"
              ? String(item.getAttribute("data-book-title") || "").toLowerCase()
              : "";
          const visible = !query || titleAttr.includes(query);
          if (item.style) {
            item.style.display = visible ? "" : "none";
          }
          item.hidden = !visible;
        });
      });
    }

    const selectAllCheckbox = document.getElementById("lrs-preview-select-all");
    if (selectAllCheckbox) {
      selectAllCheckbox.addEventListener("change", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const checked = Boolean(selectAllCheckbox.checked);
        const query = String(uiState.previewFilterQuery || "").trim().toLowerCase();
        if (!query) {
          selectedBookIds = new Set();
        }
        const matchedIds = new Set();
        for (const book of uiState.preview.syncedBooks) {
          const titleLower = String((book && (book.title || book.pageName)) || "").toLowerCase();
          if (query && !titleLower.includes(query)) continue;
          book.selected = checked;
          const id = normalizeBookId(book && book.externalBookId);
          if (id) {
            matchedIds.add(id);
            if (checked) selectedBookIds.add(id);
            else selectedBookIds.delete(id);
          }
        }
        const rowBoxes = document.querySelectorAll(".lrs-preview-checkbox");
        rowBoxes.forEach((box) => {
          if (!query) {
            box.checked = checked;
            return;
          }
          const rawId =
            typeof box.getAttribute === "function"
              ? normalizeBookId(box.getAttribute("data-preview-book-id") || "")
              : "";
          if (rawId && matchedIds.has(rawId)) {
            box.checked = checked;
          }
        });
        updateConfirmButtonInPlace();
      });
    }

    const previewCheckboxes = document.querySelectorAll(".lrs-preview-checkbox");
    previewCheckboxes.forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const rawId =
          typeof checkbox.getAttribute === "function"
            ? checkbox.getAttribute("data-preview-book-id") || ""
            : "";
        const idxAttr =
          !rawId && typeof checkbox.getAttribute === "function"
            ? checkbox.getAttribute("data-book-index") || checkbox.getAttribute("data-index")
            : null;
        const bookId = normalizeBookId(rawId);
        let idx = idxAttr !== null && idxAttr !== "" ? Number(idxAttr) : -1;
        if (!(idx >= 0 && idx < uiState.preview.syncedBooks.length) && bookId) {
          idx = uiState.preview.syncedBooks.findIndex(
            (b) => normalizeBookId(b && b.externalBookId) === bookId
          );
        }
        if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
          const target = uiState.preview.syncedBooks[idx];
          const checked = Boolean(checkbox.checked);
          target.selected = checked;
          const targetId = normalizeBookId(target.externalBookId) || bookId;
          if (targetId) {
            if (checked) {
              selectedBookIds.add(targetId);
            } else {
              selectedBookIds.delete(targetId);
            }
          }
          updateConfirmButtonInPlace();
        }
      });
    });

    const ignoreButtons = document.querySelectorAll(".lrs-preview-ignore-btn");
    ignoreButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
        const rawId =
          typeof btn.getAttribute === "function"
            ? btn.getAttribute("data-ignore-book-id") || ""
            : "";
        const rawTitle =
          typeof btn.getAttribute === "function"
            ? btn.getAttribute("data-ignore-book-title") || ""
            : "";
        const bookId = normalizeBookId(rawId);
        let idx = -1;
        if (bookId) {
          idx = uiState.preview.syncedBooks.findIndex(
            (b) => normalizeBookId(b && b.externalBookId) === bookId
          );
        }
        if (idx === -1 && !bookId && typeof btn.getAttribute === "function") {
          const idxAttr = btn.getAttribute("data-book-index") || btn.getAttribute("data-index");
          if (idxAttr !== null && idxAttr !== "") idx = Number(idxAttr);
        }
        if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
          const book = uiState.preview.syncedBooks[idx];
          const id = normalizeBookId(book.externalBookId) || bookId;
          const title = String(rawTitle || book.title || book.pageName || id || "Untitled Book").trim();
          if (id) {
            ignoreBook(id, title);
          }
          uiState.preview.syncedBooks.splice(idx, 1);
          selectedBookIds.delete(id);
          recomputePreviewTotals(uiState.preview);
          uiState.statusText = `Ignored "${title}". Future syncs will skip it.`;
          uiState.statusLevel = "info";
          renderPanel();
        }
      });
    });

    const clearIgnoredBtn = document.getElementById("lrs-clear-ignored-btn");
    if (clearIgnoredBtn) {
      clearIgnoredBtn.addEventListener("click", () => {
        clearIgnoredBooks();
      });
    }

    const fullResyncButtons = document.querySelectorAll("[data-full-resync-id]");
    fullResyncButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-full-resync-id") || undefined;
        runRemoteSync({ silent: false, fullResync: true, adapterId, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    });

    const fullResyncBtn = document.getElementById("lrs-full-resync-btn");
    if (fullResyncBtn) {
      fullResyncBtn.addEventListener("click", () => {
        runRemoteSync({ silent: false, fullResync: true, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    }

    const resetTombstonesBtn = document.getElementById("lrs-reset-tombstones-btn");
    if (resetTombstonesBtn) {
      resetTombstonesBtn.addEventListener("click", () => {
        resetTombstones();
      });
    }

    const fileSourceSelect = document.getElementById("lrs-file-source-select");
    if (fileSourceSelect) {
      fileSourceSelect.addEventListener("change", () => {
        const nextSource = String(fileSourceSelect.value || "auto").trim() || "auto";
        uiState.selectedFileSource = nextSource;
        const guideEl = document.getElementById("lrs-import-guide");
        if (guideEl) {
          guideEl.textContent = getImportGuideForSource(nextSource);
        }
        const unifiedInput = document.getElementById("lrs-file-input-unified");
        if (unifiedInput) {
          const nextAccept = getUnifiedAcceptString(nextSource);
          if (typeof unifiedInput.setAttribute === "function") {
            unifiedInput.setAttribute("accept", nextAccept);
          } else {
            unifiedInput.accept = nextAccept;
          }
        }
      });
    }

    const unifiedImportBtn = document.getElementById("lrs-import-file-btn");
    if (unifiedImportBtn) {
      unifiedImportBtn.addEventListener("click", () => {
        triggerUnifiedFilePicker();
      });
    }

    const importFolderBtn = document.getElementById("lrs-import-folder-btn");
    const folderInput = document.getElementById("lrs-folder-input-unified");
    if (importFolderBtn && folderInput) {
      importFolderBtn.addEventListener("click", () => {
        folderInput.value = "";
        folderInput.onchange = async () => {
          const files = Array.from(folderInput.files || []);
          if (files.length === 0) return;
          try {
            await handleFolderOrDropImport(files, { fromFolder: true });
          } catch (err) {
            safeLogError("[Reading Sync] Folder import failed:", err);
          }
        };
        folderInput.click();
      });
    }

    const dropzone = document.getElementById("lrs-dropzone");
    if (dropzone) {
      const setDragOver = (active) => {
        if (dropzone.classList && typeof dropzone.classList.toggle === "function") {
          dropzone.classList.toggle("lrs-dropzone-active", active);
        }
        if (typeof dropzone.setAttribute === "function") {
          dropzone.setAttribute("data-dragover", active ? "true" : "false");
        }
      };
      dropzone.addEventListener("dragenter", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(true);
      });
      dropzone.addEventListener("dragover", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(true);
      });
      dropzone.addEventListener("dragleave", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(false);
      });
      dropzone.addEventListener("drop", (e) => {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        setDragOver(false);
        const dt = e && e.dataTransfer ? e.dataTransfer : null;
        extractFilesFromDataTransfer(dt)
          .then(({ files, hasDirectory }) => {
            if (files.length === 0) return;
            return handleFolderOrDropImport(files, { fromFolder: hasDirectory || files.length > 1 });
          })
          .catch((err) => safeLogError("[Reading Sync] Drop import failed:", err));
      });
    }

    const remoteTestButtons = document.querySelectorAll("[data-remote-test-id]");
    remoteTestButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const adapterId = btn.getAttribute("data-remote-test-id") || undefined;
        testRemoteConnection({ adapterId, fromPanel: true }).catch((e) =>
          safeLogError("[Reading Sync]", e)
        );
      });
    });

    if (testBtn) {
      testBtn.addEventListener("click", () => {
        testRemoteConnection({ fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
      });
    }

    const bookButtons = document.querySelectorAll(".lrs-book-item[data-page-name]");
    bookButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const pageName = btn.getAttribute("data-page-name");
        if (pageName) {
          navigateToBookPage(pageName).catch((e) => safeLogError("[Reading Sync]", e));
        }
      });
    });

    if (settingsBtn) {
      settingsBtn.addEventListener("click", () => {
        closePanel();
        if (api && typeof api.showSettingsUI === "function") {
          api.showSettingsUI();
        }
      });
    }
  }

  function renderPanel() {
    refreshAdapterDescriptors();
    if (typeof document === "undefined") return;
    const root = document.getElementById("lrs-root");
    if (!root) return;

    if (!document.getElementById("lrs-iframe-styles")) {
      const styleEl = document.createElement("style");
      styleEl.id = "lrs-iframe-styles";
      styleEl.textContent = typeof ui.getIframeStyles === "function" ? ui.getIframeStyles() : "";
      document.head.appendChild(styleEl);
    }

    ensureLiveRegion();

    const saved = captureQuickSetupInputs();
    const activeElId = document.activeElement && document.activeElement.id;

    root.innerHTML = ui.renderPanelHtml(uiState);
    bindPanelEvents();
    announceStatus(uiState.statusText);

    if (uiState.showQuickSetup) {
      const activeAdapter =
        getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter();
      const fields =
        activeAdapter && activeAdapter.quickSetup && Array.isArray(activeAdapter.quickSetup.fields)
          ? activeAdapter.quickSetup.fields
          : [];
      for (const field of fields) {
        if (!field || !field.id) continue;
        const secretVal = saved.secrets && saved.secrets[field.id];
        if (!secretVal) continue;
        const el =
          document.getElementById(`lrs-setup-field-${field.id}`) ||
          (typeof document.querySelector === "function"
            ? document.querySelector(`[data-setup-field="${field.id}"]`)
            : null);
        if (el) el.value = secretVal;
      }
      const passInput = document.getElementById("lrs-setup-password");
      if (passInput && saved.password) {
        passInput.value = saved.password;
      }
      if (activeElId) {
        const nextFocus = document.getElementById(activeElId);
        if (nextFocus && typeof nextFocus.focus === "function") {
          nextFocus.focus();
        }
      }
    }

    if (!keydownBound) {
      document.addEventListener("keydown", onKeyDown);
      keydownBound = true;
    }
  }

  function closePanel() {
    panelOpen = false;
    if (api && typeof api.hideMainUI === "function") {
      api.hideMainUI({ restoreEditingCursor: true });
    }
  }

  function openPanel() {
    panelOpen = true;
    renderPanel();
    if (api && typeof api.showMainUI === "function") {
      api.showMainUI({ autoFocus: true });
    }
    focusPrimaryPanelControl();
  }

  function togglePanel() {
    if (api && typeof api.isMainUIVisible === "boolean") {
      panelOpen = api.isMainUIVisible;
    }
    panelOpen = !panelOpen;
    renderPanel();
    if (api && typeof api.toggleMainUI === "function") {
      api.toggleMainUI();
    } else if (api && typeof api.showMainUI === "function") {
      api.showMainUI({ autoFocus: true });
    }
    if (panelOpen) {
      focusPrimaryPanelControl();
    }
  }

  function onKeyDown(e) {
    if (!e) return;
    if (e.key === "Escape") {
      if (uiState.showQuickSetup) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
        renderPanel();
        focusElementById("lrs-open-setup-btn");
        return;
      }
      closePanel();
      return;
    }
    if (e.key === "Tab" && typeof document !== "undefined") {
      const panel = document.getElementById("lrs-panel");
      if (!panel) return;
      const focusables = getFocusableElements(panel);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside =
        active && typeof panel.contains === "function" ? panel.contains(active) : focusables.includes(active);

      if (e.shiftKey) {
        if (!inside || active === first) {
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof last.focus === "function") last.focus();
        }
      } else if (!inside || active === last) {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof first.focus === "function") first.focus();
      }
    }
  }

  async function navigateToBookPage(pageName) {
    closePanel();
    if (api && api.App && typeof api.App.pushState === "function") {
      try {
        await api.App.pushState("page", { name: pageName });
      } catch (err) {
        safeLogError("[Reading Sync] Could not navigate to page:", err);
      }
    }
  }

  function cancelActiveSync() {
    if (activeAbortController) {
      uiState.statusText = "Cancelling…";
      uiState.statusLevel = "info";
      renderPanel();
      try {
        activeAbortController.abort();
      } catch (_) {
        // Ignore abort errors
      }
    }
  }

  function ignoreBook(id, title) {
    const cleanId = normalizeBookId(id);
    if (!cleanId) return;
    if (!ignoredBooks.some((b) => normalizeBookId(b && b.id) === cleanId)) {
      ignoredBooks.push({ id: cleanId, title: String(title || cleanId).trim() });
      uiState.ignoredBooks = ignoredBooks.slice();
      savePersistedState();
    }
  }

  function clearIgnoredBooks() {
    ignoredBooks = [];
    uiState.ignoredBooks = [];
    savePersistedState();
    uiState.statusText = "Cleared ignored books list.";
    uiState.statusLevel = "info";
    renderPanel();
  }

  function resetTombstones() {
    tombstoneSyncIds = [];
    tombstoneSet = new Set();
    uiState.tombstoneCount = 0;
    storageWarnings = storageWarnings.filter(
      (w) => !/deleted-note memory/i.test(w)
    );
    uiState.warnings = mergeStorageWarnings(
      (uiState.warnings || []).filter((w) => !/deleted-note memory/i.test(w))
    );
    saveTombstones();
    uiState.statusText =
      "Deleted-note memory cleared. Notes deleted in Logseq can be re-imported on the next sync.";
    uiState.statusLevel = "info";
    renderPanel();
  }

  function triggerUnifiedFilePicker() {
    if (typeof document === "undefined") return;
    const input = document.getElementById("lrs-file-input-unified");
    if (!input) return;
    input.value = "";
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (files.length === 0) return;
      const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
      try {
        if (selected !== "auto") {
          await importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
        } else {
          await autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
        }
      } catch (err) {
        safeLogError("[Reading Sync] File import failed:", err);
      }
    };
    input.click();
  }

  function triggerFilePicker(adapterId) {
    if (typeof document === "undefined") return;
    const input = document.getElementById("lrs-file-input-unified");
    if (!input) return;
    const requested = String(adapterId || "").trim();
    const filesList = getOrderedFileAdapters(registry);
    const matchedAdapter =
      requested && requested !== "auto"
        ? filesList.find((a) => a && a.id === requested)
        : null;
    const effectiveSource = matchedAdapter ? matchedAdapter.id : "auto";
    uiState.selectedFileSource = effectiveSource;
    const sourceSelect = document.getElementById("lrs-file-source-select");
    if (sourceSelect) {
      sourceSelect.value = effectiveSource;
    }
    const guideEl = document.getElementById("lrs-import-guide");
    if (guideEl) {
      guideEl.textContent = getImportGuideForSource(effectiveSource);
    }
    const nextAccept = getUnifiedAcceptString(effectiveSource);
    if (typeof input.setAttribute === "function") {
      input.setAttribute("accept", nextAccept);
    } else {
      input.accept = nextAccept;
    }
    input.value = "";
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (files.length === 0) return;
      const selected = effectiveSource || String(uiState.selectedFileSource || "auto").trim() || "auto";
      try {
        if (selected !== "auto") {
          await importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
        } else {
          await autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
        }
      } catch (err) {
        safeLogError(`[Reading Sync] ${selected} import failed:`, err);
      }
    };
    input.click();
  }

  async function notify(message, type, opts = {}) {
    const fromPanel = Boolean(opts && opts.fromPanel);
    const forceToast = Boolean(opts && opts.forceToast);
    if (panelOpen && fromPanel && !forceToast) {
      announceStatus(message);
      return;
    }
    if (api && api.UI && typeof api.UI.showMsg === "function") {
      await api.UI.showMsg(message, type || "info");
    }
  }

  async function checkTargetGraphGuard(isAutoSync) {
    if (!isAutoSync) return true;
    const target = String(getSettings().targetGraph || "").trim();
    if (!target) return true;
    if (!api || !api.App || typeof api.App.getCurrentGraph !== "function") return true;
    try {
      const current = await api.App.getCurrentGraph();
      const name = current && current.name ? String(current.name).trim() : "";
      if (!name) return false;
      return name.toLowerCase() === target.toLowerCase();
    } catch (_) {
      return false;
    }
  }

  function recordSyncedBooks(books) {
    if (!Array.isArray(books) || books.length === 0) return;
    const merged = [];
    const seen = new Set();
    const sorted = books.slice().sort((a, b) => {
      const scoreA = (Number(a.added) || 0) + (Number(a.updated) || 0);
      const scoreB = (Number(b.added) || 0) + (Number(b.updated) || 0);
      return scoreB - scoreA;
    });
    for (const item of [...sorted, ...uiState.recentBooks]) {
      const key = String((item && (item.pageName || item.title)) || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push({
        title: item.title || item.pageName,
        pageName: item.pageName || item.title,
        added: Number(item.added) || 0,
        updated: Number(item.updated) || 0,
        unchanged: Number(item.unchanged) || 0,
        skippedLocalEdit: Number(item.skippedLocalEdit) || 0
      });
      if (merged.length >= 12) break;
    }
    uiState.recentBooks = merged;
  }

  async function safeCheckIsDbGraph() {
    if (!api || !api.App || typeof api.App.checkCurrentIsDbGraph !== "function") {
      return null;
    }
    try {
      return Boolean(await api.App.checkCurrentIsDbGraph());
    } catch (_) {
      return null;
    }
  }

  async function resolveEmptySchemaReport(settings) {
    const isDbGraph = await safeCheckIsDbGraph();
    if (isDbGraph === null) return null;
    if (isDbGraph === false) {
      return {
        isDbGraph: false,
        bookTag: String(settings.bookTag || "Book").trim(),
        matchedBookTag: false,
        matchedProperties: [],
        missingProperties: []
      };
    }
    if (engine && typeof engine.resolveSchema === "function") {
      try {
        const schema = await engine.resolveSchema(api, settings, true, { dryRun: true });
        return {
          isDbGraph: Boolean(schema && schema.isDbGraph),
          bookTag: String(settings.bookTag || "Book").trim(),
          matchedBookTag: Boolean(schema && schema.matchedBookTag),
          matchedProperties: Array.isArray(schema && schema.matchedMetadataProps)
            ? [...schema.matchedMetadataProps]
            : [],
          missingProperties: Array.isArray(schema && schema.missingMetadataProps)
            ? [...schema.missingMetadataProps]
            : []
        };
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function getSessionExpiredFallbackMsg(adapter) {
    const name = (adapter && adapter.name) || "your server";
    return `Your ${name} session expired. Sign in again from the Library Server tab.`;
  }

  function needsLegacyGrimmoryMigration() {
    const settings = getSettings();
    const legacyPassword =
      settings && typeof settings.grimmoryPassword === "string" ? settings.grimmoryPassword : "";
    const url = settings && settings.grimmoryUrl ? String(settings.grimmoryUrl).trim() : "";
    const username =
      settings && settings.grimmoryUsername ? String(settings.grimmoryUsername).trim() : "";
    if (!legacyPassword || !url || !username) return false;
    const grimmory =
      registry && typeof registry.getAdapter === "function"
        ? registry.getAdapter("grimmory")
        : null;
    if (!grimmory || typeof grimmory.signIn !== "function") return false;
    if (getAuthSession("grimmory")) return false;
    return true;
  }

  async function maybeMigrateLegacyGrimmoryPassword() {
    if (legacyMigrationPromise) {
      return legacyMigrationPromise;
    }
    if (!needsLegacyGrimmoryMigration()) {
      return { migrated: false };
    }
    const settings = getSettings();
    const legacyPassword = String(settings.grimmoryPassword);
    const url = String(settings.grimmoryUrl).trim();
    const username = String(settings.grimmoryUsername).trim();
    const grimmory = registry.getAdapter("grimmory");

    legacyMigrationPromise = (async () => {
      try {
        const res = await grimmory.signIn({
          url,
          username,
          password: legacyPassword,
          settings,
          fetchFn
        });
        if (!res || res.ok === false || !res.session) {
          return { migrated: false };
        }
        setAuthSession("grimmory", res.session, {
          persist: true,
          allowBasicSecret: false
        });
        delete sessionExpiredMap.grimmory;
        const scrubPatch = { grimmoryPassword: "" };
        pendingSettingsPatch = { ...(pendingSettingsPatch || {}), ...scrubPatch };
        selfSettingsUpdateUntil = Date.now() + 2000;
        if (api && typeof api.updateSettings === "function") {
          await api.updateSettings(scrubPatch);
        } else if (api) {
          api.settings = { ...(api.settings || {}), ...scrubPatch };
        }
        return { migrated: true };
      } catch (err) {
        safeLogWarn("[Reading Sync] Legacy Grimmory password migration deferred:", err);
        return { migrated: false };
      } finally {
        legacyMigrationPromise = null;
      }
    })();

    return legacyMigrationPromise;
  }

  async function signOutAdapter(adapterId) {
    const id = String(adapterId || "").trim();
    if (!id) return false;
    const adapter =
      registry && typeof registry.getAdapter === "function" ? registry.getAdapter(id) : null;
    const adapterName = (adapter && adapter.name) || id;
    if (adapter && typeof adapter.signOut === "function") {
      try {
        await adapter.signOut({
          settings: getSettings(),
          session: getAuthSession(id),
          fetchFn
        });
      } catch (_) {
        // Non-fatal sign-out hook error
      }
    }
    clearAuthSession(id);
    delete sessionExpiredMap[id];
    if (uiState.showQuickSetup && uiState.quickSetupAdapterId === id) {
      uiState.showQuickSetup = false;
      uiState.quickSetupError = "";
    }
    uiState.statusText = `Signed out of ${adapterName}.`;
    uiState.statusLevel = "info";
    renderPanel();
    return true;
  }

  async function saveQuickSetup(adapterIdOrValues, maybeValues, keepSignedInArg) {
    let adapterId = "";
    let rawValues = {};
    let keepSignedInOverride;

    if (typeof adapterIdOrValues === "string") {
      adapterId = adapterIdOrValues.trim();
      rawValues = maybeValues && typeof maybeValues === "object" ? { ...maybeValues } : {};
      if (typeof keepSignedInArg === "boolean") {
        keepSignedInOverride = keepSignedInArg;
      } else if (typeof rawValues.keepSignedIn === "boolean") {
        keepSignedInOverride = rawValues.keepSignedIn;
      }
    } else if (adapterIdOrValues && typeof adapterIdOrValues === "object") {
      rawValues = { ...adapterIdOrValues };
      adapterId = String(rawValues.adapterId || "").trim();
      if (typeof rawValues.keepSignedIn === "boolean") {
        keepSignedInOverride = rawValues.keepSignedIn;
      } else if (typeof maybeValues === "boolean") {
        keepSignedInOverride = maybeValues;
      }
    }

    if (!adapterId) {
      adapterId =
        uiState.quickSetupAdapterId ||
        (registry && typeof registry.getAdapter === "function" && registry.getAdapter("grimmory")
          ? "grimmory"
          : (getPreferredRemoteAdapter() && getPreferredRemoteAdapter().id) || "grimmory");
    }

    const adapter =
      registry && typeof registry.getAdapter === "function"
        ? registry.getAdapter(adapterId)
        : null;
    const adapterName = (adapter && adapter.name) || adapterId;
    const authType = (adapter && adapter.authType) || "";
    const defaultKeepSignedIn =
      adapter && adapter.quickSetup && typeof adapter.quickSetup.defaultKeepSignedIn === "boolean"
        ? adapter.quickSetup.defaultKeepSignedIn
        : true;
    const keepSignedIn =
      typeof keepSignedInOverride === "boolean" ? keepSignedInOverride : defaultKeepSignedIn;

    uiState.quickSetupAdapterId = adapterId;

    if (syncInProgress) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        "A sync or connection test is already running. Please wait a moment and try again.";
      renderPanel();
      return null;
    }

    const settings = getSettings();
    const values = { ...rawValues };
    delete values.adapterId;
    delete values.keepSignedIn;

    const schemaFields =
      adapter && adapter.quickSetup && Array.isArray(adapter.quickSetup.fields)
        ? adapter.quickSetup.fields
        : null;

    if (values.url != null) {
      values.url = String(values.url).trim();
    }
    if (values.username != null) {
      values.username = String(values.username).trim();
    }

    if (schemaFields) {
      for (const field of schemaFields) {
        if (!field || !field.id || !field.required) continue;
        const val = values[field.id] != null ? String(values[field.id]).trim() : "";
        if (!val) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError =
            adapterId === "grimmory"
              ? "Please enter your server URL, web username, and password."
              : `Please fill in ${field.label || field.id}.`;
          renderPanel();
          return null;
        }
      }
    } else if (adapterId === "grimmory") {
      if (!values.url || !values.username || !values.password) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = "Please enter your server URL, web username, and password.";
        renderPanel();
        return null;
      }
    }

    if (values.url) {
      const modelHelper = getModelHelper();
      let normalizedUrl = values.url.replace(/\/+$/, "");
      if (modelHelper && typeof modelHelper.normalizeBaseUrl === "function") {
        try {
          normalizedUrl = modelHelper.normalizeBaseUrl(values.url);
        } catch (err) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = err && err.message ? err.message : String(err);
          renderPanel();
          return null;
        }
      }
      if (!normalizedUrl) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = "Please enter a valid server URL.";
        renderPanel();
        return null;
      }
      values.url = normalizedUrl;
    }

    const nonSecretPatch = buildNonSecretSettingsPatch(adapterId, values);
    const candidateSettings = { ...settings, ...nonSecretPatch };

    if (values.url && checkInsecureHttp(values.url) && !candidateSettings.allowInsecureHttp) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        'Unencrypted http:// URLs are blocked for security. Use https://, or enable "Allow insecure HTTP connections" under Automatic Sync & Safety (Library Servers Only) in Settings.';
      renderPanel();
      return null;
    }

    uiState.quickSetupError = "";

    if (!adapter) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError = `Could not find the ${
        adapterId === "grimmory" ? "Grimmory" : adapterName
      } connection module. Try reloading the plugin.`;
      renderPanel();
      return null;
    }

    if (typeof adapter.onSettingsChanged === "function") {
      try {
        adapter.onSettingsChanged();
      } catch (_) {
        // Non-fatal
      }
    }

    const allowBasicSecret = authType === "webdav";
    let sessionToPersist = null;
    let returnResults = null;

    if (typeof adapter.signIn === "function") {
      const myEpoch = graphEpoch;
      const controller = createAbortControllerSafe();
      activeAbortController = controller;
      syncInProgress = true;
      uiState.busy = true;
      renderPanel();

      try {
        const signInCtx = {
          ...values,
          credentials: values,
          fields: values,
          settings: candidateSettings,
          fetchFn,
          logger: console,
          signal: controller ? controller.signal : undefined,
          onSessionUpdated: (next) => updateAuthSessionTokens(adapterId, next)
        };
        const res = await adapter.signIn(signInCtx);
        if (graphEpoch !== myEpoch) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Graph changed during sign-in.";
          return { ok: false, aborted: true, error: "Graph changed during sign-in." };
        }
        if (!res || res.ok === false || !res.session) {
          const errMsg =
            (res && res.error) || "Check your server address, username, and password.";
          uiState.showQuickSetup = true;
          uiState.quickSetupError = errMsg;
          return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
        }
        sessionToPersist = res.session;
        returnResults = [
          {
            adapter: adapterName,
            id: adapterId,
            ok: true,
            ...(res.info && typeof res.info === "object" ? res.info : {})
          }
        ];
      } catch (err) {
        if (isAbortError(err)) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Sign-in cancelled.";
          return { ok: false, aborted: true, error: "Sign-in cancelled." };
        }
        const errMsg = formatErrorWithCorsHint(err, values.url || "");
        uiState.showQuickSetup = true;
        uiState.quickSetupError = errMsg;
        return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
      } finally {
        if (!allowBasicSecret) {
          values.password = "";
          values.clientSecret = "";
        }
        syncInProgress = false;
        activeAbortController = null;
        uiState.busy = false;
      }
    } else {
      // Fallback for adapters without signIn() (e.g. legacy mocks): verify via testConnection
      const candidateSession = {};
      for (const [k, v] of Object.entries(values)) {
        if (v !== undefined && v !== null && v !== "") candidateSession[k] = v;
      }
      const results = await testRemoteConnection({
        settingsOverride: candidateSettings,
        sessionOverride: { [adapterId]: candidateSession },
        adapterId,
        suppressFeedback: true
      });
      if (results === null) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError =
          "A sync or connection test is already running. Please wait a moment and try again.";
        renderPanel();
        return null;
      }
      if (results && results.aborted) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = results.error || "Connection test cancelled.";
        renderPanel();
        return results;
      }
      const adapterResult = Array.isArray(results)
        ? results.find((r) => r && r.id === adapterId)
        : null;
      if (!adapterResult || !adapterResult.ok) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError =
          (adapterResult && adapterResult.error) ||
          (results && results.error) ||
          "Check your server address, username, and password.";
        renderPanel();
        return results;
      }
      sessionToPersist = candidateSession;
      returnResults = results;
    }

    // Save session in authStore (NEVER in Logseq settings!).
    setAuthSession(adapterId, sessionToPersist, {
      persist: keepSignedIn,
      allowBasicSecret
    });
    if (!allowBasicSecret) {
      values.password = "";
      values.clientSecret = "";
    }
    delete sessionExpiredMap[adapterId];

    // If Grimmory had a legacy plaintext password in settings, scrub it now.
    if (adapterId === "grimmory" && settings && settings.grimmoryPassword) {
      nonSecretPatch.grimmoryPassword = "";
    }

    const prevPending = pendingSettingsPatch;
    pendingSettingsPatch = { ...(pendingSettingsPatch || {}), ...nonSecretPatch };
    selfSettingsUpdateUntil = Date.now() + 2000;
    try {
      if (api && typeof api.updateSettings === "function") {
        await api.updateSettings(nonSecretPatch);
      } else if (api) {
        api.settings = { ...(api.settings || {}), ...nonSecretPatch };
      }
    } catch (err) {
      pendingSettingsPatch = prevPending;
      selfSettingsUpdateUntil = 0;
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        err && err.message ? err.message : "Could not save plugin settings.";
      renderPanel();
      return null;
    }

    uiState.selectedServerId = adapterId;
    uiState.showQuickSetup = false;
    uiState.quickSetupError = "";
    uiState.statusText = `Connected to ${adapterName}.`;
    uiState.statusLevel = "success";
    renderPanel();
    return returnResults;
  }

  async function testRemoteConnection(opts = {}) {
    const settingsOverride = opts && opts.settingsOverride ? opts.settingsOverride : null;
    const sessionOverride = opts && opts.sessionOverride ? opts.sessionOverride : null;
    const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
    const suppressFeedback = Boolean(opts && opts.suppressFeedback);
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };

    if (syncInProgress) {
      if (!suppressFeedback) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
      }
      return null;
    }

    const settings = settingsOverride || getSettings();
    const resolveSession = (id) => {
      if (sessionOverride && Object.prototype.hasOwnProperty.call(sessionOverride, id)) {
        return sessionOverride[id];
      }
      return getAuthSession(id);
    };
    let remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, resolveSession(a.id))));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }
    if (remotes.length === 0) {
      if (!suppressFeedback) {
        uiState.statusText = "Connect a library server on the Library Server tab first.";
        uiState.statusLevel = "warning";
        uiState.warnings = [];
        uiState.errors = [];
        renderPanel();
        await notify("Reading Sync: please configure a remote source first.", "warning", notifyOpts);
      }
      return null;
    }

    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    syncInProgress = true;
    uiState.busy = true;
    if (!suppressFeedback) {
      uiState.statusText = "Testing connection to " + remotes.map((r) => r.name).join(", ") + "…";
      uiState.statusLevel = "info";
      uiState.warnings = mergeStorageWarnings(collectInsecureHttpWarnings(settings, remotes));
      uiState.errors = [];
    }
    renderPanel();

    const collectedWarnings = suppressFeedback ? [] : uiState.warnings;

    try {
      const results = [];
      for (const adapter of remotes) {
        if (graphEpoch !== myEpoch || (controller && controller.signal.aborted)) {
          break;
        }
        const adapterSession = resolveSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          const onSessionUpdated = (next) => updateAuthSessionTokens(adapter.id, next);
          let info;
          if (typeof adapter.testConnection === "function") {
            info = await adapter.testConnection({
              settings,
              session: adapterSession,
              onSessionUpdated,
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : undefined
            });
          } else {
            const payloads = await adapter.fetch({
              settings,
              session: adapterSession,
              onSessionUpdated,
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : undefined
            });
            const entryCount = (payloads || []).reduce(
              (sum, p) => sum + (Array.isArray(p && p.entries) ? p.entries.length : 0),
              0
            );
            info = { ok: true, bookCount: (payloads || []).length, entryCount };
          }
          if (info && info.ok !== false) {
            delete sessionExpiredMap[adapter.id];
          } else if (info && isSessionExpiredError(info)) {
            sessionExpiredMap[adapter.id] = true;
          }
          if (info && info.insecureHttp) {
            const warn = `${adapter.name}: Connected over unencrypted http://. Use https:// for security.`;
            if (!collectedWarnings.includes(warn)) {
              collectedWarnings.push(warn);
            }
          }
          results.push({
            adapter: adapter.name,
            id: adapter.id,
            emptyHint: adapter.emptyHint || "",
            ...info
          });
        } catch (err) {
          if (isAbortError(err)) {
            if (!suppressFeedback) {
              uiState.statusText = "Connection test cancelled.";
              uiState.statusLevel = "warning";
            }
            return { ok: false, aborted: true, error: "Connection test cancelled." };
          }
          if (isSessionExpiredError(err)) {
            sessionExpiredMap[adapter.id] = true;
          }
          const msg =
            err && err.message
              ? formatErrorWithCorsHint(err, adapterUrl)
              : isSessionExpiredError(err)
                ? getSessionExpiredFallbackMsg(adapter)
                : formatErrorWithCorsHint(err, adapterUrl);
          results.push({
            adapter: adapter.name,
            id: adapter.id,
            ok: false,
            code: err && err.code ? err.code : undefined,
            error: msg
          });
        }
      }

      if (graphEpoch !== myEpoch) {
        return { ok: false, aborted: true, error: "Graph changed during connection test." };
      }

      const succeeded = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      const totalEntries = succeeded.reduce((sum, r) => sum + (Number(r.entryCount) || 0), 0);
      const perAdapterSummary = results.map((r) => {
        if (!r.ok) return `${r.adapter}: failed (${r.error})`;
        return `${r.adapter}: ${r.entryCount} highlight${r.entryCount === 1 ? "" : "s"}/note${
          r.entryCount === 1 ? "" : "s"
        } across ${r.bookCount} book${r.bookCount === 1 ? "" : "s"}`;
      });

      if (succeeded.length === 0) {
        if (!suppressFeedback) {
          const msg = failed[0] ? failed[0].error : "Connection failed.";
          uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
          uiState.statusText = "Connection failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = perAdapterSummary.join(" · ");
          await notify(`Reading Sync connection failed: ${msg}`, "error", notifyOpts);
        }
        return results;
      }

      if (suppressFeedback && failed.length > 0) {
        return results;
      }

      uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
      if (suppressFeedback) {
        uiState.warnings = collectedWarnings;
      }

      const hasWarnings = failed.length > 0 || uiState.warnings.length > 0;
      const connectedNames = succeeded.map((r) => r.adapter).join(", ");
      const msg =
        succeeded.length === 1 && failed.length === 0
          ? `Connected to ${succeeded[0].adapter} — found ${succeeded[0].entryCount} highlight${
              succeeded[0].entryCount === 1 ? "" : "s"
            }/note${succeeded[0].entryCount === 1 ? "" : "s"} across ${succeeded[0].bookCount} book${
              succeeded[0].bookCount === 1 ? "" : "s"
            }.`
          : `Connected to ${connectedNames} (${succeeded.length}/${results.length} succeeded).`;

      uiState.statusText = msg;
      uiState.statusLevel = hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success";
      uiState.lastSummary =
        totalEntries === 0 && failed.length === 0
          ? getRemoteEmptyHint(succeeded)
          : `${perAdapterSummary.join(" · ")} · Checked at ${new Date().toLocaleTimeString()}`;

      if (!suppressFeedback) {
        await notify(
          `Reading Sync: ${msg}${hasWarnings && failed.length > 0 ? " " + failed[0].error : ""}`,
          hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success",
          notifyOpts
        );
      }
      return results;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      if (!suppressFeedback) {
        uiState.statusText = isAbortError(err) ? "Connection test cancelled." : "Connection failed.";
        uiState.statusLevel = isAbortError(err) ? "warning" : "error";
        uiState.lastSummary = msg;
        uiState.errors = isAbortError(err) ? [] : [msg];
        await notify(`Reading Sync connection failed: ${msg}`, isAbortError(err) ? "warning" : "error", notifyOpts);
      }
      return { ok: false, error: msg };
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function runRemoteSync(opts = {}) {
    const isSilent = Boolean(opts && opts.silent);
    const isDryRun = Boolean(opts && opts.dryRun);
    const isFullResync = Boolean(opts && opts.fullResync);
    const providedPrefetchedState =
      opts && opts.prefetchedState && typeof opts.prefetchedState === "object"
        ? opts.prefetchedState
        : null;
    const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
    const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
    const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };

    if (isSilent) {
      const allowed = await checkTargetGraphGuard(true);
      if (!allowed) return null;
    }

    if (syncInProgress) {
      if (!isSilent) await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    if (needsLegacyGrimmoryMigration()) {
      syncInProgress = true;
      try {
        await maybeMigrateLegacyGrimmoryPassword();
      } finally {
        syncInProgress = false;
      }
    }

    const settings = getSettings();
    let remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, getAuthSession(a.id))));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }

    if (remotes.length === 0) {
      uiState.statusText = "Connect a library server on the Library Server tab first.";
      uiState.statusLevel = "warning";
      renderPanel();
      if (!isSilent) {
        await notify("Reading Sync: please configure a remote source first.", "warning", notifyOpts);
      }
      return null;
    }

    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    const shouldAbort = () => graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    if (isDryRun || !providedPrefetchedState) {
      clearPendingPreviewCache();
    }

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = mergeStorageWarnings(collectInsecureHttpWarnings(settings, remotes));
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      (isDryRun ? "Previewing sync from " : isFullResync ? "Running full resync from " : "Syncing from ") +
      remotes.map((r) => r.name).join(", ") +
      "…";
    renderPanel();

    const combined = {
      dryRun: isDryRun,
      booksProcessed: 0,
      added: 0,
      updated: 0,
      unchanged: 0,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      syncedEntryIds: [],
      createdBlocks: [],
      createdBlocksTotal: 0,
      fetchedEntries: 0,
      aborted: false,
      syncedBooks: [],
      sampleNotes: [],
      schemaReport: null,
      warnings: [...uiState.warnings],
      errors: []
    };

    const pendingCursors = {};
    const onProgress = createProgressHandler(isDryRun ? "Previewing" : "Syncing");
    let succeededAdapters = 0;
    let cachedDryRunPrefetch = null;
    const ignoredBookIds = Array.from(getIgnoredBookIdSet());
    const tombstoneIds = getTombstoneSetForSettings(settings);
    try {
      for (const adapter of remotes) {
        if (shouldAbort()) {
          combined.aborted = true;
          break;
        }
        const adapterSession = getAuthSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          updateStatusInPlace(
            `${isDryRun ? "Fetching preview from" : "Fetching from"} ${adapter.name}…`,
            "info"
          );
          const existingCursor =
            !isFullResync && adapterCursors[adapter.id] ? adapterCursors[adapter.id] : undefined;
          const fetchResult = await adapter.fetch({
            settings,
            session: adapterSession,
            onSessionUpdated: (next) => updateAuthSessionTokens(adapter.id, next),
            fetchFn,
            logger: console,
            signal: controller ? controller.signal : undefined,
            cursor: existingCursor,
            since: existingCursor,
            returnEnvelope: true,
            fullResync: isFullResync
          });
          if (shouldAbort()) {
            combined.aborted = true;
            break;
          }
          delete sessionExpiredMap[adapter.id];
          let payloads;
          let nextCursor = null;
          let envelopeWarnings = [];
          if (Array.isArray(fetchResult)) {
            payloads = fetchResult;
          } else if (fetchResult && typeof fetchResult === "object") {
            payloads = Array.isArray(fetchResult.payloads) ? fetchResult.payloads : [];
            if (typeof fetchResult.nextCursor === "string" && fetchResult.nextCursor.trim()) {
              nextCursor = fetchResult.nextCursor.trim();
            }
            if (Array.isArray(fetchResult.warnings)) {
              envelopeWarnings = fetchResult.warnings;
            }
          } else {
            payloads = [];
          }
          for (let i = 0; i < envelopeWarnings.length; i++) {
            const w = String(envelopeWarnings[i] || "").trim();
            if (w && !combined.warnings.includes(w)) {
              combined.warnings.push(w);
            }
          }
          for (let i = 0; i < payloads.length; i++) {
            const p = payloads[i];
            combined.fetchedEntries += Array.isArray(p && p.entries) ? p.entries.length : 0;
          }
          const stats = await engine.syncPayloads(api, payloads, settings, {
            dryRun: isDryRun,
            shouldAbort,
            onProgress,
            selectedBookIds: !isDryRun && hasExplicitSelectedIds ? explicitSelectedIds : undefined,
            ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
            tombstoneSyncIds: tombstoneIds || undefined,
            prefetchedState:
              !isDryRun && remotes.length === 1 && providedPrefetchedState
                ? providedPrefetchedState
                : undefined
          });
          succeededAdapters++;
          if (isDryRun && remotes.length === 1 && stats && stats.prefetchedState) {
            cachedDryRunPrefetch = stats.prefetchedState;
          }
          combined.booksProcessed += stats.booksProcessed || 0;
          combined.added += stats.added || 0;
          combined.updated += stats.updated || 0;
          combined.unchanged += stats.unchanged || 0;
          combined.skippedLocalEdit += stats.skippedLocalEdit || 0;
          combined.skippedDeleted += stats.skippedDeleted || 0;
          if (Array.isArray(stats.syncedEntryIds) && stats.syncedEntryIds.length > 0) {
            appendAll(combined.syncedEntryIds, stats.syncedEntryIds);
          }
          if (Array.isArray(stats.createdBlocks) && stats.createdBlocks.length > 0) {
            const remaining = MAX_CREATED_BLOCKS - combined.createdBlocks.length;
            if (remaining > 0) {
              const limit = Math.min(remaining, stats.createdBlocks.length);
              for (let i = 0; i < limit; i++) {
                combined.createdBlocks.push(stats.createdBlocks[i]);
              }
            }
          }
          if (Number.isFinite(Number(stats.createdBlocksTotal)) && Number(stats.createdBlocksTotal) > 0) {
            combined.createdBlocksTotal += Number(stats.createdBlocksTotal);
          } else if (Array.isArray(stats.createdBlocks)) {
            combined.createdBlocksTotal += stats.createdBlocks.length;
          }
          if (stats.aborted) combined.aborted = true;
          if (stats.schemaReport && !combined.schemaReport) {
            combined.schemaReport = stats.schemaReport;
          }
          if (Array.isArray(stats.syncedBooks) && stats.syncedBooks.length > 0) {
            appendAll(combined.syncedBooks, stats.syncedBooks);
          }
          if (
            Array.isArray(stats.sampleNotes) &&
            stats.sampleNotes.length > 0 &&
            combined.sampleNotes.length < 3
          ) {
            appendAll(combined.sampleNotes, stats.sampleNotes.slice(0, 3 - combined.sampleNotes.length));
          }
          if (Array.isArray(stats.warnings)) {
            for (const w of stats.warnings) {
              if (!combined.warnings.includes(w)) combined.warnings.push(w);
            }
          }
          const adapterHadErrors = Array.isArray(stats.errors) && stats.errors.length > 0;
          if (adapterHadErrors) {
            appendAll(combined.errors, stats.errors);
          } else if (!isDryRun && !stats.aborted && nextCursor) {
            let allNonIgnoredSelected = true;
            if (hasExplicitSelectedIds) {
              const selectedSet = new Set(
                explicitSelectedIds.map((id) => normalizeBookId(id)).filter(Boolean)
              );
              const ignoredSet = new Set(ignoredBookIds);
              for (const p of payloads || []) {
                const extId = normalizeBookId(p && p.book && p.book.externalBookId);
                if (!extId || ignoredSet.has(extId)) continue;
                if (!selectedSet.has(extId)) {
                  allNonIgnoredSelected = false;
                  break;
                }
              }
            }
            if (allNonIgnoredSelected) {
              pendingCursors[adapter.id] = nextCursor;
            }
          }
        } catch (err) {
          if (isAbortError(err) || shouldAbort()) {
            combined.aborted = true;
            break;
          }
          if (isSessionExpiredError(err)) {
            sessionExpiredMap[adapter.id] = true;
          }
          combined.errors.push(
            `${adapter.name}: ${
              err && err.message
                ? formatErrorWithCorsHint(err, adapterUrl)
                : isSessionExpiredError(err)
                  ? getSessionExpiredFallbackMsg(adapter)
                  : formatErrorWithCorsHint(err, adapterUrl)
            }`
          );
        }
      }

      if (graphEpoch !== myEpoch) {
        combined.aborted = true;
        clearPendingPreviewCache();
        uiState.statusText = "Sync cancelled because the graph changed.";
        uiState.statusLevel = "warning";
        return combined;
      }

      uiState.warnings = mergeStorageWarnings(combined.warnings);
      uiState.errors = combined.errors;

      if (combined.aborted) {
        clearPendingPreviewCache();
        uiState.statusText = "Sync cancelled.";
        uiState.statusLevel = "warning";
        if (!isSilent) await notify("Reading Sync cancelled.", "warning", notifyOpts);
        return combined;
      }

      if (isDryRun) {
        pendingFilePayloads = null;
        if (succeededAdapters === 0 && combined.errors.length > 0) {
          clearPendingPreviewCache();
          uiState.preview = null;
          selectedBookIds = new Set();
          uiState.statusText = "Preview failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = combined.errors[0];
          if (!isSilent) {
            await notify(`Reading Sync preview failed: ${combined.errors[0]}`, "error", notifyOpts);
          }
          return combined;
        }

        if (cachedDryRunPrefetch) {
          pendingPreviewCache = {
            prefetchedState: cachedDryRunPrefetch,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "remote",
            adapterId: targetAdapterId || (remotes[0] && remotes[0].id) || ""
          };
        }

        if (combined.fetchedEntries === 0) {
          const hint = getRemoteEmptyHint(remotes);
          if (combined.booksProcessed === 0) {
            combined.schemaReport = await resolveEmptySchemaReport(settings);
          }
          const remoteSourceLabel = remotes.map((r) => `${r.name} Server`).join(", ");
          uiState.lastSummary = hint;
          uiState.preview = buildPreviewState(combined, {
            sourceType: "remote",
            sourceLabel: remoteSourceLabel,
            adapterId: targetAdapterId || undefined,
            emptyHint: hint
          });
          uiState.statusText = "Preview ready — 0 highlights/notes found on server.";
          uiState.statusLevel =
            combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
          if (!isSilent) {
            await notify(`Reading Sync: ${uiState.statusText} ${hint}`, uiState.statusLevel, notifyOpts);
          }
          return combined;
        }

        const remoteSourceLabel = remotes.map((r) => `${r.name} Server`).join(", ");
        uiState.preview = buildPreviewState(combined, {
          sourceType: "remote",
          sourceLabel: remoteSourceLabel,
          adapterId: targetAdapterId || undefined
        });
        uiState.statusText = `Preview ready — ${combined.added} new, ${combined.updated} updated across ${combined.booksProcessed} book${
          combined.booksProcessed === 1 ? "" : "s"
        }.`;
        uiState.statusLevel =
          combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
        if (!isSilent) {
          await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        }
        return combined;
      }

      // Real sync completed
      uiState.preview = null;
      pendingFilePayloads = null;
      clearPendingPreviewCache();
      selectedBookIds = new Set();

      if (succeededAdapters === 0 && combined.errors.length > 0) {
        if (isSilent) {
          autoSyncConsecutiveFailures++;
          autoSyncSkipTicksRemaining = Math.min(
            MAX_BACKOFF_MULTIPLIER,
            Math.pow(2, autoSyncConsecutiveFailures - 1)
          );
        }
      } else if (succeededAdapters > 0 && combined.errors.length === 0) {
        autoSyncConsecutiveFailures = 0;
        autoSyncSkipTicksRemaining = 0;
      }

      const cursorKeys = Object.keys(pendingCursors);
      if (cursorKeys.length > 0) {
        for (const key of cursorKeys) {
          adapterCursors[key] = pendingCursors[key];
        }
        uiState.hasCursor = hasAnyCursor();
      }
      if (recordTombstones(combined.syncedEntryIds)) {
        saveTombstones();
      }

      const manifest = buildHistoryManifest(combined);
      const sourceLabel = remotes.map((r) => r.name).join(", ");
      recordSyncHistory({
        source: sourceLabel,
        added: combined.added,
        updated: combined.updated,
        unchanged: combined.unchanged,
        skippedLocalEdit: combined.skippedLocalEdit,
        skippedDeleted: combined.skippedDeleted,
        bookCount: combined.booksProcessed,
        ok: combined.errors.length === 0,
        error: combined.errors.length > 0 ? combined.errors[0] : undefined,
        ...(manifest || {})
      });

      if (combined.errors.length === 0 && combined.fetchedEntries === 0) {
        const hint = getRemoteEmptyHint(remotes);
        uiState.statusText = "Connected — 0 highlights/notes found on server.";
        uiState.statusLevel = combined.warnings.length > 0 ? "warning" : "info";
        uiState.lastSummary = hint;
        if (!isSilent && succeededAdapters > 0) {
          hasCompletedManualSync = true;
        }
        savePersistedState();
        combined.warnings = mergeStorageWarnings(combined.warnings);
        uiState.warnings = combined.warnings;
        if (!isSilent) {
          await notify(
            `Reading Sync: Connected to ${sourceLabel}, but found 0 highlights/notes on the server. ${hint}`,
            uiState.statusLevel,
            notifyOpts
          );
        }
        return combined;
      }

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats("Synced", combined);
      const bookTitlesHint = formatBookTitlesHint(combined.syncedBooks, 3);
      const toastDetails =
        combined.added > 0 || combined.updated > 0
          ? `${combined.added > 0 ? `${combined.added} new` : ""}${
              combined.added > 0 && combined.updated > 0 ? ", " : ""
            }${combined.updated > 0 ? `${combined.updated} updated` : ""}${
              bookTitlesHint ? ` in ${bookTitlesHint}` : ""
            }`
          : summary;

      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary =
        combined.errors.length > 0
          ? `${summary} — ${combined.errors[0]}`
          : `${summary} · ${timeStr}`;
      if (!isSilent && succeededAdapters > 0 && combined.errors.length === 0) {
        hasCompletedManualSync = true;
      }
      recordSyncedBooks(combined.syncedBooks);
      savePersistedState();
      combined.warnings = mergeStorageWarnings(combined.warnings);
      uiState.warnings = combined.warnings;

      if (combined.errors.length > 0) {
        uiState.statusText = "Completed with warnings.";
        uiState.statusLevel = "warning";
        await notify(`Reading Sync: ${summary}. ${combined.errors[0]}`, "warning", notifyOpts);
      } else {
        uiState.statusText = "Sync complete.";
        uiState.statusLevel = uiState.warnings.length > 0 ? "warning" : "success";
        if (!isSilent || combined.added > 0 || combined.updated > 0) {
          await notify(`Reading Sync — ${toastDetails}`, uiState.statusLevel, notifyOpts);
        }
      }
      return combined;
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function commitFilePayloads(pending, opts = {}) {
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };
    const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
    const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
    const providedPrefetchedState =
      opts && opts.prefetchedState && typeof opts.prefetchedState === "object"
        ? opts.prefetchedState
        : null;
    if (syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }
    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    const shouldAbort = () => graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText = `Importing ${pending.adapterName}…`;
    renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(getIgnoredBookIdSet());
    const tombstoneIds = getTombstoneSetForSettings(settings);
    const onProgress = createProgressHandler("Importing");

    try {
      const stats = await engine.syncPayloads(api, pending.payloads, settings, {
        dryRun: false,
        shouldAbort,
        onProgress,
        selectedBookIds: hasExplicitSelectedIds ? explicitSelectedIds : undefined,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined,
        prefetchedState: providedPrefetchedState || undefined
      });
      const allErrors = [...(pending.fileErrors || []), ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted || graphEpoch !== myEpoch) {
        uiState.preview = null;
        uiState.previewFilterQuery = "";
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      uiState.preview = null;
      pendingFilePayloads = null;
      clearPendingPreviewCache();
      selectedBookIds = new Set();

      if (recordTombstones(stats.syncedEntryIds)) {
        saveTombstones();
      }
      const manifest = buildHistoryManifest(stats);
      recordSyncHistory({
        source: pending.adapterName,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${pending.adapterName}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        hasCompletedManualSync = true;
      }
      recordSyncedBooks(stats.syncedBooks);
      savePersistedState();
      stats.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      recordSyncHistory({
        source: pending.adapterName,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        bookCount: 0,
        ok: false,
        error: msg
      });
      savePersistedState();
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function confirmPendingPreview(opts = {}) {
    const hasPreviewBooks = Boolean(
      uiState.preview &&
        Array.isArray(uiState.preview.syncedBooks) &&
        uiState.preview.syncedBooks.length > 0
    );
    const chosenIds = hasPreviewBooks ? Array.from(selectedBookIds) : undefined;
    if (hasPreviewBooks && chosenIds.length === 0) {
      uiState.statusText = "No books selected to sync.";
      uiState.statusLevel = "warning";
      renderPanel();
      return null;
    }
    const sourceType = uiState.preview && uiState.preview.sourceType === "file" ? "file" : "remote";
    const currentSettingsHash = computeSettingsHash(getSettings());
    let reusablePrefetch = null;
    if (
      pendingPreviewCache &&
      pendingPreviewCache.graphEpoch === graphEpoch &&
      pendingPreviewCache.settingsHash === currentSettingsHash &&
      pendingPreviewCache.sourceType === sourceType
    ) {
      reusablePrefetch = pendingPreviewCache.prefetchedState;
    }
    clearPendingPreviewCache();

    if (sourceType === "file" && pendingFilePayloads) {
      return commitFilePayloads(pendingFilePayloads, {
        ...opts,
        selectedBookIds: chosenIds,
        prefetchedState: reusablePrefetch || undefined
      });
    }
    const previewAdapterId =
      uiState.preview && uiState.preview.adapterId ? String(uiState.preview.adapterId) : undefined;
    pendingFilePayloads = null;
    return runRemoteSync({
      silent: false,
      dryRun: false,
      adapterId: previewAdapterId,
      selectedBookIds: chosenIds,
      prefetchedState: reusablePrefetch || undefined,
      fromPanel: Boolean(opts && opts.fromPanel),
      forceToast: Boolean(opts && opts.forceToast)
    });
  }

  async function autoDetectAndImportFiles(files, opts = {}) {
    const isDryRun = Boolean(opts && opts.dryRun === true);
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };

    if (syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0) return null;

    pendingFilePayloads = null;
    clearPendingPreviewCache();
    uiState.preview = null;
    selectedBookIds = new Set();

    const declaredBatchBytes = fileList.reduce(
      (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
      0
    );
    if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
      const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(1)} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
      uiState.errors = [msg];
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      renderPanel();
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      return {
        booksProcessed: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        errors: [msg]
      };
    }

    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    const shouldAbort = () => graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      fileList.length === 1
        ? `${isDryRun ? "Detecting format of" : "Importing"} ${fileList[0].name || "file"}…`
        : `${isDryRun ? "Detecting formats of" : "Importing"} ${fileList.length} files…`;
    renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(getIgnoredBookIdSet());
    const tombstoneIds = getTombstoneSetForSettings(settings);
    const orderedAdapters = getOrderedFileAdapters(registry);
    const grouped = new Map();
    const combinedPayloads = [];
    const errors = [];
    let totalReadBytes = 0;
    const onProgress = createProgressHandler(isDryRun ? "Previewing" : "Importing");

    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (shouldAbort()) break;
        const fileName = String((file && file.name) || "import.txt");
        updateStatusInPlace(
          `Checking ${fileName} (${i + 1}/${fileList.length})…`,
          "info"
        );
        try {
          const size = file && typeof file.size === "number" ? file.size : 0;
          if (size > MAX_IMPORT_FILE_BYTES) {
            throw new Error(
              `File is too large (${(size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 25 MB.`
            );
          }
          if (!file || typeof file.text !== "function") {
            throw new Error("Could not read file contents.");
          }
          const fileText = await file.text();
          const fileBytesCount = getUtf8ByteLength(fileText);
          if (fileBytesCount > MAX_IMPORT_FILE_BYTES) {
            throw new Error("File contents exceed the 25 MB safety limit.");
          }
          totalReadBytes += fileBytesCount;
          if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
            throw new Error(
              "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
            );
          }

          const matchedAdapter = orderedAdapters.find(
            (a) => a && typeof a.canHandleFile === "function" && a.canHandleFile(fileName, fileText)
          );
          if (!matchedAdapter) {
            throw new Error(
              `Could not recognize this file format. Supported apps: ${formatSupportedAppsList()}. You can also choose the app manually from the dropdown.`
            );
          }

          let fileBytes;
          if (matchedAdapter.readAsBinary === true && typeof file.arrayBuffer === "function") {
            const buf = await file.arrayBuffer();
            if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
              throw new Error("Binary file contents exceed the 25 MB safety limit.");
            }
            fileBytes = new Uint8Array(buf);
          }

          if (!grouped.has(matchedAdapter.id)) {
            grouped.set(matchedAdapter.id, { adapter: matchedAdapter, items: [] });
          }
          grouped.get(matchedAdapter.id).items.push({ fileName, fileText, fileBytes });
        } catch (fileErr) {
          errors.push(`${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`);
        }
      }

      const matchedAdapterNames = [];
      for (const { adapter, items } of grouped.values()) {
        if (shouldAbort()) break;
        matchedAdapterNames.push(adapter.name || adapter.id);
        for (const item of items) {
          if (shouldAbort()) break;
          try {
            const payloads = await adapter.fetch({
              settings,
              fileName: item.fileName,
              fileText: item.fileText,
              fileBytes: item.fileBytes,
              logger: console
            });
            if (Array.isArray(payloads)) {
              appendAll(combinedPayloads, payloads);
            }
          } catch (parseErr) {
            errors.push(
              `${item.fileName}: ${parseErr && parseErr.message ? parseErr.message : String(parseErr)}`
            );
          }
        }
      }

      if (shouldAbort()) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          aborted: true,
          errors
        };
      }

      if (combinedPayloads.length === 0) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.errors = errors;
        if (errors.length > 0) {
          uiState.statusText = "Import failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = errors[0];
          await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
        } else {
          uiState.statusText = "No highlights or notes found in selected file(s).";
          uiState.statusLevel = "info";
          uiState.lastSummary = fileList.map((f) => f.name).filter(Boolean).join(", ");
          await notify(`Reading Sync: no highlights or notes found in selected file(s).`, "info", notifyOpts);
        }
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors
        };
      }

      const adapterLabel =
        matchedAdapterNames.length > 0 ? matchedAdapterNames.join(", ") : "Auto-Detect Import";
      const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
        dryRun: isDryRun,
        shouldAbort,
        onProgress,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      const allErrors = [...errors, ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
        const sourceLabel =
          fileList.length === 1 && firstFileName
            ? `${adapterLabel} (${firstFileName})`
            : `${adapterLabel} (${fileList.length} files)`;
        const preview = buildPreviewState(stats, {
          sourceType: "file",
          sourceLabel,
          adapterId: matchedAdapterNames.length === 1 ? Array.from(grouped.keys())[0] : "auto",
          detectedAdapters: matchedAdapterNames,
          errors: allErrors
        });
        pendingFilePayloads =
          preview.totalAdded + preview.totalUpdated > 0
            ? {
                adapterId: preview.adapterId,
                adapterName: adapterLabel,
                payloads: combinedPayloads,
                fileErrors: errors
              }
            : null;
        if (pendingFilePayloads && stats && stats.prefetchedState) {
          pendingPreviewCache = {
            prefetchedState: stats.prefetchedState,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "file",
            adapterId: preview.adapterId
          };
        }
        uiState.preview = preview;
        uiState.statusText = `Preview ready (${adapterLabel}) — ${stats.added} new, ${stats.updated} updated across ${stats.booksProcessed} book${
          stats.booksProcessed === 1 ? "" : "s"
        }.`;
        uiState.statusLevel =
          allErrors.length > 0 || (stats.warnings && stats.warnings.length > 0) ? "warning" : "info";
        await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        return preview;
      }

      pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      selectedBookIds = new Set();
      if (recordTombstones(stats.syncedEntryIds)) {
        saveTombstones();
      }
      const manifest = buildHistoryManifest(stats);
      recordSyncHistory({
        source: adapterLabel,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${adapterLabel}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        hasCompletedManualSync = true;
      }
      recordSyncedBooks(stats.syncedBooks);
      savePersistedState();
      stats.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function importFilesWithAdapter(adapterId, files, opts = {}) {
    const isDryRun = Boolean(opts && opts.dryRun === true);
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };

    if (syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }
    const adapter = registry.getAdapter(adapterId);
    if (!adapter) {
      throw new Error(`Adapter not found: ${adapterId}`);
    }

    const fileList = Array.from(files || []).filter(Boolean);
    if (fileList.length === 0) return null;

    pendingFilePayloads = null;
    clearPendingPreviewCache();
    uiState.preview = null;
    selectedBookIds = new Set();

    const declaredBatchBytes = fileList.reduce(
      (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
      0
    );
    if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
      const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(1)} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
      uiState.errors = [msg];
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      renderPanel();
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      return {
        booksProcessed: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        errors: [msg]
      };
    }

    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    const shouldAbort = () => graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = mergeStorageWarnings([]);
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText =
      fileList.length === 1
        ? `${isDryRun ? "Previewing" : "Importing"} ${fileList[0].name || "file"}…`
        : `${isDryRun ? "Previewing" : "Importing"} ${fileList.length} files…`;
    renderPanel();

    const settings = getSettings();
    const ignoredBookIds = Array.from(getIgnoredBookIdSet());
    const tombstoneIds = getTombstoneSetForSettings(settings);
    const combinedPayloads = [];
    const errors = [];
    let totalReadBytes = 0;
    const onProgress = createProgressHandler(isDryRun ? "Previewing" : "Importing");

    try {
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (shouldAbort()) break;
        const fileName = String((file && file.name) || "import.json");
        updateStatusInPlace(
          `${isDryRun ? "Reading" : "Importing"} ${fileName} (${i + 1}/${fileList.length})…`,
          "info"
        );
        try {
          const size = file && typeof file.size === "number" ? file.size : 0;
          if (size > MAX_IMPORT_FILE_BYTES) {
            throw new Error(
              `File is too large (${(size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 25 MB.`
            );
          }
          if (!file || typeof file.text !== "function") {
            throw new Error("Could not read file contents.");
          }
          const fileText = await file.text();
          const fileBytes = getUtf8ByteLength(fileText);
          if (fileBytes > MAX_IMPORT_FILE_BYTES) {
            throw new Error("File contents exceed the 25 MB safety limit.");
          }
          totalReadBytes += fileBytes;
          if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
            throw new Error(
              "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
            );
          }
          let binaryBytes;
          if (adapter.readAsBinary === true && typeof file.arrayBuffer === "function") {
            const buf = await file.arrayBuffer();
            if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
              throw new Error("Binary file contents exceed the 25 MB safety limit.");
            }
            binaryBytes = new Uint8Array(buf);
          }
          const payloads = await adapter.fetch({
            settings,
            fileName,
            fileText,
            fileBytes: binaryBytes,
            logger: console
          });
          if (Array.isArray(payloads)) {
            appendAll(combinedPayloads, payloads);
          }
        } catch (fileErr) {
          errors.push(`${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`);
        }
      }

      if (shouldAbort()) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          aborted: true,
          errors
        };
      }

      if (combinedPayloads.length === 0) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.errors = errors;
        if (errors.length > 0) {
          uiState.statusText = "Import failed.";
          uiState.statusLevel = "error";
          uiState.lastSummary = errors[0];
          await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
        } else {
          uiState.statusText = "No highlights or notes found in selected file(s).";
          uiState.statusLevel = "info";
          uiState.lastSummary = fileList.map((f) => f.name).filter(Boolean).join(", ");
          await notify(`Reading Sync: no highlights or notes found in selected file(s).`, "info", notifyOpts);
        }
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors
        };
      }

      const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
        dryRun: isDryRun,
        shouldAbort,
        onProgress,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      const allErrors = [...errors, ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.errors = allErrors;

      if (stats.aborted) {
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
        const sourceLabel =
          fileList.length === 1 && firstFileName
            ? `${adapter.name} (${firstFileName})`
            : `${adapter.name} (${fileList.length} files)`;
        const preview = buildPreviewState(stats, {
          sourceType: "file",
          sourceLabel,
          adapterId,
          errors: allErrors
        });
        pendingFilePayloads =
          preview.totalAdded + preview.totalUpdated > 0
            ? {
                adapterId,
                adapterName: adapter.name,
                payloads: combinedPayloads,
                fileErrors: errors
              }
            : null;
        if (pendingFilePayloads && stats && stats.prefetchedState) {
          pendingPreviewCache = {
            prefetchedState: stats.prefetchedState,
            graphEpoch: myEpoch,
            settingsHash: computeSettingsHash(settings),
            sourceType: "file",
            adapterId
          };
        }
        uiState.preview = preview;
        uiState.statusText = `Preview ready — ${stats.added} new, ${stats.updated} updated across ${stats.booksProcessed} book${
          stats.booksProcessed === 1 ? "" : "s"
        }.`;
        uiState.statusLevel =
          allErrors.length > 0 || (stats.warnings && stats.warnings.length > 0) ? "warning" : "info";
        await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
        return preview;
      }

      pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      selectedBookIds = new Set();
      if (recordTombstones(stats.syncedEntryIds)) {
        saveTombstones();
      }
      const manifest = buildHistoryManifest(stats);
      recordSyncHistory({
        source: adapter.name,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined,
        ...(manifest || {})
      });

      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Imported ${adapter.name}`, stats);
      const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
      uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
      if (allErrors.length === 0) {
        hasCompletedManualSync = true;
      }
      recordSyncedBooks(stats.syncedBooks);
      savePersistedState();
      stats.warnings = mergeStorageWarnings(stats.warnings || []);
      uiState.warnings = stats.warnings;

      const toastMsg =
        stats.added > 0 && bookTitlesHint
          ? `Reading Sync — Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}`
          : `Reading Sync — ${summary}`;
      await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
      return stats;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      uiState.statusText = "Import failed.";
      uiState.statusLevel = "error";
      uiState.lastSummary = msg;
      uiState.errors = [msg];
      await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
      throw err;
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function syncCurrentBook(opts = {}) {
    const notifyOpts = { fromPanel: Boolean(opts && opts.fromPanel), forceToast: Boolean(opts && opts.forceToast) };
    if (syncInProgress) {
      await notify("Reading Sync is already running.", "info", notifyOpts);
      return null;
    }

    const page =
      api && api.Editor && typeof api.Editor.getCurrentPage === "function"
        ? await api.Editor.getCurrentPage()
        : null;
    if (!page) {
      const msg = "Open a book page in Logseq to sync just that book.";
      uiState.statusText = msg;
      uiState.statusLevel = "info";
      renderPanel();
      await notify(`Reading Sync: ${msg}`, "info", notifyOpts);
      return null;
    }

    const settings = getSettings();
    const remotes = registry
      .getRemoteAdapters()
      .filter((a) => Boolean(a.isConfigured(settings, getAuthSession(a.id))));
    if (remotes.length === 0) {
      const msg = "Configure a remote source first to sync the current book.";
      uiState.statusText = msg;
      uiState.statusLevel = "warning";
      renderPanel();
      await notify(`Reading Sync: ${msg}`, "warning", notifyOpts);
      return null;
    }

    let pageProps = page.properties && typeof page.properties === "object" ? { ...page.properties } : {};
    if (api && api.Editor && typeof api.Editor.getPageProperties === "function") {
      try {
        const extraProps = await api.Editor.getPageProperties(page.uuid || page.name);
        if (extraProps && typeof extraProps === "object") {
          pageProps = { ...pageProps, ...extraProps };
        }
      } catch (_) {
        // Use existing page.properties
      }
    }

    const pageTitle = String(page.title || page.originalName || page.name || "").trim();
    const titleHint = pageTitle.toLowerCase();
    const syncIdHint = findPagePropValue(pageProps, [
      engine.PROP_SYNC_ID,
      "reading-sync-id",
      "readingSyncId"
    ]).toLowerCase();
    const isbnPropName = String(settings.isbnProperty || "ISBN").trim() || "ISBN";
    const rawIsbn = findPagePropValue(pageProps, [isbnPropName, "ISBN", "isbn"]);
    const isbnHint = normalizeIsbnValue(rawIsbn);

    const myEpoch = graphEpoch;
    const controller = createAbortControllerSafe();
    activeAbortController = controller;
    const shouldAbort = () => graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = mergeStorageWarnings(collectInsecureHttpWarnings(settings, remotes));
    uiState.errors = [];
    uiState.statusLevel = "info";
    uiState.statusText = `Looking for "${pageTitle || "current page"}"…`;
    renderPanel();

    try {
      let matchedPayload = null;
      let matchedAdapter = null;
      const errors = [];

      for (const adapter of remotes) {
        if (shouldAbort()) break;
        const adapterSession = getAuthSession(adapter.id);
        const adapterUrl =
          (adapterSession && adapterSession.baseUrl) ||
          (settings && settings[`${adapter.id}Url`]) ||
          "";
        try {
          const fetchResult = await adapter.fetch({
            settings,
            session: adapterSession,
            onSessionUpdated: (next) => updateAuthSessionTokens(adapter.id, next),
            fetchFn,
            logger: console,
            signal: controller ? controller.signal : undefined,
            fullResync: true,
            returnEnvelope: true
          });
          const payloads = Array.isArray(fetchResult)
            ? fetchResult
            : fetchResult && Array.isArray(fetchResult.payloads)
              ? fetchResult.payloads
              : [];
          if (fetchResult && !Array.isArray(fetchResult) && Array.isArray(fetchResult.warnings)) {
            uiState.warnings = mergeStorageWarnings([...uiState.warnings, ...fetchResult.warnings]);
          }
          for (const p of payloads) {
            if (!p || !p.book) continue;
            const extId = normalizeBookId(p.book.externalBookId).toLowerCase();
            const bookIsbn = normalizeIsbnValue(p.book.isbn);
            const bookTitle = String(p.book.title || "").trim().toLowerCase();
            const renderedTitle =
              typeof engine.renderBookPageTitle === "function"
                ? String(engine.renderBookPageTitle(p.book, settings) || "").trim().toLowerCase()
                : bookTitle;

            const matchesId = Boolean(syncIdHint && extId && extId === syncIdHint);
            const matchesIsbn = Boolean(isbnHint && bookIsbn && bookIsbn === isbnHint);
            const matchesTitle = Boolean(
              titleHint && (bookTitle === titleHint || renderedTitle === titleHint)
            );
            if (matchesId || matchesIsbn || matchesTitle) {
              matchedPayload = p;
              matchedAdapter = adapter;
              break;
            }
          }
          if (matchedPayload) break;
        } catch (err) {
          if (isAbortError(err) || shouldAbort()) break;
          if (isSessionExpiredError(err)) {
            sessionExpiredMap[adapter.id] = true;
          }
          errors.push(
            `${adapter.name}: ${
              err && err.message
                ? formatErrorWithCorsHint(err, adapterUrl)
                : isSessionExpiredError(err)
                  ? getSessionExpiredFallbackMsg(adapter)
                  : formatErrorWithCorsHint(err, adapterUrl)
            }`
          );
        }
      }

      if (shouldAbort()) {
        uiState.statusText = "Sync cancelled.";
        uiState.statusLevel = "warning";
        return { aborted: true, errors };
      }

      if (!matchedPayload || !matchedAdapter) {
        const msg = `Could not find a matching book for "${pageTitle || "current page"}" in your connected sources.`;
        uiState.errors = errors;
        uiState.statusText = msg;
        uiState.statusLevel = errors.length > 0 ? "warning" : "info";
        await notify(`Reading Sync: ${msg}`, uiState.statusLevel, notifyOpts);
        return null;
      }

      const targetBookId = normalizeBookId(matchedPayload.book.externalBookId);
      const ignoredBookIds = Array.from(getIgnoredBookIdSet());
      const tombstoneIds = getTombstoneSetForSettings(settings);
      const stats = await engine.syncPayloads(api, [matchedPayload], settings, {
        dryRun: false,
        shouldAbort,
        onProgress: createProgressHandler("Syncing"),
        selectedBookIds: targetBookId ? [targetBookId] : undefined,
        ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
        tombstoneSyncIds: tombstoneIds || undefined
      });
      stats.errors = [...errors, ...(stats.errors || [])];
      uiState.errors = stats.errors;
      if (stats.ignoredBooksCount > 0 && stats.booksProcessed === 0) {
        const bookLabel = matchedPayload.book.title || pageTitle;
        const ignoredMsg = `"${bookLabel}" is on your Ignore list. Click "Clear ignored" in Reading Sync to sync it again.`;
        uiState.statusText = ignoredMsg;
        uiState.statusLevel = stats.errors.length > 0 ? "warning" : "info";
        uiState.lastSummary = ignoredMsg;
        await notify(`Reading Sync: ${ignoredMsg}`, uiState.statusLevel, notifyOpts);
        return stats;
      }
      if (recordTombstones(stats.syncedEntryIds)) {
        saveTombstones();
      }
      const manifest = buildHistoryManifest(stats);
      recordSyncHistory({
        source: `${matchedAdapter.name} (${matchedPayload.book.title || pageTitle})`,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: stats.errors.length === 0,
        error: stats.errors.length > 0 ? stats.errors[0] : undefined,
        ...(manifest || {})
      });
      recordSyncedBooks(stats.syncedBooks);
      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Synced "${matchedPayload.book.title || pageTitle}"`, stats);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = stats.errors.length > 0 ? "Completed with warnings." : "Sync complete.";
      uiState.statusLevel = stats.errors.length > 0 ? "warning" : "success";
      savePersistedState();
      stats.warnings = mergeStorageWarnings([...uiState.warnings, ...(stats.warnings || [])]);
      uiState.warnings = stats.warnings;
      await notify(`Reading Sync — ${summary}`, uiState.statusLevel, notifyOpts);
      return stats;
    } finally {
      syncInProgress = false;
      activeAbortController = null;
      uiState.busy = false;
      renderPanel();
    }
  }

  async function importFileWithAdapter(adapterId, fileName, fileText, opts = {}) {
    const text = String(fileText == null ? "" : fileText);
    const pseudoFile = {
      name: fileName || "import.json",
      size: getUtf8ByteLength(text),
      async text() {
        return text;
      }
    };
    return importFilesWithAdapter(adapterId, [pseudoFile], opts);
  }

  function clearIntervalTimer() {
    if (intervalTimer !== null) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  }

  function clearTimers() {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    clearIntervalTimer();
    if (settingsChangeTimer !== null) {
      clearTimeout(settingsChangeTimer);
      settingsChangeTimer = null;
    }
  }

  async function copyStarterQueries() {
    try {
      const clip =
        typeof navigator !== "undefined" && navigator && navigator.clipboard
          ? navigator.clipboard
          : null;
      if (clip && typeof clip.writeText === "function") {
        await clip.writeText(STARTER_QUERIES);
        await notify(
          "Reading Sync: Copied starter Logseq queries to your clipboard.",
          "success",
          { forceToast: true }
        );
        return { ok: true, copied: true, text: STARTER_QUERIES };
      }
    } catch (err) {
      safeLogWarn("[Reading Sync] Could not copy starter queries:", err);
    }
    await notify(
      "Reading Sync: Clipboard unavailable in this window. Copy the starter queries from README.md.",
      "info",
      { forceToast: true }
    );
    return { ok: false, copied: false, text: STARTER_QUERIES };
  }

  function configureSchedule() {
    clearIntervalTimer();
    const settings = getSettings();
    const rawMinutes = Number(settings.autoSyncIntervalMinutes);
    if (Number.isFinite(rawMinutes) && rawMinutes > 0) {
      const clampedMinutes = Math.min(
        MAX_AUTO_SYNC_MINUTES,
        Math.max(MIN_AUTO_SYNC_MINUTES, rawMinutes)
      );
      intervalTimer = setInterval(() => {
        if (autoSyncSkipTicksRemaining > 0) {
          autoSyncSkipTicksRemaining--;
          return;
        }
        runRemoteSync({ silent: true }).catch((e) => {
          autoSyncConsecutiveFailures++;
          autoSyncSkipTicksRemaining = Math.min(
            MAX_BACKOFF_MULTIPLIER,
            Math.pow(2, autoSyncConsecutiveFailures - 1)
          );
          safeLogError("[Reading Sync]", e);
        });
      }, clampedMinutes * 60 * 1000);
    }
  }

  function notifyAdaptersSettingsChanged() {
    const adapters =
      registry && typeof registry.listAdapters === "function" ? registry.listAdapters() : [];
    for (const adapter of adapters) {
      if (adapter && typeof adapter.onSettingsChanged === "function") {
        try {
          adapter.onSettingsChanged();
        } catch (err) {
          safeLogWarn(`[Reading Sync] onSettingsChanged failed for ${adapter.id}:`, err);
        }
      }
    }
  }

  function trackDisposer(maybeUnsub) {
    if (typeof maybeUnsub === "function") {
      disposers.push(maybeUnsub);
    }
  }

  function registerModelAndUI() {
    if (typeof api.provideStyle === "function") {
      const hostStyles = typeof ui.getHostStyles === "function" ? ui.getHostStyles() : ui.getStyles();
      api.provideStyle(hostStyles);
    }

    if (typeof api.setMainUIInlineStyle === "function") {
      api.setMainUIInlineStyle({
        position: "fixed",
        top: "0",
        left: "0",
        width: "100vw",
        height: "100vh",
        zIndex: "9999",
        background: "transparent"
      });
    }

    if (typeof api.provideModel === "function") {
      api.provideModel({
        togglePanel() {
          togglePanel();
        },
        closePanel() {
          closePanel();
        },
        syncRemoteNow() {
          runRemoteSync({ silent: false, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
        },
        previewSync() {
          runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) =>
            safeLogError("[Reading Sync]", e)
          );
        },
        testConnection() {
          testRemoteConnection({ forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
        },
        openFilePicker(adapterId) {
          const safeId =
            typeof adapterId === "string" && adapterId.trim() ? adapterId.trim() : "auto";
          triggerFilePicker(safeId);
        },
        openSettings() {
          closePanel();
          if (typeof api.showSettingsUI === "function") {
            api.showSettingsUI();
          }
        }
      });
    }

    if (api.App && typeof api.App.registerUIItem === "function") {
      api.App.registerUIItem("toolbar", {
        key: "logseq-reading-sync-toolbar",
        template: `
          <a class="lrs-toolbar-btn" data-on-click="togglePanel" title="Reading Sync" role="button" tabindex="0" aria-label="Open Reading Sync">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
              <path d="M9.5 10.5a3 3 0 0 1 5.2-1"></path>
              <path d="M14.5 13.5a3 3 0 0 1-5.2 1"></path>
            </svg>
          </a>
        `
      });
    }

    if (api.App && typeof api.App.registerCommandPalette === "function") {
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-run", label: "Reading Sync: Sync Highlights Now" },
          () => {
            runRemoteSync({ silent: false, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-preview", label: "Reading Sync: Preview Changes" },
          () => {
            openPanel();
            runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) =>
              safeLogError("[Reading Sync]", e)
            );
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-current-book", label: "Reading Sync: Sync Current Book" },
          () => {
            syncCurrentBook({ forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-starter-queries", label: "Reading Sync: Copy Starter Queries" },
          () => {
            copyStarterQueries().catch((e) => safeLogError("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-panel", label: "Reading Sync: Open Sync Panel" },
          () => {
            openPanel();
          }
        )
      );

      const fileAdapters = getOrderedFileAdapters(registry);
      for (const adapter of fileAdapters) {
        trackDisposer(
          api.App.registerCommandPalette(
            {
              key: `reading-sync-import-${adapter.id}`,
              label: `Reading Sync: Import ${adapter.name}`
            },
            () => {
              openPanel();
              triggerFilePicker(adapter.id);
            }
          )
        );
      }
    }

    if (api.App && typeof api.App.onThemeModeChanged === "function") {
      trackDisposer(
        api.App.onThemeModeChanged((ev) => {
          if (ev && ev.mode) applyTheme(ev.mode);
        })
      );
    }

    if (typeof api.on === "function") {
      const onVis = (ev) => {
        panelOpen = Boolean(ev && ev.visible);
      };
      api.on("ui:visible:changed", onVis);
      disposers.push(() => {
        if (typeof api.off === "function") {
          api.off("ui:visible:changed", onVis);
        }
      });
    }

    if (api.App && typeof api.App.onCurrentGraphChanged === "function") {
      trackDisposer(
        api.App.onCurrentGraphChanged(() => {
          graphEpoch++;
          if (activeAbortController) {
            try {
              activeAbortController.abort();
            } catch (_) {
              // Ignore abort errors
            }
          }
          pendingSettingsPatch = null;
          pendingFilePayloads = null;
          clearPendingPreviewCache();
          hasCompletedManualSync = false;
          selectedBookIds = new Set();
          ignoredBooks = [];
          adapterCursors = {};
          tombstoneSyncIds = [];
          tombstoneSet = new Set();
          storageWarnings = [];
          autoSyncConsecutiveFailures = 0;
          autoSyncSkipTicksRemaining = 0;
          syncHistory = [];
          uiState.preview = null;
          uiState.warnings = [];
          uiState.errors = [];
          uiState.recentBooks = [];
          uiState.lastSummary = "";
          uiState.lastSyncedAt = "";
          uiState.ignoredBooks = [];
          uiState.hasCursor = false;
          uiState.tombstoneCount = 0;
          uiState.syncHistory = [];
          refreshCurrentGraphName()
            .then((name) => {
              loadPersistedState(name);
              renderPanel();
            })
            .catch(() => renderPanel());
        })
      );
    }

    renderPanel();
    syncThemeFromHost();
  }

  function start() {
    if (typeof api.useSettingsSchema === "function") {
      api.useSettingsSchema(buildSettingsSchema(registry));
    }

    refreshCurrentGraphName()
      .then((name) => {
        loadPersistedState(name);
        renderPanel();
      })
      .catch(() => {
        loadPersistedState("");
      });

    registerModelAndUI();
    configureSchedule();
    if (needsLegacyGrimmoryMigration()) {
      maybeMigrateLegacyGrimmoryPassword()
        .then((res) => {
          if (res && res.migrated) renderPanel();
        })
        .catch(() => {});
    }

    if (typeof api.onSettingsChanged === "function") {
      trackDisposer(
        api.onSettingsChanged(() => {
          pendingSettingsPatch = null;
          clearPendingPreviewCache();
          const isSelfUpdate = Date.now() < selfSettingsUpdateUntil;
          if (isSelfUpdate) {
            selfSettingsUpdateUntil = 0;
          }
          if (settingsChangeTimer !== null) {
            clearTimeout(settingsChangeTimer);
          }
          const shouldNotifyAdapters = !isSelfUpdate;
          settingsChangeTimer = setTimeout(() => {
            settingsChangeTimer = null;
            if (shouldNotifyAdapters) {
              notifyAdaptersSettingsChanged();
            }
            configureSchedule();
            renderPanel();
          }, SETTINGS_DEBOUNCE_MS);
        })
      );
    }

    if (getSettings().autoSyncOnStartup === true) {
      const jitterMs =
        STARTUP_JITTER_MIN_MS +
        Math.floor(Math.random() * (STARTUP_JITTER_MAX_MS - STARTUP_JITTER_MIN_MS + 1));
      startupTimer = setTimeout(() => {
        startupTimer = null;
        runRemoteSync({ silent: true }).catch((e) => safeLogError("[Reading Sync]", e));
      }, jitterMs);
    }

    if (typeof api.beforeunload === "function") {
      api.beforeunload(async () => {
        pendingSettingsPatch = null;
        pendingFilePayloads = null;
        clearPendingPreviewCache();
        clearTimers();
        if (activeAbortController) {
          try {
            activeAbortController.abort();
          } catch (_) {
            // Ignore abort errors
          }
          activeAbortController = null;
        }
        while (disposers.length > 0) {
          const dispose = disposers.pop();
          try {
            dispose();
          } catch (_) {
            // Ignore cleanup errors
          }
        }
        if (keydownBound && typeof document !== "undefined") {
          document.removeEventListener("keydown", onKeyDown);
          keydownBound = false;
        }
        notifyAdaptersSettingsChanged();
        clearAllAuthMemory();
        closePanel();
      });
    }
  }

  return {
    start,
    openPanel,
    closePanel,
    togglePanel,
    setActiveTab,
    cancelActiveSync,
    testRemoteConnection,
    runRemoteSync,
    syncCurrentBook,
    confirmPendingPreview,
    autoDetectAndImportFiles,
    importFilesWithAdapter,
    importFileWithAdapter,
    handleFolderOrDropImport,
    ignoreBook,
    clearIgnoredBooks,
    resetTombstones,
    copyStarterQueries,
    getSettings,
    saveQuickSetup,
    signOutAdapter,
    maybeMigrateLegacyGrimmoryPassword,
    navigateToBookPage,
    checkTargetGraphGuard,
    configureSchedule,
    clearTimers,
    formatStats
  };
}

export {
  AUTO_DETECT_ORDER,
  ACTIVE_TAB_STORAGE_KEY,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  STARTER_QUERIES,
  NON_HIGHLIGHT_EXTENSIONS,
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  filterFolderFiles,
  computeAutoSyncNotice,
  formatConfirmActionLabel,
  createRuntime
};

export default {
  AUTO_DETECT_ORDER,
  ACTIVE_TAB_STORAGE_KEY,
  TOMBSTONES_KEY_PREFIX,
  MAX_TOMBSTONES,
  STARTER_QUERIES,
  NON_HIGHLIGHT_EXTENSIONS,
  SETTINGS_SCHEMA,
  buildSettingsSchema,
  filterFolderFiles,
  computeAutoSyncNotice,
  formatConfirmActionLabel,
  createRuntime
};
