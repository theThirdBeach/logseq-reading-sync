(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.ReadwiseCsvAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const SHORT_DESCRIPTION =
    "Readwise CSV or any spreadsheet export (Apple Books, Google Play, etc.).";
  const EXPORT_GUIDE =
    "Choose a Readwise CSV export, or any CSV spreadsheet with Book Title, Highlight/Text, and optional Author, Note, Chapter, or Color columns.";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "CSV Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "CSV Import"
    );
  }

  /**
   * RFC 4180 CSV parser:
   * - Strips UTF-8 BOM
   * - Normalizes CRLF / CR to LF
   * - Enters quoted mode ONLY when field === "" (preserving mid-field unquoted quotes)
   * - Handles doubled quotes ("") inside quoted fields
   * - Handles embedded commas and newlines
   */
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
      throw new Error("This CSV file appears cut off or contains an unclosed quote.");
    }

    row.push(field);
    if (row.some((c) => c.trim() !== "")) {
      rows.push(row);
    }
    return rows;
  }

  function normalizeHeaderKey(raw) {
    return String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  }

  function mapHeaders(headers) {
    const idx = {};
    const keys = headers.map(normalizeHeaderKey);

    keys.forEach((h, i) => {
      if (["book_title", "title", "book", "source_title", "publication", "name"].includes(h) && idx.title == null) {
        idx.title = i;
        idx._titleKey = h;
      }
      if (["book_author", "author", "authors", "creator", "writer"].includes(h) && idx.author == null) {
        idx.author = i;
      }
      if (
        ["highlight", "quote", "text", "content", "selected_text", "passage", "excerpt", "annotation_text"].includes(h) &&
        idx.text == null
      ) {
        idx.text = i;
        idx._textKey = h;
      }
      if (["note", "notes", "comment", "comments", "annotation", "my_note"].includes(h) && idx.note == null) {
        idx.note = i;
      }
      if (["chapter", "chapter_title", "section", "heading", "part"].includes(h) && idx.chapter == null) {
        idx.chapter = i;
      }
      if (
        ["location", "locator", "page", "page_number", "percent", "percentage", "progress", "position"].includes(h) &&
        idx.location == null
      ) {
        idx.location = i;
        idx._locationKey = h;
      }
      if (h === "location_type" && idx.locationType == null) {
        idx.locationType = i;
      }
      if (["color", "colour", "highlight_color"].includes(h) && idx.color == null) {
        idx.color = i;
      }
      if (
        ["highlighted_at", "date", "timestamp", "created", "created_at", "date_created", "modified", "time"].includes(h) &&
        idx.timestamp == null
      ) {
        idx.timestamp = i;
      }
      if (["isbn", "isbn13", "isbn_13", "isbn10", "isbn_10"].includes(h) && idx.isbn == null) {
        idx.isbn = i;
      }
      if (["amazon_book_id", "asin"].includes(h) && idx.asin == null) {
        idx.asin = i;
      }
      if (["tags", "highlight_tags"].includes(h) && idx.tags == null) {
        idx.tags = i;
      }
      if (["document_tags", "book_tags"].includes(h) && idx.docTags == null) {
        idx.docTags = i;
      }
      if (["url", "link", "source_url"].includes(h) && idx.url == null) {
        idx.url = i;
      }
      if (["publisher"].includes(h) && idx.publisher == null) {
        idx.publisher = i;
      }
      if (["year", "published", "published_date"].includes(h) && idx.year == null) {
        idx.year = i;
      }
    });

    return idx;
  }

  function formatLocation(chapter, location, locationType, locationKey) {
    const cleanChapter = model.cleanText(chapter);
    const cleanLoc = model.cleanText(location);
    const cleanType = model.cleanText(locationType).toLowerCase();

    let locLabel = "";
    if (cleanLoc) {
      if (
        cleanType === "page" ||
        locationKey === "page" ||
        locationKey === "page_number"
      ) {
        locLabel = /^p\.?\s*/i.test(cleanLoc) ? cleanLoc : `p. ${cleanLoc}`;
      } else if (cleanType === "location") {
        locLabel = /^loc\.?\s*/i.test(cleanLoc) ? cleanLoc : `loc. ${cleanLoc}`;
      } else if (
        cleanType === "percent" ||
        locationKey === "percent" ||
        locationKey === "percentage"
      ) {
        locLabel = cleanLoc.endsWith("%") ? cleanLoc : `${cleanLoc}%`;
      } else {
        locLabel = cleanLoc;
      }
    }

    if (cleanChapter && locLabel) return `${cleanChapter} (${locLabel})`;
    return cleanChapter || locLabel;
  }

  function buildCsvSyncId(bookKey, entryType, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, anchor, normalizedText]
      : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `readwise-csv:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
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

  function parseCsv(text, fileName) {
    const rows = parseCsvRows(text);
    if (rows.length < 2) {
      throw new Error("This CSV file looks empty — there are no highlights or notes inside.");
    }
    const col = mapHeaders(rows[0]);
    if (col.text == null && col.note == null) {
      throw new Error(
        "We couldn't find highlight/text or note columns in this CSV file. Include a 'Book Title' and 'Highlight' (or 'Text'/'Quote') column."
      );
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
      const location = model.cleanText(col.location != null ? cells[col.location] : "");
      const locationType = model.cleanText(col.locationType != null ? cells[col.locationType] : "");
      const color = model.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const url = model.cleanText(col.url != null ? cells[col.url] : "");
      const publisher = model.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model.cleanText(col.year != null ? cells[col.year] : "");

      if (!textVal && !note) continue;
      const entryType = textVal ? "HIGHLIGHT" : "NOTE";
      const locator = formatLocation(chapter, location, locationType, col._locationKey);

      // Keep same-title books by different authors distinct using title\u0000author grouping key
      const normTitle = model.sanitizeSingleLine(title).toLowerCase();
      const normAuthor = model.sanitizeSingleLine(author).toLowerCase();
      const groupKey = `${normTitle}\u0000${normAuthor}`;

      if (!grouped.has(groupKey)) {
        const book = model.normalizeBook({
          sourceId: "readwise-csv",
          title,
          authors: author,
          isbn,
          publisher,
          year,
          externalUrl: url
        });
        grouped.set(groupKey, { book, entries: [] });
      }

      const g = grouped.get(groupKey);
      g.entries.push(
        model.normalizeEntry({
          sourceId: "readwise-csv",
          syncId: buildCsvSyncId(g.book.externalBookId, entryType, timestamp, locator, textVal, note),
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

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (!lowerName.endsWith(".csv")) return false;
    const head = stripBom(fileText).slice(0, 4096).trim();
    if (!head) return false;

    const firstLine = head.split(/\r\n|\n|\r/, 1)[0] || "";
    let headerRow;
    try {
      headerRow = parseCsvRows(firstLine)[0];
    } catch (_) {
      return false;
    }
    if (!headerRow || headerRow.length < 2) return false;

    const col = mapHeaders(headerRow);
    // Standard Readwise CSV headers (highlight + book title)
    if (col._textKey === "highlight" && col._titleKey === "book_title") {
      return true;
    }
    // Flexible generic headers (title/book + highlight/quote/text/content/etc.)
    return col.title != null && col.text != null;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "highlights.csv");
    if (!fileText) {
      throw new Error("Selected CSV file is empty.");
    }
    return parseCsv(fileText, fileName);
  }

  function getSettingsSchema() {
    return [
      {
        key: "readwiseCsvHeading",
        type: "heading",
        title: "CSV / Universal Export",
        default: null,
        description: "Import Readwise CSV or any spreadsheet export with Book Title and Highlight/Text columns."
      }
    ];
  }

  const adapter = {
    id: "readwise-csv",
    name: "CSV / Universal Export",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseCsv,
    parseCsvRows
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
