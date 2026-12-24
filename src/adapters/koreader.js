(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.KOReaderAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const EXPORT_GUIDE =
    "In KOReader, choose Tools → Export Highlights (save as JSON), or pick the metadata.epub.lua file inside the book's .sdr folder.";
  const SHORT_DESCRIPTION =
    "Highlights and notes exported from KOReader.";

  const MAX_LUA_SIZE = 10 * 1024 * 1024;
  const MAX_LUA_DEPTH = 40;
  const MAX_LUA_NODES = 200000;

  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }

  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "KOReader Import";
    let base = String(fileName).replace(/^.*[/\\]/, "");
    base = base
      .replace(/^metadata\.[^.]+\.lua$/i, "")
      .replace(/\.sdr$/i, "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return base || "KOReader Import";
  }

  function titleFromDocPath(docPath) {
    if (!docPath) return "";
    const base = String(docPath).replace(/^.*[/\\]/, "");
    return base.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  }

  function extractIsbnFromIdentifiers(raw) {
    if (!raw) return "";
    const str = typeof raw === "string" ? raw : JSON.stringify(raw);
    const m = str.match(/isbn(?:-?(?:10|13))?\s*[:=]?\s*([0-9Xx][0-9Xx\s-]{8,17})/i);
    if (m) {
      return model.normalizeIsbn13(m[1]);
    }
    if (/^[0-9Xx][0-9Xx\s-]{8,17}$/.test(str.trim())) {
      return model.normalizeIsbn13(str);
    }
    return "";
  }

  function parseAuthorsField(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map(model.sanitizeSingleLine).filter(Boolean);
    }
    const str = String(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!str) return [];
    if (str.includes("\n")) {
      return str.split("\n").map(model.sanitizeSingleLine).filter(Boolean);
    }
    if (str.includes(";")) {
      return str.split(/\s*;\s*/).map(model.sanitizeSingleLine).filter(Boolean);
    }
    return model.normalizeBook({ sourceId: "koreader", title: "_", authors: str }).authors;
  }

  function buildKOReaderSyncId(bookKey, entryType, anchor, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedAnchor = String(anchor || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText
      ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText]
      : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
    return `koreader:${normalizedType}:${model.stableHash(parts.join("\u001f"))}`;
  }

  // ---------------------------------------------------------------------------
  // Zero-eval recursive-descent Lua table parser (for metadata.*.lua sidecars)
  // ---------------------------------------------------------------------------

  function parseLuaTable(source) {
    const src = stripBom(source);
    if (src.length > MAX_LUA_SIZE) {
      throw new Error("This KOReader sidecar file is too large to parse safely.");
    }

    let pos = 0;
    let nodes = 0;
    const len = src.length;

    function bumpNode() {
      nodes++;
      if (nodes > MAX_LUA_NODES) {
        throw new Error("This KOReader sidecar file contains too many entries to parse safely.");
      }
    }

    function fail(_msg) {
      throw new Error(
        "This KOReader file couldn't be read — it may be incomplete or corrupted. Try exporting your highlights from KOReader again."
      );
    }

    function matchLongBracketOpen() {
      if (src[pos] !== "[") return -1;
      let i = pos + 1;
      let eqCount = 0;
      while (i < len && src[i] === "=") {
        eqCount++;
        i++;
      }
      if (i < len && src[i] === "[") {
        return eqCount;
      }
      return -1;
    }

    function readLongBracketContent(eqCount) {
      pos += 2 + eqCount;
      // Lua drops a single newline immediately after opening long bracket
      if (src[pos] === "\r" && src[pos + 1] === "\n") pos += 2;
      else if (src[pos] === "\n") pos += 1;

      const closer = `]${"=".repeat(eqCount)}]`;
      const endIdx = src.indexOf(closer, pos);
      if (endIdx === -1) {
        fail("unterminated long-bracket string or comment");
      }
      const content = src.slice(pos, endIdx);
      pos = endIdx + closer.length;
      return content;
    }

    function skipWhitespaceAndComments() {
      while (pos < len) {
        const ch = src[pos];
        if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v") {
          pos++;
          continue;
        }
        if (ch === "-" && src[pos + 1] === "-") {
          pos += 2;
          const eqCount = matchLongBracketOpen();
          if (eqCount >= 0) {
            readLongBracketContent(eqCount);
          } else {
            while (pos < len && src[pos] !== "\n") pos++;
          }
          continue;
        }
        break;
      }
    }

    function readQuotedString(quote) {
      pos++; // opening quote
      let out = "";
      while (pos < len) {
        const ch = src[pos++];
        if (ch === quote) return out;
        if (ch === "\n" || ch === "\r") {
          fail("unterminated string literal");
        }
        if (ch !== "\\") {
          out += ch;
          continue;
        }
        if (pos >= len) fail("unterminated escape sequence");
        const esc = src[pos++];
        switch (esc) {
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "a":
            out += "\x07";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "v":
            out += "\v";
            break;
          case "\\":
            out += "\\";
            break;
          case '"':
            out += '"';
            break;
          case "'":
            out += "'";
            break;
          case "\n":
            out += "\n";
            break;
          case "\r":
            if (src[pos] === "\n") pos++;
            out += "\n";
            break;
          case "z":
            while (pos < len && /\s/.test(src[pos])) pos++;
            break;
          case "x": {
            const hex = src.slice(pos, pos + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("invalid hex escape");
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 2;
            break;
          }
          case "u": {
            if (src[pos] !== "{") fail("invalid unicode escape");
            const endBrace = src.indexOf("}", pos + 1);
            if (endBrace === -1) fail("unterminated unicode escape");
            const hex = src.slice(pos + 1, endBrace);
            if (!/^[0-9a-fA-F]+$/.test(hex)) fail("invalid unicode escape digits");
            const code = parseInt(hex, 16);
            if (code > 0x10ffff) fail("unicode escape out of range");
            out += String.fromCodePoint(code);
            pos = endBrace + 1;
            break;
          }
          default: {
            if (esc >= "0" && esc <= "9") {
              let digits = esc;
              for (let k = 0; k < 2 && pos < len && src[pos] >= "0" && src[pos] <= "9"; k++) {
                digits += src[pos++];
              }
              const code = parseInt(digits, 10);
              if (code > 255) fail("decimal escape out of range");
              out += String.fromCharCode(code);
            } else {
              out += esc;
            }
          }
        }
      }
      fail("unterminated string literal");
    }

    function readIdentifier() {
      const start = pos;
      while (pos < len && /[A-Za-z0-9_]/.test(src[pos])) pos++;
      return src.slice(start, pos);
    }

    function readNumber() {
      const start = pos;
      if (src[pos] === "-" || src[pos] === "+") pos++;
      if (src[pos] === "0" && (src[pos + 1] === "x" || src[pos + 1] === "X")) {
        pos += 2;
        while (pos < len && /[0-9a-fA-F.]/.test(src[pos])) pos++;
        if (src[pos] === "p" || src[pos] === "P") {
          pos++;
          if (src[pos] === "+" || src[pos] === "-") pos++;
          while (pos < len && /[0-9]/.test(src[pos])) pos++;
        }
        const hexStr = src.slice(start, pos);
        const val = Number(hexStr);
        if (Number.isNaN(val)) {
          // Parse simple hex int fallback
          const parsed = parseInt(hexStr, 16);
          if (Number.isNaN(parsed)) fail(`invalid number '${hexStr}'`);
          return parsed;
        }
        return val;
      }

      while (pos < len && /[0-9]/.test(src[pos])) pos++;
      if (src[pos] === "." && src[pos + 1] !== ".") {
        pos++;
        while (pos < len && /[0-9]/.test(src[pos])) pos++;
      }
      if (src[pos] === "e" || src[pos] === "E") {
        pos++;
        if (src[pos] === "+" || src[pos] === "-") pos++;
        while (pos < len && /[0-9]/.test(src[pos])) pos++;
      }
      const numStr = src.slice(start, pos);
      const val = Number(numStr);
      if (!Number.isFinite(val)) fail(`invalid number '${numStr}'`);
      return val;
    }

    function isIdentStart(ch) {
      return ch != null && /[A-Za-z_]/.test(ch);
    }

    function parseValue(depth) {
      bumpNode();
      skipWhitespaceAndComments();
      if (pos >= len) fail("unexpected end of input");

      const ch = src[pos];
      if (ch === "{") {
        return parseTable(depth + 1);
      }
      if (ch === '"' || ch === "'") {
        return readQuotedString(ch);
      }
      if (ch === "[") {
        const eqCount = matchLongBracketOpen();
        if (eqCount >= 0) {
          return readLongBracketContent(eqCount);
        }
        fail("unexpected '['");
      }
      if ((ch >= "0" && ch <= "9") || ((ch === "-" || ch === "+") && src[pos + 1] >= "0" && src[pos + 1] <= "9") || (ch === "." && src[pos + 1] >= "0" && src[pos + 1] <= "9")) {
        return readNumber();
      }
      if (isIdentStart(ch)) {
        const ident = readIdentifier();
        if (ident === "true") return true;
        if (ident === "false") return false;
        if (ident === "nil") return null;
        fail(`unsupported identifier '${ident}'`);
      }
      fail(`unexpected character '${ch}'`);
    }

    function parseTable(depth) {
      if (depth > MAX_LUA_DEPTH) {
        throw new Error(
          "This KOReader file is too complex to read safely. Try using KOReader's Export Highlights option instead."
        );
      }
      bumpNode();
      pos++; // skip '{'
      const dict = Object.create(null);
      const arrayItems = [];
      let hasNamedKey = false;
      let nextIndex = 1;

      while (true) {
        skipWhitespaceAndComments();
        if (pos >= len) fail("unterminated table");
        if (src[pos] === "}") {
          pos++;
          break;
        }

        if (src[pos] === "[") {
          const eqCount = matchLongBracketOpen();
          if (eqCount >= 0) {
            // Positional long-bracket string value
            const val = readLongBracketContent(eqCount);
            if (val !== null) {
              dict[String(nextIndex)] = val;
              arrayItems.push(val);
            }
            nextIndex++;
          } else {
            // [expr] = value
            pos++; // skip '['
            const key = parseValue(depth + 1);
            skipWhitespaceAndComments();
            if (src[pos] !== "]") fail("expected ']' after table key");
            pos++;
            skipWhitespaceAndComments();
            if (src[pos] !== "=") fail("expected '=' after table key");
            pos++;
            const val = parseValue(depth + 1);
            if (key != null && val !== null) {
              const keyStr = String(key);
              if (keyStr !== "__proto__" && keyStr !== "constructor" && keyStr !== "prototype") {
                dict[keyStr] = val;
              }
              if (typeof key === "number" && Number.isInteger(key) && key >= 1) {
                arrayItems[key - 1] = val;
              } else {
                hasNamedKey = true;
              }
            } else if (typeof key !== "number") {
              hasNamedKey = true;
            }
          }
        } else if (isIdentStart(src[pos])) {
          const savePos = pos;
          const ident = readIdentifier();
          skipWhitespaceAndComments();
          if (src[pos] === "=" && src[pos + 1] !== "=") {
            pos++; // skip '='
            const val = parseValue(depth + 1);
            hasNamedKey = true;
            if (val !== null && ident !== "__proto__" && ident !== "constructor" && ident !== "prototype") {
              dict[ident] = val;
            }
          } else {
            // Rewind and parse keyword literal (true/false/nil) as positional value
            pos = savePos;
            const val = parseValue(depth + 1);
            if (val !== null) {
              dict[String(nextIndex)] = val;
              arrayItems.push(val);
            }
            nextIndex++;
          }
        } else {
          const val = parseValue(depth + 1);
          if (val !== null) {
            dict[String(nextIndex)] = val;
            arrayItems.push(val);
          }
          nextIndex++;
        }

        skipWhitespaceAndComments();
        if (src[pos] === "," || src[pos] === ";") {
          pos++;
        } else if (src[pos] !== "}") {
          fail("expected ',', ';' or '}' in table");
        }
      }

      if (!hasNamedKey && arrayItems.length > 0) {
        const dictKeys = Object.keys(dict);
        const dense = dictKeys.length === arrayItems.length && arrayItems.every((_, idx) => Object.prototype.hasOwnProperty.call(dict, String(idx + 1)));
        if (dense) return arrayItems;
      }
      return dict;
    }

    skipWhitespaceAndComments();
    if (src.slice(pos, pos + 6) === "return" && (pos + 6 >= len || !/[A-Za-z0-9_]/.test(src[pos + 6]))) {
      pos += 6;
      skipWhitespaceAndComments();
    }

    const result = parseValue(0);
    skipWhitespaceAndComments();
    if (src[pos] === ";") {
      pos++;
      skipWhitespaceAndComments();
    }
    if (pos < len) {
      fail("unexpected trailing content");
    }
    return result;
  }

  function valuesOfLuaCollection(col) {
    if (!col) return [];
    if (Array.isArray(col)) return col;
    if (typeof col === "object") {
      return Object.keys(col)
        .sort((a, b) => {
          const na = Number(a);
          const nb = Number(b);
          if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
          return a.localeCompare(b);
        })
        .map((k) => col[k]);
    }
    return [];
  }

  function formatLocator(chapter, page) {
    const parts = [];
    if (chapter) parts.push(chapter);
    if (page != null && String(page).trim() !== "") {
      parts.push(`page ${String(page).trim()}`);
    }
    return parts.join(" · ");
  }

  function extractNumericPage(val) {
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string") {
      const m = val.trim().match(/^(\d+)/);
      if (m) return Number(m[1]);
    }
    return null;
  }

  function finalizeEntries(book, rawEntries, includeBookmarks) {
    const filtered = rawEntries.filter((e) => {
      if (e.entryType === "BOOKMARK") return includeBookmarks;
      return Boolean(e.text || e.note);
    });

    filtered.sort((a, b) => {
      const aPage = a.pageNum != null ? a.pageNum : null;
      const bPage = b.pageNum != null ? b.pageNum : null;
      if (aPage != null && bPage != null && aPage !== bPage) return aPage - bPage;
      if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
        return a.createdAt.localeCompare(b.createdAt);
      }
      return a.index - b.index;
    });

    const seen = new Set();
    const entries = [];
    for (const item of filtered) {
      const anchor = item.pos0 || item.locator || item.createdAt;
      const syncId = buildKOReaderSyncId(book.externalBookId, item.entryType, anchor, item.text, item.note);
      if (seen.has(syncId)) continue;
      seen.add(syncId);

      entries.push(
        model.normalizeEntry({
          sourceId: "koreader",
          syncId,
          entryType: item.entryType,
          text: item.text,
          note: item.note,
          locator: item.locator,
          chapter: item.chapter,
          color: item.color,
          position: item.pageNum != null ? item.pageNum : undefined,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt || item.createdAt
        })
      );
    }

    return entries;
  }

  function parseLua(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const data = parseLuaTable(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("This file doesn't look like a KOReader metadata sidecar file.");
    }

    const props = data.doc_props && typeof data.doc_props === "object" ? data.doc_props : {};
    const title =
      model.sanitizeSingleLine(props.title) ||
      titleFromDocPath(data.doc_path) ||
      fallbackTitleFromFileName(fileName);
    const authors = parseAuthorsField(props.authors || props.author);
    const isbn = extractIsbnFromIdentifiers(props.identifiers || props.isbn);
    const md5 = model.cleanText(data.partial_md5_checksum || "");

    const book = model.normalizeBook({
      sourceId: "koreader",
      externalBookId: md5 ? `koreader:book:${md5}` : undefined,
      title,
      authors,
      isbn,
      publisher: model.sanitizeSingleLine(props.publisher || "")
    });

    const rawEntries = [];
    let index = 0;

    // 1. Modern KOReader `annotations` array
    const annotations = valuesOfLuaCollection(data.annotations);
    for (const ann of annotations) {
      if (!ann || typeof ann !== "object") continue;
      const text = model.cleanText(ann.text || "");
      const note = model.cleanText(ann.note || "");
      const chapter = model.sanitizeSingleLine(ann.chapter || "");
      const pageRaw = ann.pageno != null ? ann.pageno : ann.page;
      const pageNum = extractNumericPage(pageRaw);
      const color = model.cleanText(ann.color || "");
      const createdAt = model.normalizeTimestamp(ann.datetime || ann.time || "");
      const updatedAt = model.normalizeTimestamp(ann.datetime_updated || createdAt);
      const pos0 = typeof ann.pos0 === "string" ? ann.pos0 : "";

      let entryType = "";
      if (text) entryType = "HIGHLIGHT";
      else if (note) entryType = "NOTE";
      else entryType = "BOOKMARK";

      rawEntries.push({
        entryType,
        text,
        note,
        chapter,
        color,
        locator: formatLocator(chapter, pageNum != null ? pageNum : ""),
        pageNum,
        pos0,
        createdAt,
        updatedAt,
        index: index++
      });
    }

    // 2. Legacy `highlight` table (page -> array of highlight objects)
    if (annotations.length === 0 && data.highlight && typeof data.highlight === "object") {
      for (const pageKey of Object.keys(data.highlight)) {
        const pageNum = extractNumericPage(pageKey);
        const items = valuesOfLuaCollection(data.highlight[pageKey]);
        for (const h of items) {
          if (!h || typeof h !== "object") continue;
          const text = model.cleanText(h.text || "");
          const note = model.cleanText(h.note || "");
          const chapter = model.sanitizeSingleLine(h.chapter || "");
          const color = model.cleanText(h.color || "");
          const createdAt = model.normalizeTimestamp(h.datetime || "");
          const pos0 = typeof h.pos0 === "string" ? h.pos0 : "";
          if (!text && !note) continue;
          rawEntries.push({
            entryType: text ? "HIGHLIGHT" : "NOTE",
            text,
            note,
            chapter,
            color,
            locator: formatLocator(chapter, pageNum != null ? pageNum : ""),
            pageNum,
            pos0,
            createdAt,
            updatedAt: createdAt,
            index: index++
          });
        }
      }
    }

    // 3. `bookmarks` table (only included when koreaderIncludeBookmarks is true, unless it has a note)
    const bookmarks = valuesOfLuaCollection(data.bookmarks);
    for (const bm of bookmarks) {
      if (!bm || typeof bm !== "object") continue;
      const chapter = model.sanitizeSingleLine(bm.chapter || "");
      const pageNum = extractNumericPage(bm.pageno != null ? bm.pageno : bm.page);
      const createdAt = model.normalizeTimestamp(bm.datetime || "");
      const note = model.cleanText(bm.notes || bm.note || "");
      rawEntries.push({
        entryType: "BOOKMARK",
        text: "",
        note,
        chapter,
        color: "",
        locator: formatLocator(chapter, pageNum != null ? pageNum : ""),
        pageNum,
        pos0: "",
        createdAt,
        updatedAt: createdAt,
        index: index++
      });
    }

    const entries = finalizeEntries(book, rawEntries, includeBookmarks);
    return entries.length > 0 ? [{ book, entries }] : [];
  }

  function parseJsonDocument(doc, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const props = doc.doc_props && typeof doc.doc_props === "object" ? doc.doc_props : {};
    const title =
      model.sanitizeSingleLine(doc.title || props.title || "") ||
      titleFromDocPath(doc.file || doc.doc_path) ||
      fallbackTitleFromFileName(fileName);
    const authors = parseAuthorsField(doc.author || doc.authors || props.authors || props.author);
    const isbn =
      extractIsbnFromIdentifiers(doc.isbn || doc.isbn13 || doc.identifiers || props.identifiers) || "";
    const md5 = model.cleanText(doc.md5sum || doc.partial_md5_checksum || "");

    const book = model.normalizeBook({
      sourceId: "koreader",
      externalBookId: md5 ? `koreader:book:${md5}` : undefined,
      title,
      authors,
      isbn,
      publisher: model.sanitizeSingleLine(doc.publisher || props.publisher || ""),
      year: model.extractYear(doc.year || doc.published || "")
    });

    const items = [];
    if (Array.isArray(doc.entries)) items.push(...doc.entries);
    if (Array.isArray(doc.annotations)) items.push(...doc.annotations);
    if (Array.isArray(doc.highlights)) items.push(...doc.highlights);
    if (Array.isArray(doc.bookmarks)) {
      for (const b of doc.bookmarks) {
        if (b && typeof b === "object") items.push({ ...b, __forcedType: "BOOKMARK" });
      }
    }

    const rawEntries = [];
    let index = 0;

    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const text = model.cleanText(item.text || item.highlight || "");
      const note = model.cleanText(item.note || item.notes || "");
      const chapter = model.sanitizeSingleLine(item.chapter || "");
      const pageRaw = item.page != null ? item.page : item.pageno;
      const pageNum = extractNumericPage(pageRaw);
      const color = model.cleanText(item.color || "");
      const createdAt = model.normalizeTimestamp(item.time || item.datetime || item.created_at || "");
      const updatedAt = model.normalizeTimestamp(item.datetime_updated || item.updated_at || createdAt);
      const pos0 = typeof item.pos0 === "string" ? item.pos0 : "";

      const rawType = model.cleanText(item.__forcedType || item.type || item.entryType || item.kind || "").toUpperCase();
      let entryType = rawType;
      if (!entryType) {
        entryType = text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
      }

      rawEntries.push({
        entryType,
        text,
        note,
        chapter,
        color,
        locator: formatLocator(chapter, pageNum != null ? pageNum : ""),
        pageNum,
        pos0,
        createdAt,
        updatedAt,
        index: index++
      });
    }

    const entries = finalizeEntries(book, rawEntries, includeBookmarks);
    return entries.length > 0 ? [{ book, entries }] : [];
  }

  function parseJson(text, fileName, options = {}) {
    let data;
    try {
      data = JSON.parse(stripBom(text));
    } catch (_) {
      throw new Error("We couldn't read this KOReader JSON file. Check that it is valid JSON.");
    }

    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (d) =>
          d &&
          typeof d === "object" &&
          (Array.isArray(d.entries) || Array.isArray(d.annotations) || Array.isArray(d.highlights))
      );
      if (looksLikeBooks) {
        return data.flatMap((doc) => (doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []));
      }

      // Flat array of highlight entries grouped by title
      const grouped = new Map();
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model.sanitizeSingleLine(item.title || item.book || "") || fallbackTitleFromFileName(fileName);
        const author = item.author || item.authors || "";
        const key = `${title.toLowerCase()}\u0000${String(author).toLowerCase()}`;
        if (!grouped.has(key)) {
          grouped.set(key, { title, author, isbn: item.isbn || "", entries: [] });
        }
        grouped.get(key).entries.push(item);
      }
      return Array.from(grouped.values()).flatMap((g) => parseJsonDocument(g, fileName, options));
    }

    if (data && typeof data === "object") {
      if (Array.isArray(data.documents)) {
        return data.documents.flatMap((doc) =>
          doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []
        );
      }
      if (Array.isArray(data.books)) {
        return data.books.flatMap((doc) =>
          doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []
        );
      }
      return parseJsonDocument(data, fileName, options);
    }

    throw new Error("This file doesn't look like a KOReader highlight export.");
  }

  function canHandleFile(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    const sample = stripBom(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
    if (!sample) return false;

    if (lowerName.endsWith(".lua") || /^(--[^\n]*\n\s*)*return\s*\{/.test(sample)) {
      const hasKOReaderKey =
        /\["?(?:doc_props|annotations|partial_md5_checksum|doc_path|percent_finished|highlight|bookmarks)"?\]\s*=/.test(sample) ||
        /\b(?:doc_props|annotations|partial_md5_checksum|doc_path|percent_finished)\s*=/.test(sample);
      return hasKOReaderKey;
    }

    if (lowerName.endsWith(".json") || sample.startsWith("{") || sample.startsWith("[")) {
      // Never claim Libby exports
      if (/"(?:readingJourney|titleId|overdrive)"\s*:/.test(sample)) return false;

      let data;
      try {
        data = JSON.parse(sample);
      } catch (_) {
        // Truncated JSON > 4 KB: sniff KOReader export structure
        const hasDocs = /"(?:documents|books)"\s*:\s*\[/.test(sample) && /"entries"\s*:\s*\[/.test(sample);
        const hasEntries =
          /"entries"\s*:\s*\[/.test(sample) &&
          /"(?:page|pageno|chapter|time|datetime|drawer)"\s*:/.test(sample);
        const hasDocProps = /"doc_props"\s*:/.test(sample) || /"partial_md5_checksum"\s*:/.test(sample);
        return hasDocs || hasEntries || hasDocProps;
      }

      const isKOReaderDoc = (obj) => {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
        if (obj.readingJourney || obj.titleId || obj.overdrive) return false;
        if (obj.doc_props || obj.partial_md5_checksum) return true;
        if (Array.isArray(obj.entries)) {
          return obj.entries.some(
            (e) =>
              e &&
              typeof e === "object" &&
              (e.text !== undefined || e.note !== undefined) &&
              (e.page !== undefined || e.pageno !== undefined || e.time !== undefined || e.datetime !== undefined || e.chapter !== undefined || e.drawer !== undefined)
          );
        }
        if (Array.isArray(obj.annotations)) {
          return obj.annotations.some(
            (e) =>
              e &&
              typeof e === "object" &&
              (e.pageno !== undefined || e.pos0 !== undefined || e.datetime !== undefined || e.drawer !== undefined)
          );
        }
        return false;
      };

      const isKOReaderFlatEntry = (e) =>
        Boolean(
          e &&
            typeof e === "object" &&
            !Array.isArray(e) &&
            (e.title || e.book) &&
            (e.text !== undefined || e.note !== undefined) &&
            (e.pageno !== undefined || e.pos0 !== undefined || e.drawer !== undefined)
        );

      if (Array.isArray(data)) {
        return data.some(isKOReaderDoc) || data.some(isKOReaderFlatEntry);
      }
      if (data && typeof data === "object") {
        if (Array.isArray(data.documents) && data.documents.some(isKOReaderDoc)) return true;
        if (Array.isArray(data.books) && data.books.some(isKOReaderDoc)) return true;
        return isKOReaderDoc(data);
      }
    }

    return false;
  }

  async function fetchPayloads(ctx = {}) {
    const fileText = stripBom(ctx.fileText);
    const fileName = String(ctx.fileName || "koreader-export.json");
    if (!fileText.trim()) {
      throw new Error("Selected KOReader file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.koreaderIncludeBookmarks === true);

    if (lowerName.endsWith(".lua") || /^(--[^\n]*\n\s*)*return\s*\{/.test(fileText.trimStart())) {
      return parseLua(fileText, fileName, { includeBookmarks });
    }
    return parseJson(fileText, fileName, { includeBookmarks });
  }

  function getSettingsSchema() {
    return [
      {
        key: "koreaderHeading",
        type: "heading",
        title: "KOReader Import",
        default: null,
        description: "Import KOReader JSON highlight exports or metadata.*.lua sidecar files."
      },
      {
        key: "koreaderIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from KOReader",
        description: "When enabled, bookmarks are imported alongside highlights and notes from KOReader files."
      }
    ];
  }

  const adapter = {
    id: "koreader",
    name: "KOReader",
    kind: "file",
    shortDescription: SHORT_DESCRIPTION,
    fileAccept: ".json,.lua",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads,
    getSettingsSchema,
    parseJson,
    parseLua,
    parseLuaTable
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
