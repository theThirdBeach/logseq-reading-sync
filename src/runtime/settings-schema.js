import registry from "../adapters/registry.js";
import model from "../model.js";
import {
  NON_HIGHLIGHT_EXTENSIONS,
  SECRET_FIELD_KEY_RE,
  UNIFIED_DEFAULT_ACCEPT,
  getOrderedFileAdapters
} from "./constants.js";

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

const ADVANCED_SETTING_KEYS = new Set([
  "targetGraph",
  "allowInsecureHttp",
  "bookPageTitleTemplate",
  "pageTitleCollisionPolicy",
  "collisionSuffix",
  "includeSourceLink",
  "syncSectionHeading",
  "insertAt",
  "processedProperty",
  "colorTagMap"
]);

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
        "Pattern for new book page names. Supports {{title}}, {{author}}, {{year}}, and {{source}} (for example, '{{title}} (Book)' or 'Reading/{{title}}'). In Logseq Database graphs, do not use your Book tag name as a folder prefix (avoid 'Book/{{title}}' when Book tag is 'Book')."
    },
    {
      key: "pageTitleCollisionPolicy",
      type: "enum",
      default: "disambiguate",
      enumChoices: ["disambiguate", "attach", "namespace"],
      enumPicker: "select",
      title: "When a book shares a name with an existing note page",
      description:
        "Choose what happens if a book title matches a non-book page like 'Flow'. 'disambiguate' creates a separate book page (e.g., 'Flow (Book)'). 'attach' adds highlights to the existing page. 'namespace' creates a namespaced page ('Reading/Flow' or 'Books/Flow'; avoid matching your Book tag name in Database graphs)."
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
    },
    {
      key: "showAdvancedSettings",
      type: "boolean",
      default: false,
      title: "Show advanced settings",
      description:
        "Reveal optional property mappings, custom page-title templates, per-reader bookmark toggles, and network overrides."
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
    },
    {
      key: "createMissingColorTags",
      type: "boolean",
      default: false,
      title: "Create missing highlight color tags",
      description: "When off, highlight color tags in colorTagMap must already exist in your Database graph. Turn on to create missing color tags automatically."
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

function buildSettingsSchema(activeRegistry, opts = {}) {
  if (opts && opts.showAdvanced === false) {
    const autoSyncItems = buildAutoSyncSafetySchema().filter(
      (item) => !ADVANCED_SETTING_KEYS.has(item.key)
    );
    const noteLayoutItems = buildNoteLayoutSchema().filter(
      (item) => !ADVANCED_SETTING_KEYS.has(item.key)
    );
    return [...autoSyncItems, ...noteLayoutItems];
  }

  const seenKeys = new Set();
  const remoteAdapters =
    activeRegistry && typeof activeRegistry.getRemoteAdapters === "function"
      ? activeRegistry.getRemoteAdapters()
      : [];
  const fileAdapters =
    activeRegistry && typeof activeRegistry.getFileAdapters === "function"
      ? activeRegistry.getFileAdapters()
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

const SETTINGS_SCHEMA = buildSettingsSchema(registry);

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

function checkInsecureHttp(url) {
  if (model && typeof model.isInsecureHttpUrl === "function") {
    return model.isInsecureHttpUrl(url);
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

function getUnifiedAcceptString(activeRegistry, selectedSource) {
  const src = String(selectedSource || "auto").trim() || "auto";
  const files = getOrderedFileAdapters(activeRegistry);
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

function getImportGuideForSource(activeRegistry, selectedSource) {
  const src = String(selectedSource || "auto").trim() || "auto";
  const files = getOrderedFileAdapters(activeRegistry);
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

function formatSupportedAppsList(activeRegistry) {
  const files = getOrderedFileAdapters(activeRegistry);
  const names = files.map((a) => a && a.name).filter(Boolean);
  if (names.length === 0) return "Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, Readwise CSV";
  return names.join(", ");
}

export {
  buildAutoSyncSafetySchema,
  buildNoteLayoutSchema,
  buildPropertyMappingSchema,
  buildSettingsSchema,
  SETTINGS_SCHEMA,
  filterFolderFiles,
  isNonHighlightFileName,
  extractConnectionLabel,
  formatConfirmActionLabel,
  computeAutoSyncNotice,
  buildNonSecretSettingsPatch,
  checkInsecureHttp,
  computeSettingsHash,
  collectInsecureHttpWarnings,
  getUnifiedAcceptString,
  getImportGuideForSource,
  formatSupportedAppsList
};
