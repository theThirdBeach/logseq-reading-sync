// @ts-check

import model from "../model.js";
import formatter from "../formatter.js";

export const PROP_SYNC_ID = "reading-sync-id";
export const PROP_CONTENT_HASH = "reading-sync-hash";
export const PROP_RENDERED_HASH = "reading-sync-rendered-hash";
export const PROP_ROLE = "reading-sync-role";
export const ROLE_SYNCED_CHILD = "synced-child";
export const DEFAULT_PLUGIN_ID = "logseq-reading-sync";
export const DEFAULT_META_PROP_NAMES = {
  author: "Author",
  year: "Year",
  url: "External URL",
  citation: "Citation",
  status: "Status",
  isbn: "ISBN"
};

export const EDN_KEYWORD_RE = /^:[A-Za-z0-9_.*+!?'-]+(?:\/[A-Za-z0-9_.*+!?'-]+)?$/;
export const ENTITY_KIND_LABELS = new Set(["property", "page", "class"]);
export const INLINE_PROP_RE = /^([A-Za-z0-9_.*+!?'\-\/]+)::\s*(.*)$/;
export const PULL_BLOCK_ATTRS =
  ":db/id :block/uuid :block/title :block/content :block/name :block/properties";
export const PULL_GLOBAL_PREFETCH_ATTRS =
  ":db/id :block/uuid :block/title :block/name :block/properties";
export const PULL_PROP_ATTRS =
  ":db/id :db/ident :block/title :logseq.property/type :db/cardinality :db/valueType :logseq.property/hide?";
export const ABORT_ERROR_CODE = "READING_SYNC_ABORTED";
export const TEMPLATE_POLL_DELAYS_MS = [30, 60, 120];
export const MAX_SAMPLE_NOTES = 3;
export const MAX_SAMPLE_TEXT_LEN = 240;
export const MAX_CREATED_BLOCKS = 500;

/** @type {Record<string, string>} */
export const SOURCE_DISPLAY_NAMES = Object.assign(Object.create(null), {
  grimmory: "Grimmory",
  libby: "Libby",
  kindle: "Kindle",
  kobo: "Kobo",
  readwise: "Readwise",
  kavita: "Kavita",
  wallabag: "Wallabag",
  karakeep: "Karakeep",
  webdav: "WebDAV"
});

export const BARE_PERCENT_RE = /^\d+(?:\.\d+)?%$/;
export const STANDALONE_PAGE_OR_LOC_RE =
  /^(?:(?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\s*[-–—]\s*\d+)?)$/i;
export const CHAPTER_SUFFIX_RE =
  /^(.*?)\s*(?:,\s*|[-–—:]\s*|\s*\()((?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\.\d+)?%)\)?\s*$/i;

/**
 * @param {unknown} key
 * @returns {string}
 */
export function stripLeadingColon(key) {
  return String(key == null ? "" : key).trim().replace(/^:+/, "");
}

/**
 * @param {unknown} key
 * @returns {string | null}
 */
export function toEdnKeyword(key) {
  const stripped = stripLeadingColon(key);
  if (!stripped) return null;
  const kw = `:${stripped}`;
  return EDN_KEYWORD_RE.test(kw) ? kw : null;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function toCamelCase(raw) {
  const cleaned = stripLeadingColon(raw).trim();
  if (!cleaned) return "";
  const parts = cleaned.split(/[-_\s]+/).filter(Boolean);
  if (parts.length <= 1) return cleaned.toLowerCase();
  return parts
    .map((part, idx) => {
      const lower = part.toLowerCase();
      return idx === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join("");
}

/**
 * @param {any} entity
 * @returns {any}
 */
export function getEntityId(entity) {
  if (!entity || typeof entity !== "object") return undefined;
  return entity.id !== undefined ? entity.id : entity["db/id"];
}

/**
 * @param {any} entity
 * @returns {any}
 */
export function getEntityUuid(entity) {
  if (!entity || typeof entity !== "object") return undefined;
  return entity.uuid || entity["block/uuid"];
}

/**
 * @param {any} entity
 * @returns {string}
 */
export function getEntityIdent(entity) {
  if (!entity || typeof entity !== "object") return "";
  return stripLeadingColon(entity.ident || entity["db/ident"] || "");
}

/**
 * @param {any} entity
 * @returns {string}
 */
export function getEntityTitle(entity) {
  if (!entity || typeof entity !== "object") return "";
  return String(
    entity.title || entity["block/title"] || entity.originalName || entity.name || ""
  ).trim();
}

/**
 * @returns {Error & { code?: string }}
 */
export function createAbortError() {
  /** @type {Error & { code?: string }} */
  const err = new Error("Sync cancelled (graph changed or aborted).");
  err.code = ABORT_ERROR_CODE;
  return err;
}

/**
 * @param {any} err
 * @returns {boolean}
 */
export function isAbortError(err) {
  return Boolean(err && err.code === ABORT_ERROR_CODE);
}

/**
 * @param {(() => boolean) | undefined | null} shouldAbort
 */
export function assertNotAborted(shouldAbort) {
  if (typeof shouldAbort === "function" && shouldAbort()) {
    throw createAbortError();
  }
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {unknown} raw
 * @returns {Set<string> | null}
 */
export function toIdSet(raw) {
  if (!raw) return null;
  if (raw instanceof Set) {
    return raw;
  }
  if (Array.isArray(raw)) {
    return new Set(raw.map((v) => String(v == null ? "" : v).trim()).filter(Boolean));
  }
  return null;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeIsbn(raw) {
  if (model && typeof model.normalizeIsbn13 === "function") {
    const normalized = model.normalizeIsbn13(raw);
    if (normalized) return normalized;
  }
  return String(raw == null ? "" : raw)
    .replace(/[^0-9a-zA-Z]/g, "")
    .toUpperCase();
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeWikiLinkText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/\r\n?/g, " ")
    .replace(/\n/g, " ")
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeTemplateValue(raw) {
  return formatter
    .sanitizeImportedText(sanitizeWikiLinkText(raw))
    .replace(/\//g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {unknown} sourceId
 * @returns {string}
 */
export function formatSourceDisplayName(sourceId) {
  const clean = String(sourceId || "").trim();
  if (!clean) return "Unknown";
  const key = clean.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SOURCE_DISPLAY_NAMES, key)) {
    return SOURCE_DISPLAY_NAMES[key];
  }
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * @param {any} book
 * @returns {string}
 */
export function getFirstAuthor(book) {
  if (!book || !Array.isArray(book.authors) || book.authors.length === 0) return "";
  return sanitizeTemplateValue(book.authors[0]);
}

/**
 * @param {unknown} raw
 * @param {number} [maxLen]
 * @returns {string}
 */
export function truncateSampleText(raw, maxLen = MAX_SAMPLE_TEXT_LEN) {
  const str = String(raw == null ? "" : raw);
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * @param {any} stats
 * @param {any} sample
 */
export function pushSampleNote(stats, sample) {
  if (!stats || !Array.isArray(stats.sampleNotes)) return;
  if (stats.sampleNotes.length >= MAX_SAMPLE_NOTES) return;
  stats.sampleNotes.push({
    bookTitle: String(sample.bookTitle || "Untitled"),
    pageName: String(sample.pageName || sample.bookTitle || "Untitled"),
    parentText: truncateSampleText(sample.parentText || ""),
    childText: sample.childText ? truncateSampleText(sample.childText) : null,
    isNewBook: Boolean(sample.isNewBook),
    isUpdate: Boolean(sample.isUpdate)
  });
}

/**
 * @param {any} stats
 * @param {any} info
 */
export function recordCreatedBlock(stats, info) {
  if (!stats) return;
  stats.createdBlocksTotal = (stats.createdBlocksTotal || 0) + 1;
  if (!Array.isArray(stats.createdBlocks)) return;
  if (stats.createdBlocks.length >= MAX_CREATED_BLOCKS) return;
  stats.createdBlocks.push({
    bookTitle: String(info.bookTitle || "Untitled"),
    pageName: String(info.pageName || info.bookTitle || "Untitled"),
    uuid: String(info.uuid || ""),
    syncId: String(info.syncId || ""),
    entryType: String(info.entryType || "HIGHLIGHT")
  });
}

/**
 * @param {any} logseqApi
 * @returns {string}
 */
export function getPluginId(logseqApi) {
  const raw = logseqApi && logseqApi.baseInfo && logseqApi.baseInfo.id;
  return String(raw || DEFAULT_PLUGIN_ID).trim() || DEFAULT_PLUGIN_ID;
}

/**
 * @param {any} logseqApi
 * @returns {Promise<boolean>}
 */
export async function safeCheckIsDbGraph(logseqApi) {
  if (typeof logseqApi?.App?.checkCurrentIsDbGraph === "function") {
    try {
      return Boolean(await logseqApi.App.checkCurrentIsDbGraph());
    } catch (_) {
      return false;
    }
  }
  return false;
}

/**
 * @param {Map<string, Set<string>> | null | undefined} dupTracker
 * @param {string} sid
 * @param {string} blockKey
 */
export function recordSyncIdOccurrence(dupTracker, sid, blockKey) {
  if (!dupTracker || !sid || !blockKey) return;
  let set = dupTracker.get(sid);
  if (!set) {
    set = new Set();
    dupTracker.set(sid, set);
  }
  set.add(blockKey);
}

/**
 * @param {Map<string, Set<string>> | null | undefined} dupTracker
 * @param {any} stats
 */
export function flushSamePageDuplicateWarnings(dupTracker, stats) {
  if (!dupTracker || !stats || !Array.isArray(stats.warnings)) return;
  for (const [sid, set] of dupTracker.entries()) {
    if (set.size > 1) {
      stats.warnings.push(
        `Duplicate blocks (${set.size}) found on page for sync ID ${sid}; reusing first match.`
      );
    }
  }
}

/**
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isNoisyChapterHeading(raw) {
  const clean = String(raw == null ? "" : raw).trim();
  if (!clean) return true;
  return BARE_PERCENT_RE.test(clean) || STANDALONE_PAGE_OR_LOC_RE.test(clean);
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function unwrapOuterParens(raw) {
  const clean = String(raw == null ? "" : raw).trim();
  if (clean.startsWith("(") && clean.endsWith(")")) {
    return clean.slice(1, -1).trim();
  }
  return clean;
}

/**
 * @param {any} entryOrLocator
 * @returns {{ chapter: string; subLocator: string }}
 */
export function splitChapterAndSubLocator(entryOrLocator) {
  const isObj = Boolean(entryOrLocator && typeof entryOrLocator === "object");
  const entryType = isObj ? String(entryOrLocator.entryType || "").trim().toUpperCase() : "";
  const rawLocator = String(
    isObj ? entryOrLocator.locator || "" : entryOrLocator || ""
  ).trim();
  const explicitChapter = isObj ? String(entryOrLocator.chapter || "").trim() : "";

  if (entryType === "BOOK_NOTE" || rawLocator.toLowerCase() === "notebook") {
    return {
      chapter: "Book Notes",
      subLocator: rawLocator && rawLocator.toLowerCase() !== "notebook" ? rawLocator : ""
    };
  }

  if (explicitChapter) {
    if (isNoisyChapterHeading(explicitChapter)) {
      return { chapter: "", subLocator: rawLocator };
    }
    let subLocator = rawLocator;
    if (subLocator && subLocator.toLowerCase().startsWith(explicitChapter.toLowerCase())) {
      const rest = subLocator
        .slice(explicitChapter.length)
        .replace(/^[\s,;:—–\-·|/]+/, "")
        .trim();
      subLocator = unwrapOuterParens(rest);
    }
    return { chapter: explicitChapter, subLocator };
  }

  if (!rawLocator || isNoisyChapterHeading(rawLocator)) {
    return { chapter: "", subLocator: rawLocator };
  }

  const suffixMatch = rawLocator.match(CHAPTER_SUFFIX_RE);
  if (suffixMatch) {
    const prefix = suffixMatch[1].trim();
    const suffix = suffixMatch[2].trim();
    if (prefix && !isNoisyChapterHeading(prefix)) {
      return { chapter: prefix, subLocator: suffix };
    }
  }

  return { chapter: rawLocator, subLocator: "" };
}

/**
 * @param {any} entryOrLocator
 * @returns {string}
 */
export function extractChapterHeading(entryOrLocator) {
  return splitChapterAndSubLocator(entryOrLocator).chapter;
}

export default {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  DEFAULT_PLUGIN_ID,
  DEFAULT_META_PROP_NAMES,
  EDN_KEYWORD_RE,
  ENTITY_KIND_LABELS,
  INLINE_PROP_RE,
  PULL_BLOCK_ATTRS,
  PULL_GLOBAL_PREFETCH_ATTRS,
  PULL_PROP_ATTRS,
  ABORT_ERROR_CODE,
  TEMPLATE_POLL_DELAYS_MS,
  MAX_SAMPLE_NOTES,
  MAX_SAMPLE_TEXT_LEN,
  MAX_CREATED_BLOCKS,
  SOURCE_DISPLAY_NAMES,
  BARE_PERCENT_RE,
  STANDALONE_PAGE_OR_LOC_RE,
  CHAPTER_SUFFIX_RE,
  stripLeadingColon,
  toEdnKeyword,
  toCamelCase,
  getEntityId,
  getEntityUuid,
  getEntityIdent,
  getEntityTitle,
  createAbortError,
  isAbortError,
  assertNotAborted,
  delay,
  toIdSet,
  normalizeIsbn,
  sanitizeWikiLinkText,
  sanitizeTemplateValue,
  formatSourceDisplayName,
  getFirstAuthor,
  truncateSampleText,
  pushSampleNote,
  recordCreatedBlock,
  getPluginId,
  safeCheckIsDbGraph,
  recordSyncIdOccurrence,
  flushSamePageDuplicateWarnings,
  isNoisyChapterHeading,
  unwrapOuterParens,
  splitChapterAndSubLocator,
  extractChapterHeading
};
