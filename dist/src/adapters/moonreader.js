(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.MoonReaderAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const SHORT_DESCRIPTION =
    "Highlights and notes exported from Moon+ Reader on Android.";
  const EXPORT_GUIDE =
    "In Moon+ Reader, open Bookmarks → Share / Export → save as a .mrexpt file.";

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Moon+ Reader Import";
    return (
      String(fileName)
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Moon+ Reader Import"
    );
  }

  function buildMoonSyncId(bookKey, entryType, timestamp, position, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(position != null ? position : "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, anchor, normalizedText]
      : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `moonreader:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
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

  function decodeMoonBreaks(str) {
    if (!str) return "";
    return String(str).replace(/<br\s*\/?>/gi, "\n");
  }

  /**
   * Convert a signed 32-bit Android/Java ARGB color integer into a readable name
   * (e.g. "yellow", "pink", "blue", "green", "purple", "orange", "red", "gray").
   */
  function argbIntToColorName(rawColor) {
    if (rawColor == null || rawColor === "") return "";
    const num = typeof rawColor === "number" ? rawColor : Number(String(rawColor).trim());
    if (!Number.isFinite(num) || num === 0) return "";
    const u = num >>> 0;
    const r = (u >>> 16) & 0xff;
    const g = (u >>> 8) & 0xff;
    const b = u & 0xff;

    // Exact common colors
    const rgb = (r << 16) | (g << 8) | b;
    if (rgb === 0xff00ff) return "pink";
    if (rgb === 0xffff00) return "yellow";
    if (rgb === 0x00ff00) return "green";
    if (rgb === 0x0000ff) return "blue";
    if (rgb === 0x00ffff) return "blue";
    if (rgb === 0xff0000) return "red";

    const rf = r / 255;
    const gf = g / 255;
    const bf = b / 255;
    const max = Math.max(rf, gf, bf);
    const min = Math.min(rf, gf, bf);
    const d = max - min;
    const l = (max + min) / 2;

    if (d < 0.08) return "gray";

    let h = 0;
    if (max === rf) {
      h = ((gf - bf) / d + (gf < bf ? 6 : 0)) * 60;
    } else if (max === gf) {
      h = ((bf - rf) / d + 2) * 60;
    } else {
      h = ((rf - gf) / d + 4) * 60;
    }

    if (h >= 45 && h < 75) return "yellow";
    if (h >= 75 && h < 165) return "green";
    if (h >= 165 && h < 255) return "blue";
    if (h >= 255 && h < 305) return "purple";
    if (h >= 305 && h < 345) return "pink";
    if (h >= 18 && h < 45) return "orange";
    if (l >= 0.68 && bf >= gf) return "pink";
    return "red";
  }

  function looksLikeFileName(str) {
    return /\.(?:epub|pdf|mobi|azw3?|fb2|txt|cbz|cbr|djvu|rtf)$/i.test(String(str || "").trim());
  }

  function parseTimestampMs(raw) {
    const s = String(raw || "").trim();
    if (!/^\d{12,15}$/.test(s)) return "";
    const num = Number(s);
    if (!Number.isFinite(num)) return "";
    return model.normalizeTimestamp(num);
  }

  function isSignedColorInt(raw) {
    const s = String(raw || "").trim();
    if (!/^-?\d+$/.test(s)) return false;
    const num = Number(s);
    if (!Number.isSafeInteger(num)) return false;
    return num >= -2147483648 && num <= 4294967295;
  }

  function parseMrexptRecord(lines, fileName, includeBookmarks) {
    if (!Array.isArray(lines) || lines.length < 7) return null;

    // Locate the ms timestamp anchor line (typically index 8 or 9, sometimes 7)
    let tsIdx = -1;
    for (let i = 4; i < Math.min(lines.length, 13); i++) {
      if (/^\d{12,15}$/.test(lines[i].trim())) {
        tsIdx = i;
        break;
      }
    }
    if (tsIdx === -1) return null;

    const colorIdx = tsIdx - 1;
    const colorRaw = isSignedColorInt(lines[colorIdx]) ? lines[colorIdx].trim() : "";
    const color = colorRaw ? argbIntToColorName(colorRaw) : "";
    const timestamp = parseTimestampMs(lines[tsIdx]);

    const noteRaw = lines[tsIdx + 1] != null ? decodeMoonBreaks(lines[tsIdx + 1]) : "";
    const highlightRaw = lines[tsIdx + 2] != null ? decodeMoonBreaks(lines[tsIdx + 2]) : "";
    const note = model.cleanText(noteRaw);
    const highlight = model.cleanText(highlightRaw);

    // Determine whether leading line is a numeric record ID
    const hasNumericId = /^\d+$/.test(lines[0].trim()) && lines.length > 2 && !looksLikeFileName(lines[1]);
    const titleIdx = hasNumericId ? 1 : 0;
    const pathIdx = titleIdx + 1;
    const nameIdx = titleIdx + 2;

    const title =
      model.cleanText(lines[titleIdx]) || fallbackTitleFromFileName(fileName);
    const bookPath = model.cleanText(lines[pathIdx]);
    const lowerFileName = model.cleanText(lines[nameIdx]);

    // Extract chapter & position from between nameIdx and colorIdx
    const metaSlice = lines.slice(nameIdx + 1, colorIdx).map((l) => l.trim());
    let chapter = "";
    let chapterIndex = "";
    let position = undefined;
    let length = undefined;

    if (metaSlice.length >= 4) {
      if (!/^-?\d+$/.test(metaSlice[0]) && !looksLikeFileName(metaSlice[0])) {
        chapter = metaSlice[0];
        chapterIndex = /^-?\d+$/.test(metaSlice[1]) ? metaSlice[1] : "";
      } else {
        chapterIndex = /^-?\d+$/.test(metaSlice[0]) ? metaSlice[0] : "";
      }
      const posVal = Number(metaSlice[metaSlice.length - 2]);
      const lenVal = Number(metaSlice[metaSlice.length - 1]);
      if (Number.isFinite(posVal)) position = posVal;
      if (Number.isFinite(lenVal)) length = lenVal;
    } else if (metaSlice.length === 3) {
      if (!/^-?\d+$/.test(metaSlice[0]) && !looksLikeFileName(metaSlice[0])) {
        chapter = metaSlice[0];
      } else {
        chapterIndex = /^-?\d+$/.test(metaSlice[0]) ? metaSlice[0] : "";
      }
      const posVal = Number(metaSlice[1]);
      const lenVal = Number(metaSlice[2]);
      if (Number.isFinite(posVal)) position = posVal;
      if (Number.isFinite(lenVal)) length = lenVal;
    } else if (metaSlice.length === 2) {
      const posVal = Number(metaSlice[0]);
      const lenVal = Number(metaSlice[1]);
      if (Number.isFinite(posVal)) position = posVal;
      if (Number.isFinite(lenVal)) length = lenVal;
    }

    // Check optional trailing chapter/title line after underline/strikethrough flags
    if (!chapter && lines[tsIdx + 5] != null) {
      const candidate = model.cleanText(lines[tsIdx + 5]);
      if (candidate && !/^[01]$/.test(candidate)) {
        chapter = candidate;
      }
    }
    if (!chapter && chapterIndex && Number(chapterIndex) > 0) {
      chapter = `Chapter ${chapterIndex}`;
    }

    const locatorParts = [];
    if (chapter) locatorParts.push(chapter);
    if (position != null && position > 0) locatorParts.push(`pos. ${position}`);
    const locator = locatorParts.join(" · ");

    let entryType = "";
    if (highlight) {
      entryType = "HIGHLIGHT";
    } else if (note) {
      entryType = "NOTE";
    } else if (length === 0 || position != null || locator) {
      entryType = "BOOKMARK";
    }
    if (!entryType) return null;
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;

    const bookKeySeed = lowerFileName || bookPath || title;
    return {
      bookTitle: title,
      bookKeySeed,
      entryType,
      text: highlight,
      note,
      locator,
      color,
      position,
      timestamp
    };
  }

  function parseMrexpt(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const normalized = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const rawLines = normalized.split("\n");

    const records = [];
    let current = null;
    for (const line of rawLines) {
      if (line.trim() === "#") {
        if (current && current.length > 0) records.push(current);
        current = [];
        continue;
      }
      if (current != null) {
        current.push(line);
      }
    }
    if (current && current.length > 0) records.push(current);

    const grouped = new Map();
    for (const recLines of records) {
      // Trim trailing empty lines inside each record without losing empty fields in the middle
      while (recLines.length > 0 && recLines[recLines.length - 1] === "") {
        recLines.pop();
      }
      const parsed = parseMrexptRecord(recLines, fileName, includeBookmarks);
      if (!parsed) continue;

      const groupKey = parsed.bookTitle.toLowerCase();
      if (!grouped.has(groupKey)) {
        const book = model.normalizeBook({
          sourceId: "moonreader",
          title: parsed.bookTitle
        });
        grouped.set(groupKey, { book, entries: [] });
      }
      const g = grouped.get(groupKey);
      g.entries.push(
        model.normalizeEntry({
          sourceId: "moonreader",
          syncId: buildMoonSyncId(
            g.book.externalBookId,
            parsed.entryType,
            parsed.timestamp,
            parsed.position != null ? parsed.position : parsed.locator,
            parsed.text,
            parsed.note
          ),
          entryType: parsed.entryType,
          text: parsed.text,
          note: parsed.note,
          locator: parsed.locator,
          color: parsed.color,
          position: parsed.position,
          createdAt: parsed.timestamp,
          updatedAt: parsed.timestamp
        })
      );
    }

    return Array.from(grouped.values())
      .map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) }))
      .filter((p) => p.entries.length > 0);
  }

  function parseTxt(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rawLines = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const firstNonEmpty = rawLines.findIndex((l) => l.trim() !== "");
    if (firstNonEmpty === -1) return [];

    let title = fallbackTitleFromFileName(fileName);
    let author = "";
    let cursor = firstNonEmpty;

    const first = rawLines[cursor].trim();
    if (!/^[-=_*◆●▪]{1,}/.test(first)) {
      title = first.replace(/^(?:book|title)\s*:\s*/i, "").trim() || title;
      cursor++;
      if (cursor < rawLines.length) {
        const second = rawLines[cursor].trim();
        if (second && /^(?:author|by)\s*:?\s+/i.test(second)) {
          author = second.replace(/^(?:author\s*:|by)\s+/i, "").trim();
          cursor++;
        }
      }
    }

    const book = model.normalizeBook({
      sourceId: "moonreader",
      title,
      authors: author
    });

    const entries = [];
    let currentChapter = "";
    let currentText = [];
    let currentNote = [];
    let currentDate = "";
    let inNote = false;

    const flush = () => {
      const textVal = model.cleanText(currentText.join("\n"));
      const noteVal = model.cleanText(currentNote.join("\n"));
      const date = currentDate;
      const locator = currentChapter;
      currentText = [];
      currentNote = [];
      currentDate = "";
      inNote = false;

      let entryType = "";
      if (textVal) entryType = "HIGHLIGHT";
      else if (noteVal) entryType = "NOTE";
      else if (locator) entryType = "BOOKMARK";
      if (!entryType) return;
      if (entryType === "BOOKMARK" && !includeBookmarks) return;

      entries.push(
        model.normalizeEntry({
          sourceId: "moonreader",
          syncId: buildMoonSyncId(book.externalBookId, entryType, date, locator, textVal, noteVal),
          entryType,
          text: textVal,
          note: noteVal,
          locator,
          createdAt: date,
          updatedAt: date
        })
      );
    };

    for (let i = cursor; i < rawLines.length; i++) {
      const line = rawLines[i].trim();
      if (!line) {
        if (currentText.length > 0 || currentNote.length > 0) flush();
        continue;
      }
      if (/^[-=_*]{3,}$/.test(line)) {
        flush();
        continue;
      }
      if (/^[◆●▪]\s*/.test(line)) {
        flush();
        currentChapter = line.replace(/^[◆●▪]\s*/, "").trim();
        continue;
      }
      if (/^note\s*:\s*/i.test(line)) {
        inNote = true;
        currentNote.push(line.replace(/^note\s*:\s*/i, "").trim());
        continue;
      }
      if (/^\d{4}[-/]\d{2}[-/]\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?$/.test(line)) {
        currentDate = line.replace(/\//g, "-");
        continue;
      }
      if (inNote) currentNote.push(line);
      else currentText.push(line);
    }
    flush();

    const deduped = dedupeEntries(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }

  function hasMrexptStructure(head) {
    const lines = head.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const hashIdx = lines.findIndex((l) => l.trim() === "#");
    if (hashIdx === -1) return false;
    const afterHash = lines.slice(hashIdx + 1, hashIdx + 15);
    return afterHash.some((l, idx) => idx >= 5 && /^\d{12,15}$/.test(l.trim()) && isSignedColorInt(afterHash[idx - 1]));
  }

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const head = stripBom(fileText).slice(0, 4096).trim();
    if (!head) return false;
    if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head)) return false;

    if (lowerName.endsWith(".mrexpt")) return true;
    if (hasMrexptStructure(head)) return true;

    if (lowerName.endsWith(".txt")) {
      if (lowerName.includes("moon") || lowerName.includes("mrexpt")) return true;
      if (/moon\+\s*reader/i.test(head)) return true;
      if (/^[◆●▪]\s+\S/m.test(head)) return true;
    }

    return false;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "moonreader-export.mrexpt");
    if (!fileText) {
      throw new Error("Selected Moon+ Reader file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.moonreaderIncludeBookmarks === true);
    const options = { includeBookmarks };

    if (lowerName.endsWith(".mrexpt") || hasMrexptStructure(fileText.slice(0, 4096))) {
      return parseMrexpt(fileText, fileName, options);
    }
    return parseTxt(fileText, fileName, options);
  }

  function getSettingsSchema() {
    return [
      {
        key: "moonreaderHeading",
        type: "heading",
        title: "Moon+ Reader Import",
        default: null,
        description: "Import .mrexpt or text highlight exports from Moon+ Reader on Android."
      },
      {
        key: "moonreaderIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Moon+ Reader",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Moon+ Reader files."
      }
    ];
  }

  const adapter = {
    id: "moonreader",
    name: "Moon+ Reader",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".mrexpt,.txt",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseMrexpt,
    parseTxt,
    argbIntToColorName
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
