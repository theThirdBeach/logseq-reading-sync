(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.LibbyAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const EXPORT_GUIDE =
    "In Libby: Shelf → Book → Reading Journey → Actions → Export Reading Data → JSON (or CSV).";
  const SHORT_DESCRIPTION =
    "Public library reading journey exports (.json or .csv).";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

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
        if (row.some((c) => c.trim() !== "")) {
          rows.push(row);
        }
        row = [];
      } else {
        field += ch;
      }
    }

    if (inQuotes) {
      throw new Error(
        "This spreadsheet (CSV) file looks cut off or incomplete. Try exporting it from Libby again."
      );
    }

    row.push(field);
    if (row.some((c) => c.trim() !== "")) {
      rows.push(row);
    }
    return rows;
  }

  function mapCsvHeader(headers) {
    const idx = {};
    headers.forEach((raw, i) => {
      const h = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
      if (["title", "book", "book_title"].includes(h) && idx.title == null) idx.title = i;
      if (["author", "authors", "creator"].includes(h) && idx.author == null) idx.author = i;
      if (["chapter", "chapter_title", "location", "locator", "percent", "position"].includes(h) && idx.locator == null) {
        idx.locator = i;
      }
      if (["percent", "position", "progress"].includes(h) && idx.position == null) {
        idx.position = i;
      }
      if (["type", "entry_type", "kind"].includes(h) && idx.type == null) {
        idx.type = i;
      }
      if (["quote", "highlight", "text", "selected_text", "passage"].includes(h) && idx.text == null) idx.text = i;
      if (["note", "notes", "comment", "annotation"].includes(h) && idx.note == null) idx.note = i;
      if (["timestamp", "date", "created", "created_at", "time"].includes(h) && idx.timestamp == null) idx.timestamp = i;
      if (["color", "colour"].includes(h) && idx.color == null) idx.color = i;
      if (["isbn", "isbn13", "isbn_13"].includes(h) && idx.isbn == null) idx.isbn = i;
      if (["publisher"].includes(h) && idx.publisher == null) idx.publisher = i;
      if (["year", "published", "published_date"].includes(h) && idx.year == null) idx.year = i;
      if (["url", "link"].includes(h) && idx.url == null) idx.url = i;
    });
    return idx;
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Libby Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Libby Import"
    );
  }

  function buildLibbySyncId(bookKey, entryType, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, anchor, normalizedText]
      : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `libby:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
  }

  function unwrapMetaObject(obj) {
    if (obj && obj.readingJourney && !Array.isArray(obj.readingJourney) && typeof obj.readingJourney === "object") {
      return obj.readingJourney;
    }
    return obj || {};
  }

  function extractNumericPosition(item) {
    if (!item || typeof item !== "object") return null;
    const raw = item.percent != null ? item.percent : item.position;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return raw;
    }
    if (typeof raw === "string") {
      const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*%?$/);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return null;
  }

  function sortEntriesByPosition(wrapped) {
    return wrapped
      .slice()
      .sort((a, b) => {
        const aHas = a.pos != null;
        const bHas = b.pos != null;
        if (aHas && bHas) {
          if (a.pos !== b.pos) return a.pos - b.pos;
          return a.index - b.index;
        }
        if (aHas) return -1;
        if (bHas) return 1;
        return a.index - b.index;
      })
      .map((w) => w.entry);
  }

  function dedupeEntries(entries) {
    const seen = new Set();
    const deduped = [];
    for (const e of entries) {
      if (seen.has(e.syncId)) continue;
      seen.add(e.syncId);
      deduped.push(e);
    }
    return deduped;
  }

  function inferPercentScale(items) {
    let hasGreaterThanOne = false;
    let hasFraction = false;
    let hasOne = false;
    for (const item of items || []) {
      if (!item || typeof item !== "object") continue;
      const raw = item.percent != null ? item.percent : item.position;
      if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
      if (raw > 1) {
        hasGreaterThanOne = true;
        break;
      }
      if (raw > 0 && raw < 1) {
        hasFraction = true;
      } else if (raw === 1) {
        hasOne = true;
      }
    }
    if (hasGreaterThanOne) return "percent";
    if (hasOne && !hasFraction) return "percent";
    return "fraction";
  }

  function normalizeGroupAuthor(rawAuthor) {
    if (Array.isArray(rawAuthor)) {
      return rawAuthor.map(model.sanitizeSingleLine).filter(Boolean).join(", ").toLowerCase();
    }
    return model.sanitizeSingleLine(rawAuthor).toLowerCase();
  }

  function normalizeGroupIsbn(rawIsbn) {
    const cleaned = model.sanitizeSingleLine(rawIsbn);
    if (!cleaned) return "";
    return cleaned.replace(/[\s-]+/g, "").toLowerCase();
  }

  function buildBookGroupInfo(title, author, isbn, titleId) {
    const cleanTitleId = model.cleanText(titleId);
    const normTitle = model.sanitizeSingleLine(title).toLowerCase();
    const normAuthor = normalizeGroupAuthor(author);
    const normIsbn = normalizeGroupIsbn(isbn);
    if (cleanTitleId) {
      return { key: `libby:book:${cleanTitleId}`, normTitle, isUnqualified: false };
    }
    if (normIsbn) {
      return { key: `isbn:${normIsbn}`, normTitle, isUnqualified: false };
    }
    if (normAuthor) {
      return { key: `${normTitle}\u0000${normAuthor}`, normTitle, isUnqualified: false };
    }
    return { key: normTitle, normTitle, isUnqualified: true };
  }

  function mergeUnqualifiedTitleGroups(grouped) {
    const byTitle = new Map();
    for (const [key, group] of grouped.entries()) {
      const normTitle = group.normTitle;
      if (!byTitle.has(normTitle)) byTitle.set(normTitle, []);
      byTitle.get(normTitle).push({ key, group });
    }
    for (const matches of byTitle.values()) {
      const unqualified = matches.filter((m) => m.group.isUnqualified);
      const qualified = matches.filter((m) => !m.group.isUnqualified);
      if (unqualified.length === 1 && qualified.length === 1) {
        const target = qualified[0].group;
        const src = unqualified[0].group;
        target.rawItems.push(...src.rawItems);
        grouped.delete(unqualified[0].key);
      }
    }
    return grouped;
  }

  function parseCsv(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      throw new Error("This Libby spreadsheet file looks empty — there are no highlights or notes inside.");
    }
    const headers = rows[0];
    const col = mapCsvHeader(headers);
    if (col.text == null && col.note == null) {
      throw new Error("We couldn't find highlight or note columns in this spreadsheet. Make sure you exported Reading Data from Libby.");
    }

    const defaultTitle = fallbackTitleFromFileName(fileName);
    const grouped = new Map();

    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = model.cleanText(col.title != null ? cells[col.title] : "") || defaultTitle;
      const author = model.cleanText(col.author != null ? cells[col.author] : "");
      const quote = model.cleanText(col.text != null ? cells[col.text] : "");
      const note = model.cleanText(col.note != null ? cells[col.note] : "");
      const locator = model.cleanText(col.locator != null ? cells[col.locator] : "");
      const rawPosition = col.position != null ? cells[col.position] : undefined;
      const color = model.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const publisher = model.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model.cleanText(col.year != null ? cells[col.year] : "");
      const url = model.cleanText(col.url != null ? cells[col.url] : "");

      const rawType = model.cleanText(col.type != null ? cells[col.type] : "").toUpperCase();
      let entryType = rawType;
      if (entryType === "BOOKMARKS") entryType = "BOOKMARK";
      if (entryType === "HIGHLIGHTS") entryType = "HIGHLIGHT";
      if (entryType === "NOTES") entryType = "NOTE";
      if (!entryType) {
        entryType = quote ? "HIGHLIGHT" : note ? "NOTE" : locator ? "BOOKMARK" : "";
      }
      if (!entryType) continue;
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!quote && !note && entryType !== "BOOKMARK") continue;

      const groupInfo = buildBookGroupInfo(title, author, isbn, "");
      if (!grouped.has(groupInfo.key)) {
        grouped.set(groupInfo.key, {
          normTitle: groupInfo.normTitle,
          isUnqualified: groupInfo.isUnqualified,
          book: model.normalizeBook({
            sourceId: "libby",
            title,
            authors: author,
            isbn,
            publisher,
            year,
            externalUrl: url
          }),
          rawItems: []
        });
      }

      grouped.get(groupInfo.key).rawItems.push({
        entryType,
        quote,
        note,
        locator,
        rawPosition,
        color,
        timestamp,
        index: r
      });
    }

    mergeUnqualifiedTitleGroups(grouped);

    return Array.from(grouped.values())
      .map((g) => {
        const wrapped = g.rawItems.map((item) => {
          const pos = extractNumericPosition({
            percent: item.rawPosition != null && item.rawPosition !== "" ? item.rawPosition : undefined,
            position: item.locator || undefined
          });
          const entry = model.normalizeEntry({
            sourceId: "libby",
            syncId: buildLibbySyncId(
              g.book.externalBookId,
              item.entryType,
              item.timestamp,
              item.locator,
              item.quote,
              item.note
            ),
            entryType: item.entryType,
            text: item.quote,
            note: item.note,
            locator: item.locator,
            color: item.color,
            position: pos != null ? pos : undefined,
            createdAt: item.timestamp,
            updatedAt: item.timestamp
          });
          return {
            entry,
            pos,
            index: item.index
          };
        });
        return {
          book: g.book,
          entries: dedupeEntries(sortEntriesByPosition(wrapped))
        };
      })
      .filter((p) => p.entries.length > 0);
  }

  function extractLibbyBookObject(obj, fileName) {
    const meta = unwrapMetaObject(obj);
    const titleObj = meta && meta.title && typeof meta.title === "object" ? meta.title : null;
    const objTitleObj = obj && obj.title && typeof obj.title === "object" ? obj.title : null;
    const coverObj = meta && meta.cover && typeof meta.cover === "object" ? meta.cover : null;

    const title = model.cleanText(
      (titleObj && (titleObj.text || titleObj.title)) ||
        (typeof (meta && meta.title) === "string" ? meta.title : "") ||
        (objTitleObj && (objTitleObj.text || objTitleObj.title)) ||
        (typeof (obj && obj.title) === "string" ? obj.title : "") ||
        (coverObj && coverObj.title) ||
        (meta && (meta.bookTitle || meta.name)) ||
        (obj && (obj.bookTitle || obj.name)) ||
        fallbackTitleFromFileName(fileName)
    );
    const rawTitleId =
      (titleObj && (titleObj.titleId || titleObj.id)) ||
      (objTitleObj && (objTitleObj.titleId || objTitleObj.id)) ||
      (meta && meta.titleId) ||
      (obj && obj.titleId) ||
      "";
    const titleId = model.cleanText(rawTitleId);
    const authorRaw =
      (titleObj && (titleObj.author || titleObj.authors || titleObj.creator)) ||
      (meta && (meta.author || meta.authors || meta.creator)) ||
      (objTitleObj && (objTitleObj.author || objTitleObj.authors || objTitleObj.creator)) ||
      (obj && (obj.author || obj.authors || obj.creator)) ||
      "";
    const isbn =
      (titleObj && (titleObj.isbn || titleObj.isbn13)) ||
      (meta && (meta.isbn || meta.isbn13)) ||
      (objTitleObj && (objTitleObj.isbn || objTitleObj.isbn13)) ||
      (obj && (obj.isbn || obj.isbn13)) ||
      "";
    const publisher =
      (titleObj && (titleObj.publisher || titleObj.imprint)) ||
      (meta && (meta.publisher || meta.imprint)) ||
      (objTitleObj && (objTitleObj.publisher || objTitleObj.imprint)) ||
      (obj && obj.publisher) ||
      "";
    const year =
      (titleObj && (titleObj.year || titleObj.publishDate || titleObj.publishedDate)) ||
      (meta && (meta.year || meta.publishDate || meta.publishedDate)) ||
      (objTitleObj && (objTitleObj.year || objTitleObj.publishDate || objTitleObj.publishedDate)) ||
      (obj && (obj.year || obj.publishDate || obj.publishedDate)) ||
      "";
    const url =
      (titleObj && (titleObj.url || titleObj.externalUrl)) ||
      (meta && (meta.url || meta.externalUrl)) ||
      (objTitleObj && (objTitleObj.url || objTitleObj.externalUrl)) ||
      (obj && (obj.url || obj.externalUrl)) ||
      "";

    return model.normalizeBook({
      sourceId: "libby",
      externalBookId: titleId ? `libby:book:${titleId}` : undefined,
      title,
      authors: authorRaw,
      isbn,
      publisher,
      year,
      externalUrl: url
    });
  }

  function extractEntryChapter(item) {
    if (!item || typeof item !== "object") return "";
    return model.cleanText(item.chapter || item.chapterTitle || "");
  }

  function extractEntryLocator(item, percentScale = "fraction") {
    if (!item || typeof item !== "object") return "";
    const chapter = extractEntryChapter(item);
    const rawPercent = item.percent != null ? item.percent : item.position;
    let percentStr = "";
    if (typeof rawPercent === "number" && Number.isFinite(rawPercent)) {
      const pct =
        percentScale === "percent"
          ? Math.round(rawPercent)
          : rawPercent >= 0 && rawPercent <= 1
            ? Math.round(rawPercent * 100)
            : Math.round(rawPercent);
      percentStr = `${pct}%`;
    } else if (typeof rawPercent === "string" && rawPercent.trim()) {
      percentStr = rawPercent.trim();
    }
    if (chapter && percentStr) return `${chapter} (${percentStr})`;
    return chapter || percentStr || model.cleanText(item.location || "");
  }

  function normalizeLibbyItem(bookKey, item, forcedType, includeBookmarks = false, percentScale = "fraction") {
    if (!item || typeof item !== "object") return null;
    const text = model.cleanText(item.quote || item.text || item.selectedText || item.highlight || "");
    const note = model.cleanText(item.note || item.notes || item.comment || "");
    const chapter = extractEntryChapter(item);
    const locator = extractEntryLocator(item, percentScale);
    const color = model.cleanText(item.color || "");
    const ts = item.timestamp || item.createdAt || item.date || "";
    const tsStr = ts ? String(ts) : "";
    let entryType = forcedType || model.cleanText(item.type || "").toUpperCase();
    if (!entryType) {
      entryType = text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
    }
    if (entryType === "BOOKMARKS") entryType = "BOOKMARK";
    if (entryType === "HIGHLIGHTS") entryType = "HIGHLIGHT";
    if (entryType === "NOTES") entryType = "NOTE";
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!text && !note && entryType !== "BOOKMARK") return null;

    const position = extractNumericPosition(item);

    const entry = model.normalizeEntry({
      sourceId: "libby",
      syncId: buildLibbySyncId(bookKey, entryType, tsStr, locator, text, note),
      entryType,
      text,
      note,
      locator,
      color,
      position: position != null ? position : undefined,
      createdAt: tsStr,
      updatedAt: tsStr
    });
    if (chapter) {
      entry.chapter = chapter;
    }
    return entry;
  }

  function parseJsonObject(obj, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;

    if (obj && Array.isArray(obj.readingJourney)) {
      // Some exports wrap an array of books inside readingJourney
      const first = obj.readingJourney[0];
      if (first && (first.title || first.highlights || first.bookmarks || first.notes)) {
        return obj.readingJourney
          .flatMap((entry) => parseJsonObject(entry, fileName, options))
          .filter((p) => p.entries.length > 0);
      }
    }

    const meta = unwrapMetaObject(obj);
    const book = extractLibbyBookObject(obj, fileName);
    const wrapped = [];

    const pickArray = (top, nested) =>
      Array.isArray(top) && top.length > 0
        ? top
        : Array.isArray(nested)
          ? nested
          : [];

    const highlights = pickArray(obj.highlights, meta.highlights);
    const notes = pickArray(obj.notes, meta.notes);
    const bookmarks = pickArray(obj.bookmarks, meta.bookmarks);
    const journeyItems = Array.isArray(obj.readingJourney) ? obj.readingJourney : [];
    const extraEntries = pickArray(obj.entries, meta.entries);

    const percentScale = inferPercentScale([
      ...highlights,
      ...notes,
      ...bookmarks,
      ...journeyItems,
      ...extraEntries
    ]);

    const pushItem = (item, forcedType) => {
      const entry = normalizeLibbyItem(book.externalBookId, item, forcedType, includeBookmarks, percentScale);
      if (entry) {
        wrapped.push({
          entry,
          pos: extractNumericPosition(item),
          index: wrapped.length
        });
      }
    };

    for (const h of highlights) pushItem(h, "HIGHLIGHT");
    for (const n of notes) pushItem(n, "NOTE");
    for (const b of bookmarks) pushItem(b, "BOOKMARK");
    for (const j of journeyItems) pushItem(j, "");
    for (const e of extraEntries) pushItem(e, "");

    const sorted = sortEntriesByPosition(wrapped);
    const deduped = dedupeEntries(sorted);

    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }

  function parseJson(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    let data;
    try {
      data = JSON.parse(stripBom(text));
    } catch (_) {
      throw new Error(
        "We couldn't read this file. Make sure it's the JSON or CSV Reading Data file exported from Libby."
      );
    }

    if (Array.isArray(data)) {
      // Either an array of books or an array of highlight rows
      const looksLikeBooks = data.some(
        (item) =>
          item &&
          typeof item === "object" &&
          (Array.isArray(item.highlights) ||
            Array.isArray(item.bookmarks) ||
            Array.isArray(item.notes) ||
            Array.isArray(item.entries) ||
            (item.readingJourney && typeof item.readingJourney === "object"))
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseJsonObject(item, fileName, options));
      }
      const grouped = new Map();
      const defaultTitle = fallbackTitleFromFileName(fileName);
      for (let i = 0; i < data.length; i++) {
        const item = data[i];
        if (!item || typeof item !== "object") continue;
        const bookTitle = model.cleanText(item.bookTitle || item.title) || defaultTitle;
        const titleId = model.cleanText(item.titleId || "");
        const author = item.author || item.authors || "";
        const isbn = item.isbn || item.isbn13 || "";
        const groupInfo = buildBookGroupInfo(bookTitle, author, isbn, titleId);
        if (!grouped.has(groupInfo.key)) {
          grouped.set(groupInfo.key, {
            normTitle: groupInfo.normTitle,
            isUnqualified: groupInfo.isUnqualified,
            book: model.normalizeBook({
              sourceId: "libby",
              externalBookId: titleId ? `libby:book:${titleId}` : undefined,
              title: bookTitle,
              authors: author,
              isbn,
              publisher: item.publisher || "",
              year: item.year || item.publishDate || item.publishedDate || "",
              externalUrl: item.url || item.externalUrl || ""
            }),
            rawItems: []
          });
        }
        grouped.get(groupInfo.key).rawItems.push({ item, index: i });
      }
      mergeUnqualifiedTitleGroups(grouped);
      return Array.from(grouped.values())
        .map((g) => {
          const percentScale = inferPercentScale(g.rawItems.map((r) => r.item));
          const wrapped = [];
          for (const raw of g.rawItems) {
            const entry = normalizeLibbyItem(g.book.externalBookId, raw.item, "", includeBookmarks, percentScale);
            if (entry) {
              wrapped.push({
                entry,
                pos: extractNumericPosition(raw.item),
                index: raw.index
              });
            }
          }
          return {
            book: g.book,
            entries: dedupeEntries(sortEntriesByPosition(wrapped))
          };
        })
        .filter((p) => p.entries.length > 0);
    }

    if (data && typeof data === "object") {
      return parseJsonObject(data, fileName, options);
    }

    throw new Error(
      "This file doesn't look like a Libby Reading Journey export. Try exporting it again from Shelf → Book → Reading Journey → Actions → Export Reading Data."
    );
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "libby-export.json");
    if (!fileText) {
      throw new Error("Selected Libby file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.libbyIncludeBookmarks === true);

    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
      throw new Error(
        "Web page (HTML) exports from Libby aren't supported. Please choose JSON or CSV when exporting."
      );
    }
    if (lowerName.endsWith(".json")) {
      return parseJson(fileText, fileName, { includeBookmarks });
    }
    if (lowerName.endsWith(".csv") || (!fileText.startsWith("{") && !fileText.startsWith("["))) {
      return parseCsv(fileText, fileName, { includeBookmarks });
    }
    return parseJson(fileText, fileName, { includeBookmarks });
  }

  function parseSingleCsvLine(src) {
    const row = [];
    let field = "";
    let inQuotes = false;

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
      } else if (ch === "\n" || ch === "\r") {
        row.push(field);
        return row;
      } else {
        field += ch;
      }
    }

    if (inQuotes) return null;
    row.push(field);
    return row;
  }

  function isLibbyLikeTimelineItem(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    return (
      item.quote !== undefined ||
      item.highlight !== undefined ||
      item.percent !== undefined ||
      item.chapter !== undefined ||
      item.chapterTitle !== undefined ||
      item.titleId !== undefined ||
      item.overdrive !== undefined ||
      (typeof item.activity === "string" && item.activity.trim() !== "")
    );
  }

  function isLibbyLikeEntry(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    if (item.titleId != null && String(item.titleId).trim() !== "") return true;
    if (item.overdrive != null && item.overdrive !== false && item.overdrive !== "") return true;
    const hasQuote =
      item.quote !== undefined ||
      item.highlight !== undefined ||
      item.selectedText !== undefined;
    const hasPercent = item.percent !== undefined;
    const hasChapterAndTitle =
      (item.chapter !== undefined || item.chapterTitle !== undefined) &&
      (item.title !== undefined || item.bookTitle !== undefined);
    return Boolean(hasQuote && (hasPercent || hasChapterAndTitle));
  }

  function isLibbyLikeBookObject(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    if (obj.readingJourney && typeof obj.readingJourney === "object") return true;
    if (obj.titleId != null && String(obj.titleId).trim() !== "") return true;
    if (obj.overdrive != null && obj.overdrive !== false && obj.overdrive !== "") return true;
    if (obj.title && typeof obj.title === "object" && (obj.title.titleId != null || typeof obj.title.text === "string")) {
      return true;
    }
    if (Array.isArray(obj.timeline) && obj.timeline.some(isLibbyLikeTimelineItem)) return true;
    if (Array.isArray(obj.activity) && obj.activity.some(isLibbyLikeTimelineItem)) return true;
    if (
      Array.isArray(obj.highlights) &&
      obj.highlights.some(
        (h) =>
          h &&
          typeof h === "object" &&
          (h.quote !== undefined || h.percent !== undefined || h.titleId !== undefined || h.overdrive !== undefined)
      )
    ) {
      return true;
    }
    if (
      Array.isArray(obj.bookmarks) &&
      obj.bookmarks.length > 0 &&
      (obj.titleId != null || obj.overdrive != null || obj.cover !== undefined || obj.publisher !== undefined) &&
      obj.bookmarks.some((b) => b && typeof b === "object" && (b.percent !== undefined || b.chapter !== undefined))
    ) {
      return true;
    }
    return false;
  }

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const sample = stripBom(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
    if (!sample) return false;

    if (lowerName.endsWith(".json") || sample.startsWith("{") || sample.startsWith("[")) {
      let data;
      try {
        data = JSON.parse(sample);
      } catch (_) {
        // Large JSON truncated at 4 KB: sniff only Libby-specific top-level keys
        return /"(?:readingJourney|titleId|overdrive)"\s*:/.test(sample);
      }
      if (Array.isArray(data)) {
        if (data.length === 0) return false;
        return data.some((item) => isLibbyLikeBookObject(item) || isLibbyLikeEntry(item));
      }
      return isLibbyLikeBookObject(data);
    }

    if (lowerName.endsWith(".csv") || sample.includes(",")) {
      const headers = parseSingleCsvLine(sample);
      if (!headers || headers.length < 2) return false;
      const headerSet = new Set(
        headers.map((raw) => raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_")).filter(Boolean)
      );

      const hasBody =
        headerSet.has("quote") ||
        headerSet.has("highlight") ||
        headerSet.has("text") ||
        headerSet.has("selected_text") ||
        headerSet.has("passage") ||
        headerSet.has("note") ||
        headerSet.has("notes") ||
        headerSet.has("comment") ||
        headerSet.has("annotation");
      if (!hasBody) return false;

      const hasExplicitLibby =
        headerSet.has("titleid") ||
        headerSet.has("title_id") ||
        headerSet.has("overdrive") ||
        headerSet.has("reading_journey");
      if (hasExplicitLibby) return true;

      // Reject Readwise / Kindle CSV signatures
      if (
        headerSet.has("book_title") ||
        headerSet.has("book_author") ||
        headerSet.has("annotation_type") ||
        headerSet.has("starred")
      ) {
        return false;
      }

      const hasQuoteOrHighlight = headerSet.has("quote") || headerSet.has("highlight");
      const hasChapterOrPercent =
        headerSet.has("chapter") || headerSet.has("chapter_title") || headerSet.has("percent");
      const hasLibbyMeta =
        headerSet.has("cover") ||
        headerSet.has("isbn") ||
        headerSet.has("isbn13") ||
        headerSet.has("isbn_13") ||
        headerSet.has("publisher") ||
        headerSet.has("creator");

      if (hasQuoteOrHighlight && hasChapterOrPercent && hasLibbyMeta) {
        return true;
      }

      // Compatibility for Libby CSVs exported with Title,Author,Chapter,Quote,Note
      if (headerSet.has("quote") && hasChapterOrPercent && (headerSet.has("title") || headerSet.has("author"))) {
        return true;
      }

      return false;
    }

    return false;
  }

  function getSettingsSchema() {
    return [
      {
        key: "libbyHeading",
        type: "heading",
        title: "Libby Import",
        default: null,
        description: "Import Reading Journey JSON or CSV files exported from Libby."
      },
      {
        key: "libbyIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Libby",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Libby files."
      }
    ];
  }

  const adapter = {
    id: "libby",
    name: "Libby (Reading Journey)",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".json,.csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseJson,
    parseCsv
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
