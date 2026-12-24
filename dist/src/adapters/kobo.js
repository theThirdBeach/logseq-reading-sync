(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.KoboAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const SHORT_DESCRIPTION =
    "Highlights and notes exported from Kobo e-readers or Calibre.";
  const EXPORT_GUIDE =
    "Export your book annotations from Kobo (Digital Editions .annot file) or via Calibre / Kobo Utilities as JSON, CSV, or text.";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Kobo Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Kobo Import"
    );
  }

  function buildKoboSyncId(bookKey, entryType, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, anchor, normalizedText]
      : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `kobo:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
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

  function normalizeGroupKey(title, author, isbn) {
    const normIsbn = model.sanitizeSingleLine(isbn).replace(/[\s-]+/g, "").toLowerCase();
    if (normIsbn) return `isbn:${normIsbn}`;
    const normTitle = model.sanitizeSingleLine(title).toLowerCase();
    const normAuthor = (
      Array.isArray(author)
        ? author.map(model.sanitizeSingleLine).filter(Boolean).join(", ")
        : model.sanitizeSingleLine(author)
    ).toLowerCase();
    return `${normTitle}\u0000${normAuthor}`;
  }

  function normalizeEntryType(rawType, text, note, locator) {
    const t = model.cleanText(rawType).toUpperCase();
    if (t === "BOOKMARK" || t === "BOOKMARKS") return "BOOKMARK";
    if (t === "HIGHLIGHT" || t === "HIGHLIGHTS" || t === "DOG_EAR") {
      return t === "DOG_EAR" ? "BOOKMARK" : "HIGHLIGHT";
    }
    if (t === "NOTE" || t === "NOTES" || t === "ANNOTATION") {
      return text ? "HIGHLIGHT" : "NOTE";
    }
    if (text) return "HIGHLIGHT";
    if (note) return "NOTE";
    if (locator) return "BOOKMARK";
    return "";
  }

  // ---------------------------------------------------------------------------
  // Safe XML / .annot extraction (NO DOMParser, NO DTD / custom entity expansion)
  // ---------------------------------------------------------------------------

  function stripXmlPreambleAndComments(xml) {
    let s = stripBom(xml);
    // Remove XML declaration
    s = s.replace(/<\?xml[\s\S]*?\?>/gi, "");
    // Remove comments (loop to handle malformed edge cases linearly)
    let out = "";
    let i = 0;
    while (i < s.length) {
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        if (end === -1) break;
        i = end + 3;
        continue;
      }
      if (s.slice(i, i + 9).toUpperCase() === "<!DOCTYPE") {
        let j = i + 9;
        let bracketDepth = 0;
        let inQuote = "";
        while (j < s.length) {
          const ch = s[j];
          if (inQuote) {
            if (ch === inQuote) inQuote = "";
          } else if (ch === '"' || ch === "'") {
            inQuote = ch;
          } else if (ch === "[") {
            bracketDepth++;
          } else if (ch === "]") {
            if (bracketDepth > 0) bracketDepth--;
          } else if (ch === ">" && bracketDepth === 0) {
            j++;
            break;
          }
          j++;
        }
        i = j;
        continue;
      }
      if (s.slice(i, i + 8).toUpperCase() === "<!ENTITY") {
        const end = s.indexOf(">", i + 8);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
      out += s[i];
      i++;
    }
    return out;
  }

  function decodeXmlEntities(str) {
    if (!str) return "";
    return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) {
        const cp = parseInt(entity.slice(2), 16);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (entity.startsWith("#")) {
        const cp = parseInt(entity.slice(1), 10);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      return match;
    });
  }

  function decodeXmlTextWithCdata(raw) {
    if (!raw) return "";
    const parts = [];
    let i = 0;
    while (i < raw.length) {
      const cdataStart = raw.indexOf("<![CDATA[", i);
      if (cdataStart === -1) {
        parts.push(decodeXmlEntities(raw.slice(i).replace(/<[^>]*>/g, "")));
        break;
      }
      parts.push(decodeXmlEntities(raw.slice(i, cdataStart).replace(/<[^>]*>/g, "")));
      const cdataEnd = raw.indexOf("]]>", cdataStart + 9);
      if (cdataEnd === -1) {
        parts.push(raw.slice(cdataStart + 9));
        break;
      }
      parts.push(raw.slice(cdataStart + 9, cdataEnd));
      i = cdataEnd + 3;
    }
    return parts.join("");
  }

  function parseXmlAttributes(attrString) {
    const attrs = {};
    if (!attrString) return attrs;
    const re = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(attrString)) !== null) {
      const key = m[1].toLowerCase();
      const val = m[2] != null ? m[2] : m[3] != null ? m[3] : "";
      attrs[key] = decodeXmlEntities(val);
    }
    return attrs;
  }

  function extractTagBlocks(xml, tagNames) {
    const blocks = [];
    const nameGroup = tagNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(
      `<(?:${nameGroup})(?=\\s|>|\\/)([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/(?:${nameGroup})>)`,
      "gi"
    );
    let m;
    while ((m = re.exec(xml)) !== null) {
      blocks.push({
        attrs: parseXmlAttributes(m[1] || ""),
        inner: m[2] != null ? m[2] : ""
      });
    }
    return blocks;
  }

  function extractFirstTagText(xml, tagNames) {
    const blocks = extractTagBlocks(xml, tagNames);
    if (blocks.length === 0) return "";
    return model.cleanText(decodeXmlTextWithCdata(blocks[0].inner));
  }

  function extractIsbnFromText(val) {
    const cleaned = model.cleanText(val);
    if (!cleaned) return "";
    const m = cleaned.match(/(?:urn:isbn:)?((?:97[89][-\s]?)?\d[-\s]?\d{2,5}[-\s]?\d{2,7}[-\s]?[\dX])/i);
    return m ? m[1].replace(/[-\s]+/g, "") : "";
  }

  function chapterHintFromStartAttr(startAttr) {
    const s = model.cleanText(startAttr);
    if (!s) return "";
    const m = s.match(/([^/#]+)\.(?:x?html?|xml)(?:#|$)/i);
    if (!m) return "";
    return m[1].replace(/[_-]+/g, " ").trim();
  }

  function formatProgress(rawProgress) {
    if (rawProgress == null || rawProgress === "") return "";
    const s = String(rawProgress).trim();
    if (!s) return "";
    const m = s.match(/^(-?\d+(?:\.\d+)?)\s*%?$/);
    if (!m) return s;
    const num = Number(m[1]);
    if (!Number.isFinite(num)) return s;
    if (s.includes("%")) return `${Math.round(num)}%`;
    if (num >= 0 && num <= 1) return `${Math.round(num * 100)}%`;
    if (num > 1 && num <= 100) return `${Math.round(num)}%`;
    return s;
  }

  function parseAnnotXml(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const safeXml = stripXmlPreambleAndComments(text);
    const pubBlocks = extractTagBlocks(safeXml, ["publication"]);
    const pubXml = pubBlocks.length > 0 ? pubBlocks[0].inner : safeXml;

    const title =
      extractFirstTagText(pubXml, ["dc:title", "title"]) ||
      fallbackTitleFromFileName(fileName);
    const authorBlocks = extractTagBlocks(pubXml, ["dc:creator", "creator", "dc:author", "author"]);
    const authors = authorBlocks
      .map((b) => model.cleanText(decodeXmlTextWithCdata(b.inner)))
      .filter(Boolean);
    const idBlocks = extractTagBlocks(pubXml, ["dc:identifier", "identifier"]);
    let isbn = "";
    for (const idb of idBlocks) {
      const candidate = extractIsbnFromText(decodeXmlTextWithCdata(idb.inner));
      if (candidate && (candidate.length === 10 || candidate.length === 13)) {
        isbn = candidate;
        break;
      }
    }
    const publisher = extractFirstTagText(pubXml, ["dc:publisher", "publisher"]);
    const pubDate = extractFirstTagText(pubXml, ["dc:date", "date"]);

    const book = model.normalizeBook({
      sourceId: "kobo",
      title,
      authors,
      isbn,
      publisher,
      year: pubDate
    });

    const annotationBlocks = extractTagBlocks(safeXml, ["annotation"]);
    const entries = [];

    for (let i = 0; i < annotationBlocks.length; i++) {
      const ann = annotationBlocks[i];
      const inner = ann.inner;

      const targetBlocks = extractTagBlocks(inner, ["target"]);
      const contentBlocks = extractTagBlocks(inner, ["content"]);
      const target = targetBlocks[0] || { attrs: {}, inner: "" };
      const content = contentBlocks[0] || { attrs: {}, inner: "" };

      const fragBlocks = extractTagBlocks(target.inner, ["fragment"]);
      const frag = fragBlocks[0] || { attrs: {}, inner: "" };

      const highlightText = model.cleanText(
        decodeXmlTextWithCdata(
          extractTagBlocks(frag.inner, ["text"])[0]?.inner ||
            extractTagBlocks(target.inner, ["text"])[0]?.inner ||
            ""
        )
      );
      const noteText = model.cleanText(
        decodeXmlTextWithCdata(extractTagBlocks(content.inner, ["text"])[0]?.inner || "")
      );

      const chapter =
        model.cleanText(
          extractFirstTagText(frag.inner, ["chapter", "chapterTitle"]) ||
            extractFirstTagText(target.inner, ["chapter", "chapterTitle"]) ||
            frag.attrs.chapter ||
            target.attrs.chapter ||
            ""
        ) || chapterHintFromStartAttr(frag.attrs.start || target.attrs.start);

      const rawProgress =
        frag.attrs.progress ||
        frag.attrs.percent ||
        target.attrs.progress ||
        target.attrs.percent ||
        extractFirstTagText(frag.inner, ["progress", "percent"]) ||
        extractFirstTagText(target.inner, ["progress", "percent"]) ||
        "";
      const progressStr = formatProgress(rawProgress);

      let locator = "";
      if (chapter && progressStr) locator = `${chapter} (${progressStr})`;
      else locator = chapter || progressStr;

      const color = model.cleanText(
        ann.attrs.color ||
          target.attrs.color ||
          frag.attrs.color ||
          content.attrs.color ||
          extractFirstTagText(content.inner, ["color"]) ||
          extractFirstTagText(inner, ["color"]) ||
          ""
      );

      const timestamp =
        extractFirstTagText(content.inner, ["dc:date", "date", "created"]) ||
        extractFirstTagText(inner, ["dc:date", "date", "created", "modified"]) ||
        ann.attrs.date ||
        "";

      const rawType =
        ann.attrs.type ||
        content.attrs.type ||
        extractFirstTagText(content.inner, ["type"]) ||
        extractFirstTagText(inner, ["type"]) ||
        "";

      const entryType = normalizeEntryType(rawType, highlightText, noteText, locator);
      if (!entryType) continue;
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!highlightText && !noteText && entryType !== "BOOKMARK") continue;

      const numericPos = (() => {
        const m = String(rawProgress || "").trim().match(/^(-?\d+(?:\.\d+)?)\s*%?$/);
        if (!m) return undefined;
        const n = Number(m[1]);
        return Number.isFinite(n) ? n : undefined;
      })();

      const entry = model.normalizeEntry({
        sourceId: "kobo",
        syncId: buildKoboSyncId(book.externalBookId, entryType, timestamp, locator, highlightText, noteText),
        entryType,
        text: highlightText,
        note: noteText,
        locator,
        color,
        position: numericPos,
        createdAt: timestamp,
        updatedAt: timestamp
      });
      entries.push(entry);
    }

    const deduped = dedupeEntries(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }

  // ---------------------------------------------------------------------------
  // RFC 4180 CSV parser & Kobo CSV support
  // ---------------------------------------------------------------------------

  function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const src = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"' && field === "") {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        field = "";
        if (row.some((c) => c.trim() !== "")) rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }

    if (inQuotes) {
      throw new Error("This Kobo CSV file appears cut off or has an unclosed quote.");
    }

    row.push(field);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    return rows;
  }

  function mapKoboCsvHeader(headers) {
    const idx = {};
    headers.forEach((raw, i) => {
      const h = String(raw || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      if (["title", "book", "book_title"].includes(h) && idx.title == null) idx.title = i;
      if (["author", "authors", "creator", "book_author"].includes(h) && idx.author == null) idx.author = i;
      if (
        ["annotation", "highlight", "quote", "text", "selected_text", "passage", "content"].includes(h) &&
        idx.text == null
      ) {
        idx.text = i;
      }
      if (["note", "notes", "comment", "comments"].includes(h) && idx.note == null) idx.note = i;
      if (["chapter", "chapter_title", "section"].includes(h) && idx.chapter == null) idx.chapter = i;
      if (
        ["percent", "percentage", "progress", "chapter_progress", "location", "locator", "position"].includes(h) &&
        idx.progress == null
      ) {
        idx.progress = i;
      }
      if (
        ["date", "date_created", "created", "created_at", "timestamp", "time", "highlighted_at"].includes(h) &&
        idx.timestamp == null
      ) {
        idx.timestamp = i;
      }
      if (["type", "entry_type", "kind"].includes(h) && idx.type == null) idx.type = i;
      if (["color", "colour"].includes(h) && idx.color == null) idx.color = i;
      if (["isbn", "isbn13", "isbn_13", "isbn10"].includes(h) && idx.isbn == null) idx.isbn = i;
      if (["publisher"].includes(h) && idx.publisher == null) idx.publisher = i;
      if (["year", "published", "published_date"].includes(h) && idx.year == null) idx.year = i;
      if (["amazon_book_id", "asin"].includes(h) && idx.asin == null) idx.asin = i;
      if (["location_type"].includes(h) && idx.locationType == null) idx.locationType = i;
    });
    return idx;
  }

  function parseCsv(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      throw new Error("This Kobo CSV file looks empty — no annotation rows were found.");
    }
    const col = mapKoboCsvHeader(rows[0]);
    if (col.text == null && col.note == null) {
      throw new Error("Could not find highlight/annotation or note columns in this Kobo CSV file.");
    }

    const defaultTitle = fallbackTitleFromFileName(fileName);
    const grouped = new Map();

    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = model.cleanText(col.title != null ? cells[col.title] : "") || defaultTitle;
      const author = model.cleanText(col.author != null ? cells[col.author] : "");
      const textVal = model.cleanText(col.text != null ? cells[col.text] : "");
      const note = model.cleanText(col.note != null ? cells[col.note] : "");
      const chapter = model.cleanText(col.chapter != null ? cells[col.chapter] : "");
      const rawProgress = model.cleanText(col.progress != null ? cells[col.progress] : "");
      const progressStr = formatProgress(rawProgress);
      const locator =
        chapter && progressStr ? `${chapter} (${progressStr})` : chapter || progressStr;
      const color = model.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const publisher = model.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model.cleanText(col.year != null ? cells[col.year] : "");
      const rawType = model.cleanText(col.type != null ? cells[col.type] : "");

      const entryType = normalizeEntryType(rawType, textVal, note, locator);
      if (!entryType) continue;
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!textVal && !note && entryType !== "BOOKMARK") continue;

      const key = normalizeGroupKey(title, author, isbn);
      if (!grouped.has(key)) {
        grouped.set(key, {
          book: model.normalizeBook({
            sourceId: "kobo",
            title,
            authors: author,
            isbn,
            publisher,
            year
          }),
          entries: []
        });
      }
      const g = grouped.get(key);
      g.entries.push(
        model.normalizeEntry({
          sourceId: "kobo",
          syncId: buildKoboSyncId(g.book.externalBookId, entryType, timestamp, locator, textVal, note),
          entryType,
          text: textVal,
          note,
          locator,
          color,
          createdAt: timestamp,
          updatedAt: timestamp
        })
      );
    }

    return Array.from(grouped.values())
      .map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) }))
      .filter((p) => p.entries.length > 0);
  }

  // ---------------------------------------------------------------------------
  // Kobo / Calibre / Kobo Utilities JSON support
  // ---------------------------------------------------------------------------

  function extractKoboJsonEntry(bookKey, item, forcedType, includeBookmarks) {
    if (!item || typeof item !== "object") return null;
    const textVal = model.cleanText(
      item.text || item.highlight || item.quote || item.selectedText || item.annotation || ""
    );
    const note = model.cleanText(
      item.note || item.notes || item.comment || item.userNote || ""
    );
    const chapter = model.cleanText(item.chapter || item.chapterTitle || item.section || "");
    const rawProgress =
      item.percent != null
        ? item.percent
        : item.progress != null
          ? item.progress
          : item.chapterProgress != null
            ? item.chapterProgress
            : item.location != null
              ? item.location
              : "";
    const progressStr = formatProgress(rawProgress);
    const locator =
      chapter && progressStr ? `${chapter} (${progressStr})` : chapter || progressStr;
    const color = model.cleanText(item.color || item.colour || "");
    const timestamp = String(
      item.dateCreated || item.createdAt || item.date || item.timestamp || item.modified || ""
    );
    const entryType = normalizeEntryType(forcedType || item.type, textVal, note, locator);
    if (!entryType) return null;
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!textVal && !note && entryType !== "BOOKMARK") return null;

    const numericPos =
      typeof rawProgress === "number" && Number.isFinite(rawProgress) ? rawProgress : undefined;

    return model.normalizeEntry({
      sourceId: "kobo",
      syncId: buildKoboSyncId(bookKey, entryType, timestamp, locator, textVal, note),
      entryType,
      text: textVal,
      note,
      locator,
      color,
      position: numericPos,
      createdAt: timestamp,
      updatedAt: timestamp
    });
  }

  function parseKoboBookJson(obj, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const title =
      model.cleanText(obj.title || obj.bookTitle || obj.name) ||
      fallbackTitleFromFileName(fileName);
    const authors = obj.authors || obj.author || obj.creator || "";
    const isbn = model.cleanText(obj.isbn || obj.isbn13 || "");
    const publisher = model.cleanText(obj.publisher || "");
    const year = obj.year || obj.publishedDate || obj.publishDate || "";
    const bookId = model.cleanText(obj.volumeId || obj.bookId || obj.id || "");

    const book = model.normalizeBook({
      sourceId: "kobo",
      externalBookId: bookId ? `kobo:book:${model.stableHash(bookId)}` : undefined,
      title,
      authors,
      isbn,
      publisher,
      year
    });

    const entries = [];
    const pushList = (arr, forcedType) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        const entry = extractKoboJsonEntry(book.externalBookId, item, forcedType, includeBookmarks);
        if (entry) entries.push(entry);
      }
    };

    pushList(obj.annotations, "");
    pushList(obj.highlights, "HIGHLIGHT");
    pushList(obj.notes, "NOTE");
    pushList(obj.bookmarks, "BOOKMARK");

    const deduped = dedupeEntries(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }

  function parseJson(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    let data;
    try {
      data = JSON.parse(stripBom(text));
    } catch (_) {
      throw new Error("We couldn't read this file. Try exporting it again from Kobo.");
    }

    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (item) =>
          item &&
          typeof item === "object" &&
          (Array.isArray(item.annotations) ||
            Array.isArray(item.highlights) ||
            Array.isArray(item.notes) ||
            Array.isArray(item.bookmarks))
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseKoboBookJson(item, fileName, options));
      }
      const grouped = new Map();
      const defaultTitle = fallbackTitleFromFileName(fileName);
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model.cleanText(item.bookTitle || item.title) || defaultTitle;
        const author = item.authors || item.author || item.creator || "";
        const isbn = model.cleanText(item.isbn || item.isbn13 || "");
        const key = normalizeGroupKey(title, author, isbn);
        if (!grouped.has(key)) {
          grouped.set(key, {
            book: model.normalizeBook({
              sourceId: "kobo",
              title,
              authors: author,
              isbn,
              publisher: item.publisher || "",
              year: item.year || item.publishedDate || ""
            }),
            entries: []
          });
        }
        const g = grouped.get(key);
        const entry = extractKoboJsonEntry(g.book.externalBookId, item, "", includeBookmarks);
        if (entry) g.entries.push(entry);
      }
      return Array.from(grouped.values())
        .map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) }))
        .filter((p) => p.entries.length > 0);
    }

    if (data && typeof data === "object") {
      if (Array.isArray(data.books)) {
        return data.books.flatMap((b) => parseKoboBookJson(b, fileName, options));
      }
      return parseKoboBookJson(data, fileName, options);
    }

    throw new Error("This file doesn't look like a Kobo highlights export.");
  }

  // ---------------------------------------------------------------------------
  // Kobo plain-text export (.txt) support
  // ---------------------------------------------------------------------------

  function parseTxt(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rawLines = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const nonEmptyStart = rawLines.findIndex((l) => l.trim() !== "");
    if (nonEmptyStart === -1) return [];

    let title = fallbackTitleFromFileName(fileName);
    let author = "";
    let cursor = nonEmptyStart;

    const firstLine = rawLines[cursor].trim();
    const isMetaLine = (l) => /^(?:chapter|note|your note|comment|highlight|date|progress|color|bookmark)\s*:/i.test(l);
    const isSep = (l) => /^[-=_*]{3,}$/.test(l);

    if (!isMetaLine(firstLine) && !isSep(firstLine) && !firstLine.includes("—")) {
      const cleanedTitle = firstLine.replace(/^(?:title|book)\s*:\s*/i, "").trim();
      if (cleanedTitle) {
        title = cleanedTitle;
        cursor++;
      }
      if (cursor < rawLines.length) {
        const nextLine = rawLines[cursor].trim();
        if (nextLine && !isSep(nextLine) && !isMetaLine(nextLine) && !nextLine.startsWith(">")) {
          if (/^(?:author|by)\s*:?\s+/i.test(nextLine)) {
            author = nextLine.replace(/^(?:author\s*:|by)\s+/i, "").trim();
            cursor++;
          } else {
            // Treat second non-empty header line before blank/separator as author
            const afterNext = rawLines[cursor + 1] != null ? rawLines[cursor + 1].trim() : "";
            if (afterNext === "" || isSep(afterNext)) {
              author = nextLine;
              cursor++;
            }
          }
        }
      }
    }

    const book = model.normalizeBook({
      sourceId: "kobo",
      title,
      authors: author
    });

    const entries = [];
    let currentChapter = "";
    let currentText = [];
    let currentNote = [];
    let currentDate = "";
    let currentColor = "";
    let currentProgress = "";
    let inNote = false;
    let isBookmark = false;

    const flush = () => {
      const textVal = model.cleanText(currentText.join("\n"));
      const noteVal = model.cleanText(currentNote.join("\n"));
      const progressStr = formatProgress(currentProgress);
      const locator =
        currentChapter && progressStr
          ? `${currentChapter} (${progressStr})`
          : currentChapter || progressStr;
      const dateVal = currentDate;
      const colorVal = currentColor;
      const entryType = normalizeEntryType(isBookmark ? "BOOKMARK" : "", textVal, noteVal, locator);
      currentText = [];
      currentNote = [];
      currentDate = "";
      currentColor = "";
      currentProgress = "";
      inNote = false;
      isBookmark = false;

      if (!entryType) return;
      if (entryType === "BOOKMARK" && !includeBookmarks) return;
      if (!textVal && !noteVal && entryType !== "BOOKMARK") return;

      entries.push(
        model.normalizeEntry({
          sourceId: "kobo",
          syncId: buildKoboSyncId(book.externalBookId, entryType, dateVal, locator, textVal, noteVal),
          entryType,
          text: textVal,
          note: noteVal,
          locator,
          color: colorVal,
          createdAt: dateVal,
          updatedAt: dateVal
        })
      );
    };

    for (let i = cursor; i < rawLines.length; i++) {
      const line = rawLines[i].trim();
      if (!line) {
        if (currentText.length > 0 || currentNote.length > 0 || isBookmark) {
          flush();
        }
        continue;
      }
      if (isSep(line)) {
        flush();
        continue;
      }
      if (/^#{1,3}\s+/.test(line)) {
        flush();
        currentChapter = line.replace(/^#{1,3}\s+/, "").trim();
        continue;
      }
      if (/^chapter\s*:\s*/i.test(line)) {
        flush();
        currentChapter = line.replace(/^chapter\s*:\s*/i, "").trim();
        continue;
      }
      if (/^author\s*:\s*/i.test(line) && !book.authors.length && entries.length === 0) {
        continue;
      }
      if (/^date\s*:\s*/i.test(line)) {
        currentDate = line.replace(/^date\s*:\s*/i, "").trim();
        continue;
      }
      if (/^(?:progress|percent|location)\s*:\s*/i.test(line)) {
        currentProgress = line.replace(/^(?:progress|percent|location)\s*:\s*/i, "").trim();
        continue;
      }
      if (/^color\s*:\s*/i.test(line)) {
        currentColor = line.replace(/^color\s*:\s*/i, "").trim();
        continue;
      }
      if (/^bookmark\b/i.test(line) && (line === "Bookmark" || /^bookmark\s*:/i.test(line))) {
        isBookmark = true;
        const rest = line.replace(/^bookmark\s*:?\s*/i, "").trim();
        if (rest) currentNote.push(rest);
        continue;
      }
      if (/^(?:your\s+)?(?:note|comment)\s*:\s*/i.test(line)) {
        inNote = true;
        currentNote.push(line.replace(/^(?:your\s+)?(?:note|comment)\s*:\s*/i, "").trim());
        continue;
      }
      if (/^highlight\s*:\s*/i.test(line)) {
        inNote = false;
        currentText.push(line.replace(/^highlight\s*:\s*/i, "").trim());
        continue;
      }
      if (line.startsWith(">")) {
        inNote = false;
        currentText.push(line.replace(/^>\s*/, ""));
        continue;
      }
      if (line.includes(" — ") && currentText.length === 0 && currentNote.length === 0) {
        const dashIdx = line.indexOf(" — ");
        const left = line.slice(0, dashIdx).trim();
        const right = line.slice(dashIdx + 3).trim();
        currentText.push(left);
        if (right) {
          if (/^(?:chapter|ch\.?)\b/i.test(right) || /\(\d+(?:\.\d+)?%\)$/.test(right)) {
            currentChapter = right;
          } else {
            currentNote.push(right);
          }
        }
        continue;
      }

      if (inNote) {
        currentNote.push(line);
      } else {
        currentText.push(line);
      }
    }
    flush();

    const deduped = dedupeEntries(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }

  // ---------------------------------------------------------------------------
  // Auto-detection & adapter entry point
  // ---------------------------------------------------------------------------

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const head = stripBom(fileText).slice(0, 4096).trim();
    if (!head) return false;

    if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head)) return false;

    if (lowerName.endsWith(".annot")) return true;
    if (/<annotationSet\b/i.test(head)) return true;
    if (
      (lowerName.endsWith(".xml") || head.startsWith("<")) &&
      /<annotation\b/i.test(head) &&
      (/<target\b/i.test(head) ||
        /<fragment\b/i.test(head) ||
        /ns\.adobe\.com\/digitaleditions\/annotations/i.test(head))
    ) {
      return true;
    }

    if (lowerName.endsWith(".json") || head.startsWith("{") || head.startsWith("[")) {
      if (
        /"(?:readingJourney|titleId|overdrive|booknotes|bookHash)"\s*:/i.test(head) ||
        lowerName.includes("readest")
      ) {
        return false;
      }
      if (lowerName.includes("kobo")) return true;
      try {
        const data = JSON.parse(head);
        const rawSamples = Array.isArray(data)
          ? data
          : data && typeof data === "object" && Array.isArray(data.books)
            ? data.books
            : [data];
        const isKoboObj = (sample) => {
          if (!sample || typeof sample !== "object" || Array.isArray(sample)) return false;
          if (
            sample.volumeId != null ||
            sample.bookmarkId != null ||
            sample.chapterProgress != null ||
            sample.koboId != null
          ) {
            return true;
          }
          if (Array.isArray(sample.annotations) && sample.annotations.length > 0) {
            return sample.annotations.some(
              (a) =>
                a &&
                typeof a === "object" &&
                (a.chapterProgress != null ||
                  a.dateCreated != null ||
                  a.volumeId != null ||
                  a.bookmarkId != null ||
                  a.koboId != null ||
                  a.percent != null)
            );
          }
          return false;
        };
        if (rawSamples.some(isKoboObj)) return true;
      } catch (_) {
        // Truncated JSON inside first 4 KB: sniff Kobo-specific keys
        if (/"(?:volumeId|bookmarkId|chapterProgress|koboId|dateCreated|kobo)"\s*:/i.test(head)) {
          return true;
        }
      }
      return false;
    }

    if (lowerName.endsWith(".csv")) {
      const firstLine = head.split(/\r\n|\n|\r/, 1)[0] || "";
      let headers;
      try {
        headers = parseCsvRows(firstLine)[0];
      } catch (_) {
        return false;
      }
      if (!headers || headers.length < 2) return false;
      const col = mapKoboCsvHeader(headers);
      const headerSet = new Set(
        headers.map((raw) =>
          String(raw || "")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "")
        )
      );
      // Reject Readwise, Libby, and Kindle CSV signatures
      if (
        col.asin != null ||
        col.locationType != null ||
        headerSet.has("book_title") ||
        headerSet.has("book_author") ||
        headerSet.has("highlighted_at") ||
        headerSet.has("tags") ||
        headerSet.has("document_tags") ||
        headerSet.has("titleid") ||
        headerSet.has("title_id") ||
        headerSet.has("overdrive") ||
        (headerSet.has("quote") && (headerSet.has("percent") || headerSet.has("percentage"))) ||
        headerSet.has("annotation_type") ||
        headerSet.has("starred")
      ) {
        return false;
      }
      const hasContent = col.text != null || col.note != null;
      if (!hasContent) return false;
      if (lowerName.includes("kobo")) return true;
      return Boolean(
        headerSet.has("chapter_progress") ||
          headerSet.has("volume_id") ||
          headerSet.has("date_created") ||
          (headerSet.has("progress") && headerSet.has("chapter"))
      );
    }

    if (lowerName.endsWith(".txt")) {
      if (lowerName.includes("kobo")) return true;
      if (/\bkobo\b/i.test(head) && /\b(?:chapter|highlight|note|annotations?)\b/i.test(head)) {
        return true;
      }
    }

    return false;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "kobo-export.annot");
    if (!fileText) {
      throw new Error("Selected Kobo file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.koboIncludeBookmarks === true);
    const options = { includeBookmarks };

    if (
      lowerName.endsWith(".annot") ||
      lowerName.endsWith(".xml") ||
      /<annotationSet\b/i.test(fileText.slice(0, 4096))
    ) {
      return parseAnnotXml(fileText, fileName, options);
    }
    if (lowerName.endsWith(".json") || fileText.startsWith("{") || fileText.startsWith("[")) {
      return parseJson(fileText, fileName, options);
    }
    if (lowerName.endsWith(".csv")) {
      return parseCsv(fileText, fileName, options);
    }
    return parseTxt(fileText, fileName, options);
  }

  function getSettingsSchema() {
    return [
      {
        key: "koboHeading",
        type: "heading",
        title: "Kobo Import",
        default: null,
        description: "Import annotations exported from Kobo e-readers or Calibre."
      },
      {
        key: "koboIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Kobo",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Kobo files."
      }
    ];
  }

  const adapter = {
    id: "kobo",
    name: "Kobo",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".annot,.xml,.json,.csv,.txt",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseAnnotXml,
    parseJson,
    parseCsv,
    parseTxt
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
