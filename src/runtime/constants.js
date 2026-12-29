import model from "../model.js";
import authStore from "../auth-store.js";
import { redactError, detectCorsError } from "../adapters/http.js";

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
const MAX_HISTORY_ENTRIES = 10;
const MAX_MANIFEST_BOOKS = 20;
const MAX_CREATED_BLOCKS = 500;
const UNIFIED_DEFAULT_ACCEPT =
  ".txt,.html,.htm,.csv,.json,.jsonld,.lua,.annot,.xml,.md,.markdown,.mrexpt";
const SECRET_FIELD_KEY_RE = /password|token|apikey|api_key|clientsecret|client_secret|secret/i;

const STARTER_QUERIES = [
  ";; === Logseq Database (DB) Graph Queries ===",
  ";; Reading Sync — All Synced Books (Logseq DB)",
  "{{query (page-tags #Book)}}",
  "",
  ";; Reading Sync — All Synced Quotes (Logseq DB, when using #Quote style)",
  "{{query (and #Quote (property :Source))}}",
  "",
  ";; Reading Sync — Synced Books via Datalog (Logseq DB)",
  "#+BEGIN_QUERY",
  '{:title "All Synced Books (Logseq DB)"',
  " :query [:find (pull ?p [*])",
  "         :where",
  "         [?p :block/tags ?t]",
  '         [?t :block/title "Book"]]}',
  "#+END_QUERY",
  "",
  ";; === Logseq Markdown Graph Queries ===",
  ";; Reading Sync — All Synced Books (Logseq Markdown)",
  '{{query (page-property :tags "Book")}}',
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
  "#+END_QUERY"
].join("\n");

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

function isSessionExpiredError(err) {
  return Boolean(err && (err.code === "SESSION_EXPIRED" || err.sessionExpired === true));
}

function normalizeBookId(raw) {
  return String(raw == null ? "" : raw).trim();
}

function normalizeIsbnValue(raw) {
  if (model && typeof model.normalizeIsbn13 === "function") {
    const normalized = model.normalizeIsbn13(raw);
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

function appendAll(target, source) {
  if (!Array.isArray(target) || !Array.isArray(source)) return;
  for (let i = 0; i < source.length; i++) {
    target.push(source[i]);
  }
}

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

export {
  TOMBSTONES_KEY_PREFIX,
  STORAGE_KEY_PREFIX,
  ACTIVE_TAB_STORAGE_KEY,
  MAX_HISTORY_ENTRIES,
  MAX_TOMBSTONES,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_BATCH_BYTES,
  MAX_MANIFEST_BOOKS,
  MAX_CREATED_BLOCKS,
  MIN_AUTO_SYNC_MINUTES,
  MAX_AUTO_SYNC_MINUTES,
  MAX_BACKOFF_MULTIPLIER,
  STARTUP_JITTER_MIN_MS,
  STARTUP_JITTER_MAX_MS,
  SETTINGS_DEBOUNCE_MS,
  SESSION_ONLY_TRUST_NOTE,
  DEFAULT_PERSIST_TRUST_NOTE,
  UNIFIED_DEFAULT_ACCEPT,
  AUTO_DETECT_ORDER,
  NON_HIGHLIGHT_EXTENSIONS,
  SECRET_FIELD_KEY_RE,
  STARTER_QUERIES,
  getSafeLocalStorage,
  getUtf8ByteLength,
  createAbortControllerSafe,
  isAbortError,
  isSessionExpiredError,
  normalizeBookId,
  normalizeIsbnValue,
  unwrapPropValue,
  findPagePropValue,
  formatBookTitlesHint,
  getOrderedFileAdapters,
  appendAll,
  safeLogError,
  safeLogWarn,
  formatErrorWithCorsHint,
  formatStats
};
