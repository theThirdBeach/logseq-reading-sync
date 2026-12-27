import model from "./model.js";
import formatter from "./formatter.js";
import { createGraphWriter } from "./graph-writer.js";

const PROP_SYNC_ID = "reading-sync-id";
const PROP_CONTENT_HASH = "reading-sync-hash";
const PROP_RENDERED_HASH = "reading-sync-rendered-hash";
const PROP_ROLE = "reading-sync-role";
const ROLE_SYNCED_CHILD = "synced-child";
const DEFAULT_PLUGIN_ID = "logseq-reading-sync";
const DEFAULT_META_PROP_NAMES = {
  author: "Author",
  year: "Year",
  url: "External URL",
  citation: "Citation",
  status: "Status",
  isbn: "ISBN"
};

const EDN_KEYWORD_RE = /^:[A-Za-z0-9_.*+!?'-]+(?:\/[A-Za-z0-9_.*+!?'-]+)?$/;
const ENTITY_KIND_LABELS = new Set(["property", "page", "class"]);
const INLINE_PROP_RE = /^([A-Za-z0-9_.*+!?'\-\/]+)::\s*(.*)$/;
const PULL_BLOCK_ATTRS = ":db/id :block/uuid :block/title :block/content :block/name :block/properties";
const PULL_GLOBAL_PREFETCH_ATTRS = ":db/id :block/uuid :block/title :block/name :block/properties";
const PULL_PROP_ATTRS =
  ":db/id :db/ident :block/title :logseq.property/type :db/cardinality :db/valueType :logseq.property/hide?";
const ABORT_ERROR_CODE = "READING_SYNC_ABORTED";
const TEMPLATE_POLL_DELAYS_MS = [30, 60, 120];
const MAX_SAMPLE_NOTES = 3;
const MAX_SAMPLE_TEXT_LEN = 240;
const MAX_CREATED_BLOCKS = 500;

const BLOCKED_TOP_LEVEL_METHODS = new Set([
  "updateSettings",
  "useSettingsSchema"
]);
const ALLOWED_TOP_LEVEL_PROPS = new Set([
  "baseInfo",
  "settings",
  "Editor",
  "App",
  "DB"
]);
const ALLOWED_EDITOR_METHODS = new Set([
  "getPage",
  "getAllPages",
  "getPageBlocksTree",
  "getPageProperties",
  "getBlock",
  "getBlockProperties",
  "getAllTags",
  "getAllProperties",
  "getProperty",
  "getCurrentPage",
  "getCurrentBlock",
  "getSelectedBlocks",
  "isPageBlock",
  "checkCurrentIsDbGraph"
]);
const ALLOWED_APP_METHODS = new Set([
  "getCurrentGraph",
  "getUserConfigs",
  "getCurrentThemeMode",
  "checkCurrentIsDbGraph",
  "getInfo"
]);
const ALLOWED_DB_METHODS = new Set([
  "datascriptQuery",
  "q",
  "customQuery"
]);

function wrapReadOnlyNamespace(ns, allowedSet, prefix) {
  if (!ns || (typeof ns !== "object" && typeof ns !== "function")) {
    return ns;
  }
  return new Proxy(ns, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        if (prop === "then" && !allowedSet.has(prop)) {
          return undefined;
        }
        if (!allowedSet.has(prop)) {
          const fullName = prefix ? `${prefix}.${prop}` : prop;
          return function () {
            throw new Error(`Blocked write attempt during preview: ${fullName}`);
          };
        }
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

function createReadOnlyLogseqProxy(logseqApi) {
  if (!logseqApi || (typeof logseqApi !== "object" && typeof logseqApi !== "function")) {
    return logseqApi;
  }
  const namespaceConfigs = {
    Editor: ALLOWED_EDITOR_METHODS,
    App: ALLOWED_APP_METHODS,
    DB: ALLOWED_DB_METHODS
  };
  const namespaceProxies = new Map();
  return new Proxy(logseqApi, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        if (prop === "then") {
          return undefined;
        }
        if (BLOCKED_TOP_LEVEL_METHODS.has(prop)) {
          return function () {
            throw new Error(`Blocked write attempt during preview: ${prop}`);
          };
        }
        if (Object.prototype.hasOwnProperty.call(namespaceConfigs, prop)) {
          const sub = Reflect.get(target, prop, target);
          if (!sub || (typeof sub !== "object" && typeof sub !== "function")) {
            return sub;
          }
          const cached = namespaceProxies.get(prop);
          if (!cached || cached.raw !== sub) {
            namespaceProxies.set(prop, {
              raw: sub,
              proxy: wrapReadOnlyNamespace(sub, namespaceConfigs[prop], prop)
            });
          }
          return namespaceProxies.get(prop).proxy;
        }
        if (!ALLOWED_TOP_LEVEL_PROPS.has(prop)) {
          return function () {
            throw new Error(`Blocked write attempt during preview: ${String(prop)}`);
          };
        }
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

function truncateSampleText(raw, maxLen = MAX_SAMPLE_TEXT_LEN) {
  const str = String(raw == null ? "" : raw);
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen - 1).trimEnd()}…`;
}

function pushSampleNote(stats, sample) {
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

function recordCreatedBlock(stats, info) {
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
const SOURCE_DISPLAY_NAMES = Object.assign(Object.create(null), {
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

function sanitizeWikiLinkText(raw) {
  return String(raw == null ? "" : raw)
    .replace(/\r\n?/g, " ")
    .replace(/\n/g, " ")
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeTemplateValue(raw) {
  return formatter
    .sanitizeImportedText(sanitizeWikiLinkText(raw))
    .replace(/\//g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

function toCamelCase(raw) {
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

function normalizeIsbn(raw) {
  if (model && typeof model.normalizeIsbn13 === "function") {
    const normalized = model.normalizeIsbn13(raw);
    if (normalized) return normalized;
  }
  return String(raw == null ? "" : raw)
    .replace(/[^0-9a-zA-Z]/g, "")
    .toUpperCase();
}

function toIdSet(raw) {
  if (!raw) return null;
  if (raw instanceof Set) {
    return raw;
  }
  if (Array.isArray(raw)) {
    return new Set(raw.map((v) => String(v == null ? "" : v).trim()).filter(Boolean));
  }
  return null;
}

function formatSourceDisplayName(sourceId) {
  const clean = String(sourceId || "").trim();
  if (!clean) return "Unknown";
  const key = clean.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SOURCE_DISPLAY_NAMES, key)) {
    return SOURCE_DISPLAY_NAMES[key];
  }
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function getFirstAuthor(book) {
  if (!book || !Array.isArray(book.authors) || book.authors.length === 0) return "";
  return sanitizeTemplateValue(book.authors[0]);
}

function renderBookPageTitle(book, settings) {
  const rawTemplate =
    sanitizeWikiLinkText((settings && settings.bookPageTitleTemplate) || "{{title}}") || "{{title}}";
  const values = Object.assign(Object.create(null), {
    title: sanitizeTemplateValue(book && book.title) || "Untitled Book",
    author: getFirstAuthor(book),
    year: sanitizeTemplateValue(book && book.year),
    source: sanitizeTemplateValue(
      (book && (book.sourceName || formatSourceDisplayName(book.sourceId))) || ""
    )
  });
  let rendered = rawTemplate.replace(/\{\{\s*(title|author|year|source)\s*\}\}/gi, (_, key) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : "";
  });
  rendered = rendered
    .replace(/\/{2,}/g, "/")
    .replace(/\(\s*(?:[,;:\-–—/|]\s*)+/g, "(")
    .replace(/(?:\s*[,;:\-–—/|])+\s*\)/g, ")")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+[-–—/|:]\s+(?=[-–—/|:]\s)/g, " ")
    .replace(/^\s*[,;:\-–—/|]+\s*/, "")
    .replace(/\s*[,;:\-–—/|]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return rendered || values.title;
}

function buildDisambiguationCandidates(baseTitle, book, opts = {}) {
  const candidates = [];
  const seen = new Set();
  const push = (t) => {
    const clean = String(t || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  if (opts.namespaceFirst && !/^Books\//i.test(baseTitle)) {
    push(`Books/${baseTitle}`);
  }
  if (opts.collisionSuffix) {
    const suffix = sanitizeTemplateValue(opts.collisionSuffix) || "Book";
    push(`${baseTitle} (${suffix})`);
  }
  const firstAuthor = getFirstAuthor(book);
  const year = sanitizeTemplateValue(book && book.year);
  const sourceName = sanitizeTemplateValue(
    (book && (book.sourceName || formatSourceDisplayName(book.sourceId))) || ""
  );

  if (firstAuthor) push(`${baseTitle} (${firstAuthor})`);
  if (firstAuthor && year) push(`${baseTitle} (${firstAuthor}, ${year})`);
  if (year) push(`${baseTitle} (${year})`);
  if (sourceName) push(`${baseTitle} (${sourceName})`);
  return candidates;
}

function isSameBookIdentity(bookA, bookB) {
  if (!bookA || !bookB) return false;
  if (bookA.externalBookId && bookB.externalBookId && bookA.externalBookId === bookB.externalBookId) {
    return true;
  }
  const isbnA = normalizeIsbn(bookA.isbn);
  const isbnB = normalizeIsbn(bookB.isbn);
  if (isbnA && isbnB && isbnA === isbnB) {
    return true;
  }
  return false;
}

function planBatchBookTitles(payloads, settings) {
  const plans = new Map();
  const activeItems = [];
  for (let i = 0; i < payloads.length; i++) {
    const payload = payloads[i];
    if (!payload || !payload.book) continue;
    const entries = filterAndDedupeEntries(payload.entries, settings);
    if (entries.length === 0) continue;
    const baseTitle = renderBookPageTitle(payload.book, settings);
    activeItems.push({ index: i, book: payload.book, baseTitle });
  }

  // Group active books by rendered base title (case-insensitive)
  const groups = new Map();
  for (const item of activeItems) {
    const key = item.baseTitle.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const reservedLower = new Set();
  for (const item of activeItems) {
    const group = groups.get(item.baseTitle.toLowerCase());
    const distinctBooks = [];
    for (const member of group) {
      if (!distinctBooks.some((b) => isSameBookIdentity(b, member.book))) {
        distinctBooks.push(member.book);
      }
    }
    if (distinctBooks.length <= 1) {
      reservedLower.add(item.baseTitle.toLowerCase());
      plans.set(item.index, {
        baseTitle: item.baseTitle,
        targetTitle: item.baseTitle,
        disambiguated: false,
        pageCollision: null,
        reason: ""
      });
    }
  }

  // Disambiguate ALL distinct books in colliding title groups
  for (const group of groups.values()) {
    const distinctBooks = [];
    for (const member of group) {
      if (!distinctBooks.some((b) => isSameBookIdentity(b, member.book))) {
        distinctBooks.push(member.book);
      }
    }
    if (distinctBooks.length <= 1) continue;

    const assignedByIdentity = [];
    for (const item of group) {
      const existingAssign = assignedByIdentity.find((a) => isSameBookIdentity(a.book, item.book));
      if (existingAssign) {
        plans.set(item.index, { ...existingAssign.plan });
        continue;
      }

      const candidates = buildDisambiguationCandidates(item.baseTitle, item.book);
      let chosen = candidates.find((c) => !reservedLower.has(c.toLowerCase())) || "";
      if (!chosen) {
        let n = 2;
        while (reservedLower.has(`${item.baseTitle} (${n})`.toLowerCase())) n++;
        chosen = `${item.baseTitle} (${n})`;
      }
      reservedLower.add(chosen.toLowerCase());
      const plan = {
        baseTitle: item.baseTitle,
        targetTitle: chosen,
        disambiguated: true,
        pageCollision: "same-title",
        reason: `Saved "${item.baseTitle}" as "${chosen}" because multiple books in this sync share the same title.`
      };
      assignedByIdentity.push({ book: item.book, plan });
      plans.set(item.index, plan);
    }
  }

  return plans;
}

function createAbortError() {
  const err = new Error("Sync cancelled (graph changed or aborted).");
  err.code = ABORT_ERROR_CODE;
  return err;
}

function isAbortError(err) {
  return Boolean(err && err.code === ABORT_ERROR_CODE);
}

function assertNotAborted(shouldAbort) {
  if (typeof shouldAbort === "function" && shouldAbort()) {
    throw createAbortError();
  }
}

function recordSyncIdOccurrence(dupTracker, sid, blockKey) {
  if (!dupTracker || !sid || !blockKey) return;
  let set = dupTracker.get(sid);
  if (!set) {
    set = new Set();
    dupTracker.set(sid, set);
  }
  set.add(blockKey);
}

function flushSamePageDuplicateWarnings(dupTracker, stats) {
  if (!dupTracker || !stats || !Array.isArray(stats.warnings)) return;
  for (const [sid, set] of dupTracker.entries()) {
    if (set.size > 1) {
      stats.warnings.push(
        `Duplicate blocks (${set.size}) found on page for sync ID ${sid}; reusing first match.`
      );
    }
  }
}

const BARE_PERCENT_RE = /^\d+(?:\.\d+)?%$/;
const STANDALONE_PAGE_OR_LOC_RE =
  /^(?:(?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\s*[-–—]\s*\d+)?)$/i;
const CHAPTER_SUFFIX_RE =
  /^(.*?)\s*(?:,\s*|[-–—:]\s*|\s*\()((?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\.\d+)?%)\)?\s*$/i;

function isNoisyChapterHeading(raw) {
  const clean = String(raw == null ? "" : raw).trim();
  if (!clean) return true;
  return BARE_PERCENT_RE.test(clean) || STANDALONE_PAGE_OR_LOC_RE.test(clean);
}

function unwrapOuterParens(raw) {
  const clean = String(raw == null ? "" : raw).trim();
  if (clean.startsWith("(") && clean.endsWith(")")) {
    return clean.slice(1, -1).trim();
  }
  return clean;
}

function splitChapterAndSubLocator(entryOrLocator) {
  const isObj = Boolean(entryOrLocator && typeof entryOrLocator === "object");
  const entryType = isObj ? String(entryOrLocator.entryType || "").trim().toUpperCase() : "";
  const rawLocator = String(isObj ? entryOrLocator.locator || "" : entryOrLocator || "").trim();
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

function extractChapterHeading(entryOrLocator) {
  return splitChapterAndSubLocator(entryOrLocator).chapter;
}

function stripLeadingColon(key) {
  return String(key == null ? "" : key).trim().replace(/^:+/, "");
}

function toEdnKeyword(key) {
  const stripped = stripLeadingColon(key);
  if (!stripped) return null;
  const kw = `:${stripped}`;
  return EDN_KEYWORD_RE.test(kw) ? kw : null;
}

function getEntityId(entity) {
  if (!entity || typeof entity !== "object") return undefined;
  return entity.id !== undefined ? entity.id : entity["db/id"];
}

function getEntityUuid(entity) {
  if (!entity || typeof entity !== "object") return undefined;
  return entity.uuid || entity["block/uuid"];
}

function getEntityIdent(entity) {
  if (!entity || typeof entity !== "object") return "";
  return stripLeadingColon(entity.ident || entity["db/ident"] || "");
}

function getEntityTitle(entity) {
  if (!entity || typeof entity !== "object") return "";
  return String(entity.title || entity["block/title"] || entity.originalName || entity.name || "").trim();
}

function normalizeSchemaEntity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { ...raw };
  if (out.id == null && out["db/id"] != null) out.id = out["db/id"];
  if (out.uuid == null && out["block/uuid"] != null) out.uuid = out["block/uuid"];
  if (out.ident == null && out["db/ident"] != null) {
    out.ident = stripLeadingColon(out["db/ident"]);
  } else if (typeof out.ident === "string") {
    out.ident = stripLeadingColon(out.ident);
  }
  if (out.title == null && out["block/title"] != null) out.title = out["block/title"];
  if (out.name == null && out["block/name"] != null) out.name = out["block/name"];
  return out;
}

function extractPropString(val, depth = 0) {
  if (val === undefined || val === null || depth > 5) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    return val
      .map((item) => extractPropString(item, depth + 1))
      .filter((s) => s !== "")
      .join(", ");
  }
  if (typeof val === "object") {
    if (val.title !== undefined && val.title !== null) {
      return extractPropString(val.title, depth + 1);
    }
    if (val["block/title"] !== undefined && val["block/title"] !== null) {
      return extractPropString(val["block/title"], depth + 1);
    }
    if (val.content !== undefined && val.content !== null) {
      return extractPropString(val.content, depth + 1);
    }
    return "";
  }
  return "";
}

function extractKeywordIdent(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return stripLeadingColon(val).toLowerCase();
  if (typeof val === "object") {
    const inner =
      val["db/ident"] !== undefined
        ? val["db/ident"]
        : val.ident !== undefined
          ? val.ident
          : val.title !== undefined
            ? val.title
            : val["block/title"];
    if (inner !== undefined && inner !== null) {
      return stripLeadingColon(String(inner)).toLowerCase();
    }
  }
  return "";
}

function isDbRefProperty(prop) {
  if (!prop || typeof prop !== "object") return false;
  const nested = prop.properties && typeof prop.properties === "object" ? prop.properties : {};
  const vt = extractKeywordIdent(
    prop["db/valueType"] !== undefined
      ? prop["db/valueType"]
      : nested["db/valueType"] !== undefined
        ? nested["db/valueType"]
        : prop.valueType
  );
  if (vt === "db.type/ref") return true;

  const propType = extractKeywordIdent(
    prop["logseq.property/type"] !== undefined
      ? prop["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (propType === "default" && (!vt || vt === "db.type/ref")) return true;
  return false;
}

function isNodeProperty(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return false;
  const nested = propEntity.properties && typeof propEntity.properties === "object" ? propEntity.properties : {};

  const explicitPropType = extractKeywordIdent(
    propEntity["logseq.property/type"] !== undefined
      ? propEntity["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (explicitPropType) {
    return explicitPropType === "node" || explicitPropType.endsWith("/node");
  }

  const fallbackType = extractKeywordIdent(propEntity.type);
  if (!fallbackType || ENTITY_KIND_LABELS.has(fallbackType)) {
    return false;
  }
  return fallbackType === "node" || fallbackType.endsWith("/node");
}

function isManyCardinality(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return false;
  const nested = propEntity.properties && typeof propEntity.properties === "object" ? propEntity.properties : {};
  const rawCard =
    propEntity["db/cardinality"] !== undefined
      ? propEntity["db/cardinality"]
      : nested["db/cardinality"] !== undefined
        ? nested["db/cardinality"]
        : propEntity["logseq.property/cardinality"] !== undefined
          ? propEntity["logseq.property/cardinality"]
          : nested["logseq.property/cardinality"] !== undefined
            ? nested["logseq.property/cardinality"]
            : propEntity.cardinality;
  const card = extractKeywordIdent(rawCard);
  return card === "many" || card.endsWith("/many");
}

function getPropertyKey(propEntity, fallbackName) {
  const ident = getEntityIdent(propEntity);
  if (ident) return ident;
  if (propEntity && propEntity.name) return stripLeadingColon(propEntity.name);
  const title = getEntityTitle(propEntity);
  if (title) return title;
  return fallbackName;
}

function matchEntityScore(item, targetLower, mode, preferPluginId) {
  if (!item || typeof item !== "object") return null;
  const ident = getEntityIdent(item).toLowerCase();
  const identSuffix = ident.includes("/") ? ident.split("/").pop() : ident;
  const title = getEntityTitle(item).toLowerCase();
  const name = String(item.name || item["block/name"] || "").trim().toLowerCase();
  const orig = String(item.originalName || "").trim().toLowerCase();

  const exactMatch =
    ident === targetLower ||
    title === targetLower ||
    name === targetLower ||
    orig === targetLower;
  const suffixMatch = identSuffix === targetLower;

  if (!exactMatch && !suffixMatch) return null;

  let tier = 99;
  if (mode === "tag") {
    if (ident.startsWith("user.class/")) tier = 1;
    else if (ident.startsWith("logseq.class/")) tier = 2;
    else tier = 3;
  } else if (preferPluginId) {
    const preferredPrefix = `plugin.property.${String(preferPluginId).toLowerCase()}/`;
    if (ident.startsWith(preferredPrefix)) tier = 1;
    else if (ident === targetLower) tier = 2;
    else if (ident.startsWith("logseq.property")) tier = 3;
    else if (ident.startsWith("user.property/")) tier = 4;
    else tier = 5;
  } else {
    if (ident.startsWith("user.property/") || ident.startsWith("user.class/")) tier = 1;
    else if (ident.startsWith("logseq.property") || ident.startsWith("logseq.class/")) tier = 2;
    else if (ident.startsWith("plugin.property.")) tier = 3;
    else tier = 4;
  }

  return { tier, exactPenalty: exactMatch ? 0 : 1 };
}

function findBestByRank(entities, targetName, mode, preferPluginId) {
  const target = stripLeadingColon(targetName).toLowerCase();
  if (!target || !Array.isArray(entities)) return null;

  let bestItem = null;
  let bestScore = null;

  for (const item of entities) {
    const score = matchEntityScore(item, target, mode, preferPluginId);
    if (!score) continue;
    if (
      !bestScore ||
      score.tier < bestScore.tier ||
      (score.tier === bestScore.tier && score.exactPenalty < bestScore.exactPenalty)
    ) {
      bestScore = score;
      bestItem = item;
    }
  }
  return bestItem;
}

function findBestProperty(props, targetName, preferPluginId) {
  return findBestByRank(props, targetName, "property", preferPluginId);
}

function findBestTag(tags, targetName) {
  return findBestByRank(tags, targetName, "tag", null);
}

function findByName(entities, targetName) {
  return findBestByRank(entities, targetName, "default", null);
}

function buildCandidateKeys(propEntity, fallbackName) {
  const keys = [];
  const seen = new Set();
  const pushKey = (raw) => {
    if (!raw) return;
    const str = String(raw).trim();
    const stripped = stripLeadingColon(str);
    const camel = toCamelCase(stripped);
    for (const variant of [
      str,
      stripped,
      stripped ? `:${stripped}` : "",
      stripped.toLowerCase(),
      camel
    ]) {
      if (variant && !seen.has(variant)) {
        seen.add(variant);
        keys.push(variant);
      }
    }
  };

  if (propEntity) {
    if (typeof propEntity === "string") {
      pushKey(propEntity);
    } else {
      pushKey(propEntity.ident);
      pushKey(propEntity["db/ident"]);
      pushKey(propEntity.name);
      pushKey(propEntity.title);
      pushKey(propEntity["block/title"]);
    }
  }
  pushKey(fallbackName);
  return keys;
}

function hasNonEmptyPropValue(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

function readPropValue(props, propEntity, fallbackName) {
  if (!props || typeof props !== "object") return undefined;
  const keys = buildCandidateKeys(propEntity, fallbackName);
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(props, k) && hasNonEmptyPropValue(props[k])) {
      return props[k];
    }
  }
  return undefined;
}

function isTruthyPropValue(val) {
  if (val === undefined || val === null) return false;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const str = extractPropString(val).toLowerCase();
  if (!str) return false;
  if (str === "false" || str === "0" || str === "no") return false;
  return str === "true" || str === "1" || str === "yes";
}

function parseInlineProperties(text) {
  const props = Object.create(null);
  if (!text) return props;
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (m) {
      const key = m[1].trim();
      const val = m[2].trim();
      props[key] = val;
      props[key.toLowerCase()] = val;
    }
  }
  return props;
}

function mergeNonEmptyProps(...sources) {
  const out = Object.create(null);
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const [k, v] of Object.entries(src)) {
      if (hasNonEmptyPropValue(v)) {
        out[k] = v;
      }
    }
  }
  return out;
}

function preserveForeignInlineProps(existingRawText, nextContent) {
  const nextStr = String(nextContent == null ? "" : nextContent).replace(/\r\n/g, "\n");
  if (!existingRawText) return nextStr;

  const existingNextKeys = new Set();
  for (const line of nextStr.split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (m) existingNextKeys.add(m[1].trim().toLowerCase());
  }

  const preserved = [];
  for (const line of String(existingRawText).replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (!m) continue;
    const keyLower = m[1].trim().toLowerCase();
    if (keyLower.startsWith("reading-sync-")) continue;
    if (existingNextKeys.has(keyLower)) continue;
    existingNextKeys.add(keyLower);
    preserved.push(line);
  }

  if (preserved.length === 0) return nextStr;
  return nextStr ? `${nextStr}\n${preserved.join("\n")}` : preserved.join("\n");
}

function buildMdBlockWithForeignAndTracking(baseBody, existingRawText, trackingProps) {
  const withForeign = preserveForeignInlineProps(existingRawText, baseBody);
  const effectiveRenderedHash = model.stableHash(
    formatter.normalizeBlockTextForCompare(withForeign)
  );
  const lines = [];
  if (withForeign) lines.push(withForeign);
  for (const [k, v] of Object.entries({
    ...trackingProps,
    [PROP_RENDERED_HASH]: effectiveRenderedHash
  })) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      lines.push(`${k}:: ${v}`);
    }
  }
  return {
    content: lines.join("\n"),
    renderedHash: effectiveRenderedHash
  };
}

function getBlockPropsMerged(block) {
  const fromTextValues =
    block && block.propertiesTextValues && typeof block.propertiesTextValues === "object"
      ? block.propertiesTextValues
      : null;
  const fromObj = block && block.properties && typeof block.properties === "object" ? block.properties : null;
  const fromText = parseInlineProperties(block && (block.content || block.title || block["block/title"] || ""));
  return mergeNonEmptyProps(fromText, fromTextValues, fromObj);
}

function getBlockRawText(block, isDbGraph) {
  if (!block) return "";
  if (isDbGraph) {
    if (typeof block.title === "string" && block.title.length > 0) return block.title;
    if (typeof block["block/title"] === "string" && block["block/title"].length > 0) return block["block/title"];
    if (typeof block.content === "string" && block.content.length > 0) return block.content;
    if (typeof block["block/content"] === "string" && block["block/content"].length > 0) return block["block/content"];
    return "";
  }
  if (typeof block.content === "string" && block.content.length > 0) return block.content;
  if (typeof block.title === "string" && block.title.length > 0) return block.title;
  if (typeof block["block/title"] === "string") return block["block/title"];
  return "";
}

function parseColorTagMap(raw) {
  const map = Object.create(null);
  if (!raw || typeof raw !== "string") return map;
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const color = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const tag = trimmed.slice(eqIdx + 1).trim().replace(/^#+/, "").trim();
    if (color && tag) {
      map[color] = tag;
    }
  }
  return map;
}

function getPluginId(logseqApi) {
  const raw = logseqApi && logseqApi.baseInfo && logseqApi.baseInfo.id;
  return String(raw || DEFAULT_PLUGIN_ID).trim() || DEFAULT_PLUGIN_ID;
}

async function safeCheckIsDbGraph(logseqApi) {
  if (typeof logseqApi?.App?.checkCurrentIsDbGraph === "function") {
    try {
      return Boolean(await logseqApi.App.checkCurrentIsDbGraph());
    } catch (_) {
      return false;
    }
  }
  return false;
}

async function queryAllDbProperties(logseqApi) {
  if (typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?p [${PULL_PROP_ATTRS}]) :where [?p :block/tags :logseq.class/Property]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query);
      if (Array.isArray(res) && res.length > 0) {
        const normalized = res
          .map((row) => normalizeSchemaEntity(Array.isArray(row) ? row[0] : row))
          .filter(Boolean);
        if (normalized.length > 0) {
          return normalized;
        }
      }
    } catch (_) {
      // Fallback to Editor.getAllProperties()
    }
  }
  if (typeof logseqApi?.Editor?.getAllProperties === "function") {
    try {
      const all = (await logseqApi.Editor.getAllProperties()) || [];
      return all.map(normalizeSchemaEntity).filter(Boolean);
    } catch (_) {
      return [];
    }
  }
  return [];
}

async function queryPropertyByIdent(logseqApi, ident) {
  const kw = toEdnKeyword(ident);
  if (kw && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?p [${PULL_PROP_ATTRS}]) :where [?p :db/ident ${kw}]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query);
      if (Array.isArray(res) && res.length > 0 && res[0] && res[0][0]) {
        return normalizeSchemaEntity(res[0][0]);
      }
    } catch (_) {
      // Fall through to getProperty
    }
  }
  if (typeof logseqApi?.Editor?.getProperty === "function") {
    const key = stripLeadingColon(ident);
    try {
      const found = await logseqApi.Editor.getProperty(key);
      if (found) return normalizeSchemaEntity(found);
    } catch (_) {
      return null;
    }
  }
  return null;
}

async function resolveUpsertedProperty(logseqApi, name, upsertResult, schema, preferPluginId) {
  const returnedObj =
    upsertResult && typeof upsertResult === "object" ? normalizeSchemaEntity(upsertResult) : null;
  const returnedId = returnedObj
    ? getEntityId(returnedObj)
    : typeof upsertResult === "number" || (typeof upsertResult === "string" && upsertResult.trim() !== "")
      ? upsertResult
      : undefined;
  const returnedUuid = returnedObj ? getEntityUuid(returnedObj) : undefined;

  const findMatch = (list) => {
    if (!Array.isArray(list) || list.length === 0) return null;
    if (returnedId !== undefined || returnedUuid !== undefined) {
      const byId = list.find((p) => {
        const pid = getEntityId(p);
        const puuid = getEntityUuid(p);
        return (
          (returnedId !== undefined && pid !== undefined && String(pid) === String(returnedId)) ||
          (returnedId !== undefined && puuid !== undefined && String(puuid) === String(returnedId)) ||
          (returnedUuid !== undefined && puuid !== undefined && String(puuid) === String(returnedUuid))
        );
      });
      if (byId) return byId;
    }
    return findBestProperty(list, name, preferPluginId);
  };

  const refreshed = await queryAllDbProperties(logseqApi);
  if (refreshed.length > 0) {
    schema.properties = refreshed;
  }
  let found = findMatch(schema.properties);

  if (!found && typeof logseqApi?.Editor?.getAllProperties === "function") {
    try {
      const all = ((await logseqApi.Editor.getAllProperties()) || [])
        .map(normalizeSchemaEntity)
        .filter(Boolean);
      if (all.length > 0) {
        const matchFromAll = findMatch(all);
        if (matchFromAll) {
          found = matchFromAll;
          schema.properties.push(matchFromAll);
        }
      }
    } catch (_) {
      // Non-fatal
    }
  }

  if (!found) {
    const fallbackIdent = `plugin.property.${schema.pluginId}/${name}`;
    found =
      (await queryPropertyByIdent(logseqApi, fallbackIdent)) ||
      (await queryPropertyByIdent(logseqApi, name));
    if (found) schema.properties.push(found);
  }

  if (!found && returnedObj) {
    found = returnedObj;
    schema.properties.push(found);
  }

  return found || null;
}

function makeTrackingDescriptor(propEntity, fallbackName, pluginId, isDbGraph) {
  if (propEntity) {
    return {
      name: fallbackName,
      ident: getEntityIdent(propEntity) || getEntityTitle(propEntity) || fallbackName,
      isRef: isDbRefProperty(propEntity),
      hasEntity: true
    };
  }
  return {
    name: fallbackName,
    ident: isDbGraph ? `plugin.property.${pluginId}/${fallbackName}` : fallbackName,
    isRef: false,
    hasEntity: false
  };
}

function getPropertyType(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return "";
  const nested = propEntity.properties && typeof propEntity.properties === "object" ? propEntity.properties : {};
  const explicit = extractKeywordIdent(
    propEntity["logseq.property/type"] !== undefined
      ? propEntity["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (explicit) return explicit.includes("/") ? explicit.split("/").pop() : explicit;
  const fallback = extractKeywordIdent(propEntity.type);
  if (!fallback || ENTITY_KIND_LABELS.has(fallback)) return "";
  return fallback.includes("/") ? fallback.split("/").pop() : fallback;
}

function parseYearValue(rawValue, metaDef) {
  const valueType = extractKeywordIdent(metaDef && metaDef.entity && metaDef.entity["db/valueType"]);
  const isNumber =
    Boolean(metaDef) &&
    (metaDef.type === "number" || valueType === "db.type/number" || valueType === "db.type/long");
  if (!isNumber) return rawValue;
  const str = String(rawValue == null ? "" : rawValue).trim();
  if (!str) return null;
  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : null;
}

function makeMetaDescriptor(propEntity, name) {
  if (!propEntity) return null;
  return {
    name,
    entity: propEntity,
    key: getPropertyKey(propEntity, name),
    ident: getEntityIdent(propEntity) || getPropertyKey(propEntity, name),
    type: getPropertyType(propEntity),
    isRef: isDbRefProperty(propEntity),
    isNode: isNodeProperty(propEntity),
    isMany: isManyCardinality(propEntity)
  };
}

async function resolveSchema(logseqApi, settings = {}, isDbGraph = false, opts = {}) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, isDbGraph);
  const pluginId = getPluginId(logseqApi);
  const desiredBookTag = String(settings.bookTag || "Book").trim();
  const desiredQuoteTag = String(settings.quoteTag || "Quote").trim() || "Quote";
  const desiredLocationProp = String(settings.locationProperty || "Location").trim() || "Location";
  const desiredSourceProp = String(settings.sourceProperty || "Source").trim() || "Source";

  const schema = {
    isDbGraph: Boolean(isDbGraph),
    pluginId,
    tags: [],
    properties: [],
    bookTag: null,
    matchedBookTag: false,
    authorTag: null,
    quoteTag: null,
    quoteTagMatched: false,
    locationProp: null,
    locationMatched: false,
    sourceProp: null,
    sourceMatched: false,
    processedProp: null,
    missingColorTags: [],
    trackingProps: {
      syncId: makeTrackingDescriptor(null, PROP_SYNC_ID, pluginId, false),
      contentHash: makeTrackingDescriptor(null, PROP_CONTENT_HASH, pluginId, false),
      renderedHash: makeTrackingDescriptor(null, PROP_RENDERED_HASH, pluginId, false),
      role: makeTrackingDescriptor(null, PROP_ROLE, pluginId, false)
    },
    metaProps: {},
    matchedMetadataProps: [],
    missingMetadataProps: []
  };

  if (!isDbGraph) {
    const processedName = String(settings.processedProperty || "").trim();
    if (processedName) {
      schema.processedProp = {
        name: processedName,
        entity: null,
        key: processedName,
        ident: processedName,
        type: "",
        isRef: false,
        isNode: false,
        isMany: false
      };
    }
    return schema;
  }

  if (typeof logseqApi?.Editor?.getAllTags === "function") {
    try {
      const rawTags = (await logseqApi.Editor.getAllTags()) || [];
      schema.tags = rawTags.map(normalizeSchemaEntity).filter(Boolean);
    } catch (_) {
      schema.tags = [];
    }
  }

  schema.properties = await queryAllDbProperties(logseqApi);

  // Tracking properties: scalar string on fresh graphs avoids ref-entity bloat;
  // re-reading after upsert captures actual :db/ident and :db/valueType.
  for (const [field, name] of [
    ["syncId", PROP_SYNC_ID],
    ["contentHash", PROP_CONTENT_HASH],
    ["renderedHash", PROP_RENDERED_HASH],
    ["role", PROP_ROLE]
  ]) {
    const fallbackIdent = `plugin.property.${pluginId}/${name}`;
    let existing = findBestProperty(schema.properties, name, pluginId);

    if (!existing) {
      existing = await queryPropertyByIdent(logseqApi, fallbackIdent);
      if (!existing) {
        existing = await queryPropertyByIdent(logseqApi, name);
      }
      if (existing) schema.properties.push(existing);
    }

    if (!existing && !dryRun && typeof logseqApi?.Editor?.upsertProperty === "function") {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(name, { type: "string", hide: true });
      existing = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, pluginId);
    }

    schema.trackingProps[field] = makeTrackingDescriptor(existing, name, pluginId, true);
  }

  // Resolve book tag by name (reuse existing tag, create only if missing and not dryRun)
  if (desiredBookTag) {
    let tag = findBestTag(schema.tags, desiredBookTag);
    schema.matchedBookTag = Boolean(tag);
    if (!tag && !dryRun && typeof logseqApi?.Editor?.createTag === "function") {
      assertNotAborted(shouldAbort);
      const createdTag = await writer.createTag(desiredBookTag);
      if (createdTag) {
        tag = normalizeSchemaEntity(createdTag);
        schema.tags.push(tag);
      }
    }
    schema.bookTag = tag || null;
  }

  // Optional Author tag reuse
  schema.authorTag = findBestTag(schema.tags, "Author") || null;

  // Metadata properties: never silently create unattached plugin.property.* attributes
  const propMappings = Object.entries(DEFAULT_META_PROP_NAMES).map(([field, fallback]) => [
    field,
    settings[`${field}Property`] || fallback
  ]);

  const allowCreateMissing = settings.createMissingMetadataProperties === true && !dryRun;

  for (const [field, rawName] of propMappings) {
    const name = String(rawName || "").trim();
    if (!name) continue;
    const isOptionalIsbn = field === "isbn" && !String(settings.isbnProperty || "").trim();
    let existing = findBestProperty(schema.properties, name, null);

    if (
      !existing &&
      allowCreateMissing &&
      !isOptionalIsbn &&
      typeof logseqApi?.Editor?.upsertProperty === "function"
    ) {
      assertNotAborted(shouldAbort);
      const upsertSchema =
        field === "author"
          ? { type: "node", cardinality: "many" }
          : field === "url"
            ? { type: "url" }
            : field === "year"
              ? { type: "number" }
              : { type: "default" };
      const upsertResult = await writer.upsertProperty(name, upsertSchema);
      existing = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, null);
      if (existing) {
        const propIdent = getEntityIdent(existing) || getEntityTitle(existing) || name;
        if (schema.bookTag && typeof logseqApi?.Editor?.addTagProperty === "function") {
          const tagId = getEntityUuid(schema.bookTag) || getEntityId(schema.bookTag);
          if (tagId !== undefined) {
            try {
              assertNotAborted(shouldAbort);
              await writer.addTagProperty(tagId, propIdent);
            } catch (attachErr) {
              if (isAbortError(attachErr)) throw attachErr;
              // Non-fatal if graph rejects attaching property
            }
          }
        }
      }
    }

    if (existing) {
      schema.matchedMetadataProps.push(name);
      schema.metaProps[field] = makeMetaDescriptor(existing, name);
    } else {
      if (!isOptionalIsbn) {
        schema.missingMetadataProps.push(name);
      }
      schema.metaProps[field] = null;
    }
  }

  // Optional Zettelkasten schema lookups (never create unprompted)
  schema.quoteTag =
    findBestTag(schema.tags, desiredQuoteTag) ||
    (desiredQuoteTag.toLowerCase() === "quote"
      ? findBestTag(schema.tags, "logseq.class/Quote-block")
      : null) ||
    null;
  schema.quoteTagMatched = Boolean(schema.quoteTag);

  const locEntity = findBestProperty(schema.properties, desiredLocationProp, null);
  schema.locationProp = makeMetaDescriptor(locEntity, desiredLocationProp);
  schema.locationMatched = Boolean(schema.locationProp && schema.locationProp.entity);

  const srcEntity = findBestProperty(schema.properties, desiredSourceProp, null);
  schema.sourceProp = makeMetaDescriptor(srcEntity, desiredSourceProp);
  schema.sourceMatched = Boolean(schema.sourceProp && schema.sourceProp.entity);

  const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
  const seenMissingColor = new Set();
  for (const tagName of Object.values(colorTagMap)) {
    const clean = String(tagName || "").trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seenMissingColor.has(low)) continue;
    if (!findBestTag(schema.tags, clean)) {
      seenMissingColor.add(low);
      schema.missingColorTags.push(clean);
    }
  }

  const processedName = String(settings.processedProperty || "").trim();
  if (processedName) {
    let procEntity = findBestProperty(schema.properties, processedName, null);
    if (!procEntity && allowCreateMissing && typeof logseqApi?.Editor?.upsertProperty === "function") {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(processedName, { type: "checkbox" });
      procEntity = await resolveUpsertedProperty(logseqApi, processedName, upsertResult, schema, null);
    }
    schema.processedProp = makeMetaDescriptor(procEntity, processedName);
    if (!schema.processedProp && !schema.missingMetadataProps.includes(processedName)) {
      schema.missingMetadataProps.push(processedName);
    }
  }

  return schema;
}

async function ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort) {
  if (!schema || !schema.isDbGraph) return schema;

  const pluginId = schema.pluginId || getPluginId(logseqApi);
  for (const [field, name] of [
    ["syncId", PROP_SYNC_ID],
    ["contentHash", PROP_CONTENT_HASH],
    ["renderedHash", PROP_RENDERED_HASH],
    ["role", PROP_ROLE]
  ]) {
    const desc = schema.trackingProps && schema.trackingProps[field];
    if (desc && desc.hasEntity) continue;
    if (typeof logseqApi?.Editor?.upsertProperty === "function") {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(name, { type: "string", hide: true });
      const created = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, pluginId);
      if (created) {
        schema.trackingProps[field] = makeTrackingDescriptor(created, name, pluginId, true);
      }
    }
  }

  const desiredBookTag = String(settings.bookTag || "Book").trim();
  if (desiredBookTag && !schema.bookTag && typeof logseqApi?.Editor?.createTag === "function") {
    assertNotAborted(shouldAbort);
    const createdTag = await writer.createTag(desiredBookTag);
    if (createdTag) {
      const normalized = normalizeSchemaEntity(createdTag);
      schema.tags.push(normalized);
      schema.bookTag = normalized;
    }
  }

  if (settings.createMissingMetadataProperties === true && typeof logseqApi?.Editor?.upsertProperty === "function") {
    const propMappings = Object.entries(DEFAULT_META_PROP_NAMES).map(([field, fallback]) => [
      field,
      settings[`${field}Property`] || fallback
    ]);
    for (const [field, rawName] of propMappings) {
      const name = String(rawName || "").trim();
      if (!name) continue;
      const isOptionalIsbn = field === "isbn" && !String(settings.isbnProperty || "").trim();
      if (isOptionalIsbn || schema.metaProps[field]) continue;
      assertNotAborted(shouldAbort);
      const upsertSchema =
        field === "author"
          ? { type: "node", cardinality: "many" }
          : field === "url"
            ? { type: "url" }
            : field === "year"
              ? { type: "number" }
              : { type: "default" };
      const upsertResult = await writer.upsertProperty(name, upsertSchema);
      const created = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, null);
      if (created) {
        schema.metaProps[field] = makeMetaDescriptor(created, name);
        if (!schema.matchedMetadataProps.includes(name)) {
          schema.matchedMetadataProps.push(name);
        }
        schema.missingMetadataProps = schema.missingMetadataProps.filter((m) => m !== name);
        const propIdent = getEntityIdent(created) || getEntityTitle(created) || name;
        if (schema.bookTag && typeof logseqApi?.Editor?.addTagProperty === "function") {
          const tagId = getEntityUuid(schema.bookTag) || getEntityId(schema.bookTag);
          if (tagId !== undefined) {
            try {
              assertNotAborted(shouldAbort);
              await writer.addTagProperty(tagId, propIdent);
            } catch (attachErr) {
              if (isAbortError(attachErr)) throw attachErr;
            }
          }
        }
      }
    }

    const processedName = String(settings.processedProperty || "").trim();
    if (processedName && !schema.processedProp) {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(processedName, { type: "checkbox" });
      const created = await resolveUpsertedProperty(logseqApi, processedName, upsertResult, schema, null);
      if (created) {
        schema.processedProp = makeMetaDescriptor(created, processedName);
        schema.missingMetadataProps = schema.missingMetadataProps.filter((m) => m !== processedName);
      }
    }
  }

  return schema;
}

function getTrackingAttrCandidates(trackingDesc, fallbackName, pluginId) {
  const descIdent =
    typeof trackingDesc === "string"
      ? trackingDesc
      : trackingDesc && trackingDesc.ident
        ? trackingDesc.ident
        : "";
  const baseName =
    trackingDesc && typeof trackingDesc === "object" && trackingDesc.name
      ? trackingDesc.name
      : fallbackName;
  const rawList = [descIdent, pluginId ? `plugin.property.${pluginId}/${baseName}` : "", baseName];
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    const kw = toEdnKeyword(raw);
    if (kw && !seen.has(kw)) {
      seen.add(kw);
      out.push(kw);
    }
  }
  return out;
}

async function findEntitiesBySyncIdGraphWide(logseqApi, syncId, trackingDesc, opts = {}) {
  const empty = { match: null, matches: [], duplicateCount: 0 };
  if (!syncId || typeof logseqApi?.DB?.datascriptQuery !== "function") {
    return empty;
  }

  const pluginId = opts.pluginId || getPluginId(logseqApi);
  const isRefHint = Boolean(trackingDesc && typeof trackingDesc === "object" && trackingDesc.isRef);
  const attrKeywords = getTrackingAttrCandidates(trackingDesc, PROP_SYNC_ID, pluginId);
  const target = String(syncId);

  const seenKeys = new Set();
  const collected = [];

  const pushHit = (hit) => {
    if (!hit || typeof hit !== "object") return;
    if (opts.entityKind === "page" && !(hit["block/name"] || hit.name)) return;
    if (opts.entityKind === "block" && (hit["block/name"] || hit.name)) return;
    const dedupKey = getEntityUuid(hit) || (getEntityId(hit) !== undefined ? `id:${getEntityId(hit)}` : "");
    if (dedupKey && seenKeys.has(dedupKey)) return;
    if (dedupKey) seenKeys.add(dedupKey);
    collected.push(hit);
  };

  for (const attrKw of attrKeywords) {
    const refQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?v] [?v :block/title ?target]]`;
    const scalarQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?target]]`;
    const queries = isRefHint ? [refQuery, scalarQuery] : [scalarQuery, refQuery];

    for (const query of queries) {
      try {
        const res = await logseqApi.DB.datascriptQuery(query, target);
        if (Array.isArray(res)) {
          for (const row of res) {
            if (row && row[0]) pushHit(row[0]);
          }
        }
      } catch (_) {
        // Attribute may not exist yet or may have the opposite valueType
      }
    }
  }

  return {
    match: collected[0] || null,
    matches: collected,
    duplicateCount: collected.length
  };
}

function addToGlobalSyncIdMap(cacheCtx, sid, entity, isPage, pageIdOverride) {
  if (!cacheCtx || !cacheCtx.globalSyncIdMap || !sid || !entity) return;
  const uuid = getEntityUuid(entity);
  const id = getEntityId(entity);
  const dedupKey = uuid || (id !== undefined ? `id:${id}` : "");
  if (!dedupKey) return;

  let list = cacheCtx.globalSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.globalSyncIdMap.set(sid, list);
  }
  const alreadyExists = list.some((item) => {
    const existingKey = item.uuid || (item.id !== undefined ? `id:${item.id}` : "");
    return existingKey && existingKey === dedupKey;
  });
  if (alreadyExists) return;

  const rawPage =
    pageIdOverride !== undefined
      ? pageIdOverride
      : entity["block/page"] !== undefined
        ? entity["block/page"]
        : entity.pageId;
  const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;

  list.push({ entity, id, uuid, pageId, isPage: Boolean(isPage) });
  if (!isPage && pageId !== undefined && pageId !== null && cacheCtx.prefetchedBlockPageIds) {
    cacheCtx.prefetchedBlockPageIds.add(pageId);
  }
}

function addToMdPageSyncIdMap(cacheCtx, sid, page) {
  if (!cacheCtx || !cacheCtx.mdPageSyncIdMap || !sid || !page) return;
  let list = cacheCtx.mdPageSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.mdPageSyncIdMap.set(sid, list);
  }
  const uuid = getEntityUuid(page);
  if (uuid && list.some((p) => getEntityUuid(p) === uuid)) return;
  list.push(page);
}

function addToMdBlockSyncIdMap(cacheCtx, sid, block) {
  if (!cacheCtx || !cacheCtx.mdBlockSyncIdMap || !sid || !block) return;
  const uuid = getEntityUuid(block);
  if (!uuid) return;
  let list = cacheCtx.mdBlockSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.mdBlockSyncIdMap.set(sid, list);
  }
  if (list.some((b) => getEntityUuid(b) === uuid)) return;
  list.push(block);
}

function extractMdBlockSyncId(hit) {
  if (!hit || typeof hit !== "object") return "";
  const props = hit["block/properties"] || hit.properties;
  const textProps = hit["block/properties-text-values"] || hit.propertiesTextValues;
  const fromProps = readPropValue(props, null, PROP_SYNC_ID);
  const fromTextProps = readPropValue(textProps, null, PROP_SYNC_ID);
  const direct = extractPropString(fromProps !== undefined ? fromProps : fromTextProps);
  if (direct) return direct;
  const rawContent = hit["block/content"] || hit.content || hit.title || hit["block/title"] || "";
  if (rawContent) {
    const inline = parseInlineProperties(rawContent);
    return extractPropString(readPropValue(inline, null, PROP_SYNC_ID));
  }
  return "";
}

async function prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx) {
  const map = new Map();
  cacheCtx.mdBlockSyncIdMap = map;
  cacheCtx.mdBlockPrefetchSupported = false;
  if (typeof logseqApi?.DB?.datascriptQuery !== "function") return;
  const queryFn = logseqApi.DB.datascriptQuery.bind(logseqApi.DB);

  const queries = [
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :where [?b :block/properties ?props] [(get ?props :reading-sync-id) ?sid]]`,
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :where [?b :block/properties-text-values ?props] [(get ?props :reading-sync-id) ?sid]]`
  ];

  let anySucceeded = false;
  for (const q of queries) {
    try {
      const res = await queryFn(q);
      anySucceeded = true;
      if (!Array.isArray(res) || res.length === 0) continue;
      for (const row of res) {
        const hit = Array.isArray(row) ? row[0] : row;
        if (!hit || typeof hit !== "object") continue;
        if (hit["block/name"] || hit.name) continue;
        if (hit["block/pre-block?"] || hit["preBlock?"]) continue;
        const sid = extractMdBlockSyncId(hit);
        if (sid) {
          addToMdBlockSyncIdMap(cacheCtx, sid, hit);
        }
      }
    } catch (_) {
      // Markdown single-pass datascriptQuery may be unavailable or differ in syntax
    }
  }
  cacheCtx.mdBlockPrefetchSupported = anySucceeded;
}

async function prefetchGlobalDbSyncIdMap(logseqApi, schema) {
  const map = new Map();
  const blockPageIds = new Set();
  if (!schema || !schema.isDbGraph || typeof logseqApi?.DB?.datascriptQuery !== "function") {
    return { supported: false, map, blockPageIds };
  }

  const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
  const attrKeywords = getTrackingAttrCandidates(syncIdDesc, PROP_SYNC_ID, schema.pluginId);
  const isRefHint = Boolean(syncIdDesc && typeof syncIdDesc === "object" && syncIdDesc.isRef);
  const seenPerSid = new Map();
  let anyQuerySucceeded = false;

  const recordEntity = (raw, attrKw) => {
    if (!raw || typeof raw !== "object") return false;
    const rawSid = readDescriptorValue(raw, syncIdDesc) ?? readPropValue(raw, attrKw, PROP_SYNC_ID);
    if (rawSid === undefined || isUnresolvedRefObject(rawSid)) return true;
    const sid = extractPropString(rawSid);
    if (!sid) return false;
    const uuid = getEntityUuid(raw);
    const id = getEntityId(raw);
    const dedupKey = uuid || (id !== undefined ? `id:${id}` : "");
    if (!dedupKey) return false;

    let seen = seenPerSid.get(sid);
    if (!seen) {
      seen = new Set();
      seenPerSid.set(sid, seen);
    }
    if (seen.has(dedupKey)) return false;
    seen.add(dedupKey);

    const isPage = Boolean(raw["block/name"] || raw.name);
    const rawPage = raw["block/page"] !== undefined ? raw["block/page"] : raw.pageId;
    const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;

    let list = map.get(sid);
    if (!list) {
      list = [];
      map.set(sid, list);
    }
    list.push({ entity: raw, id, uuid, pageId, isPage });
    if (!isPage && pageId !== undefined && pageId !== null) {
      blockPageIds.add(pageId);
    }
    return false;
  };

  for (const attrKw of attrKeywords) {
    const baseDesc = { name: PROP_SYNC_ID, ident: stripLeadingColon(attrKw), isRef: isRefHint };
    const altDesc = { name: PROP_SYNC_ID, ident: stripLeadingColon(attrKw), isRef: !isRefHint };
    const passSpecs = [
      `${buildBlockPullSpec([baseDesc], null, PULL_GLOBAL_PREFETCH_ATTRS)} {:block/page [:db/id]}`,
      `${buildBlockPullSpec([altDesc], null, PULL_GLOBAL_PREFETCH_ATTRS)} {:block/page [:db/id]}`
    ];

    let passSucceeded = false;
    let needsAlt = false;
    for (let passIdx = 0; passIdx < passSpecs.length; passIdx++) {
      if (passIdx === 1 && passSucceeded && !needsAlt) break;
      const query = `[:find (pull ?b [${passSpecs[passIdx]}]) :where [?b ${attrKw} _]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query);
        anyQuerySucceeded = true;
        passSucceeded = true;
        if (!Array.isArray(res) || res.length === 0) continue;
        for (const row of res) {
          const raw = Array.isArray(row) ? row[0] : row;
          if (recordEntity(raw, attrKw)) needsAlt = true;
        }
      } catch (_) {
        // Attribute may not exist yet or pull syntax may disagree with valueType
      }
    }
  }

  return { supported: anyQuerySucceeded, map, blockPageIds };
}

async function prefetchMarkdownPages(logseqApi, cacheCtx) {
  if (typeof logseqApi?.Editor?.getAllPages === "function") {
    const allMdPages = (await logseqApi.Editor.getAllPages()) || [];
    cacheCtx.allMdPages = allMdPages;
    cacheCtx.mdPageSyncIdMap = new Map();
    const scanOpts = { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded };
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(logseqApi, p, false, cacheCtx.pagePropsCache, scanOpts);
      const sid = extractPropString(readPropValue(props, null, PROP_SYNC_ID));
      if (sid) {
        addToMdPageSyncIdMap(cacheCtx, sid, p);
      }
    }
  }
  await prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx);
}

function buildBlockPullSpec(descriptors, modeOverride, baseAttrs = PULL_BLOCK_ATTRS) {
  const parts = [baseAttrs];
  const seen = new Set();
  for (const desc of descriptors) {
    if (!desc) continue;
    const kw = toEdnKeyword(typeof desc === "string" ? desc : desc.ident);
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    const useRef =
      modeOverride === "ref" ? true : modeOverride === "scalar" ? false : Boolean(desc.isRef);
    parts.push(useRef ? `{${kw} [:db/id :block/title]}` : kw);
  }
  return parts.join(" ");
}

function readDescriptorValue(raw, desc) {
  if (!raw || typeof raw !== "object" || !desc) return undefined;
  const val = readPropValue(raw, desc.ident, desc.name);
  if (val !== undefined) return val;
  if (raw.properties && typeof raw.properties === "object") {
    return readPropValue(raw.properties, desc.ident, desc.name);
  }
  return undefined;
}

async function findMarkdownBlockBySyncIdGraphWide(logseqApi, syncId) {
  const empty = { match: null, matches: [], duplicateCount: 0 };
  if (!syncId) return empty;
  if (typeof logseqApi?.DB?.datascriptQuery !== "function") return empty;
  const queryFn = logseqApi.DB.datascriptQuery.bind(logseqApi.DB);

  const target = String(syncId);
  const seenKeys = new Set();
  const collected = [];
  const pushHit = (hit) => {
    if (!hit || typeof hit !== "object") return;
    if (hit["block/name"] || hit.name) return;
    if (hit["block/pre-block?"] || hit["preBlock?"]) return;
    const uuid = getEntityUuid(hit);
    if (!uuid || seenKeys.has(uuid)) return;
    seenKeys.add(uuid);
    collected.push(hit);
  };

  const queries = [
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :in $ ?target :where [?b :block/properties ?props] [(get ?props :reading-sync-id) ?sid] [(= ?sid ?target)]]`,
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :in $ ?target :where [?b :block/properties-text-values ?props] [(get ?props :reading-sync-id) ?sid] [(= ?sid ?target)]]`
  ];

  for (const q of queries) {
    try {
      const res = await queryFn(q, target);
      if (Array.isArray(res)) {
        for (const row of res) {
          const hit = Array.isArray(row) ? row[0] : row;
          if (hit) pushHit(hit);
        }
      }
    } catch (_) {
      // Markdown datascriptQuery may be unavailable or differ in syntax
    }
  }

  return {
    match: collected[0] || null,
    matches: collected,
    duplicateCount: collected.length
  };
}

function isUnresolvedRefObject(val) {
  return (
    Boolean(val) &&
    typeof val === "object" &&
    !Array.isArray(val) &&
    val["db/id"] !== undefined &&
    val.title === undefined &&
    val["block/title"] === undefined &&
    val.content === undefined
  );
}

async function loadDbBlockIndexForPage(logseqApi, pageId, pageUuid, schema, stats, dupTracker) {
  const index = new Map();
  if (
    !schema ||
    !schema.isDbGraph ||
    pageId === undefined ||
    pageId === null ||
    typeof logseqApi?.DB?.datascriptQuery !== "function"
  ) {
    return index;
  }

  const localDupTracker = dupTracker || new Map();
  const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
  const contentHashDesc = schema.trackingProps && schema.trackingProps.contentHash;
  const renderedHashDesc = schema.trackingProps && schema.trackingProps.renderedHash;
  const roleDesc = schema.trackingProps && schema.trackingProps.role;
  const processedDesc = schema.processedProp;

  const trackingSet = new Set([syncIdDesc, contentHashDesc, renderedHashDesc, roleDesc].filter(Boolean));
  const descriptors = [syncIdDesc, contentHashDesc, renderedHashDesc, roleDesc, processedDesc].filter(Boolean);
  const alternateDescriptors = descriptors.map((desc) =>
    trackingSet.has(desc) ? { ...desc, isRef: !Boolean(desc.isRef) } : desc
  );
  const attrKeywords = getTrackingAttrCandidates(syncIdDesc, PROP_SYNC_ID, schema.pluginId);

  const recordRow = (raw, attrKw) => {
    if (!raw || typeof raw !== "object") return { needsAltPull: false };
    if (raw["block/name"] || raw.name) return { needsAltPull: false };
    if (pageUuid && getEntityUuid(raw) === pageUuid) return { needsAltPull: false };

    const rawSid = readDescriptorValue(raw, syncIdDesc) ?? readPropValue(raw, attrKw, PROP_SYNC_ID);
    const rawContentHash = readDescriptorValue(raw, contentHashDesc);
    const rawRenderedHash = readDescriptorValue(raw, renderedHashDesc);
    const rawRole = readDescriptorValue(raw, roleDesc);
    const rawProcessed = processedDesc ? readDescriptorValue(raw, processedDesc) : undefined;

    const needsAltPull =
      isUnresolvedRefObject(rawSid) ||
      isUnresolvedRefObject(rawContentHash) ||
      isUnresolvedRefObject(rawRenderedHash) ||
      isUnresolvedRefObject(rawRole);

    const sid = extractPropString(rawSid);
    if (!sid) return { needsAltPull };

    const blockUuid = getEntityUuid(raw);
    const blockId = getEntityId(raw);
    const blockKey = blockUuid || (blockId !== undefined ? `id:${blockId}` : "");
    if (blockKey) {
      recordSyncIdOccurrence(localDupTracker, sid, blockKey);
    }

    const contentHashStr = extractPropString(rawContentHash);
    const renderedHashStr = extractPropString(rawRenderedHash);
    const roleStr = extractPropString(rawRole);

    const existing = index.get(sid);
    if (!existing) {
      const resolvedProps = {
        syncId: sid,
        contentHash: contentHashStr,
        renderedHash: renderedHashStr,
        role: roleStr,
        processed: rawProcessed
      };

      if (syncIdDesc && syncIdDesc.ident) resolvedProps[syncIdDesc.ident] = sid;
      if (contentHashDesc && contentHashDesc.ident && resolvedProps.contentHash) {
        resolvedProps[contentHashDesc.ident] = resolvedProps.contentHash;
      }
      if (renderedHashDesc && renderedHashDesc.ident && resolvedProps.renderedHash) {
        resolvedProps[renderedHashDesc.ident] = resolvedProps.renderedHash;
      }
      if (roleDesc && roleDesc.ident && resolvedProps.role) {
        resolvedProps[roleDesc.ident] = resolvedProps.role;
      }
      if (processedDesc && processedDesc.ident && rawProcessed !== undefined) {
        resolvedProps[processedDesc.ident] = rawProcessed;
      }

      index.set(sid, {
        block: {
          ...raw,
          id: blockId,
          uuid: blockUuid,
          title: raw.title !== undefined ? raw.title : raw["block/title"] || "",
          content: raw.content !== undefined ? raw.content : raw["block/content"] || "",
          properties: raw.properties || raw["block/properties"] || {}
        },
        resolvedProps
      });
    } else if (existing.resolvedProps) {
      // Fill any fields that were unresolved refs on an earlier pass
      if (!existing.resolvedProps.contentHash && contentHashStr) {
        existing.resolvedProps.contentHash = contentHashStr;
        if (contentHashDesc && contentHashDesc.ident) {
          existing.resolvedProps[contentHashDesc.ident] = contentHashStr;
        }
      }
      if (!existing.resolvedProps.renderedHash && renderedHashStr) {
        existing.resolvedProps.renderedHash = renderedHashStr;
        if (renderedHashDesc && renderedHashDesc.ident) {
          existing.resolvedProps[renderedHashDesc.ident] = renderedHashStr;
        }
      }
      if (!existing.resolvedProps.role && roleStr) {
        existing.resolvedProps.role = roleStr;
        if (roleDesc && roleDesc.ident) {
          existing.resolvedProps[roleDesc.ident] = roleStr;
        }
      }
      if (existing.resolvedProps.processed === undefined && rawProcessed !== undefined) {
        existing.resolvedProps.processed = rawProcessed;
        if (processedDesc && processedDesc.ident) {
          existing.resolvedProps[processedDesc.ident] = rawProcessed;
        }
      }
    }

    return { needsAltPull };
  };

  for (const attrKw of attrKeywords) {
    let sawRowsForAttr = false;
    let needsAltForAttr = false;

    for (const passIdx of [0, 1]) {
      const passDescriptors = passIdx === 0 ? descriptors : alternateDescriptors;
      if (passIdx === 1 && sawRowsForAttr && !needsAltForAttr) break;

      // Always pass modeOverride = null so every descriptor uses its own Boolean(desc.isRef).
      // On pass 1 (alternate retry), all tracking descriptors flip isRef while processedDesc stays as-is.
      const pullSpec = buildBlockPullSpec(passDescriptors, null);
      const query = `[:find (pull ?b [${pullSpec}]) :in $ ?pageId :where [?b :block/page ?pageId] [?b ${attrKw} _]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query, pageId);
        if (!Array.isArray(res) || res.length === 0) continue;
        sawRowsForAttr = true;
        for (const row of res) {
          const raw = row && row[0];
          const { needsAltPull } = recordRow(raw, attrKw);
          if (needsAltPull) needsAltForAttr = true;
        }
      } catch (_) {
        // Try alternate pull mode / attribute keyword
      }
    }
  }

  if (!dupTracker) {
    flushSamePageDuplicateWarnings(localDupTracker, stats);
  }

  return index;
}

async function resolveBlockTuple(logseqApi, maybeBlock) {
  if (Array.isArray(maybeBlock) && maybeBlock[0] === "uuid" && maybeBlock[1]) {
    if (typeof logseqApi?.Editor?.getBlock === "function") {
      try {
        return (await logseqApi.Editor.getBlock(maybeBlock[1], { includeChildren: true })) || null;
      } catch (_) {
        return null;
      }
    }
    return null;
  }
  return maybeBlock || null;
}

async function indexBlocksRecursively(logseqApi, blocks, bySyncId, byUuid, schema, stats, dupTracker) {
  if (!Array.isArray(blocks)) return;
  const localDupTracker = dupTracker || new Map();
  const syncIdDesc = schema && schema.trackingProps && schema.trackingProps.syncId;
  const syncIdIdent = syncIdDesc && typeof syncIdDesc === "object" ? syncIdDesc.ident : PROP_SYNC_ID;

  for (const rawBlk of blocks) {
    const blk = await resolveBlockTuple(logseqApi, rawBlk);
    if (!blk) continue;
    const uuid = getEntityUuid(blk);
    if (uuid) byUuid.set(uuid, blk);

    const props = getBlockPropsMerged(blk);
    const rawSid = readPropValue(props, syncIdIdent, PROP_SYNC_ID);
    const sid = extractPropString(rawSid);
    if (sid) {
      const blockId = getEntityId(blk);
      const blockKey = uuid || (blockId !== undefined ? `id:${blockId}` : "");
      if (blockKey) {
        recordSyncIdOccurrence(localDupTracker, sid, blockKey);
      }
    }
    if (sid && !bySyncId.has(sid)) {
      const contentHashDesc = schema && schema.trackingProps && schema.trackingProps.contentHash;
      const renderedHashDesc = schema && schema.trackingProps && schema.trackingProps.renderedHash;
      const roleDesc = schema && schema.trackingProps && schema.trackingProps.role;
      const processedDesc = schema && schema.processedProp;

      bySyncId.set(sid, {
        block: blk,
        resolvedProps: {
          syncId: sid,
          contentHash: contentHashDesc
            ? extractPropString(readPropValue(props, contentHashDesc.ident, PROP_CONTENT_HASH))
            : extractPropString(readPropValue(props, null, PROP_CONTENT_HASH)),
          renderedHash: renderedHashDesc
            ? extractPropString(readPropValue(props, renderedHashDesc.ident, PROP_RENDERED_HASH))
            : extractPropString(readPropValue(props, null, PROP_RENDERED_HASH)),
          role: roleDesc
            ? extractPropString(readPropValue(props, roleDesc.ident, PROP_ROLE))
            : extractPropString(readPropValue(props, null, PROP_ROLE)),
          processed: processedDesc ? readPropValue(props, processedDesc.ident, processedDesc.name) : undefined
        }
      });
    }

    if (Array.isArray(blk.children) && blk.children.length > 0) {
      await indexBlocksRecursively(logseqApi, blk.children, bySyncId, byUuid, schema, stats, localDupTracker);
    }
  }

  if (!dupTracker) {
    flushSamePageDuplicateWarnings(localDupTracker, stats);
  }
}

async function entityHasTag(logseqApi, entity, tagEntity, isDbGraph, skipQuery = false) {
  if (!entity || !tagEntity) return false;
  const tagId = getEntityId(tagEntity);
  const tagUuid = getEntityUuid(tagEntity);
  const tagIdent = getEntityIdent(tagEntity).toLowerCase();
  const tagTitle = getEntityTitle(tagEntity).toLowerCase();

  const matchesTagRef = (ref) => {
    if (ref === undefined || ref === null) return false;
    if (typeof ref === "string") {
      const lower = stripLeadingColon(ref).toLowerCase();
      return (
        (tagUuid && ref === tagUuid) ||
        (tagIdent && lower === tagIdent) ||
        (tagTitle && lower === tagTitle)
      );
    }
    if (typeof ref === "number") {
      return tagId !== undefined && ref === tagId;
    }
    if (typeof ref === "object") {
      const rId = getEntityId(ref);
      const rUuid = getEntityUuid(ref);
      const rIdent = getEntityIdent(ref).toLowerCase();
      const rTitle = getEntityTitle(ref).toLowerCase();
      return (
        (tagId !== undefined && rId === tagId) ||
        (tagUuid && rUuid === tagUuid) ||
        (tagIdent && rIdent === tagIdent) ||
        (tagTitle && rTitle === tagTitle)
      );
    }
    return false;
  };

  const inlineTags = []
    .concat(Array.isArray(entity.tags) ? entity.tags : [])
    .concat(Array.isArray(entity["block/tags"]) ? entity["block/tags"] : []);
  if (inlineTags.some(matchesTagRef)) {
    return true;
  }

  if (skipQuery) {
    return false;
  }

  const entityId = getEntityId(entity);
  if (isDbGraph && entityId !== undefined && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?t [:db/id :db/ident :block/uuid :block/title]) :in $ ?p :where [?p :block/tags ?t]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query, entityId);
      if (Array.isArray(res)) {
        for (const row of res) {
          if (row && matchesTagRef(row[0])) return true;
        }
      }
    } catch (_) {
      // Ignore query error and fall back to inline check result
    }
  }
  return false;
}

async function addBlockTagIfMissing(logseqApi, entity, tagEntity, isDbGraph, shouldAbort, writer, skipQuery = false) {
  if (!entity || !tagEntity || typeof logseqApi?.Editor?.addBlockTag !== "function") return false;
  const entityUuid = getEntityUuid(entity);
  const tagId = getEntityUuid(tagEntity) || getEntityId(tagEntity);
  if (!entityUuid || tagId === undefined) return false;
  if (await entityHasTag(logseqApi, entity, tagEntity, isDbGraph, skipQuery)) return false;
  assertNotAborted(shouldAbort);
  if (writer) {
    await writer.addBlockTag(entityUuid, tagId);
  } else {
    await logseqApi.Editor.addBlockTag(entityUuid, tagId);
  }
  return true;
}

async function setPropertySafe(logseqApi, blockId, key, value, options, shouldAbort, writer) {
  if (typeof logseqApi?.Editor?.upsertBlockProperty !== "function") return;
  assertNotAborted(shouldAbort);
  if (writer) {
    await writer.upsertBlockProperty(blockId, key, value, options);
  } else {
    await logseqApi.Editor.upsertBlockProperty(blockId, key, value, options);
  }
}

function isMarkdownPreBlock(block) {
  if (!block || typeof block !== "object") return false;
  if (block["preBlock?"] === true || block.preBlock === true) return true;
  const raw = String(block.content || block.title || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return true;
  return raw.split("\n").every((line) => INLINE_PROP_RE.test(line));
}

async function resolveMarkdownPreBlock(logseqApi, page, shouldAbort, dryRun, writer) {
  if (!page || !page.uuid) return null;
  let tree = [];
  if (typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
    try {
      tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
    } catch (_) {
      tree = [];
    }
  }

  if (Array.isArray(tree) && tree.length > 0) {
    const explicit = tree.find((b) => b && (b["preBlock?"] === true || b.preBlock === true));
    if (explicit && explicit.uuid) return explicit;
    if (tree[0] && tree[0].uuid && isMarkdownPreBlock(tree[0])) return tree[0];
    if (!dryRun && tree[0] && tree[0].uuid) {
      if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
        assertNotAborted(shouldAbort);
        const prep = writer
          ? await writer.prependBlockInPage(page.uuid, "")
          : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
        return prep || tree[0];
      }
      if (typeof logseqApi?.Editor?.insertBlock === "function") {
        assertNotAborted(shouldAbort);
        const ins = writer
          ? await writer.insertBlock(tree[0].uuid, "", { before: true, sibling: true })
          : await logseqApi.Editor.insertBlock(tree[0].uuid, "", { before: true, sibling: true });
        return ins || tree[0];
      }
    }
    return tree[0] && tree[0].uuid ? tree[0] : null;
  }

  if (!dryRun) {
    if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
      assertNotAborted(shouldAbort);
      const prep = writer
        ? await writer.prependBlockInPage(page.uuid, "")
        : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
      return prep || null;
    }
    if (typeof logseqApi?.Editor?.appendBlockInPage === "function") {
      assertNotAborted(shouldAbort);
      const app = writer
        ? await writer.appendBlockInPage(page.uuid, "")
        : await logseqApi.Editor.appendBlockInPage(page.uuid, "");
      return app || null;
    }
  }
  return null;
}

async function readPagePropsSafe(logseqApi, page, isDbGraph = true, pagePropsCache = null, scanOpts = null) {
  if (!page) return Object.create(null);
  const cacheKey = page.uuid || "";
  const skipPreBlockWhenPropsPresent = Boolean(scanOpts && scanOpts.skipPreBlockWhenPropsPresent);
  const preBlockLoaded = scanOpts && scanOpts.preBlockLoaded instanceof Set ? scanOpts.preBlockLoaded : null;

  if (pagePropsCache && cacheKey && pagePropsCache.has(cacheKey)) {
    if (isDbGraph || skipPreBlockWhenPropsPresent || (preBlockLoaded && preBlockLoaded.has(cacheKey))) {
      return pagePropsCache.get(cacheKey);
    }
  }

  let apiProps = null;
  if (typeof logseqApi?.Editor?.getPageProperties === "function") {
    try {
      const p = await logseqApi.Editor.getPageProperties(page.uuid || page.id || page.name);
      if (p && typeof p === "object") apiProps = p;
    } catch (_) {
      // Fall through
    }
  }

  const baseProps = mergeNonEmptyProps(page.propertiesTextValues, page.properties, apiProps);
  const shouldSkipPreBlock =
    isDbGraph ||
    !page.uuid ||
    typeof logseqApi?.Editor?.getPageBlocksTree !== "function" ||
    (skipPreBlockWhenPropsPresent && Object.keys(baseProps).length > 0);

  let preBlockProps = null;
  let preBlockTextProps = null;
  let preBlockInlineProps = null;
  if (!shouldSkipPreBlock) {
    try {
      const tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
      const preBlock =
        tree.find((b) => b && (b["preBlock?"] === true || b["block/pre-block?"] === true || b.preBlock === true)) ||
        (tree[0] && isMarkdownPreBlock(tree[0]) ? tree[0] : null);
      if (preBlock) {
        if (preBlock.propertiesTextValues && typeof preBlock.propertiesTextValues === "object") {
          preBlockTextProps = preBlock.propertiesTextValues;
        }
        if (preBlock.properties && typeof preBlock.properties === "object") {
          preBlockProps = preBlock.properties;
        }
        preBlockInlineProps = parseInlineProperties(preBlock.content || preBlock.title || "");
      }
      if (preBlockLoaded && cacheKey) preBlockLoaded.add(cacheKey);
    } catch (_) {
      // Non-fatal
    }
  }

  const merged = mergeNonEmptyProps(
    preBlockInlineProps,
    preBlockTextProps,
    preBlockProps,
    baseProps
  );
  if (pagePropsCache && cacheKey) {
    pagePropsCache.set(cacheKey, merged);
  }
  return merged;
}

async function readBlockPropsSafe(logseqApi, block) {
  const merged = getBlockPropsMerged(block);
  if (typeof logseqApi?.Editor?.getBlockProperties === "function" && block && block.uuid) {
    try {
      const p = await logseqApi.Editor.getBlockProperties(block.uuid);
      if (p && typeof p === "object") {
        return mergeNonEmptyProps(merged, p);
      }
    } catch (_) {
      // Fall through
    }
  }
  return merged;
}

function extractTagNamesFromMdProp(rawTags) {
  const out = [];
  if (!rawTags) return out;
  const list = Array.isArray(rawTags) ? rawTags : String(rawTags).split(/[,\n]+/);
  for (const item of list) {
    const cleaned = String(item || "")
      .trim()
      .replace(/^#+/, "")
      .replace(/^\[\[/, "")
      .replace(/\]\]$/, "")
      .trim()
      .toLowerCase();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function extractAliasList(rawAliases) {
  if (!rawAliases) return [];
  const list = Array.isArray(rawAliases) ? rawAliases : String(rawAliases).split(/[,\n]+/);
  return list
    .map((item) => sanitizeWikiLinkText(String(item || "").replace(/^#+/, "")))
    .filter(Boolean);
}

const AUTHOR_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v", "phd", "md", "esq"]);

function tokenizeAuthorName(raw) {
  const cleaned = String(raw || "")
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!cleaned) return [];
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && AUTHOR_SUFFIXES.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  return tokens;
}

function singleAuthorsMatch(aTokens, bTokens) {
  if (!aTokens.length || !bTokens.length) return false;
  if (aTokens.join(" ") === bTokens.join(" ")) return true;
  // Single-word names (e.g. "Aristotle", "Plato") require exact normalized match
  if (aTokens.length < 2 || bTokens.length < 2) return false;
  const aLast = aTokens[aTokens.length - 1];
  const bLast = bTokens[bTokens.length - 1];
  if (aLast !== bLast) return false;
  const aFirst = aTokens[0];
  const bFirst = bTokens[0];
  if (aFirst === bFirst) return true;
  if (aFirst.length === 1 && bFirst.startsWith(aFirst)) return true;
  if (bFirst.length === 1 && aFirst.startsWith(bFirst)) return true;
  return false;
}

function splitPageAuthors(pageAuthorStr) {
  const str = String(pageAuthorStr || "").replace(/\[\[/g, "").replace(/\]\]/g, "");
  const parts = str
    .split(/(?:[,;\n]|\s+(?:&|and)\s+)/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const out = [];
  for (const part of parts) {
    const toks = tokenizeAuthorName(part);
    if (toks.length === 0) continue;
    if (toks.length === 1 && AUTHOR_SUFFIXES.has(toks[0])) continue;
    out.push(toks);
  }
  return out;
}

function authorsOverlap(bookAuthors, pageAuthorStr) {
  if (!Array.isArray(bookAuthors) || bookAuthors.length === 0) return false;
  const pageAuthorList = splitPageAuthors(pageAuthorStr);
  if (pageAuthorList.length === 0) return false;
  for (const author of bookAuthors) {
    const aTokens = tokenizeAuthorName(author);
    if (aTokens.length === 0) continue;
    for (const pTokens of pageAuthorList) {
      if (singleAuthorsMatch(aTokens, pTokens)) return true;
    }
  }
  return false;
}

async function resolvePropDisplayString(logseqApi, val, isDbGraph) {
  if (!Array.isArray(val)) {
    const direct = extractPropString(val);
    if (direct) return direct;
    if (!isDbGraph || !val || typeof val !== "object") return "";
    if (val["db/id"] !== undefined && typeof logseqApi?.Editor?.getPage === "function") {
      try {
        const refPage = await logseqApi.Editor.getPage(val["db/id"]);
        return refPage ? getEntityTitle(refPage) : "";
      } catch (_) {
        return "";
      }
    }
    return "";
  }
  const resolved = [];
  for (const item of val) {
    const itemStr = await resolvePropDisplayString(logseqApi, item, isDbGraph);
    if (itemStr) resolved.push(itemStr);
  }
  return resolved.join(", ");
}

async function findPageByIsbn(logseqApi, isbn, schema, allMdPages, settings, cacheCtx) {
  const targetIsbn = normalizeIsbn(isbn);
  if (!targetIsbn) return null;
  const isbnPropName = String((settings && settings.isbnProperty) || DEFAULT_META_PROP_NAMES.isbn).trim();

  if (schema.isDbGraph && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const isbnDesc = schema.metaProps && schema.metaProps.isbn;
    const isbnProp = (isbnDesc && isbnDesc.entity) || findBestProperty(schema.properties, isbnPropName, null);
    if (isbnProp) {
      const attrKw = toEdnKeyword(getEntityIdent(isbnProp) || isbnPropName || "ISBN");
      if (attrKw) {
        const refQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?v] [?v :block/title ?target]]`;
        const scalarQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?target]]`;
        const rawIsbn = String(isbn).trim();
        const targets = Array.from(new Set([rawIsbn, targetIsbn].filter(Boolean)));
        const isRef = isDbRefProperty(isbnProp);
        const queries = isRef ? [refQuery, scalarQuery] : [scalarQuery, refQuery];
        const toPageObj = async (hit) => {
          const hitUuid = getEntityUuid(hit);
          return (await logseqApi.Editor.getPage(hitUuid)) || {
            id: getEntityId(hit),
            uuid: hitUuid,
            title: hit.title || hit["block/title"] || "",
            name: hit.name || hit["block/name"] || "",
            properties: hit.properties || hit["block/properties"] || {}
          };
        };
        for (const q of queries) {
          for (const t of targets) {
            try {
              const res = await logseqApi.DB.datascriptQuery(q, t);
              if (Array.isArray(res)) {
                for (const row of res) {
                  const hit = row && row[0];
                  if (hit && (hit["block/name"] || hit.name) && getEntityUuid(hit)) {
                    return toPageObj(hit);
                  }
                }
              }
            } catch (_) {
              // Opposite valueType or attribute missing
            }
          }
        }

        // Fallback scan: normalize stored ISBNs so hyphenated and compact forms match
        const descForPull = isbnDesc || makeMetaDescriptor(isbnProp, isbnPropName);
        const scanSpecs = [
          buildBlockPullSpec([descForPull], null),
          buildBlockPullSpec([{ ...descForPull, isRef: !Boolean(descForPull.isRef) }], null)
        ];
        for (const pullSpec of scanSpecs) {
          const scanQuery = `[:find (pull ?b [${pullSpec}]) :where [?b :block/name _] [?b ${attrKw} _]]`;
          try {
            const res = await logseqApi.DB.datascriptQuery(scanQuery);
            if (!Array.isArray(res)) continue;
            for (const row of res) {
              const hit = row && row[0];
              if (!hit || !(hit["block/name"] || hit.name) || !getEntityUuid(hit)) continue;
              const rawVal = readDescriptorValue(hit, descForPull);
              const valStr = await resolvePropDisplayString(logseqApi, rawVal, true);
              if (valStr && normalizeIsbn(valStr) === targetIsbn) {
                return toPageObj(hit);
              }
            }
          } catch (_) {
            // Try alternate pull spec
          }
        }
      }
    }
    return null;
  }

  if (Array.isArray(allMdPages)) {
    const scanOpts = cacheCtx
      ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded }
      : { skipPreBlockWhenPropsPresent: true };
    const cache = cacheCtx ? cacheCtx.pagePropsCache : null;
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(logseqApi, p, false, cache, scanOpts);
      const pIsbn = normalizeIsbn(extractPropString(readPropValue(props, null, isbnPropName)));
      if (pIsbn && pIsbn === targetIsbn) return p;
    }
  }
  return null;
}

async function findPageByTitleOrAlias(logseqApi, candidateTitle, allMdPages, cacheCtx) {
  if (!candidateTitle) return null;
  if (typeof logseqApi?.Editor?.getPage === "function") {
    const found = await logseqApi.Editor.getPage(candidateTitle);
    if (found) return found;
  }
  if (Array.isArray(allMdPages)) {
    const targetLower = String(candidateTitle).trim().toLowerCase();
    const scanOpts = cacheCtx
      ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded }
      : { skipPreBlockWhenPropsPresent: true };
    const cache = cacheCtx ? cacheCtx.pagePropsCache : null;
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(logseqApi, p, false, cache, scanOpts);
      const aliases = extractAliasList(readPropValue(props, null, "alias"));
      if (aliases.some((a) => a.toLowerCase() === targetLower)) {
        return p;
      }
    }
  }
  return null;
}

async function inspectCandidatePage(logseqApi, candidate, book, schema, settings, cacheCtx) {
  const props = await readPagePropsSafe(
    logseqApi,
    candidate,
    schema.isDbGraph,
    cacheCtx ? cacheCtx.pagePropsCache : null,
    cacheCtx ? { preBlockLoaded: cacheCtx.preBlockLoaded } : null
  );
  const syncIdKey = schema.trackingProps.syncId.ident;
  const existingSyncId = extractPropString(readPropValue(props, syncIdKey, PROP_SYNC_ID));
  const isbnPropDef = schema.isDbGraph ? schema.metaProps.isbn : null;
  const isbnPropName = String(settings.isbnProperty || DEFAULT_META_PROP_NAMES.isbn).trim();
  const rawExistingIsbn = isbnPropDef
    ? readPropValue(props, isbnPropDef.entity, isbnPropDef.name)
    : readPropValue(props, null, isbnPropName);
  const existingIsbn = normalizeIsbn(
    await resolvePropDisplayString(logseqApi, rawExistingIsbn, schema.isDbGraph)
  );
  const bookIsbn = normalizeIsbn(book.isbn);

  const authorPropDef = schema.isDbGraph ? schema.metaProps.author : null;
  const authorPropName = String(settings.authorProperty || DEFAULT_META_PROP_NAMES.author).trim();
  const rawExistingAuthor = authorPropDef
    ? readPropValue(props, authorPropDef.entity, authorPropDef.name)
    : readPropValue(props, null, authorPropName);
  const existingAuthorStr = await resolvePropDisplayString(logseqApi, rawExistingAuthor, schema.isDbGraph);

  const desiredBookTag = String(settings.bookTag || "Book").trim();
  let hasBookTag = false;
  if (schema.isDbGraph) {
    hasBookTag = schema.bookTag ? await entityHasTag(logseqApi, candidate, schema.bookTag, true) : false;
  } else {
    const tags = extractTagNamesFromMdProp(readPropValue(props, null, "tags"));
    hasBookTag = Boolean(desiredBookTag && tags.includes(desiredBookTag.toLowerCase()));
  }

  const syncIdMatches = Boolean(existingSyncId && existingSyncId === book.externalBookId);
  const syncIdConflicts = Boolean(existingSyncId && existingSyncId !== book.externalBookId);
  const isbnMatches = Boolean(bookIsbn && existingIsbn && bookIsbn === existingIsbn);
  const isbnConflicts = Boolean(bookIsbn && existingIsbn && bookIsbn !== existingIsbn);
  const hasBothAuthors = Boolean(
    Array.isArray(book.authors) && book.authors.length > 0 && existingAuthorStr
  );
  const authorMatches = hasBothAuthors && authorsOverlap(book.authors, existingAuthorStr);
  const authorConflicts = hasBothAuthors && !authorMatches;

  if (syncIdMatches) {
    return { verdict: "reuse" };
  }
  if (syncIdConflicts || isbnConflicts || authorConflicts) {
    return { verdict: "conflict-same-title" };
  }
  if (hasBookTag || isbnMatches || authorMatches) {
    return { verdict: "reuse" };
  }
  return { verdict: "conflict-concept" };
}

async function ensureNodeEntity(logseqApi, name, schema, tagEntity, dryRun, shouldAbort, writer) {
  const cleanName = sanitizeWikiLinkText(name);
  if (!cleanName) return null;
  let entityPage = await logseqApi.Editor.getPage(cleanName);
  if (!entityPage) {
    if (dryRun) return null;
    assertNotAborted(shouldAbort);
    entityPage = writer
      ? await writer.createPage(cleanName, {}, { redirect: false, createFirstBlock: false })
      : await logseqApi.Editor.createPage(cleanName, {}, { redirect: false, createFirstBlock: false });
    if (entityPage && schema.isDbGraph && tagEntity) {
      await addBlockTagIfMissing(logseqApi, entityPage, tagEntity, true, shouldAbort, writer, true);
    }
  }
  return entityPage;
}

async function ensureAuthorPage(logseqApi, authorName, schema, dryRun, shouldAbort, writer) {
  return ensureNodeEntity(logseqApi, authorName, schema, schema.authorTag, dryRun, shouldAbort, writer);
}

async function ensureBookPage(logseqApi, book, schema, settings, opts, stats) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, schema.isDbGraph);
  const titlePlan = (opts && opts.titlePlan) || null;
  const baseTitle = (titlePlan && titlePlan.baseTitle) || renderBookPageTitle(book, settings);
  let desiredTitle = (titlePlan && titlePlan.targetTitle) || baseTitle;
  let disambiguated = Boolean(titlePlan && titlePlan.disambiguated);
  let pageCollision = (titlePlan && titlePlan.pageCollision) || null;
  if (titlePlan && titlePlan.reason) {
    stats.warnings.push(titlePlan.reason);
  }

  const collisionPolicy =
    settings.pageTitleCollisionPolicy === "attach" || settings.pageTitleCollisionPolicy === "namespace"
      ? settings.pageTitleCollisionPolicy
      : "disambiguate";
  const collisionSuffix = String(settings.collisionSuffix || "Book").trim() || "Book";

  const cacheCtx = (opts && opts.cacheCtx) || null;
  const pagePropsCache = cacheCtx ? cacheCtx.pagePropsCache : null;
  const preBlockLoaded = cacheCtx ? cacheCtx.preBlockLoaded : null;
  const invalidatePagePropsCache = (uuid) => {
    if (!uuid) return;
    if (pagePropsCache) pagePropsCache.delete(uuid);
    if (preBlockLoaded) preBlockLoaded.delete(uuid);
  };

  let page = null;
  let pageCreated = false;
  let tagAdded = false;
  let allMdPages = null;

  // 1. Lookup by stable externalBookId (survives page renames!)
  if (schema.isDbGraph) {
    let lookup;
    if (cacheCtx && cacheCtx.globalSyncIdSupported && cacheCtx.globalSyncIdMap) {
      const prefetched = (cacheCtx.globalSyncIdMap.get(book.externalBookId) || []).filter(
        (item) => item && item.isPage
      );
      lookup = {
        match: prefetched[0] ? prefetched[0].entity : null,
        matches: prefetched.map((item) => item.entity),
        duplicateCount: prefetched.length
      };
    } else {
      lookup = await findEntitiesBySyncIdGraphWide(
        logseqApi,
        book.externalBookId,
        schema.trackingProps.syncId,
        { pluginId: schema.pluginId, entityKind: "page" }
      );
    }
    if (lookup.duplicateCount > 1) {
      stats.warnings.push(
        `Duplicate pages (${lookup.duplicateCount}) found for book sync ID ${book.externalBookId}; reusing first match.`
      );
    }
    const hit = lookup.match;
    if (hit && getEntityUuid(hit)) {
      const hitUuid = getEntityUuid(hit);
      page = (await logseqApi.Editor.getPage(hitUuid)) || {
        id: getEntityId(hit),
        uuid: hitUuid,
        title: hit.title || hit["block/title"] || desiredTitle,
        name: hit.name || hit["block/name"] || desiredTitle.toLowerCase(),
        properties: hit.properties || hit["block/properties"] || {}
      };
    }
  } else if (typeof logseqApi?.Editor?.getAllPages === "function") {
    if (cacheCtx && Array.isArray(cacheCtx.allMdPages)) {
      allMdPages = cacheCtx.allMdPages;
    } else {
      allMdPages = (await logseqApi.Editor.getAllPages()) || [];
      if (cacheCtx) cacheCtx.allMdPages = allMdPages;
    }
    let matches;
    if (cacheCtx && cacheCtx.mdPageSyncIdMap) {
      matches = cacheCtx.mdPageSyncIdMap.get(book.externalBookId) || [];
    } else {
      matches = [];
      const scanOpts = { skipPreBlockWhenPropsPresent: true, preBlockLoaded };
      for (const p of allMdPages) {
        const props = await readPagePropsSafe(logseqApi, p, false, pagePropsCache, scanOpts);
        if (extractPropString(readPropValue(props, null, PROP_SYNC_ID)) === book.externalBookId) {
          matches.push(p);
        }
      }
    }
    if (matches.length > 1) {
      stats.warnings.push(
        `Duplicate pages (${matches.length}) found for book sync ID ${book.externalBookId}; reusing first match.`
      );
    }
    if (matches.length > 0) page = matches[0];
  }

  // 2. Match by ISBN across sources (unifies same book from different e-readers)
  if (!page && book.isbn) {
    page = await findPageByIsbn(logseqApi, book.isbn, schema, allMdPages, settings, cacheCtx);
  }

  // 3. Match by rendered page title / book.title / alias:: with conflict checks
  if (!page) {
    let existingCandidate = await findPageByTitleOrAlias(logseqApi, desiredTitle, allMdPages, cacheCtx);

    // When using a custom bookPageTitleTemplate (e.g. "{{title}} (Book)"), only adopt a
    // fallback plain book.title match if it actually represents the same book (verdict: "reuse").
    // Never collide/double-suffix or mutate a concept page like [[Flow]].
    if (
      !existingCandidate &&
      !disambiguated &&
      book.title &&
      book.title.toLowerCase() !== desiredTitle.toLowerCase()
    ) {
      const fallbackCandidate = await findPageByTitleOrAlias(logseqApi, book.title, allMdPages, cacheCtx);
      if (fallbackCandidate) {
        const fallbackCheck = await inspectCandidatePage(
          logseqApi,
          fallbackCandidate,
          book,
          schema,
          settings,
          cacheCtx
        );
        if (fallbackCheck.verdict === "reuse") {
          existingCandidate = fallbackCandidate;
        }
      }
    }

    if (existingCandidate) {
      const check = await inspectCandidatePage(logseqApi, existingCandidate, book, schema, settings, cacheCtx);
      if (check.verdict === "reuse") {
        page = existingCandidate;
      } else if (check.verdict === "conflict-concept" && collisionPolicy === "attach") {
        page = existingCandidate;
        pageCollision = "concept-page";
        const safeTitle = sanitizeWikiLinkText(getEntityTitle(existingCandidate) || desiredTitle);
        stats.warnings.push(
          `Added this book's details and highlights to your existing "[[${safeTitle}]]" page, as set in your Settings.`
        );
      } else {
        // Disambiguate (never merge conflicting books, and avoid merging into concept pages unless policy === "attach")
        const isConcept = check.verdict === "conflict-concept";
        const candidateNames = buildDisambiguationCandidates(baseTitle, book, {
          namespaceFirst: isConcept && collisionPolicy === "namespace",
          collisionSuffix: isConcept && collisionPolicy === "disambiguate" ? collisionSuffix : ""
        });

        let resolvedTitle = "";
        for (const altTitle of candidateNames) {
          const altExisting = await findPageByTitleOrAlias(logseqApi, altTitle, allMdPages, cacheCtx);
          if (!altExisting) {
            resolvedTitle = altTitle;
            break;
          }
          const altCheck = await inspectCandidatePage(logseqApi, altExisting, book, schema, settings, cacheCtx);
          if (altCheck.verdict === "reuse") {
            page = altExisting;
            resolvedTitle = altTitle;
            break;
          }
        }

        if (!resolvedTitle && !page) {
          let n = 2;
          while (n < 100) {
            const numbered = `${baseTitle} (${n})`;
            const numExisting = await findPageByTitleOrAlias(logseqApi, numbered, allMdPages, cacheCtx);
            if (!numExisting) {
              resolvedTitle = numbered;
              break;
            }
            const numCheck = await inspectCandidatePage(logseqApi, numExisting, book, schema, settings, cacheCtx);
            if (numCheck.verdict === "reuse") {
              page = numExisting;
              resolvedTitle = numbered;
              break;
            }
            n++;
          }
        }

        if (resolvedTitle) {
          desiredTitle = resolvedTitle;
        }
        disambiguated = true;
        pageCollision = isConcept ? "concept-page" : "same-title";
        stats.warnings.push(
          isConcept
            ? `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" looks like a concept page; using "${desiredTitle}" for this book.`
            : `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" belongs to a different book; using "${desiredTitle}" instead.`
        );
      }
    }
  }

  // 4. In dry-run, never create missing pages
  if (!page && dryRun) {
    return { page: null, pageCreated: false, tagAdded: false, targetTitle: desiredTitle, disambiguated, pageCollision };
  }

  // 5. Create page if missing
  if (!page) {
    const initialProps = {};
    if (!schema.isDbGraph) {
      initialProps[PROP_SYNC_ID] = book.externalBookId;
      const desiredTag = sanitizeWikiLinkText(settings.bookTag || "Book");
      if (desiredTag) {
        initialProps.tags = /\s/.test(desiredTag) ? `[[${desiredTag}]]` : desiredTag;
      }
      const initialMeta = [
        ["author", book.authors],
        ["year", book.year],
        ["url", book.externalUrl],
        ["citation", book.citation],
        ["status", String(settings.defaultBookStatus || "").trim()]
      ];
      for (const [field, rawValue] of initialMeta) {
        const hasVal = Array.isArray(rawValue) ? rawValue.length > 0 : Boolean(rawValue);
        if (!hasVal) continue;
        const propName = String(
          settings[`${field}Property`] || DEFAULT_META_PROP_NAMES[field] || field
        ).trim();
        if (!propName) continue;
        const val =
          field === "author" && Array.isArray(rawValue)
            ? rawValue
                .map((a) => sanitizeWikiLinkText(a))
                .filter(Boolean)
                .map((a) => `[[${a}]]`)
                .join(", ")
            : Array.isArray(rawValue)
              ? rawValue.join(", ")
              : rawValue;
        if (val) initialProps[propName] = val;
      }
      if (book.isbn) {
        const isbnPropName = String(settings.isbnProperty || DEFAULT_META_PROP_NAMES.isbn).trim();
        if (isbnPropName) initialProps[isbnPropName] = book.isbn;
      }
    }
    assertNotAborted(shouldAbort);
    try {
      page = await writer.createPage(desiredTitle, initialProps, {
        redirect: false,
        createFirstBlock: false
      });
    } catch (createErr) {
      if (isAbortError(createErr)) throw createErr;
      const errMsg = createErr && createErr.message ? createErr.message : String(createErr || "");
      if (schema.isDbGraph && desiredTitle.includes("/") && /all parents are pages/i.test(errMsg)) {
        const originalTitle = desiredTitle;
        const parts = originalTitle
          .split("/")
          .map((seg) => seg.trim())
          .filter(Boolean);
        const parentSegments = parts.slice(0, -1);
        const collidingParent = parentSegments.find((seg) => Boolean(findBestTag(schema.tags, seg)));

        if (!collidingParent && parentSegments.length > 0) {
          let prefix = "";
          for (const seg of parentSegments) {
            prefix = prefix ? `${prefix}/${seg}` : seg;
            try {
              const existingParent =
                typeof logseqApi?.Editor?.getPage === "function"
                  ? await logseqApi.Editor.getPage(prefix)
                  : null;
              if (!existingParent) {
                assertNotAborted(shouldAbort);
                await writer.createPage(prefix, {}, {
                  redirect: false,
                  createFirstBlock: false
                });
              }
            } catch (parentErr) {
              if (isAbortError(parentErr)) throw parentErr;
            }
          }
          try {
            assertNotAborted(shouldAbort);
            page = await writer.createPage(originalTitle, initialProps, {
              redirect: false,
              createFirstBlock: false
            });
          } catch (retryErr) {
            if (isAbortError(retryErr)) throw retryErr;
            const retryMsg = retryErr && retryErr.message ? retryErr.message : String(retryErr || "");
            if (!/all parents are pages/i.test(retryMsg)) {
              throw retryErr;
            }
          }
        }

        if (!page) {
          const leaf = parts[parts.length - 1] || baseTitle;
          const suffix = sanitizeWikiLinkText(settings.collisionSuffix || "Book") || "Book";
          const fallbackTitle = `${leaf} (${suffix})`;
          const reasonParent = collidingParent || parentSegments[0] || originalTitle;
          desiredTitle = fallbackTitle;
          stats.warnings.push(
            `Could not create namespace page "${originalTitle}" because "${reasonParent}" is a tag (not a page) in this Logseq DB graph; created "${fallbackTitle}" instead. Use a template like "{{title}} (Book)" or a non-tag namespace.`
          );
          assertNotAborted(shouldAbort);
          page = await writer.createPage(fallbackTitle, initialProps, {
            redirect: false,
            createFirstBlock: false
          });
        }
      } else {
        throw createErr;
      }
    }
    if (!schema.isDbGraph && page && cacheCtx) {
      if (Array.isArray(cacheCtx.allMdPages)) {
        cacheCtx.allMdPages.push(page);
      }
      addToMdPageSyncIdMap(cacheCtx, book.externalBookId, page);
    }
    pageCreated = true;
  }

  if (!page) {
    throw new Error(`Could not find or create page for book: ${desiredTitle}`);
  }

  if (dryRun) {
    return { page, pageCreated: false, tagAdded: false, targetTitle: desiredTitle, disambiguated, pageCollision };
  }

  // Tag page with configured bookTag ONLY if not already tagged (avoids template race)
  if (schema.isDbGraph && schema.bookTag) {
    tagAdded = await addBlockTagIfMissing(logseqApi, page, schema.bookTag, true, shouldAbort, writer, pageCreated);
  }

  // Record stable externalBookId on the page
  const existingProps = await readPagePropsSafe(
    logseqApi,
    page,
    schema.isDbGraph,
    pagePropsCache,
    { preBlockLoaded }
  );
  let mdPreBlock = null;
  const getMdPropTargetUuid = async () => {
    if (schema.isDbGraph) return page.uuid;
    if (!mdPreBlock) {
      mdPreBlock = await resolveMarkdownPreBlock(logseqApi, page, shouldAbort, dryRun, writer);
    }
    return (mdPreBlock && mdPreBlock.uuid) || page.uuid;
  };

  const syncIdKey = schema.trackingProps.syncId.ident;
  if (!extractPropString(readPropValue(existingProps, syncIdKey, PROP_SYNC_ID))) {
    const targetUuid = await getMdPropTargetUuid();
    await setPropertySafe(logseqApi, targetUuid, syncIdKey, book.externalBookId, undefined, shouldAbort, writer);
    invalidatePagePropsCache(page.uuid);
    if (schema.isDbGraph) {
      addToGlobalSyncIdMap(cacheCtx, book.externalBookId, page, true);
    } else {
      addToMdPageSyncIdMap(cacheCtx, book.externalBookId, page);
    }
  }

  // Attach bookTag on existing Markdown page when policy === "attach"
  if (!schema.isDbGraph && pageCollision === "concept-page" && collisionPolicy === "attach") {
    const desiredTag = sanitizeWikiLinkText(settings.bookTag || "Book");
    if (desiredTag) {
      const currentTags = extractTagNamesFromMdProp(readPropValue(existingProps, null, "tags"));
      if (!currentTags.includes(desiredTag.toLowerCase())) {
        const formattedTag = /\s/.test(desiredTag) ? `[[${desiredTag}]]` : desiredTag;
        const existingRawTags = extractPropString(readPropValue(existingProps, null, "tags"));
        const nextTags = existingRawTags ? `${existingRawTags}, ${formattedTag}` : formattedTag;
        const targetUuid = await getMdPropTargetUuid();
        await setPropertySafe(logseqApi, targetUuid, "tags", nextTags, undefined, shouldAbort, writer);
        invalidatePagePropsCache(page.uuid);
      }
    }
  }

  // Populate ONLY currently empty metadata properties (never overwrite user edits)
  const metaValues = [
    ["author", book.authors],
    ["year", book.year],
    ["url", book.externalUrl],
    ["citation", book.citation],
    ["status", String(settings.defaultBookStatus || "").trim()],
    ["isbn", book.isbn]
  ];

  for (const [field, rawValue] of metaValues) {
    const hasVal = Array.isArray(rawValue) ? rawValue.length > 0 : Boolean(rawValue);
    if (!hasVal) continue;

    if (schema.isDbGraph) {
      const metaDef = schema.metaProps[field];
      if (!metaDef || !metaDef.entity) continue;
      const currentVal = readPropValue(existingProps, metaDef.entity, metaDef.name);
      if (currentVal !== undefined) continue;

      if (metaDef.isNode) {
        const names = Array.isArray(rawValue)
          ? rawValue.map((v) => sanitizeWikiLinkText(v)).filter(Boolean)
          : [sanitizeWikiLinkText(String(rawValue).replace(/^\[\[/, "").replace(/\]\]$/, ""))].filter(Boolean);
        if (names.length === 0) continue;

        const nodeTag = field === "author" ? schema.authorTag : null;
        if (field === "author" && names.length > 1 && !metaDef.isMany) {
          stats.warnings.push(
            `Book "${book.title || desiredTitle}" has ${names.length} authors (${names.join(", ")}), but "${metaDef.name}" has cardinality "one"; storing only "${names[0]}".`
          );
        }

        if (metaDef.isMany) {
          const ids = [];
          for (const name of names) {
            const nodePage = await ensureNodeEntity(
              logseqApi,
              name,
              schema,
              nodeTag,
              false,
              shouldAbort,
              writer
            );
            const nodeId = getEntityId(nodePage);
            if (nodeId !== undefined) ids.push(nodeId);
          }
          if (ids.length > 0) {
            await setPropertySafe(
              logseqApi,
              page.uuid,
              metaDef.key,
              ids,
              { entityId: true },
              shouldAbort,
              writer
            );
            invalidatePagePropsCache(page.uuid);
          }
        } else {
          const nodePage = await ensureNodeEntity(
            logseqApi,
            names[0],
            schema,
            nodeTag,
            false,
            shouldAbort,
            writer
          );
          const nodeId = getEntityId(nodePage);
          if (nodeId !== undefined) {
            await setPropertySafe(
              logseqApi,
              page.uuid,
              metaDef.key,
              nodeId,
              { entityId: true },
              shouldAbort,
              writer
            );
            invalidatePagePropsCache(page.uuid);
          }
        }
      } else {
        let val = Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
        if (field === "year") {
          const parsedYear = parseYearValue(val, metaDef);
          if (parsedYear === null) {
            if (String(val == null ? "" : val).trim()) {
              stats.warnings.push(
                `Skipped writing non-numeric year "${val}" to numeric property "${metaDef.name}" on "${book.title || desiredTitle}".`
              );
            }
            continue;
          }
          val = parsedYear;
        }
        await setPropertySafe(logseqApi, page.uuid, metaDef.key, val, undefined, shouldAbort, writer);
        invalidatePagePropsCache(page.uuid);
      }
    } else {
      const propName = String(
        settings[`${field}Property`] || DEFAULT_META_PROP_NAMES[field] || field
      ).trim();
      if (!propName) continue;
      const currentVal = readPropValue(existingProps, null, propName);
      if (currentVal !== undefined) continue;
      const val =
        field === "author" && Array.isArray(rawValue)
          ? rawValue
              .map((a) => sanitizeWikiLinkText(a))
              .filter(Boolean)
              .map((a) => `[[${a}]]`)
              .join(", ")
          : Array.isArray(rawValue)
            ? rawValue.join(", ")
            : rawValue;
      if (!val) continue;
      const targetUuid = await getMdPropTargetUuid();
      await setPropertySafe(logseqApi, targetUuid, propName, val, undefined, shouldAbort, writer);
      invalidatePagePropsCache(page.uuid);
    }
  }

  return { page, pageCreated, tagAdded, targetTitle: desiredTitle, disambiguated, pageCollision };
}

async function ensureSectionBlock(logseqApi, page, tree, sectionHeading, isDbGraph, dryRun, shouldAbort, writer) {
  const cleanHeading = String(sectionHeading || "").trim();
  if (!cleanHeading) return null;

  const targetNorm = formatter.normalizeHeadingText(cleanHeading);
  const topBlocks = [];
  for (const rawTop of tree || []) {
    const topBlock = await resolveBlockTuple(logseqApi, rawTop);
    if (!topBlock) continue;
    if (formatter.normalizeHeadingText(getBlockRawText(topBlock, isDbGraph)) === targetNorm) {
      return topBlock;
    }
    topBlocks.push(topBlock);
  }

  // Depth 2: check direct children of top-level blocks (e.g., Notes -> Reference Jots)
  for (const topBlock of topBlocks) {
    for (const rawChild of Array.isArray(topBlock.children) ? topBlock.children : []) {
      const childBlock = await resolveBlockTuple(logseqApi, rawChild);
      if (!childBlock) continue;
      if (formatter.normalizeHeadingText(getBlockRawText(childBlock, isDbGraph)) === targetNorm) {
        return childBlock;
      }
    }
  }

  if (dryRun) return null;
  const textToInsert = isDbGraph ? cleanHeading.replace(/^#{1,6}\s+/, "").trim() : cleanHeading;
  if (!textToInsert) return null;
  assertNotAborted(shouldAbort);
  return writer
    ? writer.appendBlockInPage(page.uuid, textToInsert)
    : logseqApi.Editor.appendBlockInPage(page.uuid, textToInsert);
}

async function ensureChapterBlock(
  logseqApi,
  page,
  sectionBlock,
  tree,
  locatorOrEntry,
  chapterCache,
  isDbGraph,
  dryRun,
  shouldAbort,
  writer
) {
  const cleanLocator = formatter.sanitizeImportedText(extractChapterHeading(locatorOrEntry));
  if (!cleanLocator) return null;
  const norm = formatter.normalizeHeadingText(cleanLocator);
  if (!norm) return null;
  if (chapterCache.has(norm)) return chapterCache.get(norm);

  const candidates = sectionBlock
    ? Array.isArray(sectionBlock.children)
      ? sectionBlock.children
      : []
    : Array.isArray(tree)
      ? tree
      : [];

  for (const rawChild of candidates) {
    const child = await resolveBlockTuple(logseqApi, rawChild);
    if (!child) continue;
    if (formatter.normalizeHeadingText(getBlockRawText(child, isDbGraph)) === norm) {
      chapterCache.set(norm, child);
      return child;
    }
  }

  if (dryRun) return null;
  assertNotAborted(shouldAbort);
  const created = sectionBlock
    ? writer
      ? await writer.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false })
      : await logseqApi.Editor.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false })
    : writer
      ? await writer.appendBlockInPage(page.uuid, cleanLocator)
      : await logseqApi.Editor.appendBlockInPage(page.uuid, cleanLocator);

  if (created) {
    if (sectionBlock) {
      if (!Array.isArray(sectionBlock.children)) sectionBlock.children = [];
      sectionBlock.children.push(created);
    } else if (Array.isArray(tree)) {
      tree.push(created);
    }
    chapterCache.set(norm, created);
  }
  return created || null;
}

async function findSyncedChild(logseqApi, parentBlock, schema) {
  const children = Array.isArray(parentBlock && parentBlock.children) ? parentBlock.children : [];
  const roleIdent = schema.trackingProps.role.ident;
  for (const rawChild of children) {
    const child = await resolveBlockTuple(logseqApi, rawChild);
    if (!child) continue;
    const props = await readBlockPropsSafe(logseqApi, child);
    const role = extractPropString(readPropValue(props, roleIdent, PROP_ROLE));
    if (role === ROLE_SYNCED_CHILD) {
      return child;
    }
  }
  return null;
}

function buildMdBlockTextWithProps(body, propMap) {
  const lines = body ? [body] : [];
  for (const [k, v] of Object.entries(propMap)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      lines.push(`${k}:: ${v}`);
    }
  }
  return lines.join("\n");
}

function formatMdTagToken(tagName) {
  const cleanTag = String(tagName || "").trim().replace(/^#+/, "").trim();
  if (!cleanTag) return "";
  return /\s/.test(cleanTag) ? `#[[${cleanTag}]]` : `#${cleanTag}`;
}

function slugifyMdPropKey(raw, fallback) {
  return (
    String(raw || fallback)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-") || fallback
  );
}

function appendMdTagIfMissing(text, tagName) {
  const token = formatMdTagToken(tagName);
  if (!token) return text;
  const base = String(text || "");
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRe = new RegExp(`(?:^|[^\\w#\\-/])${escaped}(?:$|[^\\w#\\-/])`, "i");
  if (tagRe.test(base)) return base;
  if (!base) return token;
  const lines = base.replace(/\r\n/g, "\n").split("\n");
  const lastLine = lines[lines.length - 1] || "";
  if (/^\s*>/.test(lastLine)) {
    return `${base}\n\n${token}`;
  }
  return `${base} ${token}`;
}

function appendMdQuoteTagProps(text, quoteTagName, locationKey, locatorValue, sourceKey, sourceTitle) {
  let out = appendMdTagIfMissing(text, quoteTagName);
  const propLines = [];
  if (locationKey && locatorValue) {
    propLines.push(`${locationKey}:: ${locatorValue}`);
  }
  if (sourceKey && sourceTitle) {
    propLines.push(`${sourceKey}:: [[${sourceTitle}]]`);
  }
  if (propLines.length > 0) {
    out = out ? `${out}\n${propLines.join("\n")}` : propLines.join("\n");
  }
  return out;
}

function formatJournalEntryCounts(addedHighlights, addedNotes, totalAdded) {
  const parts = [];
  if (addedHighlights > 0) {
    parts.push(`${addedHighlights} ${addedHighlights === 1 ? "highlight" : "highlights"}`);
  }
  if (addedNotes > 0) {
    parts.push(`${addedNotes} ${addedNotes === 1 ? "note" : "notes"}`);
  }
  if (parts.length === 0) {
    parts.push(`${totalAdded} ${totalAdded === 1 ? "entry" : "entries"}`);
  }
  return `+${parts.join(", ")}`;
}

async function applyQuoteTagMetadata(logseqApi, blk, page, entryLocator, schema, shouldAbort, writer) {
  if (!blk || !blk.uuid || !schema.isDbGraph || !schema.quoteTag) return;
  await addBlockTagIfMissing(logseqApi, blk, schema.quoteTag, true, shouldAbort, writer);

  if (schema.locationProp && schema.locationProp.entity && entryLocator) {
    await setPropertySafe(logseqApi, blk.uuid, schema.locationProp.key, entryLocator, undefined, shouldAbort, writer);
  }

  if (schema.sourceProp && schema.sourceProp.entity && page) {
    const pageId = getEntityId(page);
    if (schema.sourceProp.isNode && pageId !== undefined) {
      const value = schema.sourceProp.isMany ? [pageId] : pageId;
      await setPropertySafe(
        logseqApi,
        blk.uuid,
        schema.sourceProp.key,
        value,
        { entityId: true },
        shouldAbort,
        writer
      );
    } else {
      const pageTitle = page.title || page.name || "";
      if (pageTitle) {
        const value = schema.sourceProp.isMany ? [pageTitle] : pageTitle;
        await setPropertySafe(logseqApi, blk.uuid, schema.sourceProp.key, value, undefined, shouldAbort, writer);
      }
    }
  }
}

function formatEntryForSync(entry, schema, settings, opts) {
  const requestedQuoteStyle =
    opts && (opts.quoteStyle === "quote-tag" || opts.quoteStyle === "blockquote")
      ? opts.quoteStyle
      : settings.quoteStyle === "quote-tag"
        ? "quote-tag"
        : "blockquote";
  const hasQuoteTag = schema.isDbGraph ? Boolean(schema.quoteTag) : true;
  const quoteStyle =
    requestedQuoteStyle === "quote-tag" && !hasQuoteTag ? "blockquote" : requestedQuoteStyle;
  const suppressLocator = Boolean(opts && opts.suppressLocator);
  const hasDisplayLocator = Boolean(opts && opts.displayLocator !== undefined);
  const entryForFormat =
    hasDisplayLocator && opts.displayLocator !== entry.locator
      ? { ...entry, locator: opts.displayLocator }
      : entry;
  const colorTagMap = opts && opts.colorTagMap ? opts.colorTagMap : Object.create(null);
  const entryColorKey = String((entry && entry.color) || "").trim().toLowerCase();
  const matchedColorTag =
    entryColorKey && Object.prototype.hasOwnProperty.call(colorTagMap, entryColorKey)
      ? colorTagMap[entryColorKey] || ""
      : "";
  const sourceTitle = sanitizeWikiLinkText((opts && opts.sourceTitle) || "this book");
  const hasLocationProp = schema.isDbGraph
    ? Boolean(schema.locationProp && schema.locationProp.entity)
    : true;

  const formatted =
    formatter.formatEntryBlocks(entryForFormat, {
      entryLayout: settings.entryLayout || "note-first",
      quoteStyle,
      suppressLocator,
      hasLocationProp,
      includeSourceLink: settings.includeSourceLink === true,
      sourceTitle
    }) || {};

  let parentText = formatted.parentText || "";
  let childText = formatted.childText || null;
  const parentIsQuote = Boolean(formatted.parentIsQuote);
  const childIsQuote = Boolean(formatted.childIsQuote);
  const entryLocator = entry.locator || formatted.locator || "";

  if (!schema.isDbGraph && matchedColorTag) {
    parentText = appendMdTagIfMissing(parentText, matchedColorTag);
  }

  if (!schema.isDbGraph && quoteStyle === "quote-tag") {
    const mdQuoteTagName = String(settings.quoteTag || "Quote").trim() || "Quote";
    const mdLocationKey = slugifyMdPropKey(settings.locationProperty, "location");
    const mdSourceKey = slugifyMdPropKey(settings.sourceProperty, "source");
    const mdLocatorVal = suppressLocator ? "" : entryLocator;
    if (parentIsQuote) {
      parentText = appendMdQuoteTagProps(
        parentText,
        mdQuoteTagName,
        mdLocationKey,
        mdLocatorVal,
        mdSourceKey,
        sourceTitle
      );
    }
    if (childText && childIsQuote) {
      childText = appendMdQuoteTagProps(
        childText,
        mdQuoteTagName,
        mdLocationKey,
        mdLocatorVal,
        mdSourceKey,
        sourceTitle
      );
    }
  }

  return {
    quoteStyle,
    matchedColorTag,
    parentText,
    childText,
    parentIsQuote,
    childIsQuote,
    entryLocator
  };
}

async function reconcileEntry(
  logseqApi,
  page,
  parentContainer,
  entry,
  schema,
  settings,
  indexBySyncId,
  stats,
  bookStats,
  opts
) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, schema.isDbGraph);
  const bookTitle = (opts && opts.bookTitle) || (page && (page.title || page.name)) || "this book";
  const sourceTitle = sanitizeWikiLinkText(
    (opts && opts.sourceTitle) || (page && (page.title || page.name)) || bookTitle
  );
  const samplePageName =
    (page && (page.title || page.name)) ||
    (opts && opts.pageName) ||
    bookTitle ||
    "Untitled";

  const {
    quoteStyle,
    matchedColorTag,
    parentText,
    childText,
    parentIsQuote,
    childIsQuote,
    entryLocator
  } = formatEntryForSync(entry, schema, settings, { ...(opts || {}), sourceTitle });

  const mdProcessedName = !schema.isDbGraph && schema.processedProp ? schema.processedProp.name : "";
  const parentTextForHash = mdProcessedName
    ? `${parentText}\n${mdProcessedName}:: false`
    : parentText;
  const parentRenderedHash = model.stableHash(formatter.normalizeBlockTextForCompare(parentTextForHash));
  const childRenderedHash = childText
    ? model.stableHash(formatter.normalizeBlockTextForCompare(childText))
    : "";

  const syncIdIdent = schema.trackingProps.syncId.ident;
  const contentHashIdent = schema.trackingProps.contentHash.ident;
  const renderedHashIdent = schema.trackingProps.renderedHash.ident;
  const roleIdent = schema.trackingProps.role.ident;

  // Check book page index first, then graph-wide prefetch map (or targeted fallback query)
  const cacheCtx = (opts && opts.cacheCtx) || null;
  const tombstoneSyncIds = (opts && opts.tombstoneSyncIds) || null;
  const syncedEntryIdSet = (opts && opts.syncedEntryIdSet) || null;
  const recordSyncedEntryId = () => {
    if (syncedEntryIdSet && entry.syncId) syncedEntryIdSet.add(entry.syncId);
  };

  let indexed = indexBySyncId.get(entry.syncId) || null;
  let existing = indexed ? indexed.block || indexed : null;
  let resolvedProps = indexed && indexed.resolvedProps ? indexed.resolvedProps : null;

  if (!existing) {
    let lookup;
    if (schema.isDbGraph && cacheCtx && cacheCtx.globalSyncIdSupported && cacheCtx.globalSyncIdMap) {
      const prefetched = (cacheCtx.globalSyncIdMap.get(entry.syncId) || []).filter(
        (item) => item && !item.isPage
      );
      lookup = {
        match: prefetched[0] ? prefetched[0].entity : null,
        matches: prefetched.map((item) => item.entity),
        duplicateCount: prefetched.length
      };
    } else if (schema.isDbGraph) {
      lookup = await findEntitiesBySyncIdGraphWide(
        logseqApi,
        entry.syncId,
        schema.trackingProps.syncId,
        { pluginId: schema.pluginId, entityKind: "block" }
      );
    } else if (cacheCtx && cacheCtx.mdBlockPrefetchSupported && cacheCtx.mdBlockSyncIdMap) {
      const prefetched = cacheCtx.mdBlockSyncIdMap.get(entry.syncId) || [];
      lookup = {
        match: prefetched[0] || null,
        matches: prefetched,
        duplicateCount: prefetched.length
      };
    } else if (cacheCtx && cacheCtx.mdBlockLookupCache && cacheCtx.mdBlockLookupCache.has(entry.syncId)) {
      lookup = cacheCtx.mdBlockLookupCache.get(entry.syncId);
    } else {
      lookup = await findMarkdownBlockBySyncIdGraphWide(logseqApi, entry.syncId);
      if (cacheCtx && cacheCtx.mdBlockLookupCache) {
        cacheCtx.mdBlockLookupCache.set(entry.syncId, lookup);
      }
    }
    if (lookup.duplicateCount > 1) {
      stats.warnings.push(
        `Duplicate blocks (${lookup.duplicateCount}) found for sync ID ${entry.syncId}; reusing first match.`
      );
    }
    const hit = lookup.match;
    if (hit && getEntityUuid(hit)) {
      const hitUuid = getEntityUuid(hit);
      existing =
        (typeof logseqApi?.Editor?.getBlock === "function"
          ? await logseqApi.Editor.getBlock(hitUuid, { includeChildren: true })
          : null) || {
          id: getEntityId(hit),
          uuid: hitUuid,
          content: hit.content || hit["block/content"] || hit.title || hit["block/title"] || "",
          title: hit.title || hit["block/title"] || "",
          properties: hit.properties || hit["block/properties"] || {},
          propertiesTextValues:
            hit.propertiesTextValues || hit["block/properties-text-values"] || undefined,
          children: []
        };
    }
  }

  const recordAddedEntry = () => {
    stats.added++;
    bookStats.added++;
    const entryType = String((entry && entry.entryType) || "").toUpperCase();
    if (entryType === "NOTE" || entryType === "BOOK_NOTE") {
      bookStats.addedNotes = (bookStats.addedNotes || 0) + 1;
    } else {
      bookStats.addedHighlights = (bookStats.addedHighlights || 0) + 1;
    }
    recordSyncedEntryId();
  };

  if (!existing) {
    if (
      settings.skipDeletedEntries === true &&
      tombstoneSyncIds &&
      entry.syncId &&
      tombstoneSyncIds.has(entry.syncId)
    ) {
      stats.skippedDeleted++;
      bookStats.skippedDeleted++;
      return;
    }
    if (dryRun) {
      recordAddedEntry();
      pushSampleNote(stats, {
        bookTitle: String(bookTitle || "Untitled"),
        pageName: samplePageName,
        parentText,
        childText,
        isNewBook: false,
        isUpdate: false
      });
      return;
    }

    const mdProps = {
      [PROP_SYNC_ID]: entry.syncId,
      [PROP_CONTENT_HASH]: entry.contentHash,
      [PROP_RENDERED_HASH]: parentRenderedHash
    };
    if (!schema.isDbGraph && schema.processedProp && schema.processedProp.name) {
      mdProps[schema.processedProp.name] = "false";
    }

    const contentToInsert = schema.isDbGraph
      ? parentText
      : buildMdBlockTextWithProps(parentText, mdProps);

    const insertOpts = { sibling: false, before: settings.insertAt === "top" };
    let created;
    if (parentContainer) {
      assertNotAborted(shouldAbort);
      created = await writer.insertBlock(parentContainer.uuid, contentToInsert, insertOpts);
    } else if (settings.insertAt === "top") {
      let mdPreBlock = null;
      if (!schema.isDbGraph) {
        let currentTree = opts && Array.isArray(opts.pageTree) ? opts.pageTree : null;
        if (!currentTree && typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
          try {
            currentTree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
          } catch (_) {
            currentTree = [];
          }
        }
        const firstBlock =
          Array.isArray(currentTree) && currentTree[0]
            ? await resolveBlockTuple(logseqApi, currentTree[0])
            : null;
        if (
          firstBlock &&
          firstBlock.uuid &&
          (firstBlock["preBlock?"] === true ||
            firstBlock["block/pre-block?"] === true ||
            isMarkdownPreBlock(firstBlock))
        ) {
          mdPreBlock = firstBlock;
        }
      }
      assertNotAborted(shouldAbort);
      if (mdPreBlock && typeof logseqApi?.Editor?.insertBlock === "function") {
        created = await writer.insertBlock(mdPreBlock.uuid, contentToInsert, {
          sibling: true,
          before: false
        });
      } else if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
        created = await writer.prependBlockInPage(page.uuid, contentToInsert);
      } else {
        created = await writer.appendBlockInPage(page.uuid, contentToInsert);
      }
    } else {
      assertNotAborted(shouldAbort);
      created = await writer.appendBlockInPage(page.uuid, contentToInsert);
    }

    try {
      if (created && created.uuid && schema.isDbGraph) {
        // Commit-marker write order: syncId FIRST, contentHash LAST so partial
        // writes are healed on retry instead of stranded as "unchanged".
        await setPropertySafe(logseqApi, created.uuid, syncIdIdent, entry.syncId, undefined, shouldAbort, writer);
        await setPropertySafe(
          logseqApi,
          created.uuid,
          renderedHashIdent,
          parentRenderedHash,
          undefined,
          shouldAbort,
          writer
        );

        if (schema.processedProp && schema.processedProp.entity) {
          await setPropertySafe(logseqApi, created.uuid, schema.processedProp.key, false, undefined, shouldAbort, writer);
        }

        if (quoteStyle === "quote-tag" && parentIsQuote) {
          await applyQuoteTagMetadata(logseqApi, created, page, entryLocator, schema, shouldAbort, writer);
        }

        if (matchedColorTag) {
          const colorTag = findBestTag(schema.tags, matchedColorTag);
          if (colorTag) {
            await addBlockTagIfMissing(logseqApi, created, colorTag, true, shouldAbort, writer);
          }
        }
      }

      if (created && created.uuid && childText) {
        const childContent = schema.isDbGraph
          ? childText
          : buildMdBlockTextWithProps(childText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD,
              [PROP_RENDERED_HASH]: childRenderedHash
            });
        assertNotAborted(shouldAbort);
        const childCreated = await writer.insertBlock(created.uuid, childContent, { sibling: false });
        if (childCreated && childCreated.uuid && schema.isDbGraph) {
          await setPropertySafe(
            logseqApi,
            childCreated.uuid,
            roleIdent,
            ROLE_SYNCED_CHILD,
            undefined,
            shouldAbort,
            writer
          );
          await setPropertySafe(
            logseqApi,
            childCreated.uuid,
            renderedHashIdent,
            childRenderedHash,
            undefined,
            shouldAbort,
            writer
          );
          if (quoteStyle === "quote-tag" && childIsQuote) {
            await applyQuoteTagMetadata(logseqApi, childCreated, page, entryLocator, schema, shouldAbort, writer);
          }
        }
      }

      if (created && created.uuid && schema.isDbGraph) {
        // Commit marker written LAST
        await setPropertySafe(logseqApi, created.uuid, contentHashIdent, entry.contentHash, undefined, shouldAbort, writer);
      }
    } catch (postInsertErr) {
      if (created && isAbortError(postInsertErr)) {
        if (created.uuid) {
          recordCreatedBlock(stats, {
            bookTitle,
            pageName: samplePageName,
            uuid: created.uuid,
            syncId: entry.syncId || "",
            entryType: entry.entryType || "HIGHLIGHT"
          });
        }
        recordAddedEntry();
      }
      throw postInsertErr;
    }

    if (created) {
      if (created.uuid) {
        recordCreatedBlock(stats, {
          bookTitle,
          pageName: samplePageName,
          uuid: created.uuid,
          syncId: entry.syncId || "",
          entryType: entry.entryType || "HIGHLIGHT"
        });
      }
      const cachedProps = {
        syncId: entry.syncId,
        contentHash: entry.contentHash,
        renderedHash: parentRenderedHash,
        role: "",
        processed: schema.processedProp ? false : undefined
      };
      created.properties = {
        ...(created.properties || {}),
        [syncIdIdent]: entry.syncId,
        [contentHashIdent]: entry.contentHash,
        [renderedHashIdent]: parentRenderedHash
      };
      if (schema.processedProp && schema.processedProp.entity) {
        created.properties[schema.processedProp.key] = false;
      }
      indexBySyncId.set(entry.syncId, { block: created, resolvedProps: cachedProps });
      if (schema.isDbGraph) {
        addToGlobalSyncIdMap(cacheCtx, entry.syncId, created, false, getEntityId(page));
      } else {
        addToMdBlockSyncIdMap(cacheCtx, entry.syncId, created);
        if (cacheCtx && cacheCtx.mdBlockLookupCache) {
          cacheCtx.mdBlockLookupCache.set(entry.syncId, {
            match: created,
            matches: [created],
            duplicateCount: 1
          });
        }
      }
    }
    recordAddedEntry();
    return;
  }

  // Existing entry found — never duplicate!
  const existingProps = await readBlockPropsSafe(logseqApi, existing);
  const storedHash =
    (resolvedProps && resolvedProps.contentHash) ||
    extractPropString(readPropValue(existingProps, contentHashIdent, PROP_CONTENT_HASH));
  if (storedHash === entry.contentHash) {
    stats.unchanged++;
    bookStats.unchanged++;
    recordSyncedEntryId();
    return;
  }

  if (settings.updateEditedEntries === false && storedHash) {
    stats.unchanged++;
    bookStats.unchanged++;
    recordSyncedEntryId();
    return;
  }

  // Freeze updates if user marked the entry as processed
  if (schema.processedProp) {
    const processedVal =
      resolvedProps && resolvedProps.processed !== undefined
        ? resolvedProps.processed
        : readPropValue(existingProps, schema.processedProp.ident, schema.processedProp.name);
    if (isTruthyPropValue(processedVal)) {
      stats.skippedLocalEdit++;
      bookStats.skippedLocalEdit++;
      recordSyncedEntryId();
      return;
    }
  }

  // Local-edit safety guard (fail closed): only overwrite when renderedHash matches
  // (or when recovering an uncommitted partial insert with no storedHash whose text matches).
  const storedRenderedHash =
    (resolvedProps && resolvedProps.renderedHash) ||
    extractPropString(readPropValue(existingProps, renderedHashIdent, PROP_RENDERED_HASH));
  const existingRawText = getBlockRawText(existing, schema.isDbGraph);
  const currentNormText = formatter.normalizeBlockTextForCompare(existingRawText);
  const currentRenderedHash = model.stableHash(currentNormText);
  const isUncommittedExactMatch = !storedHash && currentRenderedHash === parentRenderedHash;

  if (currentNormText && !isUncommittedExactMatch) {
    if (!storedRenderedHash || currentRenderedHash !== storedRenderedHash) {
      stats.skippedLocalEdit++;
      bookStats.skippedLocalEdit++;
      recordSyncedEntryId();
      if (!storedRenderedHash) {
        stats.warnings.push(
          `Skipped updating a note in "${bookTitle}" because we couldn't tell whether you edited it in Logseq. Left it untouched to be safe.`
        );
      }
      return;
    }
  }

  if (dryRun) {
    stats.updated++;
    bookStats.updated++;
    recordSyncedEntryId();
    pushSampleNote(stats, {
      bookTitle: String(bookTitle || "Untitled"),
      pageName: samplePageName,
      parentText,
      childText,
      isNewBook: false,
      isUpdate: true
    });
    return;
  }

  let effectiveParentRenderedHash = parentRenderedHash;
  let updatedParentContent = parentText;

  if (!schema.isDbGraph) {
    const mdBuilt = buildMdBlockWithForeignAndTracking(parentText, existingRawText, {
      [PROP_SYNC_ID]: entry.syncId,
      [PROP_CONTENT_HASH]: entry.contentHash
    });
    updatedParentContent = mdBuilt.content;
    effectiveParentRenderedHash = mdBuilt.renderedHash;
  }

  assertNotAborted(shouldAbort);
  await writer.updateBlock(existing.uuid, updatedParentContent);
  try {
    if (schema.isDbGraph) {
      await setPropertySafe(
        logseqApi,
        existing.uuid,
        renderedHashIdent,
        effectiveParentRenderedHash,
        undefined,
        shouldAbort,
        writer
      );

      // Apply #Quote metadata on remote note -> bare highlight transitions and uncommitted heals
      if (quoteStyle === "quote-tag" && parentIsQuote) {
        await applyQuoteTagMetadata(logseqApi, existing, page, entryLocator, schema, shouldAbort, writer);
      }

      // If healing an uncommitted insert, ensure processedProp & color tag are set
      if (!storedHash) {
        if (schema.processedProp && schema.processedProp.entity) {
          const curProc = readPropValue(existingProps, schema.processedProp.ident, schema.processedProp.name);
          if (curProc === undefined) {
            await setPropertySafe(logseqApi, existing.uuid, schema.processedProp.key, false, undefined, shouldAbort, writer);
          }
        }
        if (matchedColorTag) {
          const colorTag = findBestTag(schema.tags, matchedColorTag);
          if (colorTag) {
            await addBlockTagIfMissing(logseqApi, existing, colorTag, true, shouldAbort, writer);
          }
        }
      }
    }

    // Reconcile synced child without touching user-written child blocks
    const syncedChild = await findSyncedChild(logseqApi, existing, schema);
    if (childText) {
      // Warn if a remote edit transitioned a bare #Quote highlight into a note+child block
      if (
        schema.isDbGraph &&
        quoteStyle === "quote-tag" &&
        !parentIsQuote &&
        schema.quoteTag &&
        (await entityHasTag(logseqApi, existing, schema.quoteTag, true))
      ) {
        stats.warnings.push(
          `A highlight in "${bookTitle}" now has a note attached in your reader. Its #Quote tag is still on the note itself if you'd like to remove it.`
        );
      }

      if (syncedChild && syncedChild.uuid) {
        const childProps = await readBlockPropsSafe(logseqApi, syncedChild);
        const storedChildRenderedHash = extractPropString(
          readPropValue(childProps, renderedHashIdent, PROP_RENDERED_HASH)
        );
        const childRawText = getBlockRawText(syncedChild, schema.isDbGraph);
        const currentChildNorm = formatter.normalizeBlockTextForCompare(childRawText);
        const currentChildHash = model.stableHash(currentChildNorm);
        const canUpdateChild =
          !currentChildNorm ||
          (storedChildRenderedHash && currentChildHash === storedChildRenderedHash) ||
          (!storedHash && currentChildHash === childRenderedHash);

        if (canUpdateChild) {
          let nextChildContent = childText;
          let effectiveChildRenderedHash = childRenderedHash;
          if (!schema.isDbGraph) {
            const childBuilt = buildMdBlockWithForeignAndTracking(childText, childRawText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD
            });
            nextChildContent = childBuilt.content;
            effectiveChildRenderedHash = childBuilt.renderedHash;
          }
          assertNotAborted(shouldAbort);
          await writer.updateBlock(syncedChild.uuid, nextChildContent);
          if (schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              syncedChild.uuid,
              renderedHashIdent,
              effectiveChildRenderedHash,
              undefined,
              shouldAbort,
              writer
            );
          }
        } else {
          stats.skippedLocalEdit++;
          bookStats.skippedLocalEdit++;
          if (!storedChildRenderedHash) {
            stats.warnings.push(
              `Skipped updating a quote in "${bookTitle}" because we couldn't tell whether you edited it in Logseq. Left it untouched to be safe.`
            );
          }
        }
      } else {
        const nextChildContent = schema.isDbGraph
          ? childText
          : buildMdBlockTextWithProps(childText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD,
              [PROP_RENDERED_HASH]: childRenderedHash
            });
        assertNotAborted(shouldAbort);
        const newChild = await writer.insertBlock(existing.uuid, nextChildContent, { sibling: false });
        if (newChild && newChild.uuid && schema.isDbGraph) {
          await setPropertySafe(
            logseqApi,
            newChild.uuid,
            roleIdent,
            ROLE_SYNCED_CHILD,
            undefined,
            shouldAbort,
            writer
          );
          await setPropertySafe(
            logseqApi,
            newChild.uuid,
            renderedHashIdent,
            childRenderedHash,
            undefined,
            shouldAbort,
            writer
          );
          if (quoteStyle === "quote-tag" && childIsQuote) {
            await applyQuoteTagMetadata(logseqApi, newChild, page, entryLocator, schema, shouldAbort, writer);
          }
        }
      }
    } else if (syncedChild && syncedChild.uuid) {
      // Remote note was removed (childText transitioned to null): clear unedited synced-child
      // non-destructively (no deletion APIs) so duplicate quote text is not left behind.
      const childProps = await readBlockPropsSafe(logseqApi, syncedChild);
      const storedChildRenderedHash = extractPropString(
        readPropValue(childProps, renderedHashIdent, PROP_RENDERED_HASH)
      );
      const childRawText = getBlockRawText(syncedChild, schema.isDbGraph);
      const currentChildNorm = formatter.normalizeBlockTextForCompare(childRawText);
      if (currentChildNorm) {
        const currentChildHash = model.stableHash(currentChildNorm);
        if (storedChildRenderedHash && currentChildHash === storedChildRenderedHash) {
          const emptyHash = model.stableHash("");
          const clearedContent = schema.isDbGraph
            ? ""
            : buildMdBlockWithForeignAndTracking("", childRawText, {
                [PROP_ROLE]: ROLE_SYNCED_CHILD
              }).content;
          assertNotAborted(shouldAbort);
          await writer.updateBlock(syncedChild.uuid, clearedContent);
          if (schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              syncedChild.uuid,
              renderedHashIdent,
              emptyHash,
              undefined,
              shouldAbort,
              writer
            );
          }
          stats.warnings.push(
            `A note was removed in your reader for "${bookTitle}", so we cleared the duplicate quote underneath it. You can delete the blank line whenever you like.`
          );
        } else {
          stats.skippedLocalEdit++;
          bookStats.skippedLocalEdit++;
          stats.warnings.push(
            `A note was removed in your reader for "${bookTitle}", but we left your copy in Logseq untouched to protect any edits you made.`
          );
        }
      }
    }

    if (schema.isDbGraph) {
      // Commit marker written LAST
      await setPropertySafe(
        logseqApi,
        existing.uuid,
        contentHashIdent,
        entry.contentHash,
        undefined,
        shouldAbort,
        writer
      );
    }
  } catch (postUpdateErr) {
    if (isAbortError(postUpdateErr)) {
      stats.updated++;
      bookStats.updated++;
      recordSyncedEntryId();
    }
    throw postUpdateErr;
  }

  if (resolvedProps) {
    resolvedProps.contentHash = entry.contentHash;
    resolvedProps.renderedHash = effectiveParentRenderedHash;
  }

  stats.updated++;
  bookStats.updated++;
  recordSyncedEntryId();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function filterAndDedupeEntries(entries, settings) {
  const onlyNotes = settings.onlyEntriesWithNotes === true;
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    if (onlyNotes && !String(entry.note || "").trim()) continue;
    if (entry.syncId) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
    }
    out.push(entry);
  }
  return out;
}

async function syncPayloads(rawLogseqApi, payloads, settings = {}, opts = {}) {
  const dryRun = Boolean(opts && opts.dryRun);
  const logseqApi = dryRun ? createReadOnlyLogseqProxy(rawLogseqApi) : rawLogseqApi;
  const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const onProgress = typeof (opts && opts.onProgress) === "function" ? opts.onProgress : null;
  const emitProgress = (phase, completed, total, currentBook) => {
    if (!onProgress) return;
    try {
      onProgress({ phase, completed, total, currentBook: currentBook || "" });
    } catch (_) {
      // Progress listener errors must never break sync
    }
  };
  const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
  const selectedBookIds = toIdSet(opts && opts.selectedBookIds);
  const ignoredBookIds = toIdSet(opts && opts.ignoredBookIds);
  const tombstoneSyncIds = toIdSet(opts && opts.tombstoneSyncIds);
  const skipDeletedEntries = settings.skipDeletedEntries === true;
  const syncedEntryIdSet = new Set();

  const desiredQuoteTagName = String(settings.quoteTag || "Quote").trim() || "Quote";
  const desiredLocationPropName = String(settings.locationProperty || "Location").trim() || "Location";
  const desiredSourcePropName = String(settings.sourceProperty || "Source").trim() || "Source";

  const stats = {
    dryRun,
    booksProcessed: 0,
    ignoredBooksCount: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    skippedLocalEdit: 0,
    skippedDeleted: 0,
    syncedEntryIds: [],
    aborted: false,
    syncedBooks: [],
    sampleNotes: [],
    createdBlocks: [],
    createdBlocksTotal: 0,
    schemaReport: {
      isDbGraph: false,
      bookTag: String(settings.bookTag || "Book").trim(),
      matchedBookTag: false,
      matchedProperties: [],
      missingProperties: [],
      quoteTagName: desiredQuoteTagName,
      quoteTagMatched: false,
      locationPropertyName: desiredLocationPropName,
      locationMatched: false,
      sourcePropertyName: desiredSourcePropName,
      sourceMatched: false,
      missingColorTags: []
    },
    warnings: [],
    errors: []
  };

  if (!Array.isArray(payloads) || payloads.length === 0) {
    emitProgress("done", 0, 0, "");
    return stats;
  }

  const activePayloads = [];
  for (const payload of payloads) {
    if (!payload || !payload.book) continue;
    const extBookId = String(payload.book.externalBookId || "").trim();
    if (ignoredBookIds && extBookId && ignoredBookIds.has(extBookId)) {
      stats.ignoredBooksCount++;
      continue;
    }
    if (!dryRun && selectedBookIds && !selectedBookIds.has(extBookId)) {
      continue;
    }
    activePayloads.push(payload);
  }

  if (activePayloads.length === 0) {
    emitProgress("done", 0, 0, "");
    return stats;
  }

  let abortWarningAdded = false;

  const markAborted = () => {
    stats.aborted = true;
    if (!abortWarningAdded) {
      abortWarningAdded = true;
      stats.warnings.push("Sync cancelled (graph changed or aborted).");
    }
  };

  emitProgress("schema", 0, activePayloads.length, "");
  const isDbGraph = await safeCheckIsDbGraph(logseqApi);
  const writer = createGraphWriter(logseqApi, isDbGraph);
  const incomingPrefetch =
    opts &&
    opts.prefetchedState &&
    typeof opts.prefetchedState === "object" &&
    Boolean(opts.prefetchedState.isDbGraph) === Boolean(isDbGraph) &&
    opts.prefetchedState.schema
      ? opts.prefetchedState
      : null;

  let schema;
  try {
    if (incomingPrefetch) {
      schema = incomingPrefetch.schema;
      if (!dryRun && isDbGraph) {
        await ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort);
      }
    } else {
      schema = await resolveSchema(logseqApi, settings, isDbGraph, { dryRun, shouldAbort, writer });
    }
  } catch (err) {
    if (isAbortError(err) || shouldAbort()) {
      markAborted();
      stats.syncedEntryIds = Array.from(syncedEntryIdSet);
      emitProgress("done", 0, activePayloads.length, "");
      return stats;
    }
    throw err;
  }

  stats.schemaReport = {
    isDbGraph: Boolean(schema.isDbGraph),
    bookTag: String(settings.bookTag || "Book").trim(),
    matchedBookTag: Boolean(schema.matchedBookTag),
    matchedProperties: [...schema.matchedMetadataProps],
    missingProperties: [...schema.missingMetadataProps],
    quoteTagName: desiredQuoteTagName,
    quoteTagMatched: Boolean(schema.quoteTagMatched),
    locationPropertyName: desiredLocationPropName,
    locationMatched: Boolean(schema.locationMatched),
    sourcePropertyName: desiredSourcePropName,
    sourceMatched: Boolean(schema.sourceMatched),
    missingColorTags: [...(schema.missingColorTags || [])]
  };

  if (schema.isDbGraph && Array.isArray(schema.missingColorTags) && schema.missingColorTags.length > 0) {
    stats.warnings.push(
      `colorTagMap references tags not found in this DB graph: ${schema.missingColorTags.join(", ")}.`
    );
  }

  const processedSetting = String(settings.processedProperty || "").trim();
  if (schema.isDbGraph && processedSetting && !schema.processedProp) {
    if (!stats.schemaReport.missingProperties.includes(processedSetting)) {
      stats.schemaReport.missingProperties.push(processedSetting);
    }
    stats.warnings.push(
      `Configured processedProperty "${processedSetting}" was not found in the DB graph schema; entries will not be frozen.`
    );
  }

  let effectiveQuoteStyle = settings.quoteStyle === "quote-tag" ? "quote-tag" : "blockquote";
  if (effectiveQuoteStyle === "quote-tag" && schema.isDbGraph && !schema.quoteTag) {
    effectiveQuoteStyle = "blockquote";
    stats.warnings.push(
      `quoteStyle "quote-tag" requested but no #${desiredQuoteTagName} tag was found; falling back to "blockquote".`
    );
  }

  const sectionHeading =
    settings.syncSectionHeading !== undefined ? settings.syncSectionHeading : "Synced Highlights";
  const groupByChapter = settings.groupByChapter === true;
  const titlePlans = planBatchBookTitles(activePayloads, settings);
  const cacheCtx = {
    pagePropsCache: new Map(),
    preBlockLoaded: new Set(),
    allMdPages: null,
    mdPageSyncIdMap: null,
    mdBlockPrefetchSupported: false,
    mdBlockSyncIdMap: null,
    mdBlockLookupCache: new Map(),
    globalSyncIdSupported: false,
    globalSyncIdMap: null,
    prefetchedBlockPageIds: null,
    templateEverMaterialized: false,
    consecutiveEmptyTemplateWaits: 0
  };

  if (incomingPrefetch) {
    if (schema.isDbGraph) {
      cacheCtx.globalSyncIdSupported = Boolean(incomingPrefetch.globalSyncIdSupported);
      cacheCtx.globalSyncIdMap =
        incomingPrefetch.globalSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.globalSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : new Map();
      cacheCtx.prefetchedBlockPageIds =
        incomingPrefetch.prefetchedBlockPageIds instanceof Set
          ? new Set(incomingPrefetch.prefetchedBlockPageIds)
          : new Set();
    } else {
      cacheCtx.allMdPages = Array.isArray(incomingPrefetch.allMdPages)
        ? incomingPrefetch.allMdPages.slice()
        : null;
      cacheCtx.mdPageSyncIdMap =
        incomingPrefetch.mdPageSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.mdPageSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : null;
      cacheCtx.mdBlockPrefetchSupported = Boolean(incomingPrefetch.mdBlockPrefetchSupported);
      cacheCtx.mdBlockSyncIdMap =
        incomingPrefetch.mdBlockSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.mdBlockSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : null;
    }
  } else if (schema.isDbGraph) {
    const prefetched = await prefetchGlobalDbSyncIdMap(logseqApi, schema);
    cacheCtx.globalSyncIdSupported = prefetched.supported;
    cacheCtx.globalSyncIdMap = prefetched.map;
    cacheCtx.prefetchedBlockPageIds = prefetched.blockPageIds;
  } else {
    await prefetchMarkdownPages(logseqApi, cacheCtx);
  }

  if (dryRun) {
    stats.prefetchedState = {
      isDbGraph: Boolean(schema.isDbGraph),
      schema,
      globalSyncIdSupported: Boolean(cacheCtx.globalSyncIdSupported),
      globalSyncIdMap: cacheCtx.globalSyncIdMap,
      prefetchedBlockPageIds: cacheCtx.prefetchedBlockPageIds,
      mdPageSyncIdMap: cacheCtx.mdPageSyncIdMap,
      allMdPages: cacheCtx.allMdPages,
      mdBlockPrefetchSupported: Boolean(cacheCtx.mdBlockPrefetchSupported),
      mdBlockSyncIdMap: cacheCtx.mdBlockSyncIdMap
    };
  }

  const booksWithNewEntries = [];

  for (let payloadIdx = 0; payloadIdx < activePayloads.length; payloadIdx++) {
    const payload = activePayloads[payloadIdx];
    if (shouldAbort()) {
      markAborted();
      break;
    }
    if (!payload || !payload.book) continue;

    const bookStats = {
      added: 0,
      addedHighlights: 0,
      addedNotes: 0,
      updated: 0,
      unchanged: 0,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      disambiguated: false,
      pageCollision: null
    };

    emitProgress("book", payloadIdx, activePayloads.length, payload.book.title || "");

    try {
      const entries = filterAndDedupeEntries(payload.entries, settings);
      if (entries.length === 0) {
        continue;
      }

      const titlePlan = titlePlans.get(payloadIdx) || null;
      const { page, pageCreated, tagAdded, targetTitle, disambiguated, pageCollision } =
        await ensureBookPage(
          logseqApi,
          payload.book,
          schema,
          settings,
          { dryRun, shouldAbort, titlePlan, cacheCtx, writer },
          stats
        );
      bookStats.disambiguated = Boolean(disambiguated);
      bookStats.pageCollision = pageCollision || null;

      if (!page && dryRun) {
        for (const entry of entries) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          if (
            skipDeletedEntries &&
            tombstoneSyncIds &&
            entry.syncId &&
            tombstoneSyncIds.has(entry.syncId)
          ) {
            stats.skippedDeleted++;
            bookStats.skippedDeleted++;
            continue;
          }
          stats.added++;
          bookStats.added++;
          if (entry.syncId) syncedEntryIdSet.add(entry.syncId);
          if (stats.sampleNotes.length < MAX_SAMPLE_NOTES) {
            const chapterInfo = groupByChapter
              ? splitChapterAndSubLocator(entry)
              : { chapter: "", subLocator: "" };
            let suppressLocator = false;
            let displayLocator = undefined;
            if (groupByChapter && chapterInfo.chapter) {
              if (chapterInfo.subLocator) {
                displayLocator = chapterInfo.subLocator;
                suppressLocator = false;
              } else {
                displayLocator = "";
                suppressLocator = true;
              }
            }
            const samplePageName = String(targetTitle || payload.book.title || "Untitled");
            const sampleFormatted = formatEntryForSync(entry, schema, settings, {
              suppressLocator,
              displayLocator,
              colorTagMap,
              quoteStyle: effectiveQuoteStyle,
              sourceTitle: samplePageName
            });
            pushSampleNote(stats, {
              bookTitle: String(payload.book.title || "Untitled"),
              pageName: samplePageName,
              parentText: sampleFormatted.parentText,
              childText: sampleFormatted.childText,
              isNewBook: true,
              isUpdate: false
            });
          }
        }
        stats.syncedBooks.push({
          externalBookId: payload.book.externalBookId || "",
          title: payload.book.title,
          pageName: targetTitle || payload.book.title,
          pageUuid: null,
          pageExists: false,
          ...bookStats
        });
        if (stats.aborted) break;
        stats.booksProcessed++;
        continue;
      }

      let tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];

      // Allow DB template (e.g. #Reference -> Reference Jots) to materialize on newly tagged empty pages
      const shouldWaitForTemplate =
        tagAdded &&
        !dryRun &&
        schema.isDbGraph &&
        String(sectionHeading || "").trim() &&
        tree.length === 0 &&
        (cacheCtx.templateEverMaterialized || cacheCtx.consecutiveEmptyTemplateWaits < 2);

      if (shouldWaitForTemplate) {
        for (const waitMs of TEMPLATE_POLL_DELAYS_MS) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          await delay(waitMs);
          if (shouldAbort()) {
            markAborted();
            break;
          }
          tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
          if (tree.length > 0) {
            cacheCtx.templateEverMaterialized = true;
            cacheCtx.consecutiveEmptyTemplateWaits = 0;
            break;
          }
        }
        if (stats.aborted) break;
        if (tree.length === 0) {
          cacheCtx.consecutiveEmptyTemplateWaits++;
        }
      }

      const bySyncId = new Map();
      const byUuid = new Map();
      const dupTracker = new Map();
      const pageId = getEntityId(page);
      const shouldLoadDbIndex =
        schema.isDbGraph &&
        !pageCreated &&
        (!cacheCtx.globalSyncIdSupported ||
          (cacheCtx.prefetchedBlockPageIds && cacheCtx.prefetchedBlockPageIds.has(pageId)));

      if (shouldLoadDbIndex) {
        const dbIndex = await loadDbBlockIndexForPage(
          logseqApi,
          pageId,
          page.uuid,
          schema,
          stats,
          dupTracker
        );
        for (const [sid, record] of dbIndex.entries()) {
          bySyncId.set(sid, record);
        }
      }

      await indexBlocksRecursively(logseqApi, tree, bySyncId, byUuid, schema, stats, dupTracker);
      flushSamePageDuplicateWarnings(dupTracker, stats);

      // Attach children from page tree onto blocks loaded via Datascript pull
      for (const record of bySyncId.values()) {
        const blk = record && record.block;
        if (!blk || !blk.uuid) continue;
        const treeBlk = byUuid.get(blk.uuid);
        if (treeBlk && Array.isArray(treeBlk.children) && (!Array.isArray(blk.children) || blk.children.length === 0)) {
          blk.children = treeBlk.children;
        }
      }

      if (entries.length > 0) {
        const sectionBlock = await ensureSectionBlock(
          logseqApi,
          page,
          tree,
          sectionHeading,
          schema.isDbGraph,
          dryRun,
          shouldAbort,
          writer
        );
        const chapterCache = new Map();
        const prepared = [];

        for (const entry of entries) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          try {
            let targetContainer = sectionBlock;
            let suppressLocator = false;
            let displayLocator = undefined;
            const chapterInfo = groupByChapter ? splitChapterAndSubLocator(entry) : { chapter: "", subLocator: "" };
            if (groupByChapter && chapterInfo.chapter) {
              const chapterBlock = await ensureChapterBlock(
                logseqApi,
                page,
                sectionBlock,
                tree,
                chapterInfo.chapter,
                chapterCache,
                schema.isDbGraph,
                dryRun,
                shouldAbort,
                writer
              );
              if (chapterBlock) targetContainer = chapterBlock;
              if (chapterBlock || dryRun) {
                if (chapterInfo.subLocator) {
                  displayLocator = chapterInfo.subLocator;
                  suppressLocator = false;
                } else {
                  displayLocator = "";
                  suppressLocator = true;
                }
              }
            }
            prepared.push({ entry, targetContainer, suppressLocator, displayLocator });
          } catch (prepErr) {
            if (isAbortError(prepErr) || shouldAbort()) {
              markAborted();
              break;
            }
            stats.errors.push(
              `${payload.book.title || "Book"} [${entry.syncId || "entry"}]: ${
                prepErr && prepErr.message ? prepErr.message : String(prepErr)
              }`
            );
          }
        }

        // When inserting at the top, insert per-container in reverse order so
        // natural reading order [H1, H2, H3] is preserved at the top.
        let orderedPrepared = prepared;
        if (settings.insertAt === "top" && !stats.aborted) {
          const buckets = new Map();
          const bucketOrder = [];
          for (const item of prepared) {
            const key = item.targetContainer ? item.targetContainer.uuid : "__page_root__";
            if (!buckets.has(key)) {
              buckets.set(key, []);
              bucketOrder.push(key);
            }
            buckets.get(key).push(item);
          }
          orderedPrepared = [];
          for (const key of bucketOrder) {
            const reversed = buckets.get(key).reverse();
            for (let ri = 0; ri < reversed.length; ri++) {
              orderedPrepared.push(reversed[ri]);
            }
          }
        }

        if (!stats.aborted) {
          for (const item of orderedPrepared) {
            if (shouldAbort()) {
              markAborted();
              break;
            }
            try {
              await reconcileEntry(
                logseqApi,
                page,
                item.targetContainer,
                item.entry,
                schema,
                settings,
                bySyncId,
                stats,
                bookStats,
                {
                  dryRun,
                  suppressLocator: item.suppressLocator,
                  displayLocator: item.displayLocator,
                  colorTagMap,
                  quoteStyle: effectiveQuoteStyle,
                  shouldAbort,
                  pageTree: tree,
                  cacheCtx,
                  tombstoneSyncIds,
                  syncedEntryIdSet,
                  writer,
                  bookTitle: payload.book.title || page.title || "Book",
                  pageName: page.title || page.name || targetTitle || payload.book.title || "Untitled",
                  sourceTitle: page.title || payload.book.title || "Book"
                }
              );
            } catch (entryErr) {
              if (isAbortError(entryErr) || shouldAbort()) {
                markAborted();
                break;
              }
              stats.errors.push(
                `${payload.book.title || "Book"} [${item.entry.syncId || "entry"}]: ${
                  entryErr && entryErr.message ? entryErr.message : String(entryErr)
                }`
              );
            }
          }
        }
      }

      if (bookStats.added > 0 && !dryRun) {
        booksWithNewEntries.push({
          pageTitle: sanitizeWikiLinkText(page.title || payload.book.title),
          added: bookStats.added,
          addedHighlights: bookStats.addedHighlights,
          addedNotes: bookStats.addedNotes
        });
      }

      stats.syncedBooks.push({
        externalBookId: payload.book.externalBookId || "",
        title: payload.book.title,
        pageName: page.title || page.name || payload.book.title,
        pageUuid: page.uuid || null,
        pageExists: !pageCreated,
        ...bookStats
      });

      if (stats.aborted) break;
      stats.booksProcessed++;
    } catch (err) {
      if (isAbortError(err) || shouldAbort()) {
        markAborted();
        break;
      }
      stats.errors.push(
        `${payload.book.title || "Book"}: ${err && err.message ? err.message : String(err)}`
      );
    }
  }

  if (
    settings.linkNewHighlightsInJournal === true &&
    booksWithNewEntries.length > 0 &&
    !dryRun &&
    !stats.aborted &&
    !shouldAbort() &&
    typeof logseqApi?.Editor?.createJournalPage === "function" &&
    typeof logseqApi?.Editor?.appendBlockInPage === "function"
  ) {
    try {
      assertNotAborted(shouldAbort);
      const journal = await writer.createJournalPage(new Date());
      if (journal && journal.uuid) {
        let parentBlock = null;
        if (typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
          try {
            const jTree = (await logseqApi.Editor.getPageBlocksTree(journal.uuid)) || [];
            for (const rawTop of jTree) {
              const top = await resolveBlockTuple(logseqApi, rawTop);
              if (!top) continue;
              const norm = formatter.normalizeHeadingText(getBlockRawText(top, schema.isDbGraph));
              if (norm === "reading sync") {
                parentBlock = top;
                break;
              }
            }
          } catch (_) {
            // Fall through to creating a new parent block
          }
        }
        if (!parentBlock) {
          assertNotAborted(shouldAbort);
          parentBlock = await writer.appendBlockInPage(journal.uuid, "Reading Sync");
        }

        const canInsertChild =
          parentBlock &&
          parentBlock.uuid &&
          typeof logseqApi?.Editor?.insertBlock === "function";

        const linesToLog = [];
        if (booksWithNewEntries.length > 10) {
          const totalHighlights = booksWithNewEntries.reduce((s, b) => s + b.addedHighlights, 0);
          const totalNotes = booksWithNewEntries.reduce((s, b) => s + b.addedNotes, 0);
          const totalAdded = booksWithNewEntries.reduce((s, b) => s + b.added, 0);
          const countText = formatJournalEntryCounts(totalHighlights, totalNotes, totalAdded);
          linesToLog.push(`Imported notes from ${booksWithNewEntries.length} books (${countText})`);
        } else {
          for (const item of booksWithNewEntries) {
            const countText = formatJournalEntryCounts(item.addedHighlights, item.addedNotes, item.added);
            linesToLog.push(`[[${item.pageTitle}]] (${countText})`);
          }
        }

        for (const line of linesToLog) {
          assertNotAborted(shouldAbort);
          if (canInsertChild) {
            await writer.insertBlock(parentBlock.uuid, line, { sibling: false });
          } else {
            await writer.appendBlockInPage(journal.uuid, `Reading Sync: ${line}`);
          }
        }
      }
    } catch (journalErr) {
      if (isAbortError(journalErr) || shouldAbort()) {
        markAborted();
      } else {
        stats.warnings.push(
          `Could not log journal link: ${
            journalErr && journalErr.message ? journalErr.message : String(journalErr)
          }`
        );
      }
    }
  }

  stats.syncedEntryIds = Array.from(syncedEntryIdSet);
  emitProgress("done", stats.aborted ? stats.booksProcessed : activePayloads.length, activePayloads.length, "");
  return stats;
}

async function previewPayloads(logseqApi, payloads, settings = {}, opts = {}) {
  return syncPayloads(logseqApi, payloads, settings, { ...(opts || {}), dryRun: true });
}


export {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  createReadOnlyLogseqProxy,
  syncPayloads,
  previewPayloads,
  resolveSchema,
  findByName,
  extractPropString,
  isNodeProperty,
  isManyCardinality,
  parseColorTagMap,
  renderBookPageTitle,
  buildCandidateKeys
};

export default {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  createReadOnlyLogseqProxy,
  syncPayloads,
  previewPayloads,
  resolveSchema,
  findByName,
  extractPropString,
  isNodeProperty,
  isManyCardinality,
  parseColorTagMap,
  renderBookPageTitle,
  buildCandidateKeys
};
