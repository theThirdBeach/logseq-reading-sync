(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.KindleAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const EXPORT_GUIDE =
    "Connect your Kindle and pick Documents/My Clippings.txt, or in the Kindle app choose Notebook → Export → Save.";
  const SHORT_DESCRIPTION =
    "Highlights and notes from Kindle devices and Kindle apps.";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function normalizeWhitespace(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Kindle Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Kindle Import"
    );
  }

  function buildKindleSyncId(bookKey, entryType, anchor, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedAnchor = String(anchor || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText]
      : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
    return `kindle:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
  }

  function parseTitleAndAuthors(rawLine) {
    const line = model.sanitizeSingleLine(rawLine);
    if (!line) return { title: "Untitled Book", authors: [] };

    // Find rightmost balanced (...) group so titles like "Book (2nd Ed.) (Doe, Jane)" parse cleanly
    if (line.endsWith(")")) {
      let depth = 0;
      let start = -1;
      for (let i = line.length - 1; i >= 0; i--) {
        if (line[i] === ")") depth++;
        else if (line[i] === "(") {
          depth--;
          if (depth === 0) {
            start = i;
            break;
          }
        }
      }
      if (start > 0) {
        const title = line.slice(0, start).trim();
        const authorRaw = line.slice(start + 1, -1).trim();
        if (title) {
          const authors = authorRaw
            ? authorRaw.includes(";")
              ? authorRaw.split(/\s*;\s*/).map(model.sanitizeSingleLine).filter(Boolean)
              : [model.sanitizeSingleLine(authorRaw)]
            : [];
          return { title, authors };
        }
      }
    }

    return { title: line, authors: [] };
  }

  function parseRange(str) {
    if (!str) return null;
    const m = String(str).match(/(\d+)(?:\s*[-–—]\s*(\d+))?/);
    if (!m) return null;
    const start = Number(m[1]);
    const end = m[2] ? Number(m[2]) : start;
    if (!Number.isFinite(start)) return null;
    return {
      start,
      end: Number.isFinite(end) ? Math.max(start, end) : start,
      label: m[2] && end !== start ? `${start}-${end}` : `${start}`
    };
  }

  function detectClippingType(metaLower) {
    // English
    if (/\byour highlight\b|\bhighlight\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\byour note\b|\bnote\b/.test(metaLower)) return "NOTE";
    if (/\byour bookmark\b|\bbookmark\b/.test(metaLower)) return "BOOKMARK";
    // Spanish
    if (/\btu subrayado\b|\btu resaltado\b|\bsubrayado\b|\bresaltado\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\btu nota\b|\bnota\b/.test(metaLower)) return "NOTE";
    if (/\btu marcador\b|\bmarcador\b/.test(metaLower)) return "BOOKMARK";
    // German
    if (/\bihre markierung\b|\bmarkierung\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\bihre notiz\b|\bnotiz\b/.test(metaLower)) return "NOTE";
    if (/\bihr lesezeichen\b|\blesezeichen\b/.test(metaLower)) return "BOOKMARK";
    // French
    if (/\bvotre surlignement\b|\bsurlignement\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\bvotre note\b/.test(metaLower)) return "NOTE";
    if (/\bvotre signet\b|\bsignet\b/.test(metaLower)) return "BOOKMARK";
    return "";
  }

  function parseClippingTimestamp(metaLine) {
    const parts = metaLine.split("|");
    if (parts.length < 2) return "";
    let datePart = parts[parts.length - 1].trim();
    datePart = datePart.replace(
      /^(?:added\s+on|añadido\s+el|anadido\s+el|hinzugefügt\s+am|hinzugefuegt\s+am|ajouté\s+le|ajoute\s+le)\s+/i,
      ""
    );
    return model.normalizeTimestamp(datePart);
  }

  function parseClippingMeta(rawMeta) {
    const meta = model.sanitizeSingleLine(rawMeta).replace(/^[-\u2013\u2014]\s*/, "");
    const lower = meta.toLowerCase();
    const entryType = detectClippingType(lower);
    if (!entryType) return null;

    const lastPipe = meta.lastIndexOf("|");
    const locationPart = lastPipe !== -1 ? meta.slice(0, lastPipe) : meta;
    const pageMatch = locationPart.match(
      /(?:page|página|pagina|seite|p\.)\s*(\d+(?:\s*[-–—]\s*\d+)?)/i
    );
    const locMatch = locationPart.match(
      /(?:location|loc\.?|posición|posicion|pos\.?|position|emplacement)\s*(\d+(?:\s*[-–—]\s*\d+)?)/i
    );

    const pageRange = pageMatch ? parseRange(pageMatch[1]) : null;
    const locRange = locMatch ? parseRange(locMatch[1]) : null;
    const createdAt = parseClippingTimestamp(meta);

    const locatorParts = [];
    if (pageRange) locatorParts.push(`page ${pageRange.label}`);
    if (locRange) locatorParts.push(`location ${locRange.label}`);

    return {
      entryType,
      pageRange,
      locRange,
      locator: locatorParts.join(", "),
      createdAt
    };
  }

  function rangesOverlapOrAdjacent(a, b, tolerance = 0) {
    if (!a || !b) return false;
    return a.start <= b.end + tolerance && b.start <= a.end + tolerance;
  }

  function dedupeOverlappingHighlights(highlights) {
    const kept = [];

    for (const item of highlights) {
      const normText = normalizeWhitespace(item.text).toLowerCase();
      if (!normText) continue;

      let replaced = false;
      let skip = false;

      for (let i = 0; i < kept.length; i++) {
        const existing = kept[i];
        const existingNorm = normalizeWhitespace(existing.text).toLowerCase();

        const sameLoc =
          (item.locRange && existing.locRange && rangesOverlapOrAdjacent(item.locRange, existing.locRange, 0)) ||
          (!item.locRange && !existing.locRange && item.pageRange && existing.pageRange && rangesOverlapOrAdjacent(item.pageRange, existing.pageRange, 0));

        if (!sameLoc) continue;

        if (normText === existingNorm) {
          // Exact duplicate: prefer newer timestamp or richer metadata
          if (item.createdAt && (!existing.createdAt || item.createdAt >= existing.createdAt)) {
            kept[i] = item;
          }
          skip = true;
          break;
        }

        if (normText.includes(existingNorm)) {
          // Current highlight extends/encloses the earlier partial highlight
          kept[i] = item;
          replaced = true;
          break;
        }

        if (existingNorm.includes(normText)) {
          // Earlier kept highlight already contains this partial highlight
          skip = true;
          break;
        }
      }

      if (!skip && !replaced) {
        kept.push(item);
      }
    }

    // Second pass in case a new item superseded an item and also subsumes another
    return kept.filter((item, idx) => {
      const normText = normalizeWhitespace(item.text).toLowerCase();
      for (let j = 0; j < kept.length; j++) {
        if (j === idx) continue;
        const other = kept[j];
        const sameLoc =
          (item.locRange && other.locRange && rangesOverlapOrAdjacent(item.locRange, other.locRange, 0)) ||
          (!item.locRange && !other.locRange && item.pageRange && other.pageRange && rangesOverlapOrAdjacent(item.pageRange, other.pageRange, 0));
        if (!sameLoc) continue;
        const otherNorm = normalizeWhitespace(other.text).toLowerCase();
        if (otherNorm.length > normText.length && otherNorm.includes(normText)) {
          return false;
        }
      }
      return true;
    });
  }

  function appendNote(target, noteText) {
    const clean = model.cleanText(noteText);
    if (!clean) return;
    if (!target.note) {
      target.note = clean;
    } else if (!target.note.includes(clean)) {
      target.note = `${target.note}\n\n${clean}`;
    }
  }

  function pairNotesWithHighlights(highlights, notes) {
    const standaloneNotes = [];

    for (const note of notes) {
      let best = null;
      let bestScore = Infinity;

      for (const h of highlights) {
        let score = Infinity;

        if (note.locRange && h.locRange) {
          if (note.locRange.start >= h.locRange.start && note.locRange.start <= h.locRange.end) {
            score = 0;
          } else {
            const dist = Math.min(
              Math.abs(note.locRange.start - h.locRange.end),
              Math.abs(note.locRange.end - h.locRange.start),
              Math.abs(note.locRange.start - h.locRange.start)
            );
            if (dist <= 2) {
              score = 1 + dist;
            }
          }
        } else if (note.pageRange && h.pageRange && rangesOverlapOrAdjacent(note.pageRange, h.pageRange, 0)) {
          // Prefer highlight immediately preceding this note in file order
          score = note.index > h.index ? 10 + (note.index - h.index) : 50 + (h.index - note.index);
        }

        if (score < bestScore) {
          bestScore = score;
          best = h;
        }
      }

      if (best) {
        appendNote(best, note.note || note.text);
        if (note.createdAt && (!best.updatedAt || note.createdAt > best.updatedAt)) {
          best.updatedAt = note.createdAt;
        }
      } else {
        standaloneNotes.push(note);
      }
    }

    return standaloneNotes;
  }

  function buildBookPayloads(groupedBooks, includeBookmarks) {
    const payloads = [];

    for (const g of groupedBooks.values()) {
      const highlights = dedupeOverlappingHighlights(g.highlights);
      const standaloneNotes = pairNotesWithHighlights(highlights, g.notes);
      const bookmarks = includeBookmarks ? g.bookmarks : [];

      const combined = [...highlights, ...standaloneNotes, ...bookmarks];
      combined.sort((a, b) => {
        const aLoc = a.locRange ? a.locRange.start : null;
        const bLoc = b.locRange ? b.locRange.start : null;
        if (aLoc != null && bLoc != null && aLoc !== bLoc) return aLoc - bLoc;
        const aPage = a.pageRange ? a.pageRange.start : null;
        const bPage = b.pageRange ? b.pageRange.start : null;
        if (aPage != null && bPage != null && aPage !== bPage) return aPage - bPage;
        if (aLoc != null && bLoc == null) return -1;
        if (aLoc == null && bLoc != null) return 1;
        return a.index - b.index;
      });

      const seenIds = new Set();
      const entries = [];
      for (const item of combined) {
        const anchor = item.locRange
          ? `loc:${item.locRange.label}`
          : item.pageRange
            ? `page:${item.pageRange.label}`
            : item.createdAt || item.locator;
        const syncId = buildKindleSyncId(
          g.book.externalBookId,
          item.entryType,
          anchor,
          item.text,
          item.note
        );
        if (seenIds.has(syncId)) continue;
        seenIds.add(syncId);

        entries.push(
          model.normalizeEntry({
            sourceId: "kindle",
            syncId,
            entryType: item.entryType,
            text: item.text,
            note: item.note,
            locator: item.locator,
            chapter: item.chapter || "",
            color: item.color || "",
            position: item.locRange ? item.locRange.start : item.pageRange ? item.pageRange.start : undefined,
            createdAt: item.createdAt || "",
            updatedAt: item.updatedAt || item.createdAt || ""
          })
        );
      }

      if (entries.length > 0) {
        payloads.push({ book: g.book, entries });
      }
    }

    return payloads;
  }

  function getOrCreateGroup(grouped, title, authors) {
    const cleanTitle = model.sanitizeSingleLine(title) || "Untitled Book";
    const authorArr = Array.isArray(authors) ? authors.map(model.sanitizeSingleLine).filter(Boolean) : [];
    const key = `${cleanTitle.toLowerCase()}\u0000${authorArr.join(", ").toLowerCase()}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        book: model.normalizeBook({
          sourceId: "kindle",
          title: cleanTitle,
          authors: authorArr
        }),
        highlights: [],
        notes: [],
        bookmarks: []
      });
    }
    return grouped.get(key);
  }

  function parseClippings(text, _fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const src = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const blocks = src.split(/^={5,}\s*$/m);
    const grouped = new Map();
    let index = 0;

    for (const rawBlock of blocks) {
      const block = rawBlock.replace(/^\n+|\n+$/g, "");
      if (!block.trim()) continue;
      const lines = block.split("\n");
      if (lines.length < 2) continue;

      const { title, authors } = parseTitleAndAuthors(lines[0]);
      const meta = parseClippingMeta(lines[1]);
      if (!meta) continue;

      let bodyLines = lines.slice(2);
      if (bodyLines.length > 0 && bodyLines[0].trim() === "") {
        bodyLines = bodyLines.slice(1);
      }
      const body = model.cleanText(bodyLines.join("\n"));

      // Skip Kindle clipping-limit notices
      if (/^<you have reached the clipping limit/i.test(body)) continue;

      if (meta.entryType === "HIGHLIGHT" && !body) continue;
      if (meta.entryType === "NOTE" && !body) continue;

      const group = getOrCreateGroup(grouped, title, authors);
      const record = {
        entryType: meta.entryType,
        text: meta.entryType === "HIGHLIGHT" ? body : "",
        note: meta.entryType === "NOTE" ? body : "",
        locator: meta.locator,
        pageRange: meta.pageRange,
        locRange: meta.locRange,
        createdAt: meta.createdAt,
        updatedAt: meta.createdAt,
        index: index++
      };

      if (meta.entryType === "HIGHLIGHT") group.highlights.push(record);
      else if (meta.entryType === "NOTE") group.notes.push(record);
      else if (meta.entryType === "BOOKMARK") group.bookmarks.push(record);
    }

    return buildBookPayloads(grouped, includeBookmarks);
  }

  function decodeHtmlEntities(str) {
    return String(str == null ? "" : str)
      .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#(\d+);/g, (_m, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
  }

  function stripHtmlTags(html) {
    return decodeHtmlEntities(
      String(html == null ? "" : html)
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div)>/gi, "\n")
        .replace(/<[^>]*>/g, "")
    );
  }

  function parseHtml(html, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    // Drop scripts and styles entirely — zero execution, pure text extraction
    const safeHtml = stripBom(html)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

    const blockRe =
      /<(div|h[1-6]|p)\b[^>]*class\s*=\s*["'][^"']*\b(bookTitle|authors|sectionHeading|noteHeading|noteText)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;

    const grouped = new Map();
    let currentTitle = fallbackTitleFromFileName(fileName);
    let currentAuthors = [];
    let currentChapter = "";
    let pendingHeading = null;
    let index = 0;

    function flushPending(bodyText) {
      if (!pendingHeading) return;
      const h = pendingHeading;
      pendingHeading = null;

      const body = model.cleanText(bodyText);
      if (h.entryType === "HIGHLIGHT" && !body) return;
      if (h.entryType === "NOTE" && !body) return;

      const group = getOrCreateGroup(grouped, currentTitle, currentAuthors);
      const record = {
        entryType: h.entryType,
        text: h.entryType === "HIGHLIGHT" ? body : "",
        note: h.entryType === "NOTE" ? body : "",
        locator: h.locator,
        chapter: h.chapter,
        color: h.color,
        pageRange: h.pageRange,
        locRange: h.locRange,
        createdAt: "",
        updatedAt: "",
        index: index++
      };

      if (h.entryType === "HIGHLIGHT") group.highlights.push(record);
      else if (h.entryType === "NOTE") group.notes.push(record);
      else if (h.entryType === "BOOKMARK") group.bookmarks.push(record);
    }

    let match;
    while ((match = blockRe.exec(safeHtml)) !== null) {
      const cls = match[2];
      const innerHtml = match[3];
      const plain = model.cleanText(stripHtmlTags(innerHtml));

      if (cls === "bookTitle") {
        flushPending("");
        if (plain) currentTitle = model.sanitizeSingleLine(plain);
        currentAuthors = [];
        currentChapter = "";
      } else if (cls === "authors") {
        if (plain) {
          currentAuthors = plain.includes(";")
            ? plain.split(/\s*;\s*/).map(model.sanitizeSingleLine).filter(Boolean)
            : [model.sanitizeSingleLine(plain)];
        }
      } else if (cls === "sectionHeading") {
        flushPending("");
        currentChapter = model.sanitizeSingleLine(plain);
      } else if (cls === "noteHeading") {
        flushPending("");
        const headingText = model.sanitizeSingleLine(plain);
        const lower = headingText.toLowerCase();
        const entryType = detectClippingType(lower);
        if (!entryType) continue;

        let color = "";
        const colorSpan = innerHtml.match(/class\s*=\s*["'][^"']*highlight_([a-zA-Z]+)[^"']*["']/i);
        if (colorSpan) {
          color = colorSpan[1].toLowerCase();
        } else {
          const parenColor = headingText.match(/\((yellow|blue|pink|orange|green|purple)\)/i);
          if (parenColor) color = parenColor[1].toLowerCase();
        }

        const pageMatch = headingText.match(/(?:page|página|pagina|seite)\s*(\d+(?:\s*[-–—]\s*\d+)?)/i);
        const locMatch = headingText.match(/(?:location|loc\.?|posición|posicion|pos\.?|position|emplacement)\s*(\d+(?:\s*[-–—]\s*\d+)?)/i);
        const pageRange = pageMatch ? parseRange(pageMatch[1]) : null;
        const locRange = locMatch ? parseRange(locMatch[1]) : null;

        const locParts = [];
        if (currentChapter) locParts.push(currentChapter);
        if (pageRange) locParts.push(`page ${pageRange.label}`);
        if (locRange) locParts.push(`location ${locRange.label}`);

        pendingHeading = {
          entryType,
          color,
          chapter: currentChapter,
          pageRange,
          locRange,
          locator: locParts.join(" · ")
        };
      } else if (cls === "noteText") {
        flushPending(plain);
      }
    }

    flushPending("");
    return buildBookPayloads(grouped, includeBookmarks);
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
        rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }

    row.push(field);
    if (row.some((c) => c.trim() !== "")) {
      rows.push(row);
    }
    return rows;
  }

  function parseCsv(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rows = parseCsvRows(text).filter((r) => r.some((c) => c.trim() !== ""));
    if (rows.length < 2) {
      throw new Error("This Kindle spreadsheet file looks empty — there are no highlights or notes inside.");
    }

    let defaultTitle = fallbackTitleFromFileName(fileName);
    let defaultAuthors = [];
    let headerRowIndex = -1;

    // Detect Amazon Kindle App CSV metadata preamble ("Your Kindle Notes For:")
    const firstCell = model.cleanText(rows[0][0] || "");
    if (/^your kindle notes for:?$/i.test(firstCell)) {
      if (rows[1] && rows[1][0]) {
        defaultTitle = model.sanitizeSingleLine(rows[1][0]);
      }
      if (rows[2] && rows[2][0] && /^by\s+/i.test(rows[2][0].trim())) {
        const authorText = model.sanitizeSingleLine(rows[2][0].trim().replace(/^by\s+/i, ""));
        defaultAuthors = authorText
          ? authorText.includes(";")
            ? authorText.split(/\s*;\s*/).map(model.sanitizeSingleLine).filter(Boolean)
            : [authorText]
          : [];
      }
    }

    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const normalized = rows[r].map((c) => c.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"));
      const hasAnnotationCol = normalized.some((h) =>
        ["annotation", "highlight", "quote", "text", "note"].includes(h)
      );
      const hasMetaCol = normalized.some((h) =>
        ["annotation_type", "type", "location", "page", "starred", "title", "book_title"].includes(h)
      );
      if (hasAnnotationCol && hasMetaCol && rows[r].length >= 2) {
        headerRowIndex = r;
        break;
      }
    }

    if (headerRowIndex === -1) {
      throw new Error(
        "We couldn't find highlight or note columns in this Kindle CSV. Make sure it was exported from the Kindle app."
      );
    }

    const headers = rows[headerRowIndex].map((c) => c.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"));
    const col = {};
    headers.forEach((h, i) => {
      if (["title", "book_title", "book"].includes(h) && col.title == null) col.title = i;
      if (["author", "authors", "book_author"].includes(h) && col.author == null) col.author = i;
      if (["annotation_type", "type", "kind"].includes(h) && col.type == null) col.type = i;
      if (["location", "loc"].includes(h) && col.location == null) col.location = i;
      if (["page"].includes(h) && col.page == null) col.page = i;
      if (["chapter", "section"].includes(h) && col.chapter == null) col.chapter = i;
      if (["color", "colour"].includes(h) && col.color == null) col.color = i;
      if (["annotation", "highlight", "quote", "text"].includes(h) && col.annotation == null) col.annotation = i;
      if (["note", "notes"].includes(h) && col.note == null) col.note = i;
      if (["timestamp", "date", "created_at", "added"].includes(h) && col.timestamp == null) col.timestamp = i;
    });

    const grouped = new Map();
    let index = 0;

    for (let r = headerRowIndex + 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = (col.title != null ? model.sanitizeSingleLine(cells[col.title]) : "") || defaultTitle;
      const rowAuthor = col.author != null ? model.sanitizeSingleLine(cells[col.author]) : "";
      const authors = rowAuthor
        ? rowAuthor.includes(";")
          ? rowAuthor.split(/\s*;\s*/).map(model.sanitizeSingleLine).filter(Boolean)
          : [rowAuthor]
        : defaultAuthors;

      const rawType = col.type != null ? model.sanitizeSingleLine(cells[col.type]) : "";
      const rawLoc = col.location != null ? model.sanitizeSingleLine(cells[col.location]) : "";
      const rawPage = col.page != null ? model.sanitizeSingleLine(cells[col.page]) : "";
      const chapter = col.chapter != null ? model.sanitizeSingleLine(cells[col.chapter]) : "";
      let color = col.color != null ? model.sanitizeSingleLine(cells[col.color]).toLowerCase() : "";
      const rawAnnotation = col.annotation != null ? model.cleanText(cells[col.annotation]) : "";
      const rawNote = col.note != null ? model.cleanText(cells[col.note]) : "";
      const createdAt = col.timestamp != null ? model.normalizeTimestamp(cells[col.timestamp]) : "";

      let entryType = detectClippingType(rawType.toLowerCase());
      if (!entryType) {
        entryType = rawAnnotation ? "HIGHLIGHT" : rawNote ? "NOTE" : "BOOKMARK";
      }

      if (!color && rawType) {
        const parenColor = rawType.match(/\((yellow|blue|pink|orange|green|purple)\)/i);
        if (parenColor) color = parenColor[1].toLowerCase();
      }

      const locRange = rawLoc ? parseRange(rawLoc) : null;
      const pageRange = rawPage ? parseRange(rawPage) : null;
      const locParts = [];
      if (chapter) locParts.push(chapter);
      if (pageRange) locParts.push(`page ${pageRange.label}`);
      if (locRange) locParts.push(`location ${locRange.label}`);
      else if (rawLoc) locParts.push(rawLoc);

      const text = entryType === "HIGHLIGHT" ? rawAnnotation : "";
      const note = entryType === "NOTE" ? rawNote || rawAnnotation : rawNote;

      if (entryType === "HIGHLIGHT" && !text) continue;
      if (entryType === "NOTE" && !note) continue;

      const group = getOrCreateGroup(grouped, title, authors);
      const record = {
        entryType,
        text,
        note,
        locator: locParts.join(" · "),
        chapter,
        color,
        pageRange,
        locRange,
        createdAt,
        updatedAt: createdAt,
        index: index++
      };

      if (entryType === "HIGHLIGHT") group.highlights.push(record);
      else if (entryType === "NOTE") group.notes.push(record);
      else if (entryType === "BOOKMARK") group.bookmarks.push(record);
    }

    return buildBookPayloads(grouped, includeBookmarks);
  }

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    const sample = stripBom(String(fileText == null ? "" : fileText).slice(0, 4096));
    if (!sample.trim()) return false;
    const sampleLower = sample.toLowerCase();

    // Kindle Notebook HTML
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || /^\s*(?:<!doctype\s+html|<html\b|<div\b)/i.test(sample)) {
      const hasBookTitle = /\bclass\s*=\s*["'][^"']*\bbookTitle\b/i.test(sample);
      const hasNoteHeading = /\bclass\s*=\s*["'][^"']*\bnoteHeading\b/i.test(sample);
      const hasKindleBody =
        /\bclass\s*=\s*["'][^"']*\b(?:noteText|highlight_[a-z]+)\b/i.test(sample) ||
        sampleLower.includes("notebook export") ||
        sampleLower.includes("kindle");
      return hasBookTitle && (hasNoteHeading || hasKindleBody);
    }

    // Kindle CSV
    if (lowerName.endsWith(".csv")) {
      if (sampleLower.includes("your kindle notes for")) return true;
      const lines = sample.split(/\r\n|\r|\n/).slice(0, 12);
      for (const line of lines) {
        const lower = line.toLowerCase();
        if (
          lower.includes("annotation type") &&
          lower.includes("annotation") &&
          (lower.includes("location") || lower.includes("page") || lower.includes("starred"))
        ) {
          return true;
        }
      }
      return false;
    }

    // My Clippings.txt
    if (lowerName.endsWith(".txt") || sample.includes("==========")) {
      const hasDivider = /^={5,}\s*$/m.test(sample);
      const hasMeta =
        /(?:^|\n)\s*[-\u2013\u2014]\s*(?:your\s+(?:highlight|note|bookmark)|tu\s+(?:subrayado|resaltado|nota|marcador)|ihre?\s+(?:markierung|notiz|lesezeichen)|votre\s+(?:surlignement|note|signet))/i.test(
          sample
        );
      return hasDivider && hasMeta;
    }

    return false;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText);
    const fileName = String(ctx.fileName || "My Clippings.txt");
    if (!fileText.trim()) {
      throw new Error("Selected Kindle file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.kindleIncludeBookmarks === true);

    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || /^\s*(?:<!doctype\s+html|<html\b)/i.test(fileText)) {
      return parseHtml(fileText, fileName, { includeBookmarks });
    }
    if (lowerName.endsWith(".csv")) {
      return parseCsv(fileText, fileName, { includeBookmarks });
    }
    return parseClippings(fileText, fileName, { includeBookmarks });
  }

  function getSettingsSchema() {
    return [
      {
        key: "kindleHeading",
        type: "heading",
        title: "Kindle Import",
        default: null,
        description: "Import My Clippings.txt, Kindle Notebook HTML, or Kindle CSV exports."
      },
      {
        key: "kindleIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Kindle",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Kindle files."
      }
    ];
  }

  const adapter = {
    id: "kindle",
    name: "Kindle",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".txt,.html,.htm,.csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseClippings,
    parseHtml,
    parseCsv
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
