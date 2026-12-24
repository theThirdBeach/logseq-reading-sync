(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.ReadestAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const SHORT_DESCRIPTION =
    "Direct highlight exports from the Readest app (no server needed).";
  const EXPORT_GUIDE =
    "In Readest, open your book's Notebook / Annotations menu and export highlights as JSON or Markdown.";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Readest Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Readest Import"
    );
  }

  function buildReadestSyncId(bookKey, entryType, itemId, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const cleanId = model.cleanText(itemId);
    const normalizedTs = model.normalizeTimestamp(timestamp);
    const anchor = cleanId || normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, anchor, normalizedText]
      : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `readest:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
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

  function normalizeForComparison(str) {
    return model.cleanText(str).replace(/\s+/g, " ").trim();
  }

  function dedupeCommentlessNote(text, note) {
    if (!text || !note) return note;
    if (normalizeForComparison(note) === normalizeForComparison(text)) {
      return "";
    }
    return note;
  }

  function formatReadestLocator(item) {
    const chapter = model.cleanText(item.chapter || item.chapterTitle || item.section || "");
    const parts = [];
    if (chapter) parts.push(chapter);

    if (item.page != null && item.page !== "") {
      parts.push(`p. ${model.cleanText(item.page)}`);
    } else if (item.pageNumber != null && item.pageNumber !== "") {
      parts.push(`p. ${model.cleanText(item.pageNumber)}`);
    }

    const rawProgress = item.progress != null ? item.progress : item.percent;
    if (rawProgress != null && rawProgress !== "") {
      const s = String(rawProgress).trim();
      const m = s.match(/^(-?\d+(?:\.\d+)?)\s*%?$/);
      if (m) {
        const num = Number(m[1]);
        if (Number.isFinite(num)) {
          const pct = !s.includes("%") && num >= 0 && num <= 1 ? Math.round(num * 100) : Math.round(num);
          parts.push(`${pct}%`);
        }
      } else {
        parts.push(s);
      }
    }

    if (parts.length > 0) return parts.join(" · ");
    return model.cleanText(item.locator || item.location || item.cfi || "");
  }

  function normalizeEntryType(rawType, text, note, locator) {
    const t = model.cleanText(rawType).toUpperCase();
    if (t === "BOOKMARK" || t === "BOOKMARKS") return "BOOKMARK";
    if (t === "HIGHLIGHT" || t === "HIGHLIGHTS" || t === "EXCERPT") return text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
    if (t === "NOTE" || t === "NOTES") return text ? "HIGHLIGHT" : "NOTE";
    if (text) return "HIGHLIGHT";
    if (note) return "NOTE";
    if (locator) return "BOOKMARK";
    return "";
  }

  function normalizeGroupKey(title, author, isbn, bookHash) {
    const cleanHash = model.cleanText(bookHash);
    if (cleanHash) return `readest:hash:${cleanHash}`;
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

  function normalizeReadestItem(bookKey, item, forcedType, includeBookmarks) {
    if (!item || typeof item !== "object") return null;
    if (item.deletedAt) return null;

    const text = model.cleanText(
      item.text || item.highlight || item.quote || item.selectedText || ""
    );
    const rawNote = model.cleanText(
      item.note || item.comment || item.annotation || ""
    );
    const note = dedupeCommentlessNote(text, rawNote);
    const locator = formatReadestLocator(item);
    const color = model.cleanText(item.color || item.colour || "");
    const style = model.cleanText(item.style || "");
    const timestamp = String(
      item.updatedAt || item.createdAt || item.updated_at || item.created_at || item.timestamp || item.date || ""
    );
    const createdAt = String(item.createdAt || item.created_at || item.timestamp || item.date || timestamp);
    const updatedAt = String(item.updatedAt || item.updated_at || timestamp);
    const itemId = item.id != null ? String(item.id) : "";

    const entryType = normalizeEntryType(forcedType || item.type, text, note, locator);
    if (!entryType) return null;
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!text && !note && entryType !== "BOOKMARK") return null;

    const rawPos = item.progress != null ? item.progress : item.percent != null ? item.percent : item.page;
    const position =
      typeof rawPos === "number" && Number.isFinite(rawPos) ? rawPos : undefined;

    return model.normalizeEntry({
      sourceId: "readest",
      syncId: buildReadestSyncId(bookKey, entryType, itemId, createdAt, locator, text, note),
      entryType,
      text,
      note,
      locator,
      color,
      style: style || undefined,
      position,
      createdAt,
      updatedAt
    });
  }

  function parseBookObject(obj, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const title =
      model.cleanText(obj.title || obj.bookTitle || obj.name) ||
      fallbackTitleFromFileName(fileName);
    const authors = obj.authors || obj.author || obj.creator || "";
    const isbn = model.cleanText(obj.isbn || obj.isbn13 || "");
    const publisher = model.cleanText(obj.publisher || "");
    const year = obj.year || obj.publishedDate || obj.publishDate || "";
    const url = obj.url || obj.externalUrl || "";
    const bookHash = model.cleanText(obj.bookHash || obj.hash || obj.id || "");

    const book = model.normalizeBook({
      sourceId: "readest",
      externalBookId: bookHash ? `readest:book:${bookHash}` : undefined,
      title,
      authors,
      isbn,
      publisher,
      year,
      externalUrl: url
    });

    const entries = [];
    const pushList = (arr, forcedType) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        const entry = normalizeReadestItem(book.externalBookId, item, forcedType, includeBookmarks);
        if (entry) entries.push(entry);
      }
    };

    pushList(obj.booknotes, "");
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
      throw new Error("We couldn't read this file. Try exporting it again from Readest.");
    }

    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (item) =>
          item &&
          typeof item === "object" &&
          (Array.isArray(item.booknotes) ||
            Array.isArray(item.annotations) ||
            Array.isArray(item.highlights) ||
            Array.isArray(item.notes) ||
            Array.isArray(item.bookmarks))
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseBookObject(item, fileName, options));
      }

      const grouped = new Map();
      const defaultTitle = fallbackTitleFromFileName(fileName);
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model.cleanText(item.bookTitle || item.title) || defaultTitle;
        const author = item.authors || item.author || item.creator || "";
        const isbn = model.cleanText(item.isbn || item.isbn13 || "");
        const bookHash = model.cleanText(item.bookHash || "");
        const key = normalizeGroupKey(title, author, isbn, bookHash);
        if (!grouped.has(key)) {
          grouped.set(key, {
            book: model.normalizeBook({
              sourceId: "readest",
              externalBookId: bookHash ? `readest:book:${bookHash}` : undefined,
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
        const entry = normalizeReadestItem(g.book.externalBookId, item, "", includeBookmarks);
        if (entry) g.entries.push(entry);
      }
      return Array.from(grouped.values())
        .map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) }))
        .filter((p) => p.entries.length > 0);
    }

    if (data && typeof data === "object") {
      if (Array.isArray(data.books)) {
        return data.books.flatMap((b) => parseBookObject(b, fileName, options));
      }
      return parseBookObject(data, fileName, options);
    }

    throw new Error("This file doesn't look like a Readest export. Try exporting it again from Readest as .json or .md.");
  }

  // ---------------------------------------------------------------------------
  // Markdown (.md / .markdown) parser
  // ---------------------------------------------------------------------------

  function stripOptionalFrontmatter(src) {
    const meta = {};
    if (!src.startsWith("---\n")) return { meta, body: src };
    const end = src.indexOf("\n---", 4);
    if (end === -1) return { meta, body: src };
    const fmBlock = src.slice(4, end);
    for (const line of fmBlock.split("\n")) {
      const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim().replace(/^["']|["']$/g, "");
      if (val) meta[key] = val;
    }
    const restStart = src.indexOf("\n", end + 4);
    const body = restStart === -1 ? "" : src.slice(restStart + 1);
    return { meta, body };
  }

  function parseMarkdown(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const normalized = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const { meta: fmMeta, body } = stripOptionalFrontmatter(normalized);
    const lines = body.split("\n");

    const payloads = [];
    let currentBookMeta = {
      title: fmMeta.title || "",
      authors: fmMeta.author || fmMeta.authors || "",
      isbn: fmMeta.isbn || "",
      publisher: fmMeta.publisher || "",
      year: fmMeta.year || ""
    };
    let currentEntries = [];
    let currentChapter = "";
    let hasSeenBody = false;

    let quoteLines = [];
    let noteLines = [];
    let entryColor = "";
    let entryDate = "";
    let entryPage = "";
    let entryLocation = "";
    let entryTypeHint = "";

    const flushEntry = () => {
      const textVal = model.cleanText(quoteLines.join("\n"));
      const rawNote = model.cleanText(noteLines.join("\n"));
      const noteVal = dedupeCommentlessNote(textVal, rawNote);

      const locParts = [];
      if (currentChapter) locParts.push(currentChapter);
      if (entryPage) locParts.push(`p. ${entryPage}`);
      if (entryLocation) locParts.push(entryLocation);
      const locator = locParts.join(" · ");

      const entryType = normalizeEntryType(entryTypeHint, textVal, noteVal, locator);
      const color = entryColor;
      const date = entryDate;

      quoteLines = [];
      noteLines = [];
      entryColor = "";
      entryDate = "";
      entryPage = "";
      entryLocation = "";
      entryTypeHint = "";

      if (!entryType) return;
      if (entryType === "BOOKMARK" && !includeBookmarks) return;
      if (!textVal && !noteVal && entryType !== "BOOKMARK") return;

      const bookTitle = currentBookMeta.title || fallbackTitleFromFileName(fileName);
      const bookKey = model.normalizeBook({
        sourceId: "readest",
        title: bookTitle,
        authors: currentBookMeta.authors,
        isbn: currentBookMeta.isbn,
        publisher: currentBookMeta.publisher,
        year: currentBookMeta.year
      }).externalBookId;

      currentEntries.push(
        model.normalizeEntry({
          sourceId: "readest",
          syncId: buildReadestSyncId(bookKey, entryType, "", date, locator, textVal, noteVal),
          entryType,
          text: textVal,
          note: noteVal,
          locator,
          color,
          createdAt: date,
          updatedAt: date
        })
      );
    };

    const flushBook = () => {
      flushEntry();
      const deduped = dedupeEntries(currentEntries);
      if (deduped.length > 0) {
        const book = model.normalizeBook({
          sourceId: "readest",
          title: currentBookMeta.title || fallbackTitleFromFileName(fileName),
          authors: currentBookMeta.authors,
          isbn: currentBookMeta.isbn,
          publisher: currentBookMeta.publisher,
          year: currentBookMeta.year
        });
        payloads.push({ book, entries: deduped });
      }
      currentEntries = [];
      currentChapter = "";
      hasSeenBody = false;
    };

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      if (!trimmed) {
        // Keep quote + adjacent note together; flush only on next quote/heading/hr
        continue;
      }

      if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushEntry();
        continue;
      }

      const h1Match = trimmed.match(/^#\s+(.+)$/);
      if (h1Match) {
        if (hasSeenBody || currentEntries.length > 0 || quoteLines.length > 0 || noteLines.length > 0) {
          flushBook();
          currentBookMeta = { title: "", authors: "", isbn: "", publisher: "", year: "" };
        }
        currentBookMeta.title = h1Match[1].trim();
        continue;
      }

      const hSubMatch = trimmed.match(/^#{2,4}\s+(.+)$/);
      if (hSubMatch) {
        flushEntry();
        currentChapter = hSubMatch[1].trim();
        hasSeenBody = true;
        continue;
      }

      // Header metadata right after # Title (before any chapter or quote)
      if (!hasSeenBody && quoteLines.length === 0 && noteLines.length === 0) {
        const unstyled = trimmed.replace(/^\*\*|\*\*$/g, "").replace(/^\*|\*$/g, "").trim();
        const authorMatch = unstyled.match(/^(?:author|authors)\s*:\s*(.+)$/i) || unstyled.match(/^by\s+(.+)$/i);
        if (authorMatch) {
          currentBookMeta.authors = authorMatch[1].replace(/^\*\*|\*\*$/g, "").trim();
          continue;
        }
        const isbnMatch = unstyled.match(/^isbn(?:-?1[03])?\s*:\s*(.+)$/i);
        if (isbnMatch) {
          currentBookMeta.isbn = isbnMatch[1].trim();
          continue;
        }
        const pubMatch = unstyled.match(/^publisher\s*:\s*(.+)$/i);
        if (pubMatch) {
          currentBookMeta.publisher = pubMatch[1].trim();
          continue;
        }
        const yearMatch = unstyled.match(/^(?:year|published|date)\s*:\s*(.+)$/i);
        if (yearMatch) {
          const y = model.extractYear(yearMatch[1]);
          if (y) currentBookMeta.year = y;
          continue;
        }
      }

      if (trimmed.startsWith(">")) {
        // If previous entry already accumulated a note, flush before starting new quote
        if (noteLines.length > 0 || (quoteLines.length > 0 && i > 0 && lines[i - 1].trim() === "")) {
          flushEntry();
        }
        hasSeenBody = true;
        quoteLines.push(trimmed.replace(/^>\s?/, ""));
        continue;
      }

      // Inline entry metadata
      const unstyled = trimmed.replace(/^\*+|\*+$/g, "").replace(/^_+|_+$/g, "").trim();
      const colorMatch = unstyled.match(/^color\s*:\s*(.+)$/i);
      if (colorMatch) {
        entryColor = colorMatch[1].trim();
        continue;
      }
      const pageMatch = unstyled.match(/^page\s*:\s*(.+)$/i);
      if (pageMatch) {
        entryPage = pageMatch[1].trim();
        continue;
      }
      const locMatch = unstyled.match(/^(?:location|cfi|progress)\s*:\s*(.+)$/i);
      if (locMatch) {
        entryLocation = locMatch[1].trim();
        continue;
      }
      const dateMatch = unstyled.match(/^(?:created|updated|date|timestamp)\s*:\s*(.+)$/i);
      if (dateMatch && (quoteLines.length > 0 || noteLines.length > 0)) {
        entryDate = dateMatch[1].trim();
        continue;
      }
      if (/^bookmark\b/i.test(unstyled) && quoteLines.length === 0) {
        entryTypeHint = "BOOKMARK";
        hasSeenBody = true;
        const rest = unstyled.replace(/^bookmark\s*:?\s*/i, "").trim();
        if (rest) noteLines.push(rest);
        continue;
      }

      // Otherwise treat as note text adjacent to quote (or standalone note)
      hasSeenBody = true;
      const noteText = trimmed.replace(/^(?:\*\*)?(?:note|comment)(?:\*\*)?\s*:\s*/i, "").trim();
      if (noteText) {
        noteLines.push(noteText);
      }
    }

    flushBook();
    return payloads;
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

    if (lowerName.endsWith(".json") || head.startsWith("{") || head.startsWith("[")) {
      if (/\"readingJourney\"\s*:|\"titleId\"\s*:/i.test(head)) return false;
      try {
        const data = JSON.parse(head);
        const samples = Array.isArray(data)
          ? data
          : data && typeof data === "object" && Array.isArray(data.books)
            ? data.books
            : [data];
        const isReadestSample = (sample) => {
          if (!sample || typeof sample !== "object" || Array.isArray(sample)) return false;
          if (Array.isArray(sample.booknotes)) return true;
          if (sample.bookHash != null || (sample.cfi != null && (sample.text != null || sample.note != null))) {
            return true;
          }
          const list =
            (Array.isArray(sample.annotations) && sample.annotations) ||
            (Array.isArray(sample.highlights) && sample.highlights) ||
            null;
          if (list && list.length > 0) {
            const hasReadestItem = list.some(
              (first) =>
                first &&
                typeof first === "object" &&
                (first.cfi != null || first.bookHash != null || (first.style != null && first.createdAt != null))
            );
            if (hasReadestItem) return true;
          }
          if (lowerName.includes("readest") && (list || Array.isArray(sample.notes))) return true;
          return false;
        };
        if (samples.some(isReadestSample)) return true;
      } catch (_) {
        // Truncated JSON inside first 4 KB: sniff keys
        if (
          /\"booknotes\"\s*:\s*\[/i.test(head) ||
          /\"bookHash\"\s*:/i.test(head) ||
          (/\"cfi\"\s*:/i.test(head) && /\"(?:text|note|highlight)\"\s*:/i.test(head)) ||
          (lowerName.includes("readest") && /\"(?:annotations|highlights|notes)\"\s*:/i.test(head))
        ) {
          return true;
        }
      }
      return false;
    }

    if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
      const hasTitle = /^#\s+\S/m.test(head);
      const hasQuote = /^>\s*\S/m.test(head);
      const hasChapter = /^##\s+\S/m.test(head);
      const hasAuthorMeta = /^(?:\*\*)?(?:author|authors)(?:\*\*)?\s*:/im.test(head);
      const hasNoteMarker = /^(?:\*\*)?(?:note|comment)(?:\*\*)?\s*:/im.test(head);
      const hasReadestHint = lowerName.includes("readest") || /\breadest\b/i.test(head);

      if (hasReadestHint && hasTitle && (hasQuote || hasChapter)) return true;
      return Boolean(hasTitle && hasQuote && (hasChapter || hasAuthorMeta || hasNoteMarker));
    }

    return false;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "readest-export.json");
    if (!fileText) {
      throw new Error("Selected Readest file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.readestIncludeBookmarks === true);
    const options = { includeBookmarks };

    if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
      return parseMarkdown(fileText, fileName, options);
    }
    if (lowerName.endsWith(".json") || fileText.startsWith("{") || fileText.startsWith("[")) {
      return parseJson(fileText, fileName, options);
    }
    return parseMarkdown(fileText, fileName, options);
  }

  function getSettingsSchema() {
    return [
      {
        key: "readestHeading",
        type: "heading",
        title: "Readest Import",
        default: null,
        description: "Import highlight exports directly from the Readest app (JSON or Markdown)."
      },
      {
        key: "readestIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Readest",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Readest files."
      }
    ];
  }

  const adapter = {
    id: "readest",
    name: "Readest",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".json,.md,.markdown",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseJson,
    parseMarkdown
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
