// @ts-check

/**
 * Deterministic dual-32-bit FNV-1a hex hash (16 hex chars).
 * Pure JS so it works identically in Logseq's browser sandbox and Node.js.
 *
 * @param {unknown} input
 * @returns {string}
 */
export function stableHash(input) {
    const str = String(input == null ? "" : input);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ 0xdeadbeef;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + ((i + 1) & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  }

/**
 * @param {unknown} value
 * @returns {string}
 */
export function cleanText(value) {
    if (value == null) return "";
    return String(value).replace(/\r\n/g, "\n").trim();
  }

/**
 * @param {unknown} value
 * @returns {string}
 */
export function extractYear(value) {
    if (value == null || value === "") return "";
    const str = String(value).trim();
    const mPlain = str.match(/^(\d{1,4})(?:\s*(?:CE|AD|BCE|BC))?$/i);
    if (mPlain) return mPlain[1].replace(/^0+/, "");
    const m4 = str.match(/\b(\d{4})\b/);
    if (m4) return m4[1].replace(/^0+/, "");
    return "";
  }

/**
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function normalizeBaseUrl(rawUrl) {
    let trimmed = cleanText(rawUrl).replace(/\/+$/, "");
    if (!trimmed) return "";
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    }
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      throw new Error("Invalid server URL: " + trimmed);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Server URL must start with http:// or https://");
    }
    if (parsed.username || parsed.password) {
      throw new Error(
        "Server URL cannot include embedded username or password. Enter credentials in the username and password fields instead."
      );
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  }

/**
 * @param {unknown} rawUrl
 * @returns {boolean}
 */
export function isInsecureHttpUrl(rawUrl) {
    let normalized;
    try {
      normalized = normalizeBaseUrl(rawUrl);
    } catch (_) {
      return false;
    }
    if (!normalized) return false;
    let parsed;
    try {
      parsed = new URL(normalized);
    } catch (_) {
      return false;
    }
    if (parsed.protocol !== "http:") return false;
    const host = String(parsed.hostname || "").toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && host !== "[::1]";
  }

/**
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeSingleLine(value) {
    if (value == null) return "";
    return String(value)
      .replace(/[\x00-\x1f\x7f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

/**
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeLinkTarget(value) {
    if (value == null) return "";
    let s = sanitizeSingleLine(value);
    while (s.includes("[[") || s.includes("]]")) {
      s = s.replace(/\[\[|\]\]/g, "");
    }
    return s.replace(/\s+/g, " ").trim();
  }

/**
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function sanitizeExternalUrl(rawUrl) {
    if (rawUrl == null) return "";
    const raw = String(rawUrl);
    if (/[\x00-\x1f\x7f]/.test(raw)) return "";
    const cleaned = raw.trim();
    if (!cleaned) return "";
    let parsed;
    try {
      parsed = new URL(cleaned);
    } catch (_) {
      return "";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    if (parsed.username || parsed.password) {
      return "";
    }
    return parsed.href;
  }

  const MONTH_MAP = {
    jan: 0,
    january: 0,
    feb: 1,
    february: 1,
    mar: 2,
    march: 2,
    apr: 3,
    april: 3,
    may: 4,
    jun: 5,
    june: 5,
    jul: 6,
    july: 6,
    aug: 7,
    august: 7,
    sep: 8,
    sept: 8,
    september: 8,
    oct: 9,
    october: 9,
    nov: 10,
    november: 10,
    dec: 11,
    december: 11
  };

  function toUtcIsoIfValid(year, monthIndex, day, hour, minute, second, ms) {
    if (monthIndex < 0 || monthIndex > 11) return "";
    if (day < 1 || day > 31) return "";
    if (hour < 0 || hour > 23) return "";
    if (minute < 0 || minute > 59) return "";
    if (second < 0 || second > 59) return "";
    const d = new Date(Date.UTC(year, monthIndex, day, hour, minute, second, ms || 0));
    if (Number.isNaN(d.getTime())) return "";
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== monthIndex || d.getUTCDate() !== day) {
      return "";
    }
    return d.toISOString();
  }

  function applyAmPm(hour, ampm) {
    if (!ampm) return hour;
    const upper = ampm.toUpperCase();
    if (hour < 1 || hour > 12) return -1;
    if (upper === "AM") return hour === 12 ? 0 : hour;
    if (upper === "PM") return hour === 12 ? 12 : hour + 12;
    return -1;
  }

  function parseKindleTimestamp(str) {
    let cleaned = str.replace(/^added\s+on\s+/i, "").trim();
    cleaned = cleaned.replace(/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun),?\s+/i, "");

    // US format: "January 15, 2024 8:30:00 PM" or "Jan 15, 2024 20:30"
    const usMatch = cleaned.match(
      /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i
    );
    if (usMatch) {
      const monthIndex = MONTH_MAP[usMatch[1].toLowerCase()];
      if (monthIndex !== undefined) {
        const hour = applyAmPm(Number(usMatch[4]), usMatch[7]);
        return toUtcIsoIfValid(
          Number(usMatch[3]),
          monthIndex,
          Number(usMatch[2]),
          hour,
          Number(usMatch[5]),
          Number(usMatch[6] || 0),
          0
        );
      }
    }

    // DMY format: "15 January 2024 20:30:00" or "15 January 2024 8:30:00 PM"
    const dmyMatch = cleaned.match(
      /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i
    );
    if (dmyMatch) {
      const monthIndex = MONTH_MAP[dmyMatch[2].toLowerCase()];
      if (monthIndex !== undefined) {
        const hour = applyAmPm(Number(dmyMatch[4]), dmyMatch[7]);
        return toUtcIsoIfValid(
          Number(dmyMatch[3]),
          monthIndex,
          Number(dmyMatch[1]),
          hour,
          Number(dmyMatch[5]),
          Number(dmyMatch[6] || 0),
          0
        );
      }
    }

    return "";
  }

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeTimestamp(value) {
    if (value == null || value === "") return "";
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value >= 1e12) {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
      }
      if (value >= 1e9 && value < 1e12) {
        const d = new Date(value * 1000);
        return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
      }
      return String(value);
    }
    const str = String(value).trim();
    if (!str) return "";
    if (/^\d+(?:\.\d+)?$/.test(str)) {
      const num = Number(str);
      if (Number.isFinite(num)) {
        if (num >= 1e12) {
          const d = new Date(num);
          return Number.isNaN(d.getTime()) ? str : d.toISOString();
        }
        if (num >= 1e9 && num < 1e12) {
          const d = new Date(num * 1000);
          return Number.isNaN(d.getTime()) ? str : d.toISOString();
        }
      }
      return str;
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(str)) {
      return `${str}Z`;
    }
    // Space-separated SQL / Lua timestamps: "YYYY-MM-DD HH:MM:SS"
    const sqlMatch = str.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
    if (sqlMatch) {
      const ms = sqlMatch[7] ? Number(sqlMatch[7].slice(0, 3).padEnd(3, "0")) : 0;
      const iso = toUtcIsoIfValid(
        Number(sqlMatch[1]),
        Number(sqlMatch[2]) - 1,
        Number(sqlMatch[3]),
        Number(sqlMatch[4]),
        Number(sqlMatch[5]),
        Number(sqlMatch[6] || 0),
        ms
      );
      if (iso) return iso;
      return str;
    }
    // Kindle clipping timestamps: "Monday, January 15, 2024 8:30:00 PM" / "Added on ..."
    const kindleIso = parseKindleTimestamp(str);
    if (kindleIso) return kindleIso;
    return str;
  }

  function computeIsbn13CheckDigit(first12) {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
    }
    return (10 - (sum % 10)) % 10;
  }

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeIsbn13(raw) {
    if (raw == null) return "";
    let cleaned = String(raw).trim();
    if (!cleaned) return "";
    cleaned = cleaned.replace(/^isbn(?:-?(?:10|13))?\s*[:#]?\s*/i, "");
    cleaned = cleaned.replace(/[\s\-_.]+/g, "").toUpperCase();
    if (!cleaned) return "";

    if (/^\d{13}$/.test(cleaned)) {
      const check = computeIsbn13CheckDigit(cleaned.slice(0, 12));
      if (check === Number(cleaned[12])) {
        return cleaned;
      }
      return cleaned;
    }

    if (/^\d{9}[\dX]$/.test(cleaned)) {
      let sum = 0;
      for (let i = 0; i < 9; i++) {
        sum += Number(cleaned[i]) * (10 - i);
      }
      const last = cleaned[9] === "X" ? 10 : Number(cleaned[9]);
      if ((sum + last) % 11 === 0) {
        const core = `978${cleaned.slice(0, 9)}`;
        return `${core}${computeIsbn13CheckDigit(core)}`;
      }
    }

    return cleaned.replace(/[^0-9A-Z]/g, "");
  }

  function ensureTerminalPunctuation(str) {
    const s = cleanText(str);
    if (!s) return "";
    return /[.!?]$/.test(s) ? s : `${s}.`;
  }

/**
 * @param {Partial<import("./types.js").Book>} book
 * @returns {string}
 */
export function buildDefaultCitation(book) {
    const authors = Array.isArray(book.authors) ? book.authors.map(sanitizeSingleLine).filter(Boolean) : [];
    const authorPart = authors.length > 0 ? `${ensureTerminalPunctuation(authors.join(", "))} ` : "";
    const title = sanitizeSingleLine(book.title);
    const subtitle = sanitizeSingleLine(book.subtitle);
    const titlePart = subtitle
      ? /[:.!?]$/.test(title)
        ? `${title} ${subtitle}`
        : `${title}: ${subtitle}`
      : title;
    const year = cleanText(book.year);
    const yearPart = year ? ` (${year})` : "";
    const head = ensureTerminalPunctuation(`${titlePart}${yearPart}`);
    const publisher = sanitizeSingleLine(book.publisher);
    const pubPart = publisher ? ` ${ensureTerminalPunctuation(publisher)}` : "";
    return `${authorPart}${head}${pubPart}`.trim();
  }

  function normalizeAuthorsList(rawAuthors) {
    if (Array.isArray(rawAuthors)) {
      return rawAuthors.map(sanitizeSingleLine).filter(Boolean);
    }
    if (typeof rawAuthors !== "string") return [];
    const trimmed = sanitizeSingleLine(rawAuthors);
    if (!trimmed) return [];
    if (trimmed.includes(";")) {
      return trimmed.split(/\s*;\s*/).map(sanitizeSingleLine).filter(Boolean);
    }
    const parts = trimmed.split(/,\s*(?![^(]*\))/).map(sanitizeSingleLine).filter(Boolean);
    // Keep single "Last, First" strings intact when there is exactly one comma and one token before it
    if (parts.length === 2 && !/\s/.test(parts[0])) {
      return [trimmed];
    }
    return parts;
  }

/**
 * @param {Record<string, any> | null | undefined} raw
 * @returns {import("./types.js").Book}
 */
export function normalizeBook(raw) {
    const sourceId = cleanText(raw && raw.sourceId) || "unknown";
    const title = sanitizeSingleLine(raw && raw.title) || "Untitled Book";
    const subtitle = sanitizeSingleLine(raw && raw.subtitle);
    const authors = normalizeAuthorsList(raw && raw.authors);
    const year = extractYear(raw && (raw.year || raw.publishedDate));
    const publisher = sanitizeSingleLine(raw && raw.publisher);
    const isbn = sanitizeSingleLine(raw && (raw.isbn || raw.isbn13 || raw.isbn10));
    const externalUrl = sanitizeExternalUrl(raw && raw.externalUrl);
    const hasFullMetadata = raw && raw.hasFullMetadata === false ? false : true;
    const externalBookId =
      cleanText(raw && raw.externalBookId) ||
      `${sourceId}:book:${stableHash((title + "|" + authors.join(",")).toLowerCase())}`;

    const book = {
      sourceId,
      externalBookId,
      title,
      subtitle,
      authors,
      year,
      publisher,
      isbn,
      externalUrl,
      hasFullMetadata,
      citation: cleanText(raw && raw.citation)
    };

    if (!book.citation && hasFullMetadata && (authors.length > 0 || year || publisher)) {
      book.citation = buildDefaultCitation(book);
    }
    return book;
  }

/**
 * @param {Record<string, any> | null | undefined} entry
 * @returns {string}
 */
export function computeEntryContentHash(entry) {
    return stableHash(
      JSON.stringify({
        entryType: cleanText(entry && entry.entryType).toUpperCase() || "HIGHLIGHT",
        text: cleanText(entry && entry.text),
        note: cleanText(entry && entry.note),
        locator: cleanText(entry && entry.locator)
      })
    );
  }

/**
 * @param {Record<string, any> | null | undefined} raw
 * @returns {import("./types.js").Entry}
 */
export function normalizeEntry(raw) {
    const sourceId = cleanText(raw && raw.sourceId) || "unknown";
    const entryType = cleanText(raw && raw.entryType).toUpperCase() || "HIGHLIGHT";
    const text = cleanText(raw && raw.text);
    const note = cleanText(raw && raw.note);
    const locator = sanitizeSingleLine(raw && raw.locator);
    const color = cleanText(raw && raw.color);
    const createdAt = normalizeTimestamp(raw && raw.createdAt);
    const updatedAt = normalizeTimestamp(raw && raw.updatedAt);
    const syncId =
      sanitizeSingleLine(raw && raw.syncId) ||
      `${sourceId}:${entryType}:${stableHash([locator, text, note].join("\u001f"))}`;

    const entry = {
      syncId,
      sourceId,
      entryType,
      text,
      note,
      locator,
      color,
      createdAt,
      updatedAt,
      contentHash: computeEntryContentHash({ entryType, text, note, locator })
    };

    if (raw && raw.position != null && raw.position !== "") {
      if (typeof raw.position === "number" && Number.isFinite(raw.position)) {
        entry.position = raw.position;
      } else {
        const cleanedPos = cleanText(raw.position);
        if (cleanedPos !== "") {
          entry.position = cleanedPos;
        }
      }
    }

    if (raw && raw.style != null) {
      const cleanedStyle = cleanText(raw.style);
      if (cleanedStyle !== "") {
        entry.style = cleanedStyle;
      }
    }

    if (raw && raw.chapter != null) {
      const cleanedChapter = sanitizeSingleLine(raw.chapter);
      if (cleanedChapter !== "") {
        entry.chapter = cleanedChapter;
      }
    }

    return entry;
  }

export default {
  stableHash,
  cleanText,
  sanitizeSingleLine,
  sanitizeLinkTarget,
  extractYear,
  normalizeBaseUrl,
  isInsecureHttpUrl,
  sanitizeExternalUrl,
  normalizeTimestamp,
  normalizeIsbn13,
  buildDefaultCitation,
  normalizeBook,
  computeEntryContentHash,
  normalizeEntry
};
