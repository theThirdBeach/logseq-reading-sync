import model from "../model.js";
import registry from "./registry.js";

const SHORT_DESCRIPTION =
  "Normalized Reading Sync JSON v1 or W3C Web Annotation JSON-LD exports.";
const EXPORT_GUIDE =
  "Choose a Reading Sync v1 JSON file (from watched folders, WebDAV drops, or custom scripts) or a W3C Web Annotation JSON-LD (.jsonld / .json) export.";

const MAX_SELECTOR_DEPTH = 20;

function stripBom(text) {
  return String(text == null ? "" : text).replace(/^\uFEFF/, "");
}

function fallbackTitleFromFileName(fileName) {
  if (!fileName) return "JSON Import";
  return (
    String(fileName)
      .replace(/^.*[/\\]/, "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "JSON Import"
  );
}

function fallbackTitleFromUrl(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return "";
  try {
    const parsed = new URL(urlStr);
    const segs = parsed.pathname.split("/").filter(Boolean);
    if (segs.length === 0) return "";
    const last = decodeURIComponent(segs[segs.length - 1]).replace(/\.[^.]+$/, "");
    return model.sanitizeSingleLine(last.replace(/[_-]+/g, " "));
  } catch (_) {
    return "";
  }
}

function hasTypeValue(obj, targetSet) {
  if (!obj || typeof obj !== "object") return false;
  const rawType = obj.type != null ? obj.type : obj["@type"];
  if (typeof rawType === "string") {
    return targetSet.has(rawType);
  }
  if (Array.isArray(rawType)) {
    return rawType.some((t) => typeof t === "string" && targetSet.has(t));
  }
  return false;
}

function hasAnnoJsonLdContext(obj) {
  if (!obj || typeof obj !== "object") return false;
  const ctx = obj["@context"];
  if (!ctx) return false;
  if (typeof ctx === "string") {
    return /anno\.jsonld/i.test(ctx);
  }
  if (Array.isArray(ctx)) {
    return ctx.some((item) => typeof item === "string" && /anno\.jsonld/i.test(item));
  }
  return false;
}

function hasForeignAdapterMarkers(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  // Libby
  if (obj.readingJourney || obj.titleId != null || obj.overdrive != null) return true;
  // Readest
  if (Array.isArray(obj.booknotes) || obj.bookHash != null) return true;
  // Kobo
  if (obj.volumeId != null || obj.bookmarkId != null || obj.chapterProgress != null || obj.koboId != null) {
    return true;
  }
  // KOReader
  if (obj.doc_props || obj.partial_md5_checksum != null) return true;
  if (
    Array.isArray(obj.annotations) &&
    obj.annotations.some(
      (a) =>
        a &&
        typeof a === "object" &&
        (a.pageno != null || a.pos0 != null || a.drawer != null || a.cfi != null || a.chapterProgress != null)
    )
  ) {
    return true;
  }
  if (
    Array.isArray(obj.entries) &&
    !obj.book &&
    obj.entries.some(
      (e) =>
        e &&
        typeof e === "object" &&
        (e.pageno != null || e.pos0 != null || e.drawer != null || e.cfi != null)
    )
  ) {
    return true;
  }
  return false;
}

function isNormalizedPayloadEntry(item) {
  return Boolean(
    item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      item.book &&
      typeof item.book === "object" &&
      !Array.isArray(item.book) &&
      Array.isArray(item.entries)
  );
}

function isNormalizedReadingSyncDoc(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (hasForeignAdapterMarkers(data)) return false;
  if (typeof data.schemaVersion === "number" && Array.isArray(data.payloads)) {
    return true;
  }
  if (Array.isArray(data.payloads) && data.payloads.length > 0 && data.payloads.every(isNormalizedPayloadEntry)) {
    return true;
  }
  if (isNormalizedPayloadEntry(data)) {
    return true;
  }
  return false;
}

function isW3cWebAnnotationDoc(data) {
  if (!data || typeof data !== "object") return false;
  if (Array.isArray(data)) {
    return (
      data.length > 0 &&
      data.every(
        (item) =>
          item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          hasTypeValue(item, new Set(["Annotation"]))
      )
    );
  }
  if (hasForeignAdapterMarkers(data)) return false;
  const hasContext = hasAnnoJsonLdContext(data);
  if (hasTypeValue(data, new Set(["AnnotationPage", "AnnotationCollection"]))) {
    return hasContext || Array.isArray(data.items) || Boolean(data.first && typeof data.first === "object");
  }
  if (hasTypeValue(data, new Set(["Annotation"]))) {
    return hasContext || data.target != null || data.body != null || data.bodyValue != null;
  }
  return false;
}

function buildGenericSyncId(bookKey, entryType, anchor, text, note) {
  const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
  const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
  const normalizedAnchor = String(anchor || "").trim();
  const normalizedText = String(text || "").trim();
  const normalizedNote = String(note || "").trim();
  const parts = normalizedText
    ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText]
    : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
  return `generic-json:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
}

function dedupeEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    if (seen.has(entry.syncId)) continue;
    seen.add(entry.syncId);
    out.push(entry);
  }
  return out;
}

function normalizeEntryType(rawType, text, note, motivation) {
  const t = model.cleanText(rawType).toUpperCase();
  if (t === "BOOKMARK" || t === "BOOKMARKS") return "BOOKMARK";
  if (t === "HIGHLIGHT" || t === "HIGHLIGHTS") return text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
  if (t === "NOTE" || t === "NOTES") return text ? "HIGHLIGHT" : "NOTE";
  const m = model.cleanText(motivation).toLowerCase();
  if (m === "bookmarking" && !text) return "BOOKMARK";
  if (text) return "HIGHLIGHT";
  if (note) return "NOTE";
  return "BOOKMARK";
}

function normalizeSinglePayload(rawPayload, fileName, options = {}) {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
    return null;
  }
  const includeBookmarks = options.includeBookmarks === true;
  const rawBook = rawPayload.book && typeof rawPayload.book === "object" ? rawPayload.book : {};
  const rawEntries = Array.isArray(rawPayload.entries) ? rawPayload.entries : [];

  const sourceId = model.cleanText(rawBook.sourceId) || "generic-json";
  const externalUrl = rawBook.externalUrl || rawBook.url || "";
  const book = model.normalizeBook({
    ...rawBook,
    sourceId,
    externalUrl,
    title: model.sanitizeSingleLine(rawBook.title) || fallbackTitleFromFileName(fileName)
  });

  const entries = [];
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entrySourceId = model.cleanText(raw.sourceId) || sourceId;
    const text = model.cleanText(raw.text);
    const note = model.cleanText(raw.note);
    const entryType = normalizeEntryType(raw.entryType || raw.type, text, note, "");
    if (entryType === "BOOKMARK" && !includeBookmarks) continue;
    if (!text && !note && entryType !== "BOOKMARK") continue;

    const locator = model.sanitizeSingleLine(raw.locator);
    const createdAt = model.normalizeTimestamp(raw.createdAt);
    const updatedAt = model.normalizeTimestamp(raw.updatedAt || createdAt);
    const explicitSyncId = model.sanitizeSingleLine(raw.syncId);
    const syncId =
      explicitSyncId ||
      buildGenericSyncId(book.externalBookId, entryType, createdAt || locator, text, note);

    entries.push(
      model.normalizeEntry({
        ...raw,
        sourceId: entrySourceId,
        syncId,
        entryType,
        text,
        note,
        locator,
        createdAt,
        updatedAt
      })
    );
  }

  const deduped = dedupeEntries(entries);
  return deduped.length > 0 ? { book, entries: deduped } : null;
}

function parseNormalizedReadingSync(data, fileName, options = {}) {
  if (typeof data.schemaVersion === "number" && data.schemaVersion !== 1) {
    throw new Error(
      `This Reading Sync JSON file uses unsupported schema version ${data.schemaVersion}. Expected schemaVersion 1.`
    );
  }

  const rawPayloads = Array.isArray(data.payloads) ? data.payloads : [data];
  const merged = new Map();

  for (const item of rawPayloads) {
    const payload = normalizeSinglePayload(item, fileName, options);
    if (!payload) continue;
    const key = payload.book.externalBookId;
    if (!merged.has(key)) {
      merged.set(key, { book: payload.book, entries: [] });
    }
    const bucketEntries = merged.get(key).entries;
    for (let pi = 0; pi < payload.entries.length; pi++) {
      bucketEntries.push(payload.entries[pi]);
    }
  }

  return Array.from(merged.values())
    .map((p) => ({ book: p.book, entries: dedupeEntries(p.entries) }))
    .filter((p) => p.entries.length > 0);
}

// ---------------------------------------------------------------------------
// W3C Web Annotation JSON-LD extraction
// ---------------------------------------------------------------------------

function extractFromSelector(selector, out, depth = 0) {
  if (!selector || typeof selector !== "object" || depth > MAX_SELECTOR_DEPTH) return;
  if (Array.isArray(selector)) {
    for (const s of selector) {
      extractFromSelector(s, out, depth + 1);
    }
    return;
  }

  const rawType = selector.type != null ? selector.type : selector["@type"];
  const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];

  if (types.includes("TextQuoteSelector") && typeof selector.exact === "string" && !out.quote) {
    out.quote = model.cleanText(selector.exact);
  } else if (types.includes("FragmentSelector") && typeof selector.value === "string" && !out.fragment) {
    out.fragment = model.cleanText(selector.value);
  } else if (!out.quote && typeof selector.exact === "string") {
    out.quote = model.cleanText(selector.exact);
  }

  if (selector.refinedBy) {
    extractFromSelector(selector.refinedBy, out, depth + 1);
  }
}

function extractBodyNote(ann) {
  if (typeof ann.bodyValue === "string") {
    return model.cleanText(ann.bodyValue);
  }
  const bodies = Array.isArray(ann.body) ? ann.body : ann.body != null ? [ann.body] : [];
  const parts = [];
  for (const b of bodies) {
    if (typeof b === "string") {
      const cleaned = model.cleanText(b);
      if (cleaned) parts.push(cleaned);
    } else if (b && typeof b === "object") {
      const purpose = model.cleanText(b.purpose).toLowerCase();
      if (purpose === "tagging") continue;
      const val =
        typeof b.value === "string"
          ? b.value
          : typeof b.text === "string"
            ? b.text
            : "";
      const cleaned = model.cleanText(val);
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts.join("\n\n");
}

function extractTargetInfo(target) {
  const result = {
    sourceUrl: "",
    sourceObj: null,
    metaObj: null,
    quote: "",
    fragment: "",
    chapter: "",
    locator: ""
  };
  if (!target) return result;
  const targets = Array.isArray(target) ? target : [target];
  for (const t of targets) {
    if (typeof t === "string") {
      if (!result.sourceUrl) result.sourceUrl = t.trim();
      continue;
    }
    if (!t || typeof t !== "object") continue;

    if (t.meta && typeof t.meta === "object" && !Array.isArray(t.meta) && !result.metaObj) {
      result.metaObj = t.meta;
    }

    if (typeof t.source === "string" && !result.sourceUrl) {
      result.sourceUrl = t.source.trim();
    } else if (t.source && typeof t.source === "object" && !result.sourceObj) {
      result.sourceObj = t.source;
      const maybeUrl = t.source.id || t.source["@id"] || t.source.url;
      if (typeof maybeUrl === "string" && !result.sourceUrl) {
        result.sourceUrl = maybeUrl.trim();
      }
    } else if (!result.sourceUrl && typeof t.id === "string" && /^https?:\/\//i.test(t.id)) {
      result.sourceUrl = t.id.trim();
    }

    if (t.selector) {
      const selOut = { quote: "", fragment: "" };
      extractFromSelector(t.selector, selOut, 0);
      if (selOut.quote && !result.quote) result.quote = selOut.quote;
      if (selOut.fragment && !result.fragment) result.fragment = selOut.fragment;
    }
    if (!result.quote && typeof t.text === "string") {
      result.quote = model.cleanText(t.text);
    }
    if (!result.quote && typeof t.quote === "string") {
      result.quote = model.cleanText(t.quote);
    }
    if (!result.chapter) {
      result.chapter = model.sanitizeSingleLine(
        t.chapter || t.chapterTitle || t.section || (t.source && typeof t.source === "object" ? t.source.chapter : "") || ""
      );
    }
    if (!result.locator) {
      result.locator = model.sanitizeSingleLine(t.locator || "");
    }
  }
  return result;
}

function buildBookFromW3cContext(topDoc, ann, targetInfo, fileName) {
  const safeTop = topDoc && typeof topDoc === "object" && !Array.isArray(topDoc) ? topDoc : {};
  const topBook = safeTop.book && typeof safeTop.book === "object" ? safeTop.book : {};
  const srcObj = targetInfo.sourceObj || {};
  const metaObj = targetInfo.metaObj || {};

  const title =
    model.sanitizeSingleLine(
      srcObj.title ||
        srcObj["dcterms:title"] ||
        srcObj.name ||
        metaObj.title ||
        metaObj["dcterms:title"] ||
        metaObj.name ||
        ann["dcterms:title"] ||
        ann.title ||
        topBook.title ||
        safeTop["dcterms:title"] ||
        safeTop.title ||
        safeTop.label ||
        ""
    ) ||
    fallbackTitleFromUrl(targetInfo.sourceUrl) ||
    fallbackTitleFromFileName(fileName);

  const authors =
    srcObj.authors ||
    srcObj.author ||
    srcObj["dcterms:creator"] ||
    srcObj.creator ||
    metaObj.authors ||
    metaObj.author ||
    metaObj["dcterms:creator"] ||
    metaObj.creator ||
    ann["dcterms:creator"] ||
    ann.creator ||
    topBook.authors ||
    topBook.author ||
    safeTop["dcterms:creator"] ||
    safeTop.creator ||
    safeTop.author ||
    safeTop.authors ||
    "";

  const isbn =
    srcObj.isbn ||
    srcObj.isbn13 ||
    metaObj.isbn ||
    metaObj.isbn13 ||
    topBook.isbn ||
    topBook.isbn13 ||
    safeTop.isbn ||
    "";

  const publisher =
    srcObj.publisher ||
    srcObj["dcterms:publisher"] ||
    metaObj.publisher ||
    metaObj["dcterms:publisher"] ||
    topBook.publisher ||
    safeTop["dcterms:publisher"] ||
    safeTop.publisher ||
    "";

  const year =
    srcObj.year ||
    srcObj["dcterms:date"] ||
    metaObj.year ||
    metaObj["dcterms:date"] ||
    topBook.year ||
    safeTop["dcterms:date"] ||
    safeTop.year ||
    "";

  const externalUrl =
    model.sanitizeExternalUrl(targetInfo.sourceUrl) ||
    model.sanitizeExternalUrl(srcObj.url || srcObj.externalUrl) ||
    model.sanitizeExternalUrl(metaObj.url || metaObj.externalUrl) ||
    model.sanitizeExternalUrl(topBook.externalUrl || topBook.url);

  return model.normalizeBook({
    sourceId: "generic-json",
    title,
    authors,
    isbn,
    publisher,
    year,
    externalUrl
  });
}

function parseW3cWebAnnotations(data, fileName, options = {}) {
  const includeBookmarks = options.includeBookmarks === true;
  let items = [];

  if (Array.isArray(data)) {
    items = data;
  } else if (hasTypeValue(data, new Set(["Annotation"]))) {
    items = [data];
  } else if (Array.isArray(data.items)) {
    items = data.items;
  } else if (data.first && typeof data.first === "object" && Array.isArray(data.first.items)) {
    items = data.first.items;
  } else {
    throw new Error(
      "This Web Annotation file didn't contain any annotations ('items')."
    );
  }

  const grouped = new Map();

  for (const ann of items) {
    if (!ann || typeof ann !== "object" || Array.isArray(ann)) continue;
    const targetInfo = extractTargetInfo(ann.target);
    const text = targetInfo.quote;
    const note = extractBodyNote(ann);
    const motivation = Array.isArray(ann.motivation) ? ann.motivation[0] : ann.motivation;
    const entryType = normalizeEntryType("", text, note, motivation);
    if (entryType === "BOOKMARK" && !includeBookmarks) continue;
    if (!text && !note && entryType !== "BOOKMARK") continue;

    const book = buildBookFromW3cContext(data, ann, targetInfo, fileName);
    const chapter = targetInfo.chapter;
    const locatorParts = [];
    if (chapter) locatorParts.push(chapter);
    if (targetInfo.locator && targetInfo.locator !== chapter) locatorParts.push(targetInfo.locator);
    else if (targetInfo.fragment && targetInfo.fragment !== chapter) locatorParts.push(targetInfo.fragment);
    const locator = locatorParts.join(" · ");

    const createdAt = model.normalizeTimestamp(ann.created || ann.createdAt || "");
    const updatedAt = model.normalizeTimestamp(ann.modified || ann.updatedAt || createdAt);
    const rawId = model.cleanText(ann.id || ann["@id"] || "");
    const syncId = rawId
      ? `generic-json:${entryType}:${model.stableHash(rawId)}`
      : buildGenericSyncId(book.externalBookId, entryType, createdAt || locator, text, note);

    const color = model.cleanText(ann.color || "");

    const entry = model.normalizeEntry({
      sourceId: "generic-json",
      syncId,
      entryType,
      text,
      note,
      locator,
      chapter: chapter || undefined,
      color,
      createdAt,
      updatedAt
    });

    if (!grouped.has(book.externalBookId)) {
      grouped.set(book.externalBookId, { book, entries: [] });
    }
    grouped.get(book.externalBookId).entries.push(entry);
  }

  return Array.from(grouped.values())
    .map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) }))
    .filter((p) => p.entries.length > 0);
}

// ---------------------------------------------------------------------------
// Public adapter interface
// ---------------------------------------------------------------------------

function parseJson(text, fileName, options = {}) {
  let data;
  try {
    data = JSON.parse(stripBom(text));
  } catch (_) {
    throw new Error(
      "We couldn't read this JSON file. Check that it is valid JSON or W3C Web Annotation JSON-LD."
    );
  }

  if (!data || typeof data !== "object") {
    throw new Error(
      "This file doesn't look like a Reading Sync v1 JSON or W3C Web Annotation JSON-LD export."
    );
  }

  if (isW3cWebAnnotationDoc(data)) {
    return parseW3cWebAnnotations(data, fileName, options);
  }
  if (!Array.isArray(data) && isNormalizedReadingSyncDoc(data)) {
    return parseNormalizedReadingSync(data, fileName, options);
  }

  throw new Error(
    "This JSON file doesn't match Reading Sync v1 ({ book, entries } or { schemaVersion: 1, payloads }) or W3C Web Annotation JSON-LD."
  );
}

function canHandleFile(fileName, fileText) {
  const lowerName = String(fileName || "").toLowerCase();
  if (
    lowerName.endsWith(".html") ||
    lowerName.endsWith(".htm") ||
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown") ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".lua") ||
    lowerName.endsWith(".annot") ||
    lowerName.endsWith(".xml") ||
    lowerName.endsWith(".mrexpt")
  ) {
    return false;
  }

  const sample = stripBom(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
  if (!sample || (!sample.startsWith("{") && !sample.startsWith("["))) return false;

  // Never hijack other e-reader exports
  if (/"(?:readingJourney|titleId|overdrive|booknotes|bookHash|volumeId|bookmarkId|chapterProgress|koboId|doc_props|partial_md5_checksum)"\s*:/i.test(sample)) {
    return false;
  }

  let data;
  try {
    data = JSON.parse(sample);
  } catch (_) {
    // Truncated JSON (> 4 KB): sniff only unambiguous markers
    if (/anno\.jsonld/i.test(sample)) return true;
    if (/"@?type"\s*:\s*"(?:AnnotationPage|AnnotationCollection)"/.test(sample)) return true;
    if (/"schemaVersion"\s*:\s*1\b/.test(sample) && /"payloads"\s*:\s*\[/.test(sample)) return true;
    if (/"book"\s*:\s*\{/.test(sample) && /"entries"\s*:\s*\[/.test(sample)) return true;
    return false;
  }

  return isW3cWebAnnotationDoc(data) || isNormalizedReadingSyncDoc(data);
}

async function fetchPayloads(ctx = {}) {
  const fileText = stripBom(ctx.fileText).trim();
  const fileName = String(ctx.fileName || "reading-sync.json");
  if (!fileText) {
    throw new Error("Selected JSON file is empty.");
  }
  const includeBookmarks = Boolean(ctx.settings && ctx.settings.genericJsonIncludeBookmarks === true);
  return parseJson(fileText, fileName, { includeBookmarks });
}

function getSettingsSchema() {
  return [
    {
      key: "genericJsonHeading",
      type: "heading",
      title: "Normalized JSON / Web Annotation",
      default: null,
      description:
        "Import Reading Sync v1 JSON files or W3C Web Annotation JSON-LD exports."
    },
    {
      key: "genericJsonIncludeBookmarks",
      type: "boolean",
      default: false,
      title: "Include bookmarks from JSON imports",
      description:
        "When enabled, bookmarks are imported alongside highlights and notes from Normalized JSON and Web Annotation files."
    }
  ];
}

const adapter = {
  id: "generic-json",
  name: "Normalized JSON / Web Annotation",
  kind: "file",
  apiVersionTested: "ReadingSync v1 / W3C Web Annotation JSON-LD",
  stability: "stable",
  lastVerified: "2026-12-26",
  shortDescription: SHORT_DESCRIPTION,
  fileAccept: ".json,.jsonld",
  multipleFiles: true,
  exportGuide: EXPORT_GUIDE,
  isConfigured: () => true,
  canHandleFile,
  fetch: fetchPayloads,
  getSettingsSchema,
  parseJson
};

if (registry && typeof registry.registerAdapter === "function") {
  registry.registerAdapter(adapter);
}

export { adapter };
export default adapter;
