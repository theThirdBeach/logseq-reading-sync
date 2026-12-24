/**
 * Logseq Plugin: Reading Sync
 *
 * Extensible, non-destructive reading highlights and notes sync for
 * Logseq DB and Markdown graphs.
 */

/* global logseq, ReadingSyncRegistry, ReadingSyncEngine, ReadingSyncUI, ReadingSyncModel */

const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap per file
const MAX_IMPORT_BATCH_BYTES = 50 * 1024 * 1024; // 50 MB safety cap per import batch
const MIN_AUTO_SYNC_MINUTES = 1;
const MAX_AUTO_SYNC_MINUTES = 10080; // 1 week (prevents 32-bit setInterval overflow)
const STARTUP_JITTER_MIN_MS = 8000;
const STARTUP_JITTER_MAX_MS = 15000;
const SETTINGS_DEBOUNCE_MS = 500;
const STORAGE_KEY_PREFIX = "logseq-reading-sync:state:";
const AUTO_DETECT_ORDER = [
  "kindle",
  "koreader",
  "kobo",
  "readest",
  "moonreader",
  "libby",
  "readwise-csv"
];
const MAX_TOMBSTONES = 50000;
const MAX_SYNC_HISTORY = 10;
const UNIFIED_DEFAULT_ACCEPT = ".txt,.html,.htm,.csv,.json,.lua,.annot,.xml,.md,.markdown,.mrexpt";

const FALLBACK_CONNECTION_SCHEMA = [
  {
    key: "grimmoryHeading",
    type: "heading",
    title: "Grimmory Server",
    default: null,
    description: "Connect to your self-hosted Grimmory server (e.g., https://books.example.com)."
  },
  {
    key: "grimmoryEnabled",
    type: "boolean",
    default: true,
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
    key: "grimmoryPassword",
    type: "string",
    default: "",
    title: "Grimmory password",
    description:
      "Tip: instead of typing it here, use 'Set Up Grimmory' (or 'Update Login') in the Reading Sync toolbar panel so your password stays hidden while you type. Saved unencrypted on this computer in Logseq's plugin settings."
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
      title: "Automatic Sync & Safety",
      default: null,
      description: "Choose when background syncing runs and how your existing notes and connections are protected."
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
      default: false,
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

function collectAdapterSchemaItems(adapters, seenKeys) {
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
    for (const item of items) {
      if (!item || !item.key || seenKeys.has(item.key)) continue;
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
    title: "Remote Server Connections",
    default: null,
    description: "Connect online or self-hosted reading servers that sync automatically."
  };
  seenKeys.add(remoteSectionHeading.key);
  let remoteSchema = collectAdapterSchemaItems(remoteAdapters, seenKeys);
  if (remoteSchema.length === 0) {
    remoteSchema = [];
    for (const item of FALLBACK_CONNECTION_SCHEMA) {
      if (!seenKeys.has(item.key)) {
        seenKeys.add(item.key);
        remoteSchema.push(item);
      }
    }
  }

  const fileSectionHeading = {
    key: "fileSourcesHeading",
    type: "heading",
    title: "File Import Sources",
    default: null,
    description: "Configure highlight and note imports from exported files."
  };
  seenKeys.add(fileSectionHeading.key);
  const fileSchema = collectAdapterSchemaItems(fileAdapters, seenKeys);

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

const initialRegistry =
  typeof ReadingSyncRegistry !== "undefined"
    ? ReadingSyncRegistry
    : typeof require === "function"
      ? (() => {
          try {
            return require("./src/adapters/registry");
          } catch (_) {
            return null;
          }
        })()
      : null;

const SETTINGS_SCHEMA = buildSettingsSchema(initialRegistry);

function getModelHelper() {
  if (typeof ReadingSyncModel !== "undefined") return ReadingSyncModel;
  if (typeof require === "function") {
    try {
      return require("./src/model");
    } catch (_) {
      return null;
    }
  }
  return null;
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

  let syncInProgress = false;
  let graphEpoch = 0;
  let activeAbortController = null;
  let startupTimer = null;
  let intervalTimer = null;
  let settingsChangeTimer = null;
  let selfSettingsUpdateUntil = 0;
  let pendingSettingsPatch = null;
  let pendingFilePayloads = null;
  let hasCompletedManualSync = false;
  let selectedBookIds = new Set();
  let ignoredBooks = [];
  let adapterCursors = {};
  let tombstoneSyncIds = [];
  let syncHistory = [];
  let panelOpen = false;
  let keydownBound = false;
  let currentGraphName = "";
  const disposers = [];

  let uiState = {
    busy: false,
    statusText: "Ready to sync.",
    statusLevel: "info",
    lastSummary: "",
    lastSyncedAt: "",
    recentBooks: [],
    warnings: [],
    errors: [],
    preview: null,
    hasCompletedManualSync: false,
    selectedFileSource: "auto",
    ignoredBooks: [],
    hasCursor: false,
    skipDeletedEntries: false,
    tombstoneCount: 0,
    syncHistory: [],
    showQuickSetup: false,
    quickSetupValues: { url: "", username: "" },
    quickSetupError: "",
    quickSetupTargetName: "",
    quickSetup: null,
    hasSavedPassword: false,
    remoteAdapters: [],
    fileAdapters: []
  };

  function hasAnyCursor() {
    return Object.keys(adapterCursors).some((k) => Boolean(adapterCursors[k]));
  }

  function getIgnoredBookIdSet() {
    return new Set(ignoredBooks.map((b) => normalizeBookId(b && b.id)).filter(Boolean));
  }

  function getTombstoneSetForSettings(settings) {
    if (!settings || settings.skipDeletedEntries !== true) return null;
    if (tombstoneSyncIds.length === 0) return null;
    return tombstoneSyncIds.slice();
  }

  function recordTombstones(entryIds, settings) {
    if (!settings || settings.skipDeletedEntries !== true) return false;
    if (!Array.isArray(entryIds) || entryIds.length === 0) return false;
    const seen = new Set(tombstoneSyncIds);
    let added = false;
    for (const raw of entryIds) {
      const id = String(raw == null ? "" : raw).trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      tombstoneSyncIds.push(id);
      added = true;
    }
    if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
      tombstoneSyncIds = tombstoneSyncIds.slice(tombstoneSyncIds.length - MAX_TOMBSTONES);
    }
    uiState.tombstoneCount = tombstoneSyncIds.length;
    return added;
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

  function loadPersistedState(graphName) {
    try {
      const ls = getSafeLocalStorage();
      if (!ls) return;
      const raw = ls.getItem(getStorageKey(graphName));
      if (!raw) return;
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
        if (Array.isArray(parsed.tombstoneSyncIds)) {
          const seenIds = new Set();
          const cleaned = [];
          for (const rawId of parsed.tombstoneSyncIds) {
            const id = String(rawId == null ? "" : rawId).trim();
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            cleaned.push(id);
          }
          tombstoneSyncIds =
            cleaned.length > MAX_TOMBSTONES ? cleaned.slice(cleaned.length - MAX_TOMBSTONES) : cleaned;
        }
        if (Array.isArray(parsed.syncHistory)) {
          syncHistory = parsed.syncHistory
            .filter((item) => item && typeof item === "object")
            .slice(0, MAX_SYNC_HISTORY);
        }
        uiState.ignoredBooks = ignoredBooks.slice();
        uiState.hasCursor = hasAnyCursor();
        uiState.tombstoneCount = tombstoneSyncIds.length;
        uiState.syncHistory = syncHistory.slice();
      }
    } catch (_) {
      // Ignore storage access/parse errors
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
          tombstoneSyncIds: tombstoneSyncIds.slice(-MAX_TOMBSTONES),
          syncHistory: syncHistory.slice(0, MAX_SYNC_HISTORY)
        })
      );
    } catch (_) {
      // Ignore storage quota/access errors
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

  function getPreferredRemoteAdapter() {
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
    return (
      remotes.find((a) => a && a.quickSetup) ||
      remotes.find((a) => a && a.id === "grimmory") ||
      remotes[0] ||
      null
    );
  }

  function refreshAdapterDescriptors() {
    const settings = getSettings();
    const remotes =
      registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
    const files = getOrderedFileAdapters(registry);
    const preferred = getPreferredRemoteAdapter();

    uiState.remoteAdapters = remotes.map((a) => ({
      id: a.id,
      name: a.name,
      shortDescription: a.shortDescription || "",
      configured: Boolean(typeof a.isConfigured === "function" && a.isConfigured(settings)),
      emptyHint: a.emptyHint || "",
      quickSetup: a.quickSetup || null
    }));
    uiState.fileAdapters = files.map((a) => ({
      id: a.id,
      name: a.name,
      shortDescription: a.shortDescription || "",
      fileAccept: a.fileAccept || ".json,.csv",
      multipleFiles: Boolean(a.multipleFiles),
      exportGuide: a.exportGuide || ""
    }));
    uiState.quickSetupTargetName = (preferred && preferred.name) || "Remote Source";
    uiState.quickSetup = (preferred && preferred.quickSetup) || null;
    uiState.hasCompletedManualSync = Boolean(hasCompletedManualSync);
    uiState.hasSavedPassword = Boolean(settings.grimmoryPassword);
    uiState.ignoredBooks = ignoredBooks.slice();
    uiState.hasCursor = hasAnyCursor();
    uiState.skipDeletedEntries = settings.skipDeletedEntries === true;
    uiState.tombstoneCount = tombstoneSyncIds.length;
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
      parts.push(`${stats.skippedDeleted} deleted skipped`);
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
    if (uiState.showQuickSetup && focusElementById("lrs-setup-url")) return;
    if (focusElementById("lrs-confirm-sync-btn")) return;
    if (focusElementById("lrs-sync-btn")) return;
    if (focusElementById("lrs-open-setup-btn")) return;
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
    if (totalSkippedDeleted > 0) parts.push(`${totalSkippedDeleted} deleted skipped`);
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
      totalsEl.textContent = formatPreviewTotalsText(uiState.preview);
    }
    const confirmBtn = document.getElementById("lrs-confirm-sync-btn");
    if (!confirmBtn) return;
    const books = Array.isArray(uiState.preview.syncedBooks) ? uiState.preview.syncedBooks : [];
    const totalCount = books.length;
    const selectedCount = Number(uiState.preview.selectedCount) || 0;
    const hasSelectedChanges =
      (Number(uiState.preview.totalAdded) || 0) + (Number(uiState.preview.totalUpdated) || 0) > 0;
    const baseLabel =
      uiState.preview.confirmLabel ||
      (uiState.preview.sourceType === "file" ? "Confirm & Import" : "Confirm & Sync");
    confirmBtn.disabled = Boolean(uiState.busy || selectedCount === 0 || !hasSelectedChanges);
    if (selectedCount === 0) {
      confirmBtn.textContent = "No books selected";
    } else if (totalCount > 0 && selectedCount < totalCount) {
      confirmBtn.textContent = `${baseLabel} (${selectedCount}/${totalCount})`;
    } else {
      confirmBtn.textContent = baseLabel;
    }
  }

  function buildPreviewState(stats, extras = {}) {
    const rawBooks = Array.isArray(stats && stats.syncedBooks) ? stats.syncedBooks : [];
    selectedBookIds = new Set();
    const syncedBooks = rawBooks.map((book) => {
      const extId = normalizeBookId(book && book.externalBookId);
      if (extId) selectedBookIds.add(extId);
      return {
        ...book,
        selected: true
      };
    });
    const added = Number(stats && stats.added) || 0;
    const updated = Number(stats && stats.updated) || 0;
    return {
      ...(stats || {}),
      syncedBooks,
      totalAdded: added,
      totalUpdated: updated,
      selectedCount: syncedBooks.length,
      ...extras
    };
  }

  function getRemoteEmptyHint(remotes) {
    const withHint = (remotes || []).find((r) => r && r.emptyHint);
    return (withHint && withHint.emptyHint) || "No highlights or notes were returned by this source yet.";
  }

  function captureQuickSetupInputs() {
    if (typeof document === "undefined" || !uiState.showQuickSetup) return { password: "" };
    const urlInput = document.getElementById("lrs-setup-url");
    const userInput = document.getElementById("lrs-setup-username");
    const passInput = document.getElementById("lrs-setup-password");
    if (urlInput) uiState.quickSetupValues.url = urlInput.value;
    if (userInput) uiState.quickSetupValues.username = userInput.value;
    return { password: passInput ? passInput.value : "" };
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

    if (openSetupBtn) {
      openSetupBtn.addEventListener("click", () => {
        const settings = getSettings();
        const wasOpen = uiState.showQuickSetup;
        uiState.showQuickSetup = !wasOpen;
        uiState.quickSetupError = "";
        uiState.quickSetupValues = {
          url: settings.grimmoryUrl || "",
          username: settings.grimmoryUsername || ""
        };
        uiState.hasSavedPassword = Boolean(settings.grimmoryPassword);
        renderPanel();
        if (uiState.showQuickSetup) {
          focusElementById("lrs-setup-url");
        } else {
          focusElementById("lrs-open-setup-btn");
        }
      });
    }

    if (setupCancelBtn) {
      setupCancelBtn.addEventListener("click", () => {
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
        renderPanel();
        focusElementById("lrs-open-setup-btn");
      });
    }

    const triggerQuickSetupSave = () => {
      const urlInput = document.getElementById("lrs-setup-url");
      const userInput = document.getElementById("lrs-setup-username");
      const passInput = document.getElementById("lrs-setup-password");
      saveQuickSetup({
        url: urlInput ? urlInput.value : "",
        username: userInput ? userInput.value : "",
        password: passInput ? passInput.value : ""
      }).catch((e) => console.error("[Reading Sync]", e));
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
          console.error("[Reading Sync]", e)
        );
      });
    });

    if (previewBtn) {
      previewBtn.addEventListener("click", () => {
        runRemoteSync({ silent: false, dryRun: true, fromPanel: true }).catch((e) =>
          console.error("[Reading Sync]", e)
        );
      });
    }

    if (previewDismissBtn) {
      previewDismissBtn.addEventListener("click", () => {
        uiState.preview = null;
        pendingFilePayloads = null;
        selectedBookIds = new Set();
        renderPanel();
      });
    }

    if (confirmSyncBtn) {
      confirmSyncBtn.addEventListener("click", () => {
        confirmPendingPreview({ fromPanel: true }).catch((e) => console.error("[Reading Sync]", e));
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

    const fullResyncBtn = document.getElementById("lrs-full-resync-btn");
    if (fullResyncBtn) {
      fullResyncBtn.addEventListener("click", () => {
        runRemoteSync({ silent: false, fullResync: true, fromPanel: true }).catch((e) =>
          console.error("[Reading Sync]", e)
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

    if (testBtn) {
      testBtn.addEventListener("click", () => {
        testRemoteConnection({ fromPanel: true }).catch((e) => console.error("[Reading Sync]", e));
      });
    }

    const bookButtons = document.querySelectorAll(".lrs-book-item[data-page-name]");
    bookButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const pageName = btn.getAttribute("data-page-name");
        if (pageName) {
          navigateToBookPage(pageName).catch((e) => console.error("[Reading Sync]", e));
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
        console.error("[Reading Sync] Could not navigate to page:", err);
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
    uiState.tombstoneCount = 0;
    savePersistedState();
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
        console.error("[Reading Sync] File import failed:", err);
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
        console.error(`[Reading Sync] ${selected} import failed:`, err);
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

  async function saveQuickSetup(creds) {
    if (syncInProgress) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        "A sync or connection test is already running. Please wait a moment and try again.";
      renderPanel();
      return null;
    }

    const rawUrl = String((creds && creds.url) || "").trim();
    const username = String((creds && creds.username) || "").trim();
    const rawPassword = creds && creds.password != null ? String(creds.password) : "";
    const settings = getSettings();
    const password = rawPassword || String(settings.grimmoryPassword || "");

    if (!rawUrl || !username || !password) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError = "Please enter your server URL, web username, and password.";
      renderPanel();
      return null;
    }

    const modelHelper = getModelHelper();
    let url = rawUrl.replace(/\/+$/, "");
    if (modelHelper && typeof modelHelper.normalizeBaseUrl === "function") {
      try {
        url = modelHelper.normalizeBaseUrl(rawUrl);
      } catch (err) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = err && err.message ? err.message : String(err);
        renderPanel();
        return null;
      }
    }

    if (!url) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError = "Please enter your server URL, web username, and password.";
      renderPanel();
      return null;
    }

    const patch = {
      grimmoryEnabled: true,
      grimmoryUrl: url,
      grimmoryUsername: username,
      grimmoryPassword: password
    };
    const candidateSettings = { ...settings, ...patch };

    if (checkInsecureHttp(url) && !candidateSettings.allowInsecureHttp) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        'Unencrypted http:// URLs are blocked for security. Use https://, or enable "Allow insecure HTTP connections" under Automatic Sync & Safety in Settings.';
      renderPanel();
      return null;
    }

    uiState.quickSetupError = "";

    const grimmory =
      registry && typeof registry.getAdapter === "function"
        ? registry.getAdapter("grimmory")
        : null;
    if (grimmory && typeof grimmory.onSettingsChanged === "function") {
      try {
        grimmory.onSettingsChanged();
      } catch (_) {
        // Non-fatal
      }
    }

    const results = await testRemoteConnection({
      settingsOverride: candidateSettings,
      adapterId: "grimmory",
      suppressFeedback: true
    });
    if (results === null) {
      const hasGrimmoryRemote =
        registry &&
        typeof registry.getRemoteAdapters === "function" &&
        registry
          .getRemoteAdapters()
          .some((a) => a && a.id === "grimmory" && a.isConfigured(candidateSettings));
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        !hasGrimmoryRemote && !syncInProgress
          ? "Could not find the Grimmory connection module. Try reloading the plugin."
          : "A sync or connection test is already running. Please wait a moment and try again.";
      renderPanel();
      return null;
    }
    if (results && results.aborted) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError = results.error || "Connection test cancelled.";
      renderPanel();
      return results;
    }

    const grimmoryResult = Array.isArray(results)
      ? results.find((r) => r && r.id === "grimmory")
      : null;
    const ok = Boolean(grimmoryResult && grimmoryResult.ok);
    if (!ok) {
      uiState.showQuickSetup = true;
      uiState.quickSetupError =
        (grimmoryResult && grimmoryResult.error) ||
        (results && results.error) ||
        "Check your server address, username, and password.";
      renderPanel();
      return results;
    }

    const prevPending = pendingSettingsPatch;
    pendingSettingsPatch = { ...(pendingSettingsPatch || {}), ...patch };
    selfSettingsUpdateUntil = Date.now() + 2000;
    try {
      if (api && typeof api.updateSettings === "function") {
        await api.updateSettings(patch);
      } else if (api) {
        api.settings = { ...(api.settings || {}), ...patch };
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

    uiState.showQuickSetup = false;
    uiState.quickSetupError = "";
    renderPanel();
    return results;
  }

  async function testRemoteConnection(opts = {}) {
    const settingsOverride = opts && opts.settingsOverride ? opts.settingsOverride : null;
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
    let remotes = registry.getRemoteAdapters().filter((a) => a.isConfigured(settings));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }
    if (remotes.length === 0) {
      if (!suppressFeedback) {
        const preferred = getPreferredRemoteAdapter();
        const setupName = (preferred && preferred.name) || "a remote source";
        uiState.statusText = `Configure a source in Settings or use Set Up ${setupName} first.`;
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
      uiState.warnings = collectInsecureHttpWarnings(settings, remotes);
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
        try {
          let info;
          if (typeof adapter.testConnection === "function") {
            info = await adapter.testConnection({
              settings,
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : undefined
            });
          } else {
            const payloads = await adapter.fetch({
              settings,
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
          const msg = err && err.message ? err.message : String(err);
          results.push({
            adapter: adapter.name,
            id: adapter.id,
            ok: false,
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

    const settings = getSettings();
    let remotes = registry.getRemoteAdapters().filter((a) => a.isConfigured(settings));
    if (targetAdapterId) {
      remotes = remotes.filter((a) => a.id === targetAdapterId);
    }

    if (remotes.length === 0) {
      const preferred = getPreferredRemoteAdapter();
      const setupName = (preferred && preferred.name) || "a remote source";
      uiState.statusText = `Configure a source in Settings or use Set Up ${setupName} first.`;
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

    syncInProgress = true;
    uiState.busy = true;
    uiState.warnings = collectInsecureHttpWarnings(settings, remotes);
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
      fetchedEntries: 0,
      aborted: false,
      syncedBooks: [],
      schemaReport: null,
      warnings: [...uiState.warnings],
      errors: []
    };

    const pendingCursors = {};
    const onProgress = createProgressHandler(isDryRun ? "Previewing" : "Syncing");
    let succeededAdapters = 0;
    const ignoredBookIds = Array.from(getIgnoredBookIdSet());
    const tombstoneIds = getTombstoneSetForSettings(settings);
    try {
      for (const adapter of remotes) {
        if (shouldAbort()) {
          combined.aborted = true;
          break;
        }
        try {
          updateStatusInPlace(
            `${isDryRun ? "Fetching preview from" : "Fetching from"} ${adapter.name}…`,
            "info"
          );
          const existingCursor =
            !isFullResync && adapterCursors[adapter.id] ? adapterCursors[adapter.id] : undefined;
          const fetchResult = await adapter.fetch({
            settings,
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
          let payloads;
          let nextCursor = null;
          if (Array.isArray(fetchResult)) {
            payloads = fetchResult;
          } else if (fetchResult && typeof fetchResult === "object") {
            payloads = Array.isArray(fetchResult.payloads) ? fetchResult.payloads : [];
            if (typeof fetchResult.nextCursor === "string" && fetchResult.nextCursor.trim()) {
              nextCursor = fetchResult.nextCursor.trim();
            }
          } else {
            payloads = [];
          }
          for (const p of payloads || []) {
            combined.fetchedEntries += Array.isArray(p && p.entries) ? p.entries.length : 0;
          }
          const stats = await engine.syncPayloads(api, payloads, settings, {
            dryRun: isDryRun,
            shouldAbort,
            onProgress,
            selectedBookIds: !isDryRun && hasExplicitSelectedIds ? explicitSelectedIds : undefined,
            ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : undefined,
            tombstoneSyncIds: tombstoneIds || undefined
          });
          succeededAdapters++;
          combined.booksProcessed += stats.booksProcessed || 0;
          combined.added += stats.added || 0;
          combined.updated += stats.updated || 0;
          combined.unchanged += stats.unchanged || 0;
          combined.skippedLocalEdit += stats.skippedLocalEdit || 0;
          combined.skippedDeleted += stats.skippedDeleted || 0;
          if (Array.isArray(stats.syncedEntryIds) && stats.syncedEntryIds.length > 0) {
            combined.syncedEntryIds.push(...stats.syncedEntryIds);
          }
          if (stats.aborted) combined.aborted = true;
          if (stats.schemaReport && !combined.schemaReport) {
            combined.schemaReport = stats.schemaReport;
          }
          if (Array.isArray(stats.syncedBooks)) {
            combined.syncedBooks.push(...stats.syncedBooks);
          }
          if (Array.isArray(stats.warnings)) {
            for (const w of stats.warnings) {
              if (!combined.warnings.includes(w)) combined.warnings.push(w);
            }
          }
          const adapterHadErrors = Array.isArray(stats.errors) && stats.errors.length > 0;
          if (adapterHadErrors) {
            combined.errors.push(...stats.errors);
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
          combined.errors.push(`${adapter.name}: ${err && err.message ? err.message : String(err)}`);
        }
      }

      if (graphEpoch !== myEpoch) {
        combined.aborted = true;
        uiState.statusText = "Sync cancelled because the graph changed.";
        uiState.statusLevel = "warning";
        return combined;
      }

      uiState.warnings = combined.warnings;
      uiState.errors = combined.errors;

      if (combined.aborted) {
        uiState.statusText = "Sync cancelled.";
        uiState.statusLevel = "warning";
        if (!isSilent) await notify("Reading Sync cancelled.", "warning", notifyOpts);
        return combined;
      }

      if (isDryRun) {
        pendingFilePayloads = null;
        if (succeededAdapters === 0 && combined.errors.length > 0) {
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

        if (combined.fetchedEntries === 0) {
          const hint = getRemoteEmptyHint(remotes);
          if (combined.booksProcessed === 0) {
            combined.schemaReport = await resolveEmptySchemaReport(settings);
          }
          uiState.lastSummary = hint;
          uiState.preview = buildPreviewState(combined, {
            sourceType: "remote",
            confirmLabel: "Confirm & Sync",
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

        uiState.preview = buildPreviewState(combined, {
          sourceType: "remote",
          confirmLabel: "Confirm & Sync"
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
      selectedBookIds = new Set();

      const cursorKeys = Object.keys(pendingCursors);
      if (cursorKeys.length > 0) {
        for (const key of cursorKeys) {
          adapterCursors[key] = pendingCursors[key];
        }
        uiState.hasCursor = hasAnyCursor();
      }
      recordTombstones(combined.syncedEntryIds, settings);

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
        error: combined.errors.length > 0 ? combined.errors[0] : undefined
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

      if (combined.errors.length > 0) {
        uiState.statusText = "Completed with warnings.";
        uiState.statusLevel = "warning";
        await notify(`Reading Sync: ${summary}. ${combined.errors[0]}`, "warning", notifyOpts);
      } else {
        uiState.statusText = "Sync complete.";
        uiState.statusLevel = combined.warnings.length > 0 ? "warning" : "success";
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
    uiState.warnings = [];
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
        tombstoneSyncIds: tombstoneIds || undefined
      });
      const allErrors = [...(pending.fileErrors || []), ...(stats.errors || [])];
      stats.errors = allErrors;
      uiState.warnings = stats.warnings || [];
      uiState.errors = allErrors;

      if (stats.aborted || graphEpoch !== myEpoch) {
        uiState.preview = null;
        pendingFilePayloads = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      uiState.preview = null;
      pendingFilePayloads = null;
      selectedBookIds = new Set();

      recordTombstones(stats.syncedEntryIds, settings);
      recordSyncHistory({
        source: pending.adapterName,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined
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
    if (uiState.preview && uiState.preview.sourceType === "file" && pendingFilePayloads) {
      return commitFilePayloads(pendingFilePayloads, { ...opts, selectedBookIds: chosenIds });
    }
    pendingFilePayloads = null;
    return runRemoteSync({
      silent: false,
      dryRun: false,
      selectedBookIds: chosenIds,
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
    uiState.warnings = [];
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
              combinedPayloads.push(...payloads);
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
      uiState.warnings = stats.warnings || [];
      uiState.errors = allErrors;

      if (stats.aborted) {
        pendingFilePayloads = null;
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const preview = buildPreviewState(stats, {
          sourceType: "file",
          adapterId: matchedAdapterNames.length === 1 ? Array.from(grouped.keys())[0] : "auto",
          detectedAdapters: matchedAdapterNames,
          confirmLabel: "Confirm & Import",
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
      uiState.preview = null;
      selectedBookIds = new Set();
      recordTombstones(stats.syncedEntryIds, settings);
      recordSyncHistory({
        source: adapterLabel,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined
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
    uiState.warnings = [];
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
            combinedPayloads.push(...payloads);
          }
        } catch (fileErr) {
          errors.push(`${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`);
        }
      }

      if (shouldAbort()) {
        pendingFilePayloads = null;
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
      uiState.warnings = stats.warnings || [];
      uiState.errors = allErrors;

      if (stats.aborted) {
        pendingFilePayloads = null;
        uiState.preview = null;
        selectedBookIds = new Set();
        uiState.statusText = "Import cancelled.";
        uiState.statusLevel = "warning";
        return stats;
      }

      if (isDryRun) {
        const preview = buildPreviewState(stats, {
          sourceType: "file",
          adapterId,
          confirmLabel: "Confirm & Import",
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
      uiState.preview = null;
      selectedBookIds = new Set();
      recordTombstones(stats.syncedEntryIds, settings);
      recordSyncHistory({
        source: adapter.name,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: allErrors.length === 0,
        error: allErrors.length > 0 ? allErrors[0] : undefined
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
    const remotes = registry.getRemoteAdapters().filter((a) => a.isConfigured(settings));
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
    uiState.warnings = collectInsecureHttpWarnings(settings, remotes);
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
        try {
          const fetchResult = await adapter.fetch({
            settings,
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
          errors.push(`${adapter.name}: ${err && err.message ? err.message : String(err)}`);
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
      recordTombstones(stats.syncedEntryIds, settings);
      recordSyncHistory({
        source: `${matchedAdapter.name} (${matchedPayload.book.title || pageTitle})`,
        added: stats.added,
        updated: stats.updated,
        unchanged: stats.unchanged,
        skippedLocalEdit: stats.skippedLocalEdit,
        skippedDeleted: stats.skippedDeleted,
        bookCount: stats.booksProcessed,
        ok: stats.errors.length === 0,
        error: stats.errors.length > 0 ? stats.errors[0] : undefined
      });
      recordSyncedBooks(stats.syncedBooks);
      const timeStr = new Date().toLocaleTimeString();
      const summary = formatStats(`Synced "${matchedPayload.book.title || pageTitle}"`, stats);
      uiState.lastSyncedAt = timeStr;
      uiState.lastSummary = `${summary} · ${timeStr}`;
      uiState.statusText = stats.errors.length > 0 ? "Completed with warnings." : "Sync complete.";
      uiState.statusLevel = stats.errors.length > 0 ? "warning" : "success";
      savePersistedState();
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
        runRemoteSync({ silent: true }).catch((e) => console.error("[Reading Sync]", e));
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
          console.warn(`[Reading Sync] onSettingsChanged failed for ${adapter.id}:`, err);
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
          runRemoteSync({ silent: false, forceToast: true }).catch((e) => console.error("[Reading Sync]", e));
        },
        previewSync() {
          runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) =>
            console.error("[Reading Sync]", e)
          );
        },
        testConnection() {
          testRemoteConnection({ forceToast: true }).catch((e) => console.error("[Reading Sync]", e));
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
            runRemoteSync({ silent: false, forceToast: true }).catch((e) => console.error("[Reading Sync]", e));
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-preview", label: "Reading Sync: Preview Changes" },
          () => {
            openPanel();
            runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) =>
              console.error("[Reading Sync]", e)
            );
          }
        )
      );
      trackDisposer(
        api.App.registerCommandPalette(
          { key: "reading-sync-current-book", label: "Reading Sync: Sync Current Book" },
          () => {
            syncCurrentBook({ forceToast: true }).catch((e) => console.error("[Reading Sync]", e));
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
          hasCompletedManualSync = false;
          selectedBookIds = new Set();
          ignoredBooks = [];
          adapterCursors = {};
          tombstoneSyncIds = [];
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

    if (typeof api.onSettingsChanged === "function") {
      trackDisposer(
        api.onSettingsChanged(() => {
          pendingSettingsPatch = null;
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
        runRemoteSync({ silent: true }).catch((e) => console.error("[Reading Sync]", e));
      }, jitterMs);
    }

    if (typeof api.beforeunload === "function") {
      api.beforeunload(async () => {
        pendingSettingsPatch = null;
        pendingFilePayloads = null;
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
        closePanel();
      });
    }
  }

  return {
    start,
    openPanel,
    closePanel,
    togglePanel,
    cancelActiveSync,
    testRemoteConnection,
    runRemoteSync,
    syncCurrentBook,
    confirmPendingPreview,
    autoDetectAndImportFiles,
    importFilesWithAdapter,
    importFileWithAdapter,
    ignoreBook,
    clearIgnoredBooks,
    resetTombstones,
    getSettings,
    saveQuickSetup,
    navigateToBookPage,
    checkTargetGraphGuard,
    configureSchedule,
    clearTimers,
    formatStats
  };
}

if (typeof module === "object" && module.exports) {
  module.exports = { AUTO_DETECT_ORDER, SETTINGS_SCHEMA, buildSettingsSchema, createRuntime };
} else if (typeof logseq !== "undefined" && typeof logseq.ready === "function") {
  logseq.ready(() => {
    const runtime = createRuntime({
      logseq,
      registry: ReadingSyncRegistry,
      engine: ReadingSyncEngine,
      ui: ReadingSyncUI
    });
    runtime.start();
  }).catch(console.error);
}
