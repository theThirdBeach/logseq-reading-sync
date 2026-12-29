(() => {
  // src/model.js
  function stableHash(input) {
    const str = String(input == null ? "" : input);
    let h1 = 2166136261;
    let h2 = 16777619 ^ 3735928559;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619);
      h2 ^= ch + (i + 1 & 255);
      h2 = Math.imul(h2, 2246822507);
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  }
  function cleanText(value) {
    if (value == null) return "";
    return String(value).replace(/\r\n/g, "\n").trim();
  }
  function extractYear(value) {
    if (value == null || value === "") return "";
    const str = String(value).trim();
    const mPlain = str.match(/^(\d{1,4})(?:\s*(?:CE|AD|BCE|BC))?$/i);
    if (mPlain) return mPlain[1].replace(/^0+/, "");
    const m4 = str.match(/\b(\d{4})\b/);
    if (m4) return m4[1].replace(/^0+/, "");
    return "";
  }
  function normalizeBaseUrl(rawUrl) {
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
  function isInsecureHttpUrl(rawUrl) {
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
  function sanitizeSingleLine(value) {
    if (value == null) return "";
    return String(value).replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function sanitizeLinkTarget(value) {
    if (value == null) return "";
    let s = sanitizeSingleLine(value);
    while (s.includes("[[") || s.includes("]]")) {
      s = s.replace(/\[\[|\]\]/g, "");
    }
    return s.replace(/\s+/g, " ").trim();
  }
  function sanitizeExternalUrl(rawUrl) {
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
  var MONTH_MAP = {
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
    const usMatch = cleaned.match(
      /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i
    );
    if (usMatch) {
      const monthIndex = MONTH_MAP[usMatch[1].toLowerCase()];
      if (monthIndex !== void 0) {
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
    const dmyMatch = cleaned.match(
      /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i
    );
    if (dmyMatch) {
      const monthIndex = MONTH_MAP[dmyMatch[2].toLowerCase()];
      if (monthIndex !== void 0) {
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
  function normalizeTimestamp(value) {
    if (value == null || value === "") return "";
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value >= 1e12) {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
      }
      if (value >= 1e9 && value < 1e12) {
        const d = new Date(value * 1e3);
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
          const d = new Date(num * 1e3);
          return Number.isNaN(d.getTime()) ? str : d.toISOString();
        }
      }
      return str;
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(str)) {
      return `${str}Z`;
    }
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
    const kindleIso = parseKindleTimestamp(str);
    if (kindleIso) return kindleIso;
    return str;
  }
  function computeIsbn13CheckDigit(first12) {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
    }
    return (10 - sum % 10) % 10;
  }
  function normalizeIsbn13(raw) {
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
  function buildDefaultCitation(book) {
    const authors = Array.isArray(book.authors) ? book.authors.map(sanitizeSingleLine).filter(Boolean) : [];
    const authorPart = authors.length > 0 ? `${ensureTerminalPunctuation(authors.join(", "))} ` : "";
    const title = sanitizeSingleLine(book.title);
    const subtitle = sanitizeSingleLine(book.subtitle);
    const titlePart = subtitle ? /[:.!?]$/.test(title) ? `${title} ${subtitle}` : `${title}: ${subtitle}` : title;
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
    if (parts.length === 2 && !/\s/.test(parts[0])) {
      return [trimmed];
    }
    return parts;
  }
  function normalizeBook(raw) {
    const sourceId = cleanText(raw && raw.sourceId) || "unknown";
    const title = sanitizeSingleLine(raw && raw.title) || "Untitled Book";
    const subtitle = sanitizeSingleLine(raw && raw.subtitle);
    const authors = normalizeAuthorsList(raw && raw.authors);
    const year = extractYear(raw && (raw.year || raw.publishedDate));
    const publisher = sanitizeSingleLine(raw && raw.publisher);
    const isbn = sanitizeSingleLine(raw && (raw.isbn || raw.isbn13 || raw.isbn10));
    const externalUrl = sanitizeExternalUrl(raw && raw.externalUrl);
    const hasFullMetadata = raw && raw.hasFullMetadata === false ? false : true;
    const externalBookId = cleanText(raw && raw.externalBookId) || `${sourceId}:book:${stableHash((title + "|" + authors.join(",")).toLowerCase())}`;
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
  function computeEntryContentHash(entry) {
    return stableHash(
      JSON.stringify({
        entryType: cleanText(entry && entry.entryType).toUpperCase() || "HIGHLIGHT",
        text: cleanText(entry && entry.text),
        note: cleanText(entry && entry.note),
        locator: cleanText(entry && entry.locator)
      })
    );
  }
  function normalizeEntry(raw) {
    const sourceId = cleanText(raw && raw.sourceId) || "unknown";
    const entryType = cleanText(raw && raw.entryType).toUpperCase() || "HIGHLIGHT";
    const text = cleanText(raw && raw.text);
    const note = cleanText(raw && raw.note);
    const locator = sanitizeSingleLine(raw && raw.locator);
    const color = cleanText(raw && raw.color);
    const createdAt = normalizeTimestamp(raw && raw.createdAt);
    const updatedAt = normalizeTimestamp(raw && raw.updatedAt);
    const syncId = sanitizeSingleLine(raw && raw.syncId) || `${sourceId}:${entryType}:${stableHash([locator, text, note].join(""))}`;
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
  var model_default = {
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

  // src/auth-store.js
  var STORAGE_PREFIX = "logseq-reading-sync:auth:v1:";
  var DEFAULT_PERSIST_TRUST_NOTE = "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plaintext browser storage (localStorage) in Logseq's local Electron profile on this computer (outside your synced graph folder).";
  function getDefaultStorage() {
    try {
      if (typeof globalThis === "undefined") return null;
      const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      if (desc && Object.prototype.hasOwnProperty.call(desc, "value")) {
        const s = desc.value;
        if (s && typeof s.getItem === "function" && typeof s.setItem === "function" && typeof s.removeItem === "function") {
          return s;
        }
        return null;
      }
      if (typeof window !== "undefined" && window) {
        const s = window.localStorage;
        if (s && typeof s.getItem === "function" && typeof s.setItem === "function" && typeof s.removeItem === "function") {
          return s;
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }
  function storageKey(adapterId) {
    return `${STORAGE_PREFIX}${adapterId}`;
  }
  function isValidAdapterId(adapterId) {
    return typeof adapterId === "string" && adapterId.length > 0;
  }
  function sanitizeSession(session, allowBasicSecret) {
    if (!session || typeof session !== "object" || Array.isArray(session)) {
      return null;
    }
    const clone = { ...session };
    if (allowBasicSecret !== true) {
      delete clone.password;
    }
    return clone;
  }
  function createAuthStore(opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const hasCustomStorage = Object.prototype.hasOwnProperty.call(options, "storage");
    const memory = /* @__PURE__ */ new Map();
    function resolveStorage() {
      if (hasCustomStorage) {
        const s = options.storage;
        if (s && typeof s.getItem === "function" && typeof s.setItem === "function" && typeof s.removeItem === "function") {
          return s;
        }
        return null;
      }
      return getDefaultStorage();
    }
    function readPersisted(adapterId) {
      const storage = resolveStorage();
      if (!storage) return null;
      try {
        const raw = storage.getItem(storageKey(adapterId));
        if (!raw || typeof raw !== "string") return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return null;
        }
        return parsed;
      } catch (_) {
        return null;
      }
    }
    function writePersisted(adapterId, session) {
      const storage = resolveStorage();
      if (!storage) return false;
      try {
        storage.setItem(storageKey(adapterId), JSON.stringify(session));
        return true;
      } catch (_) {
        return false;
      }
    }
    function removePersisted(adapterId) {
      const storage = resolveStorage();
      if (!storage) return;
      try {
        storage.removeItem(storageKey(adapterId));
      } catch (_) {
      }
    }
    function getEntry(adapterId) {
      if (!isValidAdapterId(adapterId)) return null;
      if (memory.has(adapterId)) {
        return memory.get(adapterId);
      }
      const persisted = readPersisted(adapterId);
      if (!persisted) return null;
      const allowBasicSecret = Object.prototype.hasOwnProperty.call(persisted, "password") && typeof persisted.password === "string" && persisted.password.length > 0;
      const entry = {
        session: sanitizeSession(persisted, allowBasicSecret),
        persist: true,
        allowBasicSecret
      };
      if (!entry.session) return null;
      memory.set(adapterId, entry);
      return entry;
    }
    function getSession2(adapterId) {
      const entry = getEntry(adapterId);
      return entry && entry.session ? { ...entry.session } : null;
    }
    function setSession2(adapterId, session, setOpts) {
      if (!isValidAdapterId(adapterId)) return null;
      const cfg = setOpts && typeof setOpts === "object" ? setOpts : {};
      const persist = cfg.persist === true;
      const allowBasicSecret = cfg.allowBasicSecret === true;
      const sanitized = sanitizeSession(session, allowBasicSecret);
      if (!sanitized) {
        clearSession2(adapterId);
        return null;
      }
      memory.set(adapterId, {
        session: sanitized,
        persist,
        allowBasicSecret
      });
      if (persist) {
        writePersisted(adapterId, sanitized);
      } else {
        removePersisted(adapterId);
      }
      return { ...sanitized };
    }
    function updateSessionTokens2(adapterId, partialTokens) {
      if (!isValidAdapterId(adapterId)) return null;
      if (!partialTokens || typeof partialTokens !== "object" || Array.isArray(partialTokens)) {
        return getSession2(adapterId);
      }
      const existing = getEntry(adapterId);
      if (!existing || !existing.session) return null;
      const merged = sanitizeSession(
        { ...existing.session, ...partialTokens },
        existing.allowBasicSecret === true
      );
      if (!merged) return null;
      existing.session = merged;
      memory.set(adapterId, existing);
      if (existing.persist === true) {
        writePersisted(adapterId, merged);
      }
      return { ...merged };
    }
    function clearSession2(adapterId) {
      if (!isValidAdapterId(adapterId)) return;
      memory.delete(adapterId);
      removePersisted(adapterId);
    }
    function clearAllMemory2() {
      memory.clear();
    }
    function hasPersistedSession2(adapterId) {
      if (!isValidAdapterId(adapterId)) return false;
      return readPersisted(adapterId) !== null;
    }
    function isSignedIn2(adapterId) {
      return getSession2(adapterId) !== null;
    }
    function isPersistent2(adapterId) {
      if (!isValidAdapterId(adapterId)) return false;
      const entry = getEntry(adapterId);
      return Boolean(entry && entry.persist === true);
    }
    return {
      getSession: getSession2,
      setSession: setSession2,
      updateSessionTokens: updateSessionTokens2,
      clearSession: clearSession2,
      clearAllMemory: clearAllMemory2,
      hasPersistedSession: hasPersistedSession2,
      isSignedIn: isSignedIn2,
      isPersistent: isPersistent2
    };
  }
  var defaultStore = createAuthStore();
  var getSession = defaultStore.getSession;
  var setSession = defaultStore.setSession;
  var updateSessionTokens = defaultStore.updateSessionTokens;
  var clearSession = defaultStore.clearSession;
  var clearAllMemory = defaultStore.clearAllMemory;
  var hasPersistedSession = defaultStore.hasPersistedSession;
  var isSignedIn = defaultStore.isSignedIn;
  var isPersistent = defaultStore.isPersistent;
  var auth_store_default = {
    STORAGE_PREFIX,
    DEFAULT_PERSIST_TRUST_NOTE,
    createAuthStore,
    getSession,
    setSession,
    updateSessionTokens,
    clearSession,
    clearAllMemory,
    hasPersistedSession,
    isSignedIn,
    isPersistent
  };

  // src/formatter.js
  function formatQuote(text) {
    const cleaned = String(text == null ? "" : text).replace(/\r\n/g, "\n").trim();
    if (!cleaned) return "";
    return cleaned.split("\n").map((line) => line.trim() === "" ? ">" : `> ${line}`).join("\n");
  }
  function formatLocatorPrefix(locator) {
    const cleaned = String(locator == null ? "" : locator).trim();
    return cleaned ? `${cleaned} \u2014 ` : "";
  }
  function sanitizeWikiLinkText(raw) {
    return sanitizeImportedText(
      String(raw == null ? "" : raw).replace(/\r\n?/g, " ").replace(/\n/g, " ").replace(/\[\[/g, "").replace(/\]\]/g, "").replace(/\s+/g, " ").trim()
    );
  }
  var UNSAFE_SCHEME_RE = /^(?:javascript|data|vbscript):/i;
  var SAFE_HTTP_URL_RE = /^https?:\/\//i;
  var CONTROL_AND_WS_RE = /[\s\u0000-\u0020\u007f]+/g;
  var REF_LINK_DEF_RE = /^([ \t]*\[[^\]]+\]:[ \t]*)(<[^>\r\n]+>|[^\s]+)/gm;
  var AUTOLINK_RE = /<([^<>\r\n]+)>/g;
  var QUERY_DIRECTIVE_RE = /#\+((?:BEGIN|END)_QUERY)\b/gi;
  function decodeNumericEntities(value) {
    return value.replace(/&#(x?[0-9a-f]+);?/gi, (_, code) => {
      const num = code[0] === "x" || code[0] === "X" ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
      if (!Number.isFinite(num) || num < 0 || num > 1114111) return "";
      try {
        return String.fromCodePoint(num);
      } catch (_2) {
        return "";
      }
    });
  }
  function normalizeTargetForSchemeCheck(rawTarget) {
    let decoded = decodeNumericEntities(rawTarget).replace(CONTROL_AND_WS_RE, "");
    if (decoded.startsWith("<") && decoded.endsWith(">")) {
      decoded = decoded.slice(1, -1).replace(CONTROL_AND_WS_RE, "");
    }
    return decoded;
  }
  function neutralizeDelimiters(text) {
    return text.replace(/\{(?=\{)/g, "{\u200B").replace(/\}(?=\})/g, "}\u200B").replace(/\((?=\()/g, "(\u200B").replace(/\)(?=\))/g, ")\u200B").replace(QUERY_DIRECTIVE_RE, "#\u200B+$1");
  }
  function neutralizeStandaloneLinks(text) {
    let out = text.replace(REF_LINK_DEF_RE, (full, prefix, rawTarget) => {
      if (UNSAFE_SCHEME_RE.test(normalizeTargetForSchemeCheck(rawTarget))) {
        return `${prefix}#blocked-unsafe-link`;
      }
      return full;
    });
    out = out.replace(AUTOLINK_RE, (full, inner) => {
      if (UNSAFE_SCHEME_RE.test(normalizeTargetForSchemeCheck(inner))) {
        return "#blocked-unsafe-link";
      }
      return full;
    });
    return out;
  }
  function neutralizeUnsafeMarkdownLinksAndDelimiters(text) {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const openBracket = text.indexOf("[", i);
      if (openBracket === -1) {
        out += neutralizeDelimiters(text.slice(i));
        break;
      }
      const closeBracket = text.indexOf("](", openBracket + 1);
      if (closeBracket === -1) {
        out += neutralizeDelimiters(text.slice(i));
        break;
      }
      const labelStart = text.lastIndexOf("[", closeBracket);
      if (labelStart > openBracket) {
        out += neutralizeDelimiters(text.slice(i, labelStart));
        i = labelStart;
        continue;
      }
      const label = text.slice(openBracket + 1, closeBracket);
      const targetStart = closeBracket + 2;
      let depth = 1;
      let j = targetStart;
      while (j < text.length && depth > 0) {
        const ch = text.charCodeAt(j);
        if (ch === 40) depth += 1;
        else if (ch === 41) depth -= 1;
        j += 1;
      }
      if (depth !== 0) {
        out += neutralizeDelimiters(text.slice(i, targetStart));
        i = targetStart;
        continue;
      }
      const rawTarget = text.slice(targetStart, j - 1);
      const normalizedTarget = normalizeTargetForSchemeCheck(rawTarget);
      const safeLabel = neutralizeDelimiters(label);
      out += neutralizeDelimiters(text.slice(i, openBracket));
      if (UNSAFE_SCHEME_RE.test(normalizedTarget)) {
        out += `[${safeLabel}](#blocked-unsafe-link)`;
      } else if (SAFE_HTTP_URL_RE.test(normalizedTarget) && !/\{\{|\}\}|\(\(|\)\)/.test(rawTarget)) {
        out += `[${safeLabel}](${rawTarget})`;
      } else {
        out += `[${safeLabel}](${neutralizeDelimiters(rawTarget)})`;
      }
      i = j;
    }
    return out;
  }
  function sanitizeImportedText(raw) {
    if (raw == null) return "";
    const str = String(raw);
    if (!str) return "";
    return neutralizeUnsafeMarkdownLinksAndDelimiters(neutralizeStandaloneLinks(str));
  }
  function formatEntryBlocks(entry, options = {}) {
    const layout = options.entryLayout === "quote-first" || options.entryLayout === "flat" ? options.entryLayout : "note-first";
    const quoteStyle = options.quoteStyle === "quote-tag" ? "quote-tag" : "blockquote";
    const suppressLocator = Boolean(options.suppressLocator);
    const hasLocationProp = options.hasLocationProp !== false;
    const includeSourceLink = Boolean(options.includeSourceLink);
    const safeSourceTitle = sanitizeWikiLinkText(options.sourceTitle || "");
    const type = String(entry && entry.entryType || "HIGHLIGHT").toUpperCase();
    const text = sanitizeImportedText(String(entry && entry.text || "").replace(/\r\n/g, "\n").trim());
    const note = sanitizeImportedText(String(entry && entry.note || "").replace(/\r\n/g, "\n").trim());
    const rawLocator = sanitizeImportedText(String(entry && entry.locator || "").trim());
    const effectiveLocator = suppressLocator ? "" : rawLocator;
    const locatorPrefix = formatLocatorPrefix(effectiveLocator);
    function quoteBody(t, allowSourceLink) {
      const cleaned = String(t == null ? "" : t).replace(/\r\n/g, "\n").trim();
      if (!cleaned) return "";
      if (quoteStyle === "quote-tag") {
        return cleaned;
      }
      const q = formatQuote(cleaned);
      if (allowSourceLink && includeSourceLink && safeSourceTitle) {
        return `${q}

\u2014 [[${safeSourceTitle}]]`;
      }
      return q;
    }
    function formatStandaloneQuote(t) {
      const cleaned = String(t == null ? "" : t).replace(/\r\n/g, "\n").trim();
      if (quoteStyle === "quote-tag") {
        if (!cleaned) return "";
        if (!hasLocationProp && !suppressLocator && rawLocator) {
          return `${cleaned}
\u2014 ${rawLocator}`;
        }
        return cleaned;
      }
      const q = formatQuote(cleaned);
      const sourceLink = includeSourceLink && safeSourceTitle ? `[[${safeSourceTitle}]]` : "";
      if (!q) {
        if (effectiveLocator && sourceLink) return `${effectiveLocator} (${sourceLink})`;
        return effectiveLocator || (sourceLink ? `\u2014 ${sourceLink}` : "");
      }
      if (effectiveLocator && sourceLink) {
        return `${q}

\u2014 ${effectiveLocator} (${sourceLink})`;
      }
      if (effectiveLocator) {
        return `${q}

\u2014 ${effectiveLocator}`;
      }
      if (sourceLink) {
        return `${q}

\u2014 ${sourceLink}`;
      }
      return q;
    }
    if (type === "BOOKMARK" && !note) {
      return {
        parentText: `${locatorPrefix}Bookmark${text ? " \u2014 " + text : ""}`.trim(),
        childText: null,
        parentIsQuote: false,
        childIsQuote: false,
        locator: rawLocator
      };
    }
    if (layout === "quote-first") {
      if (text) {
        return {
          parentText: formatStandaloneQuote(text),
          childText: note || null,
          parentIsQuote: true,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      return {
        parentText: `${locatorPrefix}${note}`.trim(),
        childText: null,
        parentIsQuote: false,
        childIsQuote: false,
        locator: rawLocator
      };
    }
    if (layout === "flat") {
      if (note && text) {
        return {
          parentText: `${locatorPrefix}${note}
${quoteBody(text, false)}`.trim(),
          childText: null,
          parentIsQuote: false,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      if (note) {
        return {
          parentText: `${locatorPrefix}${note}`.trim(),
          childText: null,
          parentIsQuote: false,
          childIsQuote: false,
          locator: rawLocator
        };
      }
      return {
        parentText: formatStandaloneQuote(text),
        childText: null,
        parentIsQuote: true,
        childIsQuote: false,
        locator: rawLocator
      };
    }
    if (note) {
      return {
        parentText: `${locatorPrefix}${note}`.trim(),
        childText: text ? quoteBody(text, true) : null,
        parentIsQuote: false,
        childIsQuote: Boolean(text),
        locator: rawLocator
      };
    }
    return {
      parentText: formatStandaloneQuote(text),
      childText: null,
      parentIsQuote: true,
      childIsQuote: false,
      locator: rawLocator
    };
  }
  var STRIPPED_COMPARE_PROP_RE = /^(?:reading-sync-[a-z0-9-]+|id|collapsed|heading|logseq\.order-list-type)::\s*/i;
  function normalizeBlockTextForCompare(raw) {
    if (raw == null) return "";
    return String(raw).replace(/\r\n/g, "\n").split("\n").filter((line) => !STRIPPED_COMPARE_PROP_RE.test(line)).map((line) => line.trimEnd()).join("\n").trim();
  }
  function normalizeHeadingText(raw) {
    if (raw == null) return "";
    return String(raw).replace(/\r\n/g, "\n").split("\n")[0].replace(/^#{1,6}\s+/, "").trim().toLowerCase();
  }
  var formatter_default = {
    formatQuote,
    formatLocatorPrefix,
    sanitizeImportedText,
    formatEntryBlocks,
    normalizeBlockTextForCompare,
    normalizeHeadingText
  };

  // src/adapters/registry.js
  var VALID_STABILITIES = /* @__PURE__ */ new Set(["stable", "beta", "unofficial"]);
  var adapters = /* @__PURE__ */ new Map();
  function validateAdapter(adapter15) {
    if (!adapter15 || typeof adapter15 !== "object") {
      throw new Error("Adapter must be an object");
    }
    if (!adapter15.id || typeof adapter15.id !== "string") {
      throw new Error("Adapter must define a non-empty string 'id'");
    }
    if (!adapter15.name || typeof adapter15.name !== "string") {
      throw new Error("Adapter must define a non-empty string 'name'");
    }
    if (adapter15.kind !== "remote" && adapter15.kind !== "file") {
      throw new Error("Adapter 'kind' must be 'remote' or 'file'");
    }
    if (typeof adapter15.isConfigured !== "function") {
      throw new Error("Adapter must define an 'isConfigured(settings)' function");
    }
    if (typeof adapter15.fetch !== "function") {
      throw new Error("Adapter must define a 'fetch(ctx)' function");
    }
    if (adapter15.apiVersionTested !== void 0 && (typeof adapter15.apiVersionTested !== "string" || !adapter15.apiVersionTested.trim())) {
      throw new Error("Adapter 'apiVersionTested' must be a non-empty string when provided");
    }
    if (adapter15.stability !== void 0 && !VALID_STABILITIES.has(adapter15.stability)) {
      throw new Error("Adapter 'stability' must be 'stable', 'beta', or 'unofficial' when provided");
    }
    if (adapter15.lastVerified !== void 0 && (typeof adapter15.lastVerified !== "string" || !adapter15.lastVerified.trim())) {
      throw new Error("Adapter 'lastVerified' must be a non-empty string when provided");
    }
  }
  function registerAdapter(adapter15) {
    validateAdapter(adapter15);
    adapters.set(adapter15.id, adapter15);
    return adapter15;
  }
  function getAdapter(id) {
    return adapters.get(id) || null;
  }
  function listAdapters() {
    return Array.from(adapters.values());
  }
  function getRemoteAdapters() {
    return listAdapters().filter((a) => a.kind === "remote");
  }
  function getFileAdapters() {
    return listAdapters().filter((a) => a.kind === "file");
  }
  function clearAdapters() {
    adapters.clear();
  }
  var registry_default = {
    registerAdapter,
    getAdapter,
    listAdapters,
    getRemoteAdapters,
    getFileAdapters,
    clearAdapters
  };

  // src/adapters/http.js
  var DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
  var DEFAULT_TIMEOUT_MS = 2e4;
  var DEFAULT_MAX_RETRY_DELAY_MS = 5e3;
  var RETRYABLE_STATUSES = /* @__PURE__ */ new Set([429, 502, 503, 504]);
  var utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
  function utf8ByteLength(text) {
    if (utf8Encoder) {
      return utf8Encoder.encode(text).byteLength;
    }
    return text.length * 3;
  }
  function isAbortError(err) {
    return Boolean(err && typeof err === "object" && /** @type {{ name?: unknown }} */
    err.name === "AbortError");
  }
  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }
  function createTimeoutError(message) {
    const err = (
      /** @type {Error & { isTimeout: boolean }} */
      new Error(
        message || "The server took too long to respond. Check your internet, home network, or VPN/Tailscale connection."
      )
    );
    err.name = "TimeoutError";
    err.isTimeout = true;
    return err;
  }
  function parseRetryAfterMs(res, fallbackMs = 0, maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS) {
    let raw = "";
    const cap = Number.isFinite(Number(maxDelayMs)) && Number(maxDelayMs) >= 0 ? Number(maxDelayMs) : DEFAULT_MAX_RETRY_DELAY_MS;
    if (res && res.headers) {
      if (typeof /** @type {Headers} */
      res.headers.get === "function") {
        const h = (
          /** @type {Headers} */
          res.headers
        );
        raw = h.get("retry-after") || h.get("Retry-After") || "";
      } else if (typeof res.headers === "object") {
        const obj = (
          /** @type {Record<string, unknown>} */
          res.headers
        );
        for (const key of Object.keys(obj)) {
          if (key.toLowerCase() === "retry-after") {
            raw = String(obj[key] == null ? "" : obj[key]);
            break;
          }
        }
      }
    }
    const text = String(raw || "").trim();
    const clampedFallback = Math.min(Math.max(0, Number(fallbackMs) || 0), cap);
    if (!text) return clampedFallback;
    if (/^\d+(\.\d+)?$/.test(text)) {
      return Math.min(Math.max(0, Math.round(Number(text) * 1e3)), cap);
    }
    const parsedDate = Date.parse(text);
    if (Number.isFinite(parsedDate)) {
      return Math.min(Math.max(0, parsedDate - Date.now()), cap);
    }
    return clampedFallback;
  }
  function abortableSleep(ms, signal, maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS) {
    if (signal && signal.aborted) {
      return Promise.reject(createAbortError("Sync cancelled."));
    }
    const cap = Number.isFinite(Number(maxDelayMs)) && Number(maxDelayMs) >= 0 ? Number(maxDelayMs) : DEFAULT_MAX_RETRY_DELAY_MS;
    const delay2 = Math.max(0, Math.min(Number(ms) || 0, cap));
    if (delay2 === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timerId = null;
      const onAbort = () => {
        if (timerId != null) {
          clearTimeout(timerId);
          timerId = null;
        }
        reject(createAbortError("Sync cancelled."));
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      timerId = setTimeout(() => {
        timerId = null;
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
        resolve();
      }, delay2);
    });
  }
  async function mapWithConcurrency(items, limit, worker, signal) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) return [];
    const concurrency = Math.max(1, Math.min(limit, list.length));
    const results = new Array(list.length);
    let nextIndex = 0;
    async function runWorker() {
      while (nextIndex < list.length) {
        if (signal && signal.aborted) {
          throw createAbortError("Sync cancelled.");
        }
        const idx = nextIndex++;
        results[idx] = await worker(list[idx], idx);
      }
    }
    const workers = [];
    for (let i = 0; i < concurrency; i++) {
      workers.push(runWorker());
    }
    await Promise.all(workers);
    return results;
  }
  function verifySameOrigin(res, baseUrl, label = "request") {
    if (!res || typeof res.url !== "string" || !res.url.trim()) return;
    let expectedOrigin;
    let actualOrigin;
    try {
      expectedOrigin = new URL(baseUrl).origin;
      actualOrigin = new URL(res.url).origin;
    } catch (_) {
      throw new Error(`Server ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Server redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
      );
    }
  }
  function createResponseTooLargeError(maxBytes) {
    const limitMb = (maxBytes / (1024 * 1024)).toFixed(maxBytes % (1024 * 1024) === 0 ? 0 : 1);
    const err = (
      /** @type {Error & { code: string }} */
      new Error(`Server response exceeded the ${limitMb} MB safety limit.`)
    );
    err.code = "RESPONSE_TOO_LARGE";
    return err;
  }
  async function readResponseTextWithLimit(res, maxBytes = DEFAULT_MAX_RESPONSE_BYTES, signal) {
    if (signal && signal.aborted) {
      throw createAbortError("Request aborted.");
    }
    if (!res) {
      return "";
    }
    const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Number(maxBytes) : DEFAULT_MAX_RESPONSE_BYTES;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      const chunks = [];
      let totalBytes = 0;
      try {
        while (true) {
          if (signal && signal.aborted) {
            try {
              await reader.cancel();
            } catch (_) {
            }
            throw createAbortError("Request aborted.");
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            const byteLen = value.byteLength != null ? value.byteLength : value.length || 0;
            totalBytes += byteLen;
            if (totalBytes > limit) {
              try {
                await reader.cancel();
              } catch (_) {
              }
              throw createResponseTooLargeError(limit);
            }
            chunks.push(decoder.decode(value, { stream: true }));
          }
        }
        chunks.push(decoder.decode());
        return chunks.join("");
      } catch (err) {
        if (isAbortError(err) || err && /** @type {{ code?: unknown }} */
        err.code === "RESPONSE_TOO_LARGE") {
          throw err;
        }
        if (signal && signal.aborted) {
          throw createAbortError("Request aborted.");
        }
        throw err;
      }
    }
    if (typeof res.text === "function") {
      const text = String(await res.text());
      if (utf8ByteLength(text) > limit) {
        throw createResponseTooLargeError(limit);
      }
      return text;
    }
    return "";
  }
  async function parseJsonSafe(res, signal, opts) {
    const options = opts && typeof opts === "object" ? opts : {};
    const nonServerError = options.nonServerError || "The server returned an unexpected response (not valid JSON). Check your server address.";
    const maxBytes = options.maxBytes != null ? options.maxBytes : DEFAULT_MAX_RESPONSE_BYTES;
    if (signal && signal.aborted) {
      throw createAbortError("Request aborted.");
    }
    if (!res) {
      throw new Error(nonServerError);
    }
    if (res.body && typeof res.body.getReader === "function" || typeof res.text === "function") {
      let rawText;
      try {
        rawText = await readResponseTextWithLimit(res, maxBytes, signal);
      } catch (err) {
        if (err && /** @type {{ code?: unknown }} */
        err.code === "RESPONSE_TOO_LARGE") {
          throw err;
        }
        if (isAbortError(err) || signal && signal.aborted) {
          throw isAbortError(err) ? err : createAbortError("Request aborted.");
        }
        throw new Error(nonServerError);
      }
      if (!rawText || !rawText.trim()) {
        throw new Error(nonServerError);
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error(nonServerError);
      }
    }
    if (typeof res.json === "function") {
      try {
        return await res.json();
      } catch (err) {
        if (isAbortError(err) || signal && signal.aborted) {
          throw isAbortError(err) ? err : createAbortError("Request aborted.");
        }
        throw new Error(nonServerError);
      }
    }
    throw new Error(nonServerError);
  }
  function formatHttpStatusError(serverName, status, action) {
    const name = serverName || "Server";
    if (status === 404) {
      return `${name} server couldn't find what we asked for (HTTP 404). Check your server address in Settings.`;
    }
    if (status === 429) {
      return `Your ${name} server is asking us to slow down (too many requests). Try again in a moment.`;
    }
    if (status === 500 || status === 502 || status === 503 || status === 504) {
      return `Your ${name} server is temporarily having trouble (HTTP ${status}). Try again in a moment.`;
    }
    return `${name} ${action || "request"} failed (HTTP ${status}).`;
  }
  function detectCorsError(err, url) {
    if (!err || typeof err !== "object") return "";
    const e = (
      /** @type {{ name?: unknown, message?: unknown }} */
      err
    );
    const msg = String(e.message || "");
    const isExplicitCors = /\bcors\b|access-control-allow-origin|cross-origin/i.test(msg);
    const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";
    const isFetchTypeError = e.name === "TypeError" && /failed to fetch|load failed|networkerror|network request failed/i.test(msg);
    if (!isExplicitCors && !(isBrowser && isFetchTypeError)) {
      return "";
    }
    let origin = "";
    try {
      origin = new URL(url).origin;
    } catch (_) {
      origin = String(url || "the server");
    }
    return `Could not connect to ${origin} \u2014 the request may have been blocked by CORS or network rules. Check that your server allows cross-origin requests (CORS headers); see docs/sources.md for setup details.`;
  }
  function isRedirectError(err) {
    if (!err || typeof err !== "object") return false;
    const e = (
      /** @type {{ message?: unknown, cause?: unknown }} */
      err
    );
    const msg = String(e.message || "");
    const causeMsg = e.cause && typeof e.cause === "object" ? String(
      /** @type {{ message?: unknown }} */
      e.cause.message || e.cause
    ) : e.cause ? String(e.cause) : "";
    return /redirect/i.test(`${msg} ${causeMsg}`);
  }
  async function safeFetch(fetchFn, url, options, externalSignal, consumeFn, opts) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    const timeoutMs = cfg.timeoutMs != null && Number.isFinite(Number(cfg.timeoutMs)) ? Number(cfg.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const serverName = cfg.serverName || "server";
    if (externalSignal && externalSignal.aborted) {
      throw createAbortError("Sync cancelled.");
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timedOut = false;
    let externallyAborted = false;
    let timerId = null;
    const onExternalAbort = () => {
      externallyAborted = true;
      if (controller) controller.abort();
    };
    if (externalSignal && typeof externalSignal.addEventListener === "function") {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    if (controller) {
      timerId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }
    const fetchOptions = (
      /** @type {RequestInit} */
      { ...options || {} }
    );
    if (fetchOptions.redirect === void 0) {
      fetchOptions.redirect = "error";
    }
    if (controller) {
      fetchOptions.signal = controller.signal;
    } else if (externalSignal) {
      fetchOptions.signal = externalSignal;
    }
    const mapAbortOrTimeout = (err) => {
      if (externallyAborted || externalSignal && externalSignal.aborted) {
        return createAbortError("Sync cancelled.");
      }
      if (timedOut) {
        return createTimeoutError(
          `${serverName} took too long to respond. Check your internet, home network, or VPN/Tailscale connection.`
        );
      }
      if (isAbortError(err)) {
        return createAbortError(
          err instanceof Error && err.message ? err.message : "Request aborted."
        );
      }
      return null;
    };
    try {
      let res;
      try {
        res = await fetchFn(url, fetchOptions);
      } catch (err) {
        const mapped = mapAbortOrTimeout(err);
        if (mapped) throw mapped;
        if (isRedirectError(err)) {
          throw new Error(
            cfg.redirectError || `${serverName} attempted an unexpected redirect. Check your server URL.`
          );
        }
        if (cfg.detectCors !== false) {
          const corsMsg = detectCorsError(err, url);
          if (corsMsg) throw new Error(corsMsg);
        }
        throw new Error(
          cfg.unreachableError || `Can't reach ${serverName}. Check the server address and your internet, home network, or VPN/Tailscale connection.`
        );
      }
      if (typeof consumeFn !== "function") {
        return res;
      }
      try {
        return await consumeFn(res, controller ? controller.signal : externalSignal);
      } catch (err) {
        const mapped = mapAbortOrTimeout(err);
        if (mapped) throw mapped;
        throw err;
      }
    } finally {
      if (timerId != null) {
        clearTimeout(timerId);
      }
      if (externalSignal && typeof externalSignal.removeEventListener === "function") {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }
  function redactError(err) {
    let raw = "";
    if (err instanceof Error) {
      raw = err.message || err.name || "Error";
    } else if (typeof err === "string") {
      raw = err;
    } else if (err != null) {
      try {
        raw = String(err);
      } catch (_) {
        raw = "Unknown error";
      }
    }
    if (!raw) return "";
    return raw.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+:[^/\s@]+@/g, "$1[REDACTED]@").replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]").replace(/\b(Authorization\s*:\s*)[^\r\n,;]+/gi, "$1[REDACTED]").replace(
      /\b(password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)\s*([=:])\s*(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      "$1$2[REDACTED]"
    ).replace(
      /([?&](?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)=)[^&#\s]+/gi,
      "$1[REDACTED]"
    );
  }

  // src/adapters/grimmory.js
  var BATCH_SIZE = 100;
  var EXPORT_CAP = 5e4;
  var PAGE_SIZE = 500;
  var BOOKS_PAGE_SIZE = 100;
  var MAX_PAGES = 500;
  var MAX_CONCURRENT_NOTES = 4;
  var MAX_TRANSIENT_RETRIES = 2;
  var BASE_RETRY_DELAY_MS = 250;
  var TOKEN_EXPIRY_SKEW_MS = 30 * 1e3;
  var NON_GRIMMORY_ERROR = "That address responded, but it doesn't look like a Grimmory server. Check the server URL.";
  var INSECURE_HTTP_ERROR = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var EMPTY_HINT = "In Readest, turn on Reading Sync (Settings \u2192 Integrations \u2192 Reading Sync \u2192 Grimmory) and push a highlight or note first. OPDS alone only downloads books.";
  var SHORT_DESCRIPTION = "Self-hosted ebook server (also supports Booklore & Readest Reading Sync).";
  var TRUST_NOTE = "Your password is never saved. Only a revocable sign-in session token is stored locally on this computer (outside your synced Logseq graph).";
  var QUICK_SETUP = {
    title: "Grimmory Quick Sign-In",
    urlPlaceholder: "https://books.example.com",
    usernamePlaceholder: "Your web login (not OPDS)",
    passwordPlaceholder: "Enter password",
    note: TRUST_NOTE,
    defaultKeepSignedIn: true,
    trustNote: TRUST_NOTE,
    fields: [
      {
        id: "url",
        label: "Server URL",
        type: "text",
        placeholder: "https://books.example.com",
        required: true
      },
      {
        id: "username",
        label: "Web Username",
        type: "text",
        placeholder: "Your web login (not OPDS)",
        required: true
      },
      {
        id: "password",
        label: "Web Password",
        type: "password",
        placeholder: "Enter password",
        required: true,
        secret: true
      }
    ]
  };
  function describeShape(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") {
      const keys = Object.keys(value).slice(0, 6);
      return `object{${keys.join(", ")}}`;
    }
    return typeof value;
  }
  function getSecurityWarnings(settings) {
    const s = settings || {};
    if (s.grimmoryEnabled === false) return "";
    if (model_default.isInsecureHttpUrl(s.grimmoryUrl)) {
      return "Warning: Your Grimmory server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }
  var tokenCache = /* @__PURE__ */ new Map();
  var refreshPromises = /* @__PURE__ */ new Map();
  var legacyPasswordHashes = /* @__PURE__ */ new Map();
  function getCacheKey(baseUrl, username) {
    return `${baseUrl}\0${username}`;
  }
  function clearTokenCache() {
    tokenCache.clear();
    refreshPromises.clear();
    legacyPasswordHashes.clear();
  }
  function onSettingsChanged() {
    clearTokenCache();
  }
  function createSessionExpiredError(message) {
    const err = new Error(
      message || "Your Grimmory session expired. Sign in again from the Library Server tab."
    );
    err.code = "SESSION_EXPIRED";
    err.isAuthError = true;
    return err;
  }
  function parseShelfFilter(raw) {
    if (raw == null) return [];
    return String(raw).split(",").map((part) => model_default.cleanText(part).toLowerCase()).filter(Boolean);
  }
  function extractBookLabels(bookObj) {
    const labels = [];
    const pushValue = (val) => {
      if (val == null) return;
      if (Array.isArray(val)) {
        for (const item of val) pushValue(item);
        return;
      }
      if (typeof val === "object") {
        const candidate = val.name || val.title || val.label || val.slug || "";
        const cleaned2 = model_default.cleanText(candidate).toLowerCase();
        if (cleaned2) labels.push(cleaned2);
        return;
      }
      const cleaned = model_default.cleanText(val).toLowerCase();
      if (cleaned) labels.push(cleaned);
    };
    const sources = [];
    if (bookObj && typeof bookObj === "object") {
      sources.push(bookObj);
      if (bookObj.metadata && typeof bookObj.metadata === "object" && !Array.isArray(bookObj.metadata)) {
        sources.push(bookObj.metadata);
      }
    }
    for (const src of sources) {
      pushValue(src.shelves);
      pushValue(src.tags);
      pushValue(src.collections);
      pushValue(src.categories);
    }
    return labels;
  }
  function bookMatchesShelfFilter(bookObj, shelfFilter) {
    if (!Array.isArray(shelfFilter) || shelfFilter.length === 0) return true;
    const labels = extractBookLabels(bookObj);
    if (labels.length === 0) return false;
    return shelfFilter.some(
      (token) => labels.some((label) => label === token || label.includes(token))
    );
  }
  function parseTimestampMs(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function getEntryTimestampMs(entry) {
    if (!entry) return NaN;
    const updated = parseTimestampMs(entry.updatedAt);
    if (Number.isFinite(updated)) return updated;
    return parseTimestampMs(entry.createdAt);
  }
  function isTimeoutOrInternalAbort(err, externalSignal) {
    if (externalSignal && externalSignal.aborted) return false;
    return Boolean(err && (err.isTimeout || err.name === "TimeoutError" || isAbortError(err)));
  }
  function assertSecureTransport(cfg) {
    if (cfg && model_default.isInsecureHttpUrl(cfg.baseUrl) && cfg.allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR);
    }
  }
  function getConfig(settings, session) {
    const s = settings || {};
    const sess = session && typeof session === "object" ? session : null;
    const baseUrl = model_default.normalizeBaseUrl(s.grimmoryUrl || sess && sess.baseUrl || "");
    const username = model_default.cleanText(s.grimmoryUsername || sess && sess.username || "");
    const password = s.grimmoryPassword != null ? String(s.grimmoryPassword) : "";
    const includeBookmarks = Boolean(s.grimmoryIncludeBookmarks);
    const includeBookNotes = Boolean(s.grimmoryIncludeBookNotes);
    const shelfFilter = parseShelfFilter(s.grimmoryShelfFilter);
    const allowInsecureHttp = s.allowInsecureHttp === true;
    return {
      enabled: s.grimmoryEnabled !== false,
      baseUrl,
      username,
      password,
      includeBookmarks,
      includeBookNotes,
      shelfFilter,
      allowInsecureHttp
    };
  }
  function hasUsableSession(session) {
    return Boolean(session && typeof session === "object" && (session.refreshToken || session.accessToken));
  }
  function isConfigured(settings, session) {
    try {
      const cfg = getConfig(settings, session);
      if (!cfg.enabled || !cfg.baseUrl) return false;
      return Boolean(hasUsableSession(session) || cfg.username && cfg.password);
    } catch (_) {
      return false;
    }
  }
  function computeExpiresAt(tokenData) {
    const raw = tokenData != null ? tokenData.expires != null ? tokenData.expires : tokenData.expiresAt : NaN;
    const expires = Number(raw);
    if (Number.isFinite(expires) && expires > 0) {
      if (expires > 1e12) return expires;
      if (expires > 1e9) return expires * 1e3;
      return Date.now() + expires * 1e3;
    }
    return Date.now() + 10 * 60 * 1e3;
  }
  function getSessionExpiryMs(session) {
    if (!session || typeof session !== "object") return 0;
    const raw = session.expiresAt != null ? session.expiresAt : session.expires;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    if (num > 1e12) return num;
    if (num > 1e9) return num * 1e3;
    return 0;
  }
  function normalizeSession(baseUrl, username, rawSession) {
    if (!rawSession || typeof rawSession !== "object") return null;
    const accessToken = rawSession.accessToken ? String(rawSession.accessToken) : "";
    const refreshToken2 = rawSession.refreshToken ? String(rawSession.refreshToken) : "";
    if (!accessToken && !refreshToken2) return null;
    return {
      baseUrl,
      username,
      accessToken,
      refreshToken: refreshToken2,
      expires: getSessionExpiryMs(rawSession)
    };
  }
  function isSessionFresh(session) {
    if (!session || !session.accessToken) return false;
    const expiresMs = getSessionExpiryMs(session);
    return expiresMs - TOKEN_EXPIRY_SKEW_MS > Date.now();
  }
  function seedSessionCache(cfg, providedSession) {
    const key = getCacheKey(cfg.baseUrl, cfg.username);
    if (cfg.password) {
      const nextHash = model_default.stableHash(cfg.password);
      const prevHash = legacyPasswordHashes.get(key);
      if (prevHash !== void 0 && prevHash !== nextHash) {
        tokenCache.delete(key);
        refreshPromises.delete(key);
      }
      legacyPasswordHashes.set(key, nextHash);
    }
    const incoming = normalizeSession(cfg.baseUrl, cfg.username, providedSession);
    if (!incoming) return tokenCache.get(key) || null;
    const cached = tokenCache.get(key);
    if (!cached) {
      tokenCache.set(key, incoming);
      return incoming;
    }
    const incomingExp = getSessionExpiryMs(incoming);
    const cachedExp = getSessionExpiryMs(cached);
    if (!cached.refreshToken && incoming.refreshToken || incomingExp > cachedExp) {
      tokenCache.set(key, incoming);
      return incoming;
    }
    return cached;
  }
  function parseGrimmoryJson(res, signal) {
    return parseJsonSafe(res, signal, {
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      nonServerError: NON_GRIMMORY_ERROR
    });
  }
  function grimmoryFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "Grimmory",
      redirectError: "Grimmory server attempted an unexpected redirect. Check your server URL.",
      unreachableError: "Can't reach your Grimmory server. Check the server address and your internet, home network, or VPN/Tailscale connection."
    });
  }
  function pushWarning(warnings, logger, message, err) {
    if (Array.isArray(warnings)) {
      warnings.push(message);
    }
    if (logger && typeof logger.warn === "function") {
      if (err !== void 0) {
        logger.warn(message, redactError(err));
      } else {
        logger.warn(message);
      }
    }
  }
  async function login(fetchFn, cfg, signal, passwordOverride) {
    assertSecureTransport(cfg);
    const pw = passwordOverride !== void 0 ? String(passwordOverride) : cfg.password;
    const data = await grimmoryFetch(
      fetchFn,
      `${cfg.baseUrl}/api/v1/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: cfg.username, password: pw }),
        redirect: "error"
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, cfg.baseUrl, "sign-in");
        if (res.status === 401 || res.status === 403) {
          throw new Error("Sign-in failed. Use your Grimmory web login (not your OPDS username/password).");
        }
        if (!res.ok) {
          throw new Error(formatHttpStatusError("Grimmory", res.status, "sign-in"));
        }
        return parseGrimmoryJson(res, reqSignal);
      }
    );
    if (!data || typeof data !== "object" || !data.accessToken) {
      throw new Error(NON_GRIMMORY_ERROR);
    }
    const session = {
      baseUrl: cfg.baseUrl,
      username: cfg.username,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || "",
      expires: computeExpiresAt(data)
    };
    const key = getCacheKey(cfg.baseUrl, cfg.username);
    tokenCache.set(key, session);
    if (passwordOverride === void 0 && cfg.password) {
      legacyPasswordHashes.set(key, model_default.stableHash(cfg.password));
    }
    return { ...session };
  }
  async function signIn(ctx = {}) {
    try {
      const fetchFn = ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
      if (!fetchFn) {
        return { ok: false, session: null, error: "No fetch implementation available for Grimmory adapter." };
      }
      const settings = ctx.settings || {};
      const baseUrl = model_default.normalizeBaseUrl(ctx.url != null ? ctx.url : settings.grimmoryUrl || "");
      const username = model_default.cleanText(ctx.username != null ? ctx.username : settings.grimmoryUsername || "");
      let pw = ctx.password != null ? String(ctx.password) : "";
      if (!baseUrl || !username || !pw) {
        pw = "";
        return {
          ok: false,
          session: null,
          error: "Grimmory server URL, username, and password are required."
        };
      }
      const cfg = {
        enabled: true,
        baseUrl,
        username,
        password: "",
        allowInsecureHttp: settings.allowInsecureHttp === true
      };
      const session = await login(fetchFn, cfg, ctx.signal, pw);
      pw = "";
      legacyPasswordHashes.delete(getCacheKey(baseUrl, username));
      return {
        ok: true,
        session,
        info: {
          baseUrl,
          username,
          insecureHttp: model_default.isInsecureHttpUrl(baseUrl)
        }
      };
    } catch (err) {
      return {
        ok: false,
        session: null,
        error: err && err.message ? err.message : "Grimmory sign-in failed."
      };
    }
  }
  function signOut(ctx = {}) {
    try {
      const settings = ctx.settings || {};
      const session = ctx.session && typeof ctx.session === "object" ? ctx.session : null;
      const baseUrl = model_default.normalizeBaseUrl(settings.grimmoryUrl || session && session.baseUrl || "");
      const username = model_default.cleanText(settings.grimmoryUsername || session && session.username || "");
      if (baseUrl || username) {
        const key = getCacheKey(baseUrl, username);
        tokenCache.delete(key);
        refreshPromises.delete(key);
        legacyPasswordHashes.delete(key);
        return;
      }
    } catch (_) {
    }
    clearTokenCache();
  }
  async function refreshToken(fetchFn, cfg, currentRefreshToken, signal, authCtx) {
    assertSecureTransport(cfg);
    if (!currentRefreshToken) {
      return { ok: false, expired: true, status: 401 };
    }
    const result = await grimmoryFetch(
      fetchFn,
      `${cfg.baseUrl}/api/v1/auth/refresh`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: currentRefreshToken }),
        redirect: "error"
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, cfg.baseUrl, "token refresh");
        if (res.status === 401 || res.status === 403) {
          return { ok: false, expired: true, status: res.status };
        }
        if (!res.ok) {
          return { ok: false, expired: false, status: res.status };
        }
        try {
          const data2 = await parseGrimmoryJson(res, reqSignal);
          return { ok: true, data: data2 };
        } catch (err) {
          if (isAbortError(err) || reqSignal && reqSignal.aborted) {
            throw err;
          }
          return { ok: false, expired: false, status: res.status };
        }
      }
    );
    if (!result || !result.ok) {
      return result || { ok: false, expired: false, status: 0 };
    }
    const data = result.data;
    if (!data || !data.accessToken) {
      return { ok: false, expired: false, status: 200 };
    }
    const nextSession = {
      baseUrl: cfg.baseUrl,
      username: cfg.username,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || currentRefreshToken,
      expires: computeExpiresAt(data)
    };
    const key = getCacheKey(cfg.baseUrl, cfg.username);
    tokenCache.set(key, nextSession);
    if (authCtx && typeof authCtx.onSessionUpdated === "function") {
      try {
        await authCtx.onSessionUpdated({ ...nextSession });
      } catch (_) {
      }
    }
    return { ok: true, session: { ...nextSession } };
  }
  async function ensureSession(fetchFn, cfg, forceRefresh = false, signal, authCtx, failedAccessToken = "") {
    const key = getCacheKey(cfg.baseUrl, cfg.username);
    const cached = seedSessionCache(cfg, authCtx && authCtx.session);
    if (!forceRefresh && isSessionFresh(cached)) {
      return { ...cached };
    }
    if (forceRefresh && failedAccessToken && cached && cached.accessToken && cached.accessToken !== failedAccessToken && isSessionFresh(cached)) {
      return { ...cached };
    }
    if (refreshPromises.has(key)) {
      return refreshPromises.get(key);
    }
    const promise = (async () => {
      try {
        const current = tokenCache.get(key) || cached;
        if (current && current.refreshToken) {
          const outcome = await refreshToken(fetchFn, cfg, current.refreshToken, signal, authCtx);
          if (outcome && outcome.ok && outcome.session) {
            return outcome.session;
          }
          if (!cfg.password) {
            if (outcome && outcome.expired) {
              throw createSessionExpiredError();
            }
            if (outcome && outcome.status) {
              throw new Error(formatHttpStatusError("Grimmory", outcome.status, "token refresh"));
            }
            throw createSessionExpiredError();
          }
        }
        if (cfg.password) {
          return await login(fetchFn, cfg, signal);
        }
        throw createSessionExpiredError();
      } catch (err) {
        if (err && typeof err === "object") {
          err.isAuthError = true;
        }
        throw err;
      }
    })();
    refreshPromises.set(key, promise);
    try {
      return await promise;
    } finally {
      if (refreshPromises.get(key) === promise) {
        refreshPromises.delete(key);
      }
    }
  }
  async function authFetch(fetchFn, cfg, path, options = {}, signal, consumeFn, authCtx) {
    let session = await ensureSession(fetchFn, cfg, false, signal, authCtx);
    const buildHeaders = (tok) => ({
      Accept: "application/json",
      ...options.headers || {},
      Authorization: `Bearer ${tok}`
    });
    const runAttempt = (tok, transientAttempt2) => grimmoryFetch(
      fetchFn,
      `${cfg.baseUrl}${path}`,
      {
        ...options,
        redirect: "error",
        headers: buildHeaders(tok)
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, cfg.baseUrl, "the request");
        if (res.status === 401) {
          return { needsAuthRetry: true };
        }
        if (res.status === 403) {
          throw new Error(
            "Grimmory rejected the request. Check that your account is active and uses your web login (not OPDS)."
          );
        }
        if (RETRYABLE_STATUSES.has(res.status) && transientAttempt2 < MAX_TRANSIENT_RETRIES) {
          const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt2);
          return {
            needsTransientRetry: true,
            retryDelayMs: parseRetryAfterMs(res, backoffMs)
          };
        }
        if (!res.ok) {
          throw new Error(formatHttpStatusError("Grimmory", res.status, "request"));
        }
        if (typeof consumeFn === "function") {
          return { needsAuthRetry: false, needsTransientRetry: false, value: await consumeFn(res, reqSignal) };
        }
        return { needsAuthRetry: false, needsTransientRetry: false, value: res };
      }
    );
    let authRefreshed = false;
    let transientAttempt = 0;
    while (true) {
      const outcome = await runAttempt(session.accessToken, transientAttempt);
      if (outcome.needsAuthRetry) {
        if (authRefreshed) {
          throw new Error(
            "Grimmory rejected the request. Check that your account is active and uses your web login (not OPDS)."
          );
        }
        authRefreshed = true;
        session = await ensureSession(fetchFn, cfg, true, signal, authCtx, session.accessToken);
        continue;
      }
      if (outcome.needsTransientRetry) {
        transientAttempt++;
        await abortableSleep(outcome.retryDelayMs, signal);
        continue;
      }
      return outcome.value;
    }
  }
  async function fetchBookMetadataMap(fetchFn, cfg, bookIds, logger, signal, authCtx, warnings) {
    const map = /* @__PURE__ */ new Map();
    const uniqueIds = Array.from(
      new Set(
        bookIds.map((id) => id == null ? "" : String(id).trim()).filter((id) => id.length > 0)
      )
    );
    for (let i = 0; i < uniqueIds.length; i += BATCH_SIZE) {
      const chunk = uniqueIds.slice(i, i + BATCH_SIZE).map((id) => encodeURIComponent(id));
      try {
        const books = await authFetch(
          fetchFn,
          cfg,
          `/api/v1/books/batch?ids=${chunk.join(",")}`,
          { method: "GET" },
          signal,
          parseGrimmoryJson,
          authCtx
        );
        if (Array.isArray(books)) {
          for (const b of books) {
            if (b && b.id != null) {
              map.set(String(b.id), b);
            }
          }
        } else {
          pushWarning(
            warnings,
            logger,
            `Grimmory API response drift on /api/v1/books/batch: expected array, got ${describeShape(books)}.`
          );
        }
      } catch (err) {
        if (isAbortError(err) || err && err.isAuthError) throw err;
        pushWarning(
          warnings,
          logger,
          "Grimmory batch metadata fetch failed; falling back to entry bookTitle.",
          err
        );
      }
    }
    return map;
  }
  async function fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal, authCtx, warnings) {
    const all = [];
    let completedNormally = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/notebook?page=${page}&size=${PAGE_SIZE}&${typesQs}&sort=asc`,
        { method: "GET" },
        signal,
        parseGrimmoryJson,
        authCtx
      );
      const items = Array.isArray(data) ? data : data && typeof data === "object" ? Array.isArray(data.content) ? data.content : Array.isArray(data.items) ? data.items : Array.isArray(data.entries) ? data.entries : null : null;
      if (!items) {
        throw new Error(
          `${NON_GRIMMORY_ERROR} (Unexpected response shape on /api/v1/notebook: expected array or content/items/entries array, got ${describeShape(data)}.)`
        );
      }
      if (items.length === 0) {
        completedNormally = true;
        break;
      }
      for (const item of items) {
        all.push(item);
      }
      const isPageObject = !Array.isArray(data) && Boolean(data) && typeof data === "object";
      if (!isPageObject) {
        completedNormally = true;
        break;
      }
      if (typeof data.last === "boolean") {
        if (data.last) {
          completedNormally = true;
          break;
        }
        if (typeof data.totalPages === "number" && Number.isFinite(data.totalPages) && page + 1 >= data.totalPages) {
          completedNormally = true;
          break;
        }
      } else if (typeof data.totalPages === "number" && Number.isFinite(data.totalPages)) {
        if (page + 1 >= data.totalPages) {
          completedNormally = true;
          break;
        }
      } else if (items.length < PAGE_SIZE) {
        completedNormally = true;
        break;
      }
    }
    if (!completedNormally) {
      pushWarning(
        warnings,
        logger,
        `Grimmory notebook pagination reached the maximum page limit (${MAX_PAGES}); results may be incomplete.`
      );
    }
    return all;
  }
  async function fetchNotebookEntries(fetchFn, cfg, typesQs, logger, signal, authCtx, warnings) {
    let exported;
    try {
      exported = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/notebook/export?${typesQs}&sort=asc`,
        { method: "GET" },
        signal,
        parseGrimmoryJson,
        authCtx
      );
    } catch (err) {
      if (isTimeoutOrInternalAbort(err, signal) && !(err && err.isAuthError)) {
        if (logger && typeof logger.warn === "function") {
          logger.warn(
            "Grimmory /api/v1/notebook/export timed out; falling back to paginated /api/v1/notebook",
            redactError(err)
          );
        }
        return fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal, authCtx, warnings);
      }
      throw err;
    }
    const entries = Array.isArray(exported) ? exported : exported && typeof exported === "object" && Array.isArray(exported.content) ? exported.content : null;
    if (!entries) {
      throw new Error(
        `${NON_GRIMMORY_ERROR} (Unexpected response shape on /api/v1/notebook/export: expected array or { content: [] }, got ${describeShape(exported)}.)`
      );
    }
    if (entries.length >= EXPORT_CAP) {
      return fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal, authCtx, warnings);
    }
    return entries;
  }
  async function fetchAllBooksForNotes(fetchFn, cfg, metaMap, logger, signal, authCtx, warnings) {
    const extraIds = [];
    const seenIds = /* @__PURE__ */ new Set();
    try {
      let completedNormally = false;
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await authFetch(
          fetchFn,
          cfg,
          `/api/v1/books?page=${page}&size=${BOOKS_PAGE_SIZE}`,
          { method: "GET" },
          signal,
          parseGrimmoryJson,
          authCtx
        );
        const isPageObject = !Array.isArray(data) && Boolean(data) && typeof data === "object";
        const list = Array.isArray(data) ? data : isPageObject && Array.isArray(data.content) ? data.content : null;
        if (!list) {
          pushWarning(
            warnings,
            logger,
            `Grimmory API response drift on /api/v1/books: expected array or { content: [] }, got ${describeShape(data)}.`
          );
          completedNormally = true;
          break;
        }
        if (list.length === 0) {
          completedNormally = true;
          break;
        }
        let addedNew = 0;
        for (const b of list) {
          if (b && b.id != null) {
            const key = String(b.id);
            if (!seenIds.has(key)) {
              seenIds.add(key);
              extraIds.push(key);
              addedNew++;
            }
            if (!metaMap.has(key)) {
              metaMap.set(key, b);
            }
          }
        }
        if (!isPageObject) {
          completedNormally = true;
          break;
        }
        if (data.last === true) {
          completedNormally = true;
          break;
        }
        if (typeof data.totalPages === "number" && Number.isFinite(data.totalPages) && page + 1 >= data.totalPages) {
          completedNormally = true;
          break;
        }
        if (addedNew === 0) {
          completedNormally = true;
          break;
        }
        if (typeof data.last !== "boolean" && typeof data.totalPages !== "number" && list.length < BOOKS_PAGE_SIZE) {
          completedNormally = true;
          break;
        }
      }
      if (!completedNormally) {
        pushWarning(
          warnings,
          logger,
          `Grimmory books pagination reached the maximum page limit (${MAX_PAGES}); book notes may be incomplete.`
        );
      }
    } catch (err) {
      if (isAbortError(err) || err && err.isAuthError) throw err;
      pushWarning(
        warnings,
        logger,
        "Grimmory books list fetch failed while loading book notes.",
        err
      );
    }
    return extraIds;
  }
  function buildBookRecord(cfg, bookKey, metaMap, fallbackTitle) {
    const bookObj = metaMap.has(bookKey) ? metaMap.get(bookKey) || {} : {};
    const hasFullMetadata = Boolean(
      bookObj && bookObj.metadata && typeof bookObj.metadata === "object" && !Array.isArray(bookObj.metadata)
    );
    const meta = hasFullMetadata ? bookObj.metadata : {};
    const title = model_default.cleanText(meta.title || bookObj.title || fallbackTitle) || `Book ${bookKey}`;
    const preferredUrl = cfg.baseUrl ? `${cfg.baseUrl}/book/${encodeURIComponent(bookKey)}` : model_default.sanitizeExternalUrl(meta.externalUrl);
    return model_default.normalizeBook({
      sourceId: "grimmory",
      externalBookId: `grimmory:book:${bookKey}`,
      title,
      subtitle: meta.subtitle,
      authors: meta.authors,
      publishedDate: meta.publishedDate,
      publisher: meta.publisher,
      isbn13: meta.isbn13,
      isbn10: meta.isbn10,
      externalUrl: preferredUrl,
      hasFullMetadata
    });
  }
  async function fetchBookNotesForBook(fetchFn, cfg, bookKey, logger, signal, authCtx) {
    try {
      const data = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/book-notes/book/${encodeURIComponent(bookKey)}`,
        { method: "GET" },
        signal,
        parseGrimmoryJson,
        authCtx
      );
      return Array.isArray(data) ? data : data && Array.isArray(data.content) ? data.content : [];
    } catch (err) {
      if (isAbortError(err) || err && err.isAuthError) throw err;
      if (logger && typeof logger.warn === "function") {
        logger.warn(`Grimmory book notes fetch failed for book ${bookKey}`, redactError(err));
      }
      return [];
    }
  }
  async function fetchPayloads(ctx = {}) {
    const fetchFn = ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fetchFn) {
      throw new Error("No fetch implementation available for Grimmory adapter.");
    }
    const cfg = getConfig(ctx.settings, ctx.session);
    const authCtx = {
      session: ctx.session,
      onSessionUpdated: ctx.onSessionUpdated
    };
    const cachedSession = cfg.baseUrl ? seedSessionCache(cfg, ctx.session) : null;
    if (!cfg.baseUrl || !hasUsableSession(cachedSession) && !(cfg.username && cfg.password)) {
      throw new Error("Grimmory sign-in required. Sign in from the Library Server tab.");
    }
    assertSecureTransport(cfg);
    const signal = ctx.signal;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySinceFilter = !fullResync && Number.isFinite(sinceMs);
    const warnings = [];
    const types = ["HIGHLIGHT", "NOTE"];
    if (cfg.includeBookmarks) {
      types.push("BOOKMARK");
    }
    const typesQs = types.map((t) => `types=${encodeURIComponent(t)}`).join("&");
    const rawEntries = await fetchNotebookEntries(fetchFn, cfg, typesQs, ctx.logger, signal, authCtx, warnings);
    if ((!Array.isArray(rawEntries) || rawEntries.length === 0) && !cfg.includeBookNotes) {
      if (returnEnvelope) {
        const nextCursor = applySinceFilter ? new Date(sinceMs).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
        return { payloads: [], nextCursor, warnings };
      }
      return [];
    }
    const activeEntries = rawEntries.filter(
      (raw) => raw && raw.id != null && raw.bookId != null && raw.deleted !== true && !raw.deletedAt
    );
    const bookIds = activeEntries.map((e) => e.bookId);
    const metaMap = await fetchBookMetadataMap(fetchFn, cfg, bookIds, ctx.logger, signal, authCtx, warnings);
    const grouped = /* @__PURE__ */ new Map();
    const seenBookKeys = /* @__PURE__ */ new Set();
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;
    const recordTimestamp = (entry) => {
      const ts = getEntryTimestampMs(entry);
      if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
        maxTimestampMs = ts;
      }
    };
    const matchesSince = (entry) => {
      if (!applySinceFilter) return true;
      const ts = getEntryTimestampMs(entry);
      return Number.isFinite(ts) ? ts >= sinceMs : true;
    };
    const matchesShelf = (bookKey) => cfg.shelfFilter.length === 0 || bookMatchesShelfFilter(metaMap.get(bookKey), cfg.shelfFilter);
    for (const raw of activeEntries) {
      const entryType = model_default.cleanText(raw.type).toUpperCase() || "HIGHLIGHT";
      const bookKey = String(raw.bookId);
      seenBookKeys.add(bookKey);
      const cleanedText = model_default.cleanText(raw.text);
      let cleanedNote = model_default.cleanText(raw.note);
      if (entryType === "NOTE" && cleanedNote && cleanedText && cleanedNote === cleanedText) {
        cleanedNote = "";
      }
      const normalizedEntry = model_default.normalizeEntry({
        sourceId: "grimmory",
        syncId: `grimmory:${entryType}:${raw.id}`,
        entryType,
        text: raw.text,
        note: cleanedNote,
        locator: raw.chapterTitle,
        color: raw.color,
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt
      });
      if (!(normalizedEntry.text || normalizedEntry.note || normalizedEntry.entryType === "BOOKMARK")) {
        continue;
      }
      sawAnyEntry = true;
      recordTimestamp(normalizedEntry);
      if (!matchesShelf(bookKey) || !matchesSince(normalizedEntry)) {
        continue;
      }
      if (!grouped.has(bookKey)) {
        grouped.set(bookKey, {
          book: buildBookRecord(cfg, bookKey, metaMap, raw.bookTitle),
          entries: []
        });
      }
      grouped.get(bookKey).entries.push(normalizedEntry);
    }
    if (cfg.includeBookNotes) {
      const extraBookIds = await fetchAllBooksForNotes(fetchFn, cfg, metaMap, ctx.logger, signal, authCtx, warnings);
      for (const id of extraBookIds) {
        seenBookKeys.add(id);
      }
      const targetBookKeys = Array.from(seenBookKeys).filter((bookKey) => matchesShelf(bookKey));
      const notesResults = await mapWithConcurrency(
        targetBookKeys,
        MAX_CONCURRENT_NOTES,
        async (bookKey) => ({
          bookKey,
          notes: await fetchBookNotesForBook(fetchFn, cfg, bookKey, ctx.logger, signal, authCtx)
        }),
        signal
      );
      for (const { bookKey, notes } of notesResults) {
        for (const note of notes) {
          if (!note || note.id == null || note.deleted === true || Boolean(note.deletedAt)) continue;
          const noteContent = note.content || note.note || "";
          const normalizedNote = model_default.normalizeEntry({
            sourceId: "grimmory",
            syncId: `grimmory:BOOK_NOTE:${note.id}`,
            entryType: "NOTE",
            text: "",
            note: noteContent,
            locator: note.title || "Notebook",
            createdAt: note.createdAt,
            updatedAt: note.updatedAt
          });
          if (!normalizedNote.note) continue;
          sawAnyEntry = true;
          recordTimestamp(normalizedNote);
          if (!matchesSince(normalizedNote)) continue;
          if (!grouped.has(bookKey)) {
            grouped.set(bookKey, {
              book: buildBookRecord(cfg, bookKey, metaMap, ""),
              entries: []
            });
          }
          grouped.get(bookKey).entries.push(normalizedNote);
        }
      }
    }
    const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxTimestampMs) ? new Date(maxTimestampMs).toISOString() : sawAnyEntry || !applySinceFilter ? (/* @__PURE__ */ new Date()).toISOString() : new Date(sinceMs).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  async function testConnection(ctx = {}) {
    const fetchFn = ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fetchFn) {
      throw new Error("No fetch implementation available for Grimmory adapter.");
    }
    const cfg = getConfig(ctx.settings, ctx.session);
    const authCtx = {
      session: ctx.session,
      onSessionUpdated: ctx.onSessionUpdated
    };
    const cachedSession = cfg.baseUrl ? seedSessionCache(cfg, ctx.session) : null;
    if (!cfg.baseUrl || !hasUsableSession(cachedSession) && !(cfg.username && cfg.password)) {
      throw new Error("Grimmory sign-in required. Sign in from the Library Server tab.");
    }
    assertSecureTransport(cfg);
    const signal = ctx.signal;
    const types = ["HIGHLIGHT", "NOTE"];
    if (cfg.includeBookmarks) {
      types.push("BOOKMARK");
    }
    const typesQs = types.map((t) => `types=${encodeURIComponent(t)}`).join("&");
    const countData = await authFetch(
      fetchFn,
      cfg,
      `/api/v1/notebook?page=0&size=1&${typesQs}`,
      { method: "GET" },
      signal,
      parseGrimmoryJson,
      authCtx
    );
    const entryCount = Array.isArray(countData) ? countData.length : countData && typeof countData.totalElements === "number" ? countData.totalElements : countData && Array.isArray(countData.content) ? countData.content.length : 0;
    const booksData = await authFetch(
      fetchFn,
      cfg,
      "/api/v1/notebook/books",
      { method: "GET" },
      signal,
      parseGrimmoryJson,
      authCtx
    );
    const bookCount = Array.isArray(booksData) ? booksData.length : booksData && typeof booksData.totalElements === "number" ? booksData.totalElements : booksData && Array.isArray(booksData.content) ? booksData.content.length : 0;
    return {
      ok: true,
      bookCount,
      entryCount,
      insecureHttp: model_default.isInsecureHttpUrl(cfg.baseUrl)
    };
  }
  function getSettingsSchema() {
    return [
      {
        key: "grimmoryHeading",
        type: "heading",
        title: "Grimmory Server",
        default: null,
        description: "Connect to your self-hosted Grimmory server (e.g., https://books.example.com). Sign in from the Library Server tab \u2014 your password is never saved."
      },
      {
        key: "grimmoryEnabled",
        type: "boolean",
        default: false,
        title: "Enable Grimmory sync",
        description: "When enabled, Grimmory highlights and notes are synced automatically and on demand."
      },
      {
        key: "grimmoryUrl",
        type: "string",
        default: "",
        title: "Grimmory server URL",
        description: "The web address of your Grimmory library (e.g., https://books.example.com). You can also set this when signing in from the Library Server tab."
      },
      {
        key: "grimmoryUsername",
        type: "string",
        default: "",
        title: "Grimmory username",
        description: "The username you use to sign in to Grimmory in a web browser (not your OPDS e-reader download login). Manage your session in the Library Server tab."
      },
      {
        key: "grimmoryIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Grimmory",
        description: "When enabled, plain bookmarks are also synced alongside highlights and notes."
      },
      {
        key: "grimmoryIncludeBookNotes",
        type: "boolean",
        default: false,
        title: "Include general book notes from Grimmory",
        description: "When enabled, also syncs book-level notebook entries alongside highlights and reading notes."
      },
      {
        key: "grimmoryShelfFilter",
        type: "string",
        default: "",
        title: "Limit to shelves / tags (optional)",
        description: "Only sync books belonging to these Grimmory shelves or tags (comma-separated). Leave blank to sync all books."
      }
    ];
  }
  var adapter = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    authType: "login-refresh",
    apiVersionTested: "v1",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION,
    quickSetup: QUICK_SETUP,
    emptyHint: EMPTY_HINT,
    isConfigured,
    getSecurityWarnings,
    signIn,
    signOut,
    fetch: fetchPayloads,
    testConnection,
    getSettingsSchema,
    onSettingsChanged,
    clearTokenCache
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter);
  }

  // src/adapters/readwise.js
  var BASE_URL = "https://readwise.io";
  var MAX_PAGES2 = 500;
  var MAX_TRANSIENT_RETRIES2 = 2;
  var BASE_RETRY_DELAY_MS2 = 250;
  var SHORT_DESCRIPTION2 = "Official Readwise API (syncs Kindle, Kobo, Apple Books, Libby & web highlights).";
  var EMPTY_HINT2 = "Add highlights in Readwise (or connect Kindle, Kobo, Apple Books, or Libby in Readwise) and sync again.";
  var INSECURE_HTTP_ERROR2 = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var QUICK_SETUP2 = {
    title: "Connect Readwise",
    defaultKeepSignedIn: true,
    trustNote: "Your Readwise access token is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime at readwise.io/access_token.",
    fields: [
      {
        id: "apiToken",
        label: "Readwise Access Token",
        type: "password",
        placeholder: "Paste token from readwise.io/access_token",
        required: true,
        secret: true
      }
    ]
  };
  function describeShape2(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") {
      const keys = Object.keys(value).slice(0, 6);
      return `object{${keys.join(", ")}}`;
    }
    return typeof value;
  }
  function assertSecureTransport2(baseUrl, allowInsecureHttp) {
    if (model_default.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR2);
    }
  }
  function parseReadwiseJson(res, signal) {
    return parseJsonSafe(res, signal, {
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      nonServerError: "Readwise sent back a response Reading Sync couldn't read. Check your connection and try again."
    });
  }
  function readwiseFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "Readwise",
      redirectError: "Readwise attempted an unexpected redirect.",
      unreachableError: "Can't reach Readwise. Check your internet connection."
    });
  }
  async function requestWithRetry(fetchFn, baseUrl, allowInsecureHttp, path, token, signal, consumeFn) {
    assertSecureTransport2(baseUrl, allowInsecureHttp);
    let transientAttempt = 0;
    while (true) {
      const outcome = await readwiseFetch(
        fetchFn,
        `${baseUrl}${path}`,
        {
          method: "GET",
          redirect: "error",
          headers: {
            Accept: "application/json",
            Authorization: `Token ${token}`
          }
        },
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES2) {
            const backoffMs = BASE_RETRY_DELAY_MS2 * Math.pow(2, transientAttempt);
            return { needsRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 401 || res.status === 403) {
            const err = new Error("Readwise rejected your access token. Check it at readwise.io/access_token.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (res.status === 204 && typeof consumeFn !== "function") {
            return { needsRetry: false, value: res };
          }
          if (!res.ok) {
            throw new Error(formatHttpStatusError("Readwise", res.status, "request"));
          }
          const value = typeof consumeFn === "function" ? await consumeFn(res, reqSignal) : res;
          return { needsRetry: false, value };
        }
      );
      if (outcome.needsRetry) {
        transientAttempt++;
        await abortableSleep(outcome.delayMs, signal);
        continue;
      }
      return outcome.value;
    }
  }
  function parseTimestampMs2(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function getSessionToken(session) {
    if (!session || typeof session !== "object") return "";
    return model_default.cleanText(session.apiToken || session.token || "");
  }
  function parseCategoryFilter(raw) {
    if (!raw) return [];
    return String(raw).split(",").map((part) => model_default.cleanText(part).toLowerCase()).filter(Boolean);
  }
  function resolveFetchFn(ctx) {
    const fn = ctx && ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Readwise adapter.");
    return fn;
  }
  function isConfigured2(settings, session) {
    const s = settings || {};
    return Boolean(s.readwiseEnabled !== false && getSessionToken(session));
  }
  function getSecurityWarnings2(settings, _session) {
    const s = settings || {};
    if (s.readwiseEnabled === false) return "";
    if (model_default.isInsecureHttpUrl(BASE_URL)) {
      return "Warning: Readwise URL uses unencrypted http://.";
    }
    return "";
  }
  async function signIn2(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const settings = ctx.settings || {};
    const apiToken = model_default.cleanText(creds.apiToken || creds.token || "");
    if (!apiToken) {
      throw new Error("Readwise access token is required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    await requestWithRetry(fetchFn, BASE_URL, allowInsecureHttp, "/api/v2/auth/", apiToken, ctx.signal);
    return {
      ok: true,
      session: { apiToken },
      info: { verified: true }
    };
  }
  async function testConnection2(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const apiToken = getSessionToken(ctx.session);
    if (!apiToken) {
      throw new Error("Sign in with your Readwise access token first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    await requestWithRetry(fetchFn, BASE_URL, allowInsecureHttp, "/api/v2/auth/", apiToken, ctx.signal);
    return {
      ok: true,
      insecureHttp: model_default.isInsecureHttpUrl(BASE_URL)
    };
  }
  function formatReadwiseLocator(h) {
    if (!h || h.location == null || h.location === "") return "";
    const locType = model_default.cleanText(h.location_type).toLowerCase();
    if (locType === "page") return `Page ${h.location}`;
    if (locType === "order") return `Location ${h.location}`;
    if (locType === "time_offset") return `${h.location}s`;
    return `Location ${h.location}`;
  }
  async function fetchPayloads2(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const apiToken = getSessionToken(ctx.session);
    if (!apiToken) {
      throw new Error("Sign in with your Readwise access token first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const categoryFilter = parseCategoryFilter(settings.readwiseCategoryFilter);
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs2(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const grouped = /* @__PURE__ */ new Map();
    const seenCursors = /* @__PURE__ */ new Set();
    const warnings = [];
    let pageCursor = "";
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;
    let truncated = false;
    for (let page = 0; page < MAX_PAGES2; page++) {
      const params = [];
      if (applySince) {
        params.push(`updatedAfter=${encodeURIComponent(new Date(sinceMs).toISOString())}`);
      }
      if (pageCursor) {
        params.push(`pageCursor=${encodeURIComponent(pageCursor)}`);
      }
      const qs = params.length > 0 ? `?${params.join("&")}` : "";
      const data = await requestWithRetry(
        fetchFn,
        BASE_URL,
        allowInsecureHttp,
        `/api/v2/export/${qs}`,
        apiToken,
        ctx.signal,
        parseReadwiseJson
      );
      if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.results)) {
        throw new Error(
          `Readwise API response drift on /api/v2/export/: expected an object with a "results" array, got ${describeShape2(data)}.`
        );
      }
      const results = data.results;
      for (const b of results) {
        if (!b || typeof b !== "object") continue;
        const category = model_default.cleanText(b.category).toLowerCase();
        if (categoryFilter.length > 0 && !categoryFilter.includes(category)) {
          continue;
        }
        const highlights = Array.isArray(b.highlights) ? b.highlights : [];
        if (highlights.length === 0) continue;
        const bookKey = b.user_book_id != null ? String(b.user_book_id) : b.id != null ? String(b.id) : model_default.stableHash(`${b.title || ""}|${b.author || ""}`);
        const book = model_default.normalizeBook({
          sourceId: "readwise",
          externalBookId: `readwise:book:${bookKey}`,
          title: b.title || "Untitled Readwise Source",
          authors: b.author || "",
          isbn: b.isbn || void 0,
          externalUrl: b.source_url || "",
          hasFullMetadata: true
        });
        for (const h of highlights) {
          if (!h || h.id == null) continue;
          const text = model_default.cleanText(h.text);
          const note = model_default.cleanText(h.note);
          if (!text && !note) continue;
          const entry = model_default.normalizeEntry({
            sourceId: "readwise",
            syncId: `readwise:hl:${h.id}`,
            entryType: text ? "HIGHLIGHT" : "NOTE",
            text: h.text,
            note: h.note,
            locator: formatReadwiseLocator(h),
            color: h.color || "",
            createdAt: h.highlighted_at,
            updatedAt: h.updated || h.highlighted_at
          });
          sawAnyEntry = true;
          const ts = parseTimestampMs2(entry.updatedAt || entry.createdAt);
          if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
            maxTimestampMs = ts;
          }
          if (applySince && Number.isFinite(ts) && ts < sinceMs) {
            continue;
          }
          if (!grouped.has(bookKey)) {
            grouped.set(bookKey, { book, entries: [] });
          }
          grouped.get(bookKey).entries.push(entry);
        }
      }
      const nextCursorToken = data.nextPageCursor != null ? String(data.nextPageCursor).trim() : "";
      if (!nextCursorToken || seenCursors.has(nextCursorToken)) {
        break;
      }
      if (page === MAX_PAGES2 - 1) {
        truncated = true;
        break;
      }
      seenCursors.add(nextCursorToken);
      pageCursor = nextCursorToken;
    }
    if (truncated) {
      const msg = `Readwise reached the maximum page limit (${MAX_PAGES2}); older highlights may be missing.`;
      warnings.push(msg);
      if (ctx.logger && typeof ctx.logger.warn === "function") {
        ctx.logger.warn(msg);
      }
    }
    const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxTimestampMs) ? new Date(maxTimestampMs).toISOString() : sawAnyEntry || !applySince ? (/* @__PURE__ */ new Date()).toISOString() : new Date(sinceMs).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  function getSettingsSchema2() {
    return [
      {
        key: "readwiseHeading",
        type: "heading",
        title: "Readwise",
        default: null,
        description: "Sync highlights from your Readwise account. Sign in using the Reading Sync panel to connect your access token."
      },
      {
        key: "readwiseEnabled",
        type: "boolean",
        default: true,
        title: "Enable Readwise sync",
        description: "When enabled, highlights from Readwise are synced automatically and on demand."
      },
      {
        key: "readwiseCategoryFilter",
        type: "string",
        default: "",
        title: "Category filter (optional)",
        description: "Optional comma-separated categories to include (e.g., books, articles). Leave blank to sync all categories."
      }
    ];
  }
  var adapter2 = {
    id: "readwise",
    name: "Readwise",
    kind: "remote",
    authType: "api-token",
    apiVersionTested: "v2",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION2,
    emptyHint: EMPTY_HINT2,
    quickSetup: QUICK_SETUP2,
    isConfigured: isConfigured2,
    getSettingsSchema: getSettingsSchema2,
    getSecurityWarnings: getSecurityWarnings2,
    signIn: signIn2,
    testConnection: testConnection2,
    fetch: fetchPayloads2
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter2);
  }

  // src/adapters/kavita.js
  var MAX_TRANSIENT_RETRIES3 = 2;
  var BASE_RETRY_DELAY_MS3 = 250;
  var PLUGIN_NAME = "logseq-reading-sync";
  var SHORT_DESCRIPTION3 = "Self-hosted Kavita digital library server using a revocable API key.";
  var EMPTY_HINT3 = "Create a highlight or annotation inside Kavita's reader first, then sync again.";
  var INSECURE_HTTP_ERROR3 = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var QUICK_SETUP3 = {
    title: "Connect Kavita",
    defaultKeepSignedIn: true,
    trustNote: "Your Kavita API key is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime in Kavita \u2192 Account \u2192 API Key.",
    fields: [
      {
        id: "url",
        label: "Kavita Server URL",
        type: "url",
        placeholder: "https://kavita.example.com",
        required: true
      },
      {
        id: "apiKey",
        label: "API Key",
        type: "password",
        placeholder: "Paste your API key",
        required: true,
        secret: true,
        helpText: "Find or generate one in Kavita \u2192 Account \u2192 API Key."
      }
    ]
  };
  var authInFlight = /* @__PURE__ */ new Map();
  function describeShape3(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") {
      const keys = Object.keys(value).slice(0, 6);
      return `object{${keys.join(", ")}}`;
    }
    return typeof value;
  }
  function assertSecureTransport3(baseUrl, allowInsecureHttp) {
    if (model_default.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR3);
    }
  }
  function parseKavitaJson(res, signal) {
    return parseJsonSafe(res, signal, {
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      nonServerError: "Kavita sent back a response Reading Sync couldn't read."
    });
  }
  function kavitaFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "Kavita",
      redirectError: "Kavita server attempted an unexpected redirect. Check your server URL.",
      unreachableError: "Can't reach your Kavita server. Check the server address and network connection."
    });
  }
  function parseTimestampMs3(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function getBaseUrl(settings, session) {
    const raw = session && session.baseUrl || settings && settings.kavitaUrl || "";
    try {
      return model_default.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }
  function getSessionApiKey(session) {
    if (!session || typeof session !== "object") return "";
    return model_default.cleanText(session.apiKey || "");
  }
  function resolveFetchFn2(ctx) {
    const fn = ctx && ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Kavita adapter.");
    return fn;
  }
  function isConfigured3(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl(s, session);
    const hasCred = Boolean(
      session && (model_default.cleanText(session.apiKey || "") || model_default.cleanText(session.accessToken || session.token || ""))
    );
    return Boolean(s.kavitaEnabled !== false && baseUrl && hasCred);
  }
  function getSecurityWarnings3(settings, session) {
    const s = settings || {};
    if (s.kavitaEnabled === false) return "";
    const url = session && session.baseUrl || s.kavitaUrl || "";
    if (model_default.isInsecureHttpUrl(url)) {
      return "Warning: Your Kavita server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }
  async function authenticate(fetchFn, baseUrl, allowInsecureHttp, apiKey, signal) {
    assertSecureTransport3(baseUrl, allowInsecureHttp);
    if (!apiKey) {
      const err = new Error("Kavita API key is required.");
      err.isAuthError = true;
      err.code = "SESSION_EXPIRED";
      throw err;
    }
    const qs = `apiKey=${encodeURIComponent(apiKey)}&pluginName=${encodeURIComponent(PLUGIN_NAME)}`;
    const data = await kavitaFetch(
      fetchFn,
      `${baseUrl}/api/Plugin/authenticate?${qs}`,
      {
        method: "POST",
        redirect: "error",
        headers: { Accept: "application/json" }
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, baseUrl, "authentication");
        if (res.status === 401 || res.status === 403) {
          const err = new Error("Kavita rejected your API key. Check it under Account \u2192 API Key.");
          err.isAuthError = true;
          err.code = "SESSION_EXPIRED";
          throw err;
        }
        if (!res.ok) {
          throw new Error(formatHttpStatusError("Kavita", res.status, "authentication"));
        }
        return parseKavitaJson(res, reqSignal);
      }
    );
    const token = data && typeof data === "object" && model_default.cleanText(data.token || data.accessToken || "");
    if (!token) {
      throw new Error(
        `Kavita authentication did not return a token (unexpected shape on /api/Plugin/authenticate: ${describeShape3(data)}).`
      );
    }
    return {
      accessToken: token,
      username: data && model_default.cleanText(data.username || "") || ""
    };
  }
  async function reauthenticateSingleFlight(fetchFn, baseUrl, allowInsecureHttp, sessionState, failedToken, onSessionUpdated, signal) {
    const apiKey = getSessionApiKey(sessionState.current);
    const key = `${baseUrl}\0${model_default.stableHash(apiKey)}`;
    if (sessionState.current.accessToken && failedToken && sessionState.current.accessToken !== failedToken) {
      return sessionState.current;
    }
    let pending = authInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        const result = await authenticate(fetchFn, baseUrl, allowInsecureHttp, apiKey, signal);
        const nextSession2 = {
          ...sessionState.current,
          baseUrl,
          apiKey,
          accessToken: result.accessToken,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        sessionState.current = nextSession2;
        if (typeof onSessionUpdated === "function") {
          await onSessionUpdated(nextSession2);
        }
        return nextSession2;
      })();
      const cleanup = () => {
        if (authInFlight.get(key) === pending) {
          authInFlight.delete(key);
        }
      };
      authInFlight.set(key, pending);
      pending.then(cleanup, cleanup);
    }
    const nextSession = await pending;
    sessionState.current = nextSession;
    return nextSession;
  }
  async function authRequest(method, fetchFn, baseUrl, allowInsecureHttp, sessionState, path, body, onSessionUpdated, signal) {
    assertSecureTransport3(baseUrl, allowInsecureHttp);
    if (!sessionState.current.accessToken) {
      await reauthenticateSingleFlight(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        sessionState,
        "",
        onSessionUpdated,
        signal
      );
    }
    let authRetried = false;
    let transientAttempt = 0;
    while (true) {
      const tokenUsed = sessionState.current.accessToken;
      const headers = {
        Accept: "application/json",
        Authorization: `Bearer ${tokenUsed}`
      };
      const reqOptions = {
        method,
        redirect: "error",
        headers
      };
      if (method === "POST") {
        headers["Content-Type"] = "application/json";
        reqOptions.body = JSON.stringify(body == null ? {} : body);
      }
      const outcome = await kavitaFetch(
        fetchFn,
        `${baseUrl}${path}`,
        reqOptions,
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (res.status === 401) {
            return { needsAuthRetry: true };
          }
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES3) {
            const backoffMs = BASE_RETRY_DELAY_MS3 * Math.pow(2, transientAttempt);
            return { needsTransientRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 404 || res.status === 405) {
            return { notFoundStatus: res.status };
          }
          if (res.status === 403) {
            const err = new Error("Kavita rejected the request. Check your API key permissions.");
            err.isAuthError = true;
            throw err;
          }
          if (!res.ok) {
            throw new Error(formatHttpStatusError("Kavita", res.status, "request"));
          }
          return { value: await parseKavitaJson(res, reqSignal) };
        }
      );
      if (outcome.needsAuthRetry) {
        if (authRetried || !getSessionApiKey(sessionState.current)) {
          const err = new Error("Kavita session expired. Please sign in again.");
          err.isAuthError = true;
          err.code = "SESSION_EXPIRED";
          throw err;
        }
        authRetried = true;
        await reauthenticateSingleFlight(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          sessionState,
          tokenUsed,
          onSessionUpdated,
          signal
        );
        continue;
      }
      if (outcome.needsTransientRetry) {
        transientAttempt++;
        await abortableSleep(outcome.delayMs, signal);
        continue;
      }
      if (outcome.notFoundStatus) {
        const err = new Error(formatHttpStatusError("Kavita", outcome.notFoundStatus, "request"));
        err.status = outcome.notFoundStatus;
        throw err;
      }
      return outcome.value;
    }
  }
  async function authGet(fetchFn, baseUrl, allowInsecureHttp, sessionState, path, onSessionUpdated, signal) {
    return authRequest("GET", fetchFn, baseUrl, allowInsecureHttp, sessionState, path, null, onSessionUpdated, signal);
  }
  async function authPost(cfg, sessionState, path, body, ctx = {}) {
    return authRequest(
      "POST",
      cfg.fetchFn,
      cfg.baseUrl,
      cfg.allowInsecureHttp,
      sessionState,
      path,
      body,
      ctx.onSessionUpdated,
      ctx.signal
    );
  }
  async function fetchAnnotations(fetchFn, baseUrl, allowInsecureHttp, sessionState, onSessionUpdated, signal) {
    let usedEndpoint = "/api/Annotation/all-filtered";
    let data;
    try {
      data = await authPost(
        { fetchFn, baseUrl, allowInsecureHttp },
        sessionState,
        usedEndpoint,
        {},
        { onSessionUpdated, signal }
      );
    } catch (err) {
      if (err && (err.status === 404 || err.status === 405)) {
        usedEndpoint = "/api/Annotation/all";
        data = await authGet(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          sessionState,
          usedEndpoint,
          onSessionUpdated,
          signal
        );
      } else {
        throw err;
      }
    }
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object") {
      if (Array.isArray(data.annotations)) return data.annotations;
      if (Array.isArray(data.items)) return data.items;
      if (Array.isArray(data.content)) return data.content;
      if (Array.isArray(data.data)) return data.data;
    }
    throw new Error(
      `Kavita API response drift on ${usedEndpoint}: expected an array of annotations (or object with annotations/items/content/data array), got ${describeShape3(data)}.`
    );
  }
  function formatLocator(a) {
    const chapter = model_default.sanitizeSingleLine(a && a.chapterTitle);
    const pageNum = a && a.pageNumber != null && a.pageNumber !== "" ? String(a.pageNumber).trim() : "";
    if (chapter && pageNum) return `${chapter}, p. ${pageNum}`;
    if (pageNum) return `p. ${pageNum}`;
    return chapter;
  }
  async function signIn3(ctx = {}) {
    const fetchFn = resolveFetchFn2(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const rawUrl = creds.url || creds.baseUrl || settings.kavitaUrl || "";
    const baseUrl = model_default.normalizeBaseUrl(rawUrl);
    if (!baseUrl) {
      throw new Error("Kavita server URL is required.");
    }
    const apiKey = model_default.cleanText(creds.apiKey || "");
    if (!apiKey) {
      throw new Error("Kavita API key is required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const authResult = await authenticate(fetchFn, baseUrl, allowInsecureHttp, apiKey, ctx.signal);
    return {
      ok: true,
      session: {
        baseUrl,
        apiKey,
        accessToken: authResult.accessToken
      },
      info: authResult.username ? { username: authResult.username } : { verified: true }
    };
  }
  async function testConnection3(ctx = {}) {
    const fetchFn = resolveFetchFn2(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.kavitaUrl || "");
    if (!baseUrl || !getSessionApiKey(session) && !session.accessToken) {
      throw new Error("Sign in with your Kavita server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const sessionState = {
      current: {
        ...session,
        baseUrl,
        accessToken: model_default.cleanText(session.accessToken || session.token || "")
      }
    };
    const annotations = await fetchAnnotations(
      fetchFn,
      baseUrl,
      allowInsecureHttp,
      sessionState,
      ctx.onSessionUpdated,
      ctx.signal
    );
    const bookKeys = /* @__PURE__ */ new Set();
    for (const a of annotations) {
      if (!a || typeof a !== "object") continue;
      const key = a.seriesId != null ? `s:${a.seriesId}` : a.volumeId != null ? `v:${a.volumeId}` : a.chapterId != null ? `c:${a.chapterId}` : a.seriesName || a.bookTitle || "";
      if (key) bookKeys.add(String(key));
    }
    return {
      ok: true,
      bookCount: bookKeys.size,
      entryCount: annotations.length,
      insecureHttp: model_default.isInsecureHttpUrl(baseUrl)
    };
  }
  async function fetchPayloads3(ctx = {}) {
    const fetchFn = resolveFetchFn2(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.kavitaUrl || "");
    if (!baseUrl || !getSessionApiKey(session) && !session.accessToken) {
      throw new Error("Sign in with your Kavita server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const includeBookmarks = Boolean(settings.kavitaIncludeBookmarks);
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs3(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const warnings = [];
    const sessionState = {
      current: {
        ...session,
        baseUrl,
        accessToken: model_default.cleanText(session.accessToken || session.token || "")
      }
    };
    const annotations = await fetchAnnotations(
      fetchFn,
      baseUrl,
      allowInsecureHttp,
      sessionState,
      ctx.onSessionUpdated,
      ctx.signal
    );
    const grouped = /* @__PURE__ */ new Map();
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;
    for (const a of annotations) {
      if (!a || a.id == null) continue;
      const text = model_default.cleanText(a.selectedText);
      const note = model_default.cleanText(a.comment);
      const entryType = text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      const entry = model_default.normalizeEntry({
        sourceId: "kavita",
        syncId: `kavita:ann:${a.id}`,
        entryType,
        text: a.selectedText,
        note: a.comment,
        locator: formatLocator(a),
        color: a.colorSlot != null ? String(a.colorSlot) : a.color || "",
        createdAt: a.createdUtc || a.createdAt,
        updatedAt: a.lastModifiedUtc || a.updatedAt || a.createdUtc
      });
      sawAnyEntry = true;
      const ts = parseTimestampMs3(entry.updatedAt || entry.createdAt);
      if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
        maxTimestampMs = ts;
      }
      if (applySince && Number.isFinite(ts) && ts < sinceMs) {
        continue;
      }
      const bookTitle = model_default.cleanText(
        a.seriesName || a.bookTitle || a.volumeTitle || a.chapterTitle || "Kavita Book"
      );
      const bookKey = a.seriesId != null ? `series:${a.seriesId}` : a.volumeId != null ? `volume:${a.volumeId}` : a.chapterId != null ? `chapter:${a.chapterId}` : `title:${model_default.stableHash(bookTitle.toLowerCase())}`;
      if (!grouped.has(bookKey)) {
        grouped.set(bookKey, {
          book: model_default.normalizeBook({
            sourceId: "kavita",
            externalBookId: `kavita:${bookKey}`,
            title: bookTitle,
            authors: a.authors || a.author || "",
            externalUrl: a.seriesId != null && a.libraryId != null ? `${baseUrl}/library/${a.libraryId}/series/${a.seriesId}` : "",
            hasFullMetadata: true
          }),
          entries: []
        });
      }
      grouped.get(bookKey).entries.push(entry);
    }
    const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxTimestampMs) ? new Date(maxTimestampMs).toISOString() : sawAnyEntry || !applySince ? (/* @__PURE__ */ new Date()).toISOString() : new Date(sinceMs).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  function getSettingsSchema3() {
    return [
      {
        key: "kavitaHeading",
        type: "heading",
        title: "Kavita Server",
        default: null,
        description: "Connect to your self-hosted Kavita server. Sign in from the Reading Sync panel to enter your API key."
      },
      {
        key: "kavitaEnabled",
        type: "boolean",
        default: true,
        title: "Enable Kavita sync",
        description: "When enabled, Kavita annotations are synced automatically and on demand."
      },
      {
        key: "kavitaUrl",
        type: "string",
        default: "",
        title: "Kavita server URL",
        description: "The web address of your Kavita server (e.g., https://kavita.example.com)."
      },
      {
        key: "kavitaIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from Kavita",
        description: "When enabled, plain bookmarks without selected text or comments are also synced."
      }
    ];
  }
  var adapter3 = {
    id: "kavita",
    name: "Kavita",
    kind: "remote",
    authType: "api-token",
    apiVersionTested: "v0.8+/Annotation",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION3,
    emptyHint: EMPTY_HINT3,
    quickSetup: QUICK_SETUP3,
    isConfigured: isConfigured3,
    getSettingsSchema: getSettingsSchema3,
    getSecurityWarnings: getSecurityWarnings3,
    signIn: signIn3,
    testConnection: testConnection3,
    fetch: fetchPayloads3
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter3);
  }

  // src/adapters/wallabag.js
  var PAGE_SIZE2 = 50;
  var MAX_PAGES3 = 500;
  var MAX_TRANSIENT_RETRIES4 = 2;
  var BASE_RETRY_DELAY_MS4 = 250;
  var TOKEN_EXPIRY_SKEW_MS2 = 30 * 1e3;
  var SHORT_DESCRIPTION4 = "Self-hosted or hosted Wallabag read-it-later server annotations.";
  var EMPTY_HINT4 = "Highlight a passage in an article saved in Wallabag first, then sync again.";
  var INSECURE_HTTP_ERROR4 = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var QUICK_SETUP4 = {
    title: "Connect Wallabag",
    defaultKeepSignedIn: true,
    trustNote: "Your Wallabag password is never saved. Only your app client ID, client secret, and a revocable sign-in token are stored locally on this computer (outside your synced Logseq graph).",
    fields: [
      {
        id: "url",
        label: "Wallabag Server URL",
        type: "url",
        placeholder: "https://wallabag.example.com",
        required: true
      },
      {
        id: "clientId",
        label: "Client ID",
        type: "text",
        placeholder: "From Wallabag \u2192 Developer \u2192 Create a new client",
        required: true
      },
      {
        id: "clientSecret",
        label: "Client Secret",
        type: "password",
        placeholder: "Client Secret from Developer page",
        required: true,
        secret: true
      },
      {
        id: "username",
        label: "Username",
        type: "text",
        placeholder: "Your Wallabag username",
        required: true
      },
      {
        id: "password",
        label: "Password",
        type: "password",
        placeholder: "Enter password (never saved)",
        required: true,
        secret: true
      }
    ]
  };
  var refreshInFlight = /* @__PURE__ */ new Map();
  function describeShape4(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") {
      const keys = Object.keys(value).slice(0, 6);
      return `object{${keys.join(", ")}}`;
    }
    return typeof value;
  }
  function createSessionExpiredError2(message) {
    const err = new Error(message || "Wallabag session expired. Please sign in again.");
    err.isAuthError = true;
    err.code = "SESSION_EXPIRED";
    return err;
  }
  function assertSecureTransport4(baseUrl, allowInsecureHttp) {
    if (model_default.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR4);
    }
  }
  function parseWallabagJson(res, signal) {
    return parseJsonSafe(res, signal, {
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      nonServerError: "Wallabag sent back a response Reading Sync couldn't read. Check your server address and try again."
    });
  }
  function wallabagFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "Wallabag",
      redirectError: "Wallabag server attempted an unexpected redirect. Check your server URL.",
      unreachableError: "Can't reach your Wallabag server. Check the server address and network connection."
    });
  }
  function parseTimestampMs4(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function computeExpiresAtMs(expiresIn) {
    const sec = Number(expiresIn);
    if (Number.isFinite(sec) && sec > 0) {
      if (sec > 1e12) return sec;
      if (sec > 1e9) return sec * 1e3;
      return Date.now() + sec * 1e3;
    }
    return Date.now() + 3600 * 1e3;
  }
  function encodeFormBody(pairs) {
    return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v == null ? "" : String(v))}`).join("&");
  }
  function getBaseUrl2(settings, session) {
    const raw = session && session.baseUrl || settings && settings.wallabagUrl || "";
    try {
      return model_default.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }
  function resolveFetchFn3(ctx) {
    const fn = ctx && ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Wallabag adapter.");
    return fn;
  }
  function isConfigured4(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl2(s, session);
    const hasToken = Boolean(
      session && (model_default.cleanText(session.accessToken || "") || model_default.cleanText(session.refreshToken || ""))
    );
    return Boolean(s.wallabagEnabled !== false && baseUrl && hasToken);
  }
  function getSecurityWarnings4(settings, session) {
    const s = settings || {};
    if (s.wallabagEnabled === false) return "";
    const url = session && session.baseUrl || s.wallabagUrl || "";
    if (model_default.isInsecureHttpUrl(url)) {
      return "Warning: Your Wallabag server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }
  async function requestOAuthToken(fetchFn, baseUrl, allowInsecureHttp, formPairs, isRefresh, signal) {
    assertSecureTransport4(baseUrl, allowInsecureHttp);
    return wallabagFetch(
      fetchFn,
      `${baseUrl}/oauth/v2/token`,
      {
        method: "POST",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: encodeFormBody(formPairs)
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, baseUrl, "sign-in");
        if (res.status === 401 || res.status === 400) {
          let errBody = null;
          try {
            errBody = await parseWallabagJson(res, reqSignal);
          } catch (_) {
            errBody = null;
          }
          const oauthError = errBody && String(errBody.error || "").toLowerCase();
          if (isRefresh && (res.status === 401 || oauthError === "invalid_grant" || res.status === 400)) {
            throw createSessionExpiredError2("Your Wallabag sign-in expired or was revoked. Please sign in again.");
          }
          const err = new Error(
            errBody && (errBody.error_description || errBody.error) || "Wallabag sign-in failed. Check your URL, client credentials, username, and password."
          );
          err.isAuthError = true;
          if (isRefresh) err.code = "SESSION_EXPIRED";
          throw err;
        }
        if (res.status === 403) {
          const err = new Error("Wallabag denied sign-in (HTTP 403).");
          err.isAuthError = true;
          if (isRefresh) err.code = "SESSION_EXPIRED";
          throw err;
        }
        if (!res.ok) {
          throw new Error(formatHttpStatusError("Wallabag", res.status, "sign-in"));
        }
        const data = await parseWallabagJson(res, reqSignal);
        if (!data || typeof data !== "object" || !data.access_token) {
          throw new Error(
            `Wallabag sign-in response did not include an access token (unexpected shape on /oauth/v2/token: ${describeShape4(data)}).`
          );
        }
        return data;
      }
    );
  }
  async function refreshSessionSingleFlight(fetchFn, baseUrl, allowInsecureHttp, sessionState, failedAccessToken, onSessionUpdated, signal) {
    const cur = sessionState.current;
    if (!cur.refreshToken || !cur.clientId || !cur.clientSecret) {
      throw createSessionExpiredError2("Wallabag session expired. Please sign in again.");
    }
    if (cur.accessToken && failedAccessToken && cur.accessToken !== failedAccessToken) {
      return cur;
    }
    const key = `${baseUrl}\0${cur.clientId}\0${cur.username || ""}`;
    let pending = refreshInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        const data = await requestOAuthToken(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          [
            ["grant_type", "refresh_token"],
            ["refresh_token", cur.refreshToken],
            ["client_id", cur.clientId],
            ["client_secret", cur.clientSecret]
          ],
          true,
          signal
        );
        const nextSession2 = {
          baseUrl,
          clientId: cur.clientId,
          clientSecret: cur.clientSecret,
          username: cur.username || "",
          accessToken: data.access_token,
          refreshToken: data.refresh_token || cur.refreshToken,
          expires: computeExpiresAtMs(data.expires_in)
        };
        sessionState.current = nextSession2;
        if (typeof onSessionUpdated === "function") {
          await onSessionUpdated(nextSession2);
        }
        return nextSession2;
      })();
      const cleanup = () => {
        if (refreshInFlight.get(key) === pending) {
          refreshInFlight.delete(key);
        }
      };
      refreshInFlight.set(key, pending);
      pending.then(cleanup, cleanup);
    }
    const nextSession = await pending;
    sessionState.current = nextSession;
    return nextSession;
  }
  async function authGet2(fetchFn, baseUrl, allowInsecureHttp, sessionState, path, onSessionUpdated, signal) {
    assertSecureTransport4(baseUrl, allowInsecureHttp);
    const cur = sessionState.current;
    const expired = cur.expires && Number(cur.expires) - TOKEN_EXPIRY_SKEW_MS2 <= Date.now();
    if (!cur.accessToken || expired) {
      await refreshSessionSingleFlight(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        sessionState,
        cur.accessToken || "",
        onSessionUpdated,
        signal
      );
    }
    let authRefreshed = false;
    let transientAttempt = 0;
    while (true) {
      const tokenUsed = sessionState.current.accessToken;
      const outcome = await wallabagFetch(
        fetchFn,
        `${baseUrl}${path}`,
        {
          method: "GET",
          redirect: "error",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${tokenUsed}`
          }
        },
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (res.status === 401) {
            return { needsAuthRetry: true };
          }
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES4) {
            const backoffMs = BASE_RETRY_DELAY_MS4 * Math.pow(2, transientAttempt);
            return { needsTransientRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 403) {
            const err = new Error("Wallabag denied access (HTTP 403).");
            err.isAuthError = true;
            throw err;
          }
          if (!res.ok) {
            throw new Error(formatHttpStatusError("Wallabag", res.status, "request"));
          }
          return { value: await parseWallabagJson(res, reqSignal) };
        }
      );
      if (outcome.needsAuthRetry) {
        if (authRefreshed) {
          throw createSessionExpiredError2("Wallabag session expired. Please sign in again.");
        }
        authRefreshed = true;
        await refreshSessionSingleFlight(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          sessionState,
          tokenUsed,
          onSessionUpdated,
          signal
        );
        continue;
      }
      if (outcome.needsTransientRetry) {
        transientAttempt++;
        await abortableSleep(outcome.delayMs, signal);
        continue;
      }
      return outcome.value;
    }
  }
  async function signIn4(ctx = {}) {
    const fetchFn = resolveFetchFn3(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(creds.url || creds.baseUrl || settings.wallabagUrl || "");
    const clientId = model_default.cleanText(creds.clientId || "");
    const clientSecret = creds.clientSecret != null ? String(creds.clientSecret) : "";
    const username = model_default.cleanText(creds.username || "");
    let password = creds.password != null ? String(creds.password) : "";
    if (!baseUrl || !clientId || !clientSecret || !username || !password) {
      throw new Error("Wallabag URL, client ID, client secret, username, and password are required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    let data;
    try {
      data = await requestOAuthToken(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        [
          ["grant_type", "password"],
          ["client_id", clientId],
          ["client_secret", clientSecret],
          ["username", username],
          ["password", password]
        ],
        false,
        ctx.signal
      );
    } finally {
      password = "";
    }
    const session = {
      baseUrl,
      clientId,
      clientSecret,
      username,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || "",
      expires: computeExpiresAtMs(data.expires_in)
    };
    return {
      ok: true,
      session,
      info: { username }
    };
  }
  async function testConnection4(ctx = {}) {
    const fetchFn = resolveFetchFn3(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.wallabagUrl || "");
    if (!baseUrl || !session.accessToken && !session.refreshToken) {
      throw new Error("Sign in to Wallabag first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const sessionState = {
      current: {
        baseUrl,
        clientId: session.clientId || "",
        clientSecret: session.clientSecret || "",
        username: session.username || "",
        accessToken: session.accessToken || "",
        refreshToken: session.refreshToken || "",
        expires: session.expires || 0
      }
    };
    const data = await authGet2(
      fetchFn,
      baseUrl,
      allowInsecureHttp,
      sessionState,
      "/api/entries.json?perPage=1&page=1",
      ctx.onSessionUpdated,
      ctx.signal
    );
    const total = data && typeof data.total === "number" ? data.total : 0;
    return {
      ok: true,
      bookCount: total,
      entryCount: total,
      insecureHttp: model_default.isInsecureHttpUrl(baseUrl)
    };
  }
  function extractItems(data) {
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object") {
      if (data._embedded && Array.isArray(data._embedded.items)) {
        return data._embedded.items;
      }
      if (Array.isArray(data.items)) return data.items;
    }
    throw new Error(
      `Wallabag API response drift on /api/entries.json: expected an array or object with _embedded.items/items array, got ${describeShape4(data)}.`
    );
  }
  async function fetchPayloads4(ctx = {}) {
    const fetchFn = resolveFetchFn3(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.wallabagUrl || "");
    if (!baseUrl || !session.accessToken && !session.refreshToken) {
      throw new Error("Sign in to Wallabag first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs4(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const sinceSec = applySince ? Math.floor(sinceMs / 1e3) : 0;
    const sessionState = {
      current: {
        baseUrl,
        clientId: session.clientId || "",
        clientSecret: session.clientSecret || "",
        username: session.username || "",
        accessToken: session.accessToken || "",
        refreshToken: session.refreshToken || "",
        expires: session.expires || 0
      }
    };
    const grouped = /* @__PURE__ */ new Map();
    const warnings = [];
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;
    let completedNormally = false;
    for (let page = 1; page <= MAX_PAGES3; page++) {
      const qs = applySince ? `perPage=${PAGE_SIZE2}&page=${page}&since=${sinceSec}` : `perPage=${PAGE_SIZE2}&page=${page}`;
      const data = await authGet2(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        sessionState,
        `/api/entries.json?${qs}`,
        ctx.onSessionUpdated,
        ctx.signal
      );
      const items = extractItems(data);
      if (items.length === 0) {
        completedNormally = true;
        break;
      }
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const annotations = Array.isArray(item.annotations) ? item.annotations : [];
        if (annotations.length === 0) continue;
        const bookKey = item.id != null ? String(item.id) : model_default.stableHash(item.url || item.title || "");
        const book = model_default.normalizeBook({
          sourceId: "wallabag",
          externalBookId: `wallabag:entry:${bookKey}`,
          title: item.title || item.url || "Wallabag Article",
          authors: item.published_by || item.authors || [],
          publishedDate: item.published_at || "",
          externalUrl: item.url || item.given_url || "",
          hasFullMetadata: true
        });
        for (const a of annotations) {
          if (!a || a.id == null) continue;
          const quote = model_default.cleanText(a.quote);
          const note = model_default.cleanText(a.text);
          if (!quote && !note) continue;
          const entry = model_default.normalizeEntry({
            sourceId: "wallabag",
            syncId: `wallabag:ann:${a.id}`,
            entryType: quote ? "HIGHLIGHT" : "NOTE",
            text: a.quote,
            note: a.text,
            createdAt: a.created_at,
            updatedAt: a.updated_at || a.created_at
          });
          sawAnyEntry = true;
          const ts = parseTimestampMs4(entry.updatedAt || entry.createdAt);
          if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
            maxTimestampMs = ts;
          }
          if (applySince && Number.isFinite(ts) && ts < sinceMs) {
            continue;
          }
          if (!grouped.has(bookKey)) {
            grouped.set(bookKey, { book, entries: [] });
          }
          grouped.get(bookKey).entries.push(entry);
        }
      }
      if (data && typeof data.pages === "number" && Number.isFinite(data.pages)) {
        if (page >= data.pages) {
          completedNormally = true;
          break;
        }
      } else if (items.length < PAGE_SIZE2) {
        completedNormally = true;
        break;
      }
    }
    if (!completedNormally) {
      const msg = `Wallabag reached the maximum page limit (${MAX_PAGES3}); older annotations may be missing.`;
      warnings.push(msg);
      if (ctx.logger && typeof ctx.logger.warn === "function") {
        ctx.logger.warn(msg);
      }
    }
    const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxTimestampMs) ? new Date(maxTimestampMs).toISOString() : sawAnyEntry || !applySince ? (/* @__PURE__ */ new Date()).toISOString() : new Date(sinceMs).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  function getSettingsSchema4() {
    return [
      {
        key: "wallabagHeading",
        type: "heading",
        title: "Wallabag",
        default: null,
        description: "Sync annotations from your Wallabag server. Sign in from the Reading Sync panel to connect your Wallabag account."
      },
      {
        key: "wallabagEnabled",
        type: "boolean",
        default: true,
        title: "Enable Wallabag sync",
        description: "When enabled, Wallabag annotations are synced automatically and on demand."
      },
      {
        key: "wallabagUrl",
        type: "string",
        default: "",
        title: "Wallabag server URL",
        description: "The web address of your Wallabag server (e.g., https://wallabag.example.com)."
      }
    ];
  }
  var adapter4 = {
    id: "wallabag",
    name: "Wallabag",
    kind: "remote",
    authType: "oauth-password",
    apiVersionTested: "v2",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION4,
    emptyHint: EMPTY_HINT4,
    quickSetup: QUICK_SETUP4,
    isConfigured: isConfigured4,
    getSettingsSchema: getSettingsSchema4,
    getSecurityWarnings: getSecurityWarnings4,
    signIn: signIn4,
    testConnection: testConnection4,
    fetch: fetchPayloads4
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter4);
  }

  // src/adapters/karakeep.js
  var PAGE_SIZE3 = 100;
  var MAX_PAGES4 = 500;
  var MAX_CONCURRENT_BOOKMARKS = 4;
  var MAX_TRANSIENT_RETRIES5 = 2;
  var BASE_RETRY_DELAY_MS5 = 250;
  var SHORT_DESCRIPTION5 = "Self-hosted Karakeep (formerly Hoarder) bookmarks and highlights.";
  var EMPTY_HINT5 = "Highlight text inside a saved bookmark in Karakeep (formerly Hoarder) first, then sync again.";
  var INSECURE_HTTP_ERROR5 = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var QUICK_SETUP5 = {
    title: "Connect Karakeep / Hoarder",
    defaultKeepSignedIn: true,
    trustNote: "Your Karakeep API key is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime in User Settings.",
    fields: [
      {
        id: "url",
        label: "Server URL",
        type: "url",
        placeholder: "https://karakeep.example.com",
        required: true
      },
      {
        id: "apiKey",
        label: "API Key",
        type: "password",
        placeholder: "Paste your API key",
        required: true,
        secret: true,
        helpText: "API key from User Settings"
      }
    ]
  };
  function describeShape5(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === "object") {
      const keys = Object.keys(value).slice(0, 6);
      return `object{${keys.join(", ")}}`;
    }
    return typeof value;
  }
  function assertSecureTransport5(baseUrl, allowInsecureHttp) {
    if (model_default.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR5);
    }
  }
  function parseKarakeepJson(res, signal) {
    return parseJsonSafe(res, signal, {
      maxBytes: DEFAULT_MAX_RESPONSE_BYTES,
      nonServerError: "Karakeep sent back a response Reading Sync couldn't read. Check your server address and try again."
    });
  }
  function karakeepFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "Karakeep",
      redirectError: "Karakeep server attempted an unexpected redirect. Check your server URL.",
      unreachableError: "Can't reach your Karakeep server. Check the server address and network connection."
    });
  }
  function extractHighlightsList(data) {
    if (Array.isArray(data)) return data;
    if (data && typeof data === "object" && Array.isArray(data.highlights)) {
      return data.highlights;
    }
    throw new Error(
      `Karakeep API response drift on /api/v1/highlights: expected an array or object with a "highlights" array, got ${describeShape5(data)}.`
    );
  }
  async function authGet3(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, signal) {
    assertSecureTransport5(baseUrl, allowInsecureHttp);
    let transientAttempt = 0;
    while (true) {
      const outcome = await karakeepFetch(
        fetchFn,
        `${baseUrl}${path}`,
        {
          method: "GET",
          redirect: "error",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`
          }
        },
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES5) {
            const backoffMs = BASE_RETRY_DELAY_MS5 * Math.pow(2, transientAttempt);
            return { needsRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 401 || res.status === 403) {
            const err = new Error("Karakeep rejected your API key. Check User Settings \u2192 API Keys.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (!res.ok) {
            const err = new Error(formatHttpStatusError("Karakeep", res.status, "request"));
            err.status = res.status;
            throw err;
          }
          return { value: await parseKarakeepJson(res, reqSignal) };
        }
      );
      if (outcome.needsRetry) {
        transientAttempt++;
        await abortableSleep(outcome.delayMs, signal);
        continue;
      }
      return outcome.value;
    }
  }
  function parseTimestampMs5(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function getBaseUrl3(settings, session) {
    const raw = session && session.baseUrl || settings && settings.karakeepUrl || "";
    try {
      return model_default.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }
  function getApiKey(session) {
    if (!session || typeof session !== "object") return "";
    return model_default.cleanText(session.apiKey || session.token || "");
  }
  function resolveFetchFn4(ctx) {
    const fn = ctx && ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Karakeep adapter.");
    return fn;
  }
  function isConfigured5(settings, session) {
    const s = settings || {};
    return Boolean(s.karakeepEnabled !== false && getBaseUrl3(s, session) && getApiKey(session));
  }
  function getSecurityWarnings5(settings, session) {
    const s = settings || {};
    if (s.karakeepEnabled === false) return "";
    const url = session && session.baseUrl || s.karakeepUrl || "";
    if (model_default.isInsecureHttpUrl(url)) {
      return "Warning: Your Karakeep server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }
  async function signIn5(ctx = {}) {
    const fetchFn = resolveFetchFn4(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(creds.url || creds.baseUrl || settings.karakeepUrl || "");
    const apiKey = model_default.cleanText(creds.apiKey || creds.token || "");
    if (!baseUrl || !apiKey) {
      throw new Error("Karakeep server URL and API key are required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    await authGet3(fetchFn, baseUrl, allowInsecureHttp, apiKey, "/api/v1/highlights?limit=1", ctx.signal);
    return {
      ok: true,
      session: { baseUrl, apiKey },
      info: { verified: true }
    };
  }
  async function testConnection5(ctx = {}) {
    const fetchFn = resolveFetchFn4(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.karakeepUrl || "");
    const apiKey = getApiKey(session);
    if (!baseUrl || !apiKey) {
      throw new Error("Sign in with your Karakeep server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const data = await authGet3(fetchFn, baseUrl, allowInsecureHttp, apiKey, "/api/v1/highlights?limit=1", ctx.signal);
    const list = extractHighlightsList(data);
    return {
      ok: true,
      entryCount: list.length,
      insecureHttp: model_default.isInsecureHttpUrl(baseUrl)
    };
  }
  function extractBookmarkRecord(bm, bookmarkId) {
    const content = bm && bm.content && typeof bm.content === "object" ? bm.content : {};
    const title = model_default.cleanText(
      bm && bm.title || content.title || content.url || bm && bm.url || `Bookmark ${bookmarkId}`
    );
    const externalUrl = content.url || bm && bm.url || "";
    const authors = content.author || bm && bm.author || "";
    return model_default.normalizeBook({
      sourceId: "karakeep",
      externalBookId: `karakeep:bm:${bookmarkId}`,
      title,
      authors,
      externalUrl,
      hasFullMetadata: true
    });
  }
  async function fetchPayloads5(ctx = {}) {
    const fetchFn = resolveFetchFn4(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.karakeepUrl || "");
    const apiKey = getApiKey(session);
    if (!baseUrl || !apiKey) {
      throw new Error("Sign in with your Karakeep server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs5(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const highlights = [];
    const seenCursors = /* @__PURE__ */ new Set();
    const warnings = [];
    let pageCursor = "";
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;
    let truncated = false;
    for (let page = 0; page < MAX_PAGES4; page++) {
      const path = pageCursor ? `/api/v1/highlights?limit=${PAGE_SIZE3}&cursor=${encodeURIComponent(pageCursor)}` : `/api/v1/highlights?limit=${PAGE_SIZE3}`;
      const data = await authGet3(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, ctx.signal);
      const batch = extractHighlightsList(data);
      for (const h of batch) {
        if (!h || h.id == null) continue;
        const text = model_default.cleanText(h.text);
        const note = model_default.cleanText(h.note);
        if (!text && !note) continue;
        const entry = model_default.normalizeEntry({
          sourceId: "karakeep",
          syncId: `karakeep:hl:${h.id}`,
          entryType: text ? "HIGHLIGHT" : "NOTE",
          text: h.text,
          note: h.note,
          color: h.color || "",
          createdAt: h.createdAt,
          updatedAt: h.updatedAt || h.createdAt
        });
        sawAnyEntry = true;
        const ts = parseTimestampMs5(entry.updatedAt || entry.createdAt);
        if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
          maxTimestampMs = ts;
        }
        if (applySince && Number.isFinite(ts) && ts < sinceMs) {
          continue;
        }
        const bookmarkId = h.bookmarkId != null ? String(h.bookmarkId) : "unknown";
        highlights.push({ bookmarkId, entry });
      }
      const nextCursorToken = data && !Array.isArray(data) && data.nextCursor != null ? String(data.nextCursor).trim() : "";
      if (!nextCursorToken || seenCursors.has(nextCursorToken)) {
        break;
      }
      if (page === MAX_PAGES4 - 1) {
        truncated = true;
        break;
      }
      seenCursors.add(nextCursorToken);
      pageCursor = nextCursorToken;
    }
    if (truncated) {
      const msg = `Karakeep reached the maximum page limit (${MAX_PAGES4}); older highlights may be missing.`;
      warnings.push(msg);
      if (ctx.logger && typeof ctx.logger.warn === "function") {
        ctx.logger.warn(msg);
      }
    }
    const uniqueBookmarkIds = Array.from(
      new Set(highlights.map((h) => h.bookmarkId).filter((id) => id && id !== "unknown"))
    );
    const bookmarkMap = /* @__PURE__ */ new Map();
    await mapWithConcurrency(
      uniqueBookmarkIds,
      MAX_CONCURRENT_BOOKMARKS,
      async (bmId) => {
        try {
          const bm = await authGet3(
            fetchFn,
            baseUrl,
            allowInsecureHttp,
            apiKey,
            `/api/v1/bookmarks/${encodeURIComponent(bmId)}`,
            ctx.signal
          );
          if (bm && typeof bm === "object") {
            bookmarkMap.set(bmId, bm);
          }
        } catch (err) {
          if (isAbortError(err) || err && err.isAuthError) throw err;
          if (ctx.logger && typeof ctx.logger.warn === "function") {
            ctx.logger.warn(`Karakeep bookmark fetch failed for ${bmId}`, redactError(err));
          }
        }
      },
      ctx.signal
    );
    const grouped = /* @__PURE__ */ new Map();
    for (const { bookmarkId, entry } of highlights) {
      if (!grouped.has(bookmarkId)) {
        grouped.set(bookmarkId, {
          book: extractBookmarkRecord(bookmarkMap.get(bookmarkId) || null, bookmarkId),
          entries: []
        });
      }
      grouped.get(bookmarkId).entries.push(entry);
    }
    const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxTimestampMs) ? new Date(maxTimestampMs).toISOString() : sawAnyEntry || !applySince ? (/* @__PURE__ */ new Date()).toISOString() : new Date(sinceMs).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  function getSettingsSchema5() {
    return [
      {
        key: "karakeepHeading",
        type: "heading",
        title: "Karakeep / Hoarder",
        default: null,
        description: "Sync highlights from your Karakeep (formerly Hoarder) server. Sign in from the Reading Sync panel to enter your API key."
      },
      {
        key: "karakeepEnabled",
        type: "boolean",
        default: true,
        title: "Enable Karakeep sync",
        description: "When enabled, Karakeep / Hoarder highlights are synced automatically and on demand."
      },
      {
        key: "karakeepUrl",
        type: "string",
        default: "",
        title: "Karakeep server URL",
        description: "The web address of your Karakeep / Hoarder server (e.g., https://karakeep.example.com)."
      }
    ];
  }
  var adapter5 = {
    id: "karakeep",
    name: "Karakeep / Hoarder",
    kind: "remote",
    authType: "api-token",
    apiVersionTested: "v1",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION5,
    emptyHint: EMPTY_HINT5,
    quickSetup: QUICK_SETUP5,
    isConfigured: isConfigured5,
    getSettingsSchema: getSettingsSchema5,
    getSecurityWarnings: getSecurityWarnings5,
    signIn: signIn5,
    testConnection: testConnection5,
    fetch: fetchPayloads5
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter5);
  }

  // src/adapters/webdav.js
  var MAX_SINGLE_FILE_BYTES = DEFAULT_MAX_RESPONSE_BYTES;
  var MAX_PROPFIND_BYTES = DEFAULT_MAX_RESPONSE_BYTES;
  var MAX_TOTAL_DOWNLOAD_BYTES = 50 * 1024 * 1024;
  var MAX_CONCURRENT_DOWNLOADS = 4;
  var MAX_TRANSIENT_RETRIES6 = 2;
  var BASE_RETRY_DELAY_MS6 = 250;
  var SKIP_EXTENSIONS = /* @__PURE__ */ new Set([
    ".epub",
    ".pdf",
    ".mobi",
    ".azw3",
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".webp",
    ".svg",
    ".ico",
    ".zip",
    ".cbz",
    ".cbr",
    ".mp3",
    ".m4a",
    ".m4b",
    ".mp4"
  ]);
  var SHORT_DESCRIPTION6 = "Sync highlight files from the top level of a Nextcloud, Synology, or WebDAV folder (subfolders aren't scanned).";
  var EMPTY_HINT6 = "Upload a supported highlight export (e.g., My Clippings.txt, KOReader JSON, Kobo, or Readwise CSV) into your WebDAV folder, then sync again.";
  var INSECURE_HTTP_ERROR6 = "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  var QUICK_SETUP6 = {
    title: "Connect WebDAV Folder",
    defaultKeepSignedIn: false,
    trustNote: "If you stay signed in, your App Password is stored in plain browser localStorage on this computer (outside your synced Logseq graph). Session-only sign-in and a dedicated read-only App Password are recommended.",
    fields: [
      {
        id: "url",
        label: "WebDAV Folder URL",
        type: "url",
        placeholder: "https://cloud.example.com/remote.php/dav/files/user/ReadingExports/",
        required: true
      },
      {
        id: "username",
        label: "Username",
        type: "text",
        placeholder: "WebDAV username",
        required: true
      },
      {
        id: "password",
        label: "Password / App Password",
        type: "password",
        placeholder: "Enter password or App Password",
        required: true,
        secret: true,
        helpText: "Dedicated read-only App Password recommended"
      }
    ]
  };
  var PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';
  function assertSecureTransport6(baseUrl, allowInsecureHttp) {
    if (model_default.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR6);
    }
  }
  function webdavFetch(fetchFn, url, options, externalSignal, consumeFn) {
    return safeFetch(fetchFn, url, options, externalSignal, consumeFn, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      serverName: "WebDAV",
      redirectError: "WebDAV server attempted an unexpected redirect. Check your folder URL.",
      unreachableError: "Can't reach your WebDAV server. Check the folder URL and network connection."
    });
  }
  function encodeBasicAuth(username, password) {
    const raw = `${username}:${password}`;
    if (typeof Buffer === "function") {
      return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
    }
    const utf8 = unescape(encodeURIComponent(raw));
    return `Basic ${btoa(utf8)}`;
  }
  function byteLengthUtf8(text) {
    const str = String(text == null ? "" : text);
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(str).byteLength;
    }
    if (typeof Buffer === "function") {
      return Buffer.byteLength(str, "utf8");
    }
    return str.length;
  }
  async function requestWithRetry2(fetchFn, baseUrl, allowInsecureHttp, targetUrl, options, signal, consumeFn) {
    assertSecureTransport6(baseUrl, allowInsecureHttp);
    let transientAttempt = 0;
    while (true) {
      const outcome = await webdavFetch(
        fetchFn,
        targetUrl,
        {
          ...options,
          redirect: "error"
        },
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES6) {
            const backoffMs = BASE_RETRY_DELAY_MS6 * Math.pow(2, transientAttempt);
            return { needsRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 401 || res.status === 403) {
            const err = new Error("WebDAV rejected your username or password.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (!res.ok && res.status !== 207) {
            throw new Error(formatHttpStatusError("WebDAV", res.status, "request"));
          }
          const value = typeof consumeFn === "function" ? await consumeFn(res, reqSignal) : res;
          return { needsRetry: false, value };
        }
      );
      if (outcome.needsRetry) {
        transientAttempt++;
        await abortableSleep(outcome.delayMs, signal);
        continue;
      }
      return outcome.value;
    }
  }
  function decodeXmlEntities(str) {
    return String(str == null ? "" : str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (full, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) {
        const code = parseInt(entity.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 1114111 ? String.fromCodePoint(code) : "";
      }
      if (entity.startsWith("#")) {
        const code = parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 1114111 ? String.fromCodePoint(code) : "";
      }
      return full;
    });
  }
  function stripHostileDeclarations(xmlText) {
    let text = String(xmlText == null ? "" : xmlText);
    text = text.replace(/<\?[\s\S]*?\?>/g, "");
    text = text.replace(/<!--[\s\S]*?-->/g, "");
    text = text.replace(/<!DOCTYPE\b[^[>]*(?:\[[\s\S]*?\])?\s*>/gi, "");
    text = text.replace(/<!ENTITY\b[^>]*>/gi, "");
    return text;
  }
  function extractTagText(block, localTagName) {
    const pattern = new RegExp(
      `<(?:[A-Za-z0-9_.-]+:)?${localTagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_.-]+:)?${localTagName}>`,
      "i"
    );
    const match = block.match(pattern);
    if (!match) return "";
    return decodeXmlEntities(match[1]).trim();
  }
  function isCollectionBlock(block) {
    const rtMatch = block.match(
      /<(?:[A-Za-z0-9_.-]+:)?resourcetype(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?resourcetype>/i
    );
    if (!rtMatch) return false;
    return /<(?:[A-Za-z0-9_.-]+:)?collection(?:\s|\/|>)/i.test(rtMatch[1]);
  }
  function parsePropfindXml(xmlText) {
    const sanitized = stripHostileDeclarations(xmlText);
    const trimmed = sanitized.trim();
    if (!trimmed || !/<(?:[A-Za-z0-9_.-]+:)?multistatus(?:\s|>|\/)/i.test(trimmed)) {
      throw new Error(
        "WebDAV server response drift on PROPFIND: expected a multistatus XML response, got unexpected content."
      );
    }
    const items = [];
    const responseRe = /<(?:[A-Za-z0-9_.-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?response>/gi;
    let match;
    while ((match = responseRe.exec(sanitized)) !== null) {
      const block = match[1];
      const href = extractTagText(block, "href");
      if (!href) continue;
      const isDir = isCollectionBlock(block);
      const lenStr = extractTagText(block, "getcontentlength");
      const contentLength = lenStr && /^\d+$/.test(lenStr) ? Number(lenStr) : NaN;
      const lastModified = extractTagText(block, "getlastmodified");
      const lastModifiedMs = lastModified ? Date.parse(lastModified) : NaN;
      items.push({
        href,
        isCollection: isDir,
        contentLength,
        lastModified,
        lastModifiedMs
      });
    }
    return items;
  }
  function getFileNameFromUrl(urlObj) {
    const parts = urlObj.pathname.split("/").filter(Boolean);
    const raw = parts.length > 0 ? parts[parts.length - 1] : "";
    try {
      return decodeURIComponent(raw);
    } catch (_) {
      return raw;
    }
  }
  function getLowerExtension(fileName) {
    const idx = fileName.lastIndexOf(".");
    if (idx < 0) return "";
    return fileName.slice(idx).toLowerCase();
  }
  function getOrderedFileAdapters() {
    if (!registry_default || typeof registry_default.getFileAdapters !== "function") return [];
    const list = registry_default.getFileAdapters().slice();
    list.sort((a, b) => {
      if (a.id === "readwise-csv" && b.id !== "readwise-csv") return 1;
      if (b.id === "readwise-csv" && a.id !== "readwise-csv") return -1;
      return 0;
    });
    return list;
  }
  function parseTimestampMs6(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1e3;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function getBaseUrl4(settings, session) {
    const raw = session && session.baseUrl || settings && settings.webdavUrl || "";
    try {
      return model_default.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }
  function resolveFetchFn5(ctx) {
    const fn = ctx && ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for WebDAV adapter.");
    return fn;
  }
  function isConfigured6(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl4(s, session);
    const hasCreds = Boolean(
      session && model_default.cleanText(session.username || "") && session.password != null && String(session.password) !== ""
    );
    return Boolean(s.webdavEnabled !== false && baseUrl && hasCreds);
  }
  function getSecurityWarnings6(settings, session) {
    const s = settings || {};
    if (s.webdavEnabled === false) return "";
    const url = session && session.baseUrl || s.webdavUrl || "";
    if (model_default.isInsecureHttpUrl(url)) {
      return "Warning: Your WebDAV folder URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }
  async function listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, signal) {
    const folderUrl = `${baseUrl}/`;
    const xmlText = await requestWithRetry2(
      fetchFn,
      baseUrl,
      allowInsecureHttp,
      folderUrl,
      {
        method: "PROPFIND",
        headers: {
          Authorization: authHeader,
          Depth: "1",
          "Content-Type": "application/xml; charset=utf-8",
          Accept: "application/xml, text/xml"
        },
        body: PROPFIND_BODY
      },
      signal,
      (res, reqSignal) => readResponseTextWithLimit(res, MAX_PROPFIND_BYTES, reqSignal)
    );
    return parsePropfindXml(xmlText);
  }
  function selectCandidateFiles(entries, baseUrl, sinceMs, applySince) {
    const expectedUrl = new URL(`${baseUrl}/`);
    const expectedOrigin = expectedUrl.origin;
    const expectedPath = expectedUrl.pathname.replace(/\/+$/, "");
    const candidates = [];
    for (const item of entries) {
      if (item.isCollection) continue;
      let resolved;
      try {
        resolved = new URL(item.href, expectedUrl);
      } catch (_) {
        continue;
      }
      if (resolved.origin !== expectedOrigin) continue;
      const itemPath = resolved.pathname.replace(/\/+$/, "");
      if (itemPath === expectedPath) continue;
      const fileName = getFileNameFromUrl(resolved);
      if (!fileName) continue;
      const ext = getLowerExtension(fileName);
      if (ext && SKIP_EXTENSIONS.has(ext)) continue;
      if (Number.isFinite(item.contentLength) && item.contentLength > MAX_SINGLE_FILE_BYTES) continue;
      if (applySince && Number.isFinite(item.lastModifiedMs) && item.lastModifiedMs < sinceMs) continue;
      candidates.push({
        url: resolved.href,
        fileName,
        contentLength: item.contentLength,
        lastModifiedMs: item.lastModifiedMs
      });
    }
    return candidates;
  }
  async function signIn6(ctx = {}) {
    const fetchFn = resolveFetchFn5(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(creds.url || creds.baseUrl || settings.webdavUrl || "");
    const username = model_default.cleanText(creds.username || "");
    const password = creds.password != null ? String(creds.password) : "";
    if (!baseUrl || !username || !password) {
      throw new Error("WebDAV folder URL, username, and password are required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const authHeader = encodeBasicAuth(username, password);
    const entries = await listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, ctx.signal);
    const candidates = selectCandidateFiles(entries, baseUrl, NaN, false);
    return {
      ok: true,
      session: { baseUrl, username, password },
      info: { fileCount: candidates.length }
    };
  }
  async function testConnection6(ctx = {}) {
    const fetchFn = resolveFetchFn5(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.webdavUrl || "");
    const username = model_default.cleanText(session.username || "");
    const password = session.password != null ? String(session.password) : "";
    if (!baseUrl || !username || !password) {
      throw new Error("Sign in with your WebDAV folder URL, username, and password first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const authHeader = encodeBasicAuth(username, password);
    const entries = await listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, ctx.signal);
    const candidates = selectCandidateFiles(entries, baseUrl, NaN, false);
    return {
      ok: true,
      entryCount: candidates.length,
      insecureHttp: model_default.isInsecureHttpUrl(baseUrl)
    };
  }
  async function fetchPayloads6(ctx = {}) {
    const fetchFn = resolveFetchFn5(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model_default.normalizeBaseUrl(session.baseUrl || settings.webdavUrl || "");
    const username = model_default.cleanText(session.username || "");
    const password = session.password != null ? String(session.password) : "";
    if (!baseUrl || !username || !password) {
      throw new Error("Sign in with your WebDAV folder URL, username, and password first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs6(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const authHeader = encodeBasicAuth(username, password);
    const entries = await listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, ctx.signal);
    const candidates = selectCandidateFiles(entries, baseUrl, sinceMs, applySince);
    const fileAdapters = getOrderedFileAdapters();
    const warnings = [];
    let totalDownloadedBytes = 0;
    let budgetExceeded = false;
    const pushWarn = (msg, err) => {
      warnings.push(msg);
      if (ctx.logger && typeof ctx.logger.warn === "function") {
        if (err !== void 0) {
          ctx.logger.warn(msg, redactError(err));
        } else {
          ctx.logger.warn(msg);
        }
      }
    };
    const downloaded = await mapWithConcurrency(
      candidates,
      MAX_CONCURRENT_DOWNLOADS,
      async (file) => {
        if (budgetExceeded) {
          return null;
        }
        if (Number.isFinite(file.contentLength) && totalDownloadedBytes + file.contentLength > MAX_TOTAL_DOWNLOAD_BYTES) {
          budgetExceeded = true;
          pushWarn(`WebDAV total download cap reached; skipping ${file.fileName}`);
          return null;
        }
        const fileText = await requestWithRetry2(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          file.url,
          {
            method: "GET",
            headers: { Authorization: authHeader }
          },
          ctx.signal,
          (res, reqSignal) => readResponseTextWithLimit(res, MAX_SINGLE_FILE_BYTES, reqSignal)
        );
        const bytes = byteLengthUtf8(fileText);
        if (totalDownloadedBytes + bytes > MAX_TOTAL_DOWNLOAD_BYTES) {
          budgetExceeded = true;
          pushWarn(`WebDAV total download cap reached; skipping ${file.fileName}`);
          return null;
        }
        totalDownloadedBytes += bytes;
        return { file, fileText };
      },
      ctx.signal
    );
    const payloads = [];
    let maxModifiedMs = NaN;
    for (const item of downloaded) {
      if (!item) continue;
      const { file, fileText } = item;
      if (Number.isFinite(file.lastModifiedMs) && (!Number.isFinite(maxModifiedMs) || file.lastModifiedMs > maxModifiedMs)) {
        maxModifiedMs = file.lastModifiedMs;
      }
      const matched = fileAdapters.find(
        (adapter15) => typeof adapter15.canHandleFile === "function" && adapter15.canHandleFile(file.fileName, fileText)
      );
      if (!matched) continue;
      const parsed = await matched.fetch({
        settings,
        fileName: file.fileName,
        fileText,
        logger: ctx.logger
      });
      if (Array.isArray(parsed)) {
        for (const p of parsed) {
          payloads.push(p);
        }
      }
    }
    if (returnEnvelope) {
      const nextCursor = Number.isFinite(maxModifiedMs) ? new Date(maxModifiedMs).toISOString() : applySince ? new Date(sinceMs).toISOString() : (/* @__PURE__ */ new Date()).toISOString();
      return { payloads, nextCursor, warnings };
    }
    return payloads;
  }
  function getSettingsSchema6() {
    return [
      {
        key: "webdavHeading",
        type: "heading",
        title: "WebDAV Folder",
        default: null,
        description: "Sync highlight files automatically from a Nextcloud, Synology, or WebDAV folder. Sign in from the Reading Sync panel."
      },
      {
        key: "webdavEnabled",
        type: "boolean",
        default: true,
        title: "Enable WebDAV sync",
        description: "When enabled, supported highlight files in your WebDAV folder are synced automatically and on demand."
      },
      {
        key: "webdavUrl",
        type: "string",
        default: "",
        title: "WebDAV folder URL",
        description: "The URL of your WebDAV folder (e.g., https://cloud.example.com/remote.php/dav/files/user/ReadingExports/)."
      }
    ];
  }
  var adapter6 = {
    id: "webdav",
    name: "WebDAV Folder",
    kind: "remote",
    authType: "webdav",
    apiVersionTested: "RFC 4918",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION6,
    emptyHint: EMPTY_HINT6,
    quickSetup: QUICK_SETUP6,
    isConfigured: isConfigured6,
    getSettingsSchema: getSettingsSchema6,
    getSecurityWarnings: getSecurityWarnings6,
    signIn: signIn6,
    testConnection: testConnection6,
    fetch: fetchPayloads6
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter6);
  }

  // src/adapters/kindle.js
  var EXPORT_GUIDE = "Connect your Kindle and pick Documents/My Clippings.txt, or in the Kindle app choose Notebook \u2192 Export \u2192 Save.";
  var SHORT_DESCRIPTION7 = "Highlights and notes from Kindle devices and Kindle apps.";
  function stripBom(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function normalizeWhitespace(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }
  function fallbackTitleFromFileName(fileName) {
    if (!fileName) return "Kindle Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Kindle Import";
  }
  function buildKindleSyncId(bookKey, entryType, anchor, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedAnchor = String(anchor || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText] : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
    return `kindle:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function parseTitleAndAuthors(rawLine) {
    const line = model_default.sanitizeSingleLine(rawLine);
    if (!line) return { title: "Untitled Book", authors: [] };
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
          const authors = authorRaw ? authorRaw.includes(";") ? authorRaw.split(/\s*;\s*/).map(model_default.sanitizeSingleLine).filter(Boolean) : [model_default.sanitizeSingleLine(authorRaw)] : [];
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
    if (/\byour highlight\b|\bhighlight\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\byour note\b|\bnote\b/.test(metaLower)) return "NOTE";
    if (/\byour bookmark\b|\bbookmark\b/.test(metaLower)) return "BOOKMARK";
    if (/\btu subrayado\b|\btu resaltado\b|\bsubrayado\b|\bresaltado\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\btu nota\b|\bnota\b/.test(metaLower)) return "NOTE";
    if (/\btu marcador\b|\bmarcador\b/.test(metaLower)) return "BOOKMARK";
    if (/\bihre markierung\b|\bmarkierung\b/.test(metaLower)) return "HIGHLIGHT";
    if (/\bihre notiz\b|\bnotiz\b/.test(metaLower)) return "NOTE";
    if (/\bihr lesezeichen\b|\blesezeichen\b/.test(metaLower)) return "BOOKMARK";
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
    return model_default.normalizeTimestamp(datePart);
  }
  function parseClippingMeta(rawMeta) {
    const meta = model_default.sanitizeSingleLine(rawMeta).replace(/^[-\u2013\u2014]\s*/, "");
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
        const sameLoc = item.locRange && existing.locRange && rangesOverlapOrAdjacent(item.locRange, existing.locRange, 0) || !item.locRange && !existing.locRange && item.pageRange && existing.pageRange && rangesOverlapOrAdjacent(item.pageRange, existing.pageRange, 0);
        if (!sameLoc) continue;
        if (normText === existingNorm) {
          if (item.createdAt && (!existing.createdAt || item.createdAt >= existing.createdAt)) {
            kept[i] = item;
          }
          skip = true;
          break;
        }
        if (normText.includes(existingNorm)) {
          kept[i] = item;
          replaced = true;
          break;
        }
        if (existingNorm.includes(normText)) {
          skip = true;
          break;
        }
      }
      if (!skip && !replaced) {
        kept.push(item);
      }
    }
    return kept.filter((item, idx) => {
      const normText = normalizeWhitespace(item.text).toLowerCase();
      for (let j = 0; j < kept.length; j++) {
        if (j === idx) continue;
        const other = kept[j];
        const sameLoc = item.locRange && other.locRange && rangesOverlapOrAdjacent(item.locRange, other.locRange, 0) || !item.locRange && !other.locRange && item.pageRange && other.pageRange && rangesOverlapOrAdjacent(item.pageRange, other.pageRange, 0);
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
    const clean = model_default.cleanText(noteText);
    if (!clean) return;
    if (!target.note) {
      target.note = clean;
    } else if (!target.note.includes(clean)) {
      target.note = `${target.note}

${clean}`;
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
      const seenIds = /* @__PURE__ */ new Set();
      const entries = [];
      for (const item of combined) {
        const anchor = item.locRange ? `loc:${item.locRange.label}` : item.pageRange ? `page:${item.pageRange.label}` : item.createdAt || item.locator;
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
          model_default.normalizeEntry({
            sourceId: "kindle",
            syncId,
            entryType: item.entryType,
            text: item.text,
            note: item.note,
            locator: item.locator,
            chapter: item.chapter || "",
            color: item.color || "",
            position: item.locRange ? item.locRange.start : item.pageRange ? item.pageRange.start : void 0,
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
    const cleanTitle = model_default.sanitizeSingleLine(title) || "Untitled Book";
    const authorArr = Array.isArray(authors) ? authors.map(model_default.sanitizeSingleLine).filter(Boolean) : [];
    const key = `${cleanTitle.toLowerCase()}\0${authorArr.join(", ").toLowerCase()}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        book: model_default.normalizeBook({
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
    const grouped = /* @__PURE__ */ new Map();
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
      const body = model_default.cleanText(bodyLines.join("\n"));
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
    return String(str == null ? "" : str).replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 1114111 ? String.fromCodePoint(code) : "";
    }).replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 1114111 ? String.fromCodePoint(code) : "";
    }).replace(/&nbsp;/gi, " ").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");
  }
  function stripHtmlTags(html2) {
    return decodeHtmlEntities(
      String(html2 == null ? "" : html2).replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div)>/gi, "\n").replace(/<[^>]*>/g, "")
    );
  }
  function parseHtml(html2, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const safeHtml = stripBom(html2).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
    const blockRe = /<(div|h[1-6]|p)\b[^>]*class\s*=\s*["'][^"']*\b(bookTitle|authors|sectionHeading|noteHeading|noteText)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
    const grouped = /* @__PURE__ */ new Map();
    let currentTitle = fallbackTitleFromFileName(fileName);
    let currentAuthors = [];
    let currentChapter = "";
    let pendingHeading = null;
    let index = 0;
    function flushPending(bodyText) {
      if (!pendingHeading) return;
      const h = pendingHeading;
      pendingHeading = null;
      const body = model_default.cleanText(bodyText);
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
      const plain = model_default.cleanText(stripHtmlTags(innerHtml));
      if (cls === "bookTitle") {
        flushPending("");
        if (plain) currentTitle = model_default.sanitizeSingleLine(plain);
        currentAuthors = [];
        currentChapter = "";
      } else if (cls === "authors") {
        if (plain) {
          currentAuthors = plain.includes(";") ? plain.split(/\s*;\s*/).map(model_default.sanitizeSingleLine).filter(Boolean) : [model_default.sanitizeSingleLine(plain)];
        }
      } else if (cls === "sectionHeading") {
        flushPending("");
        currentChapter = model_default.sanitizeSingleLine(plain);
      } else if (cls === "noteHeading") {
        flushPending("");
        const headingText = model_default.sanitizeSingleLine(plain);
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
          locator: locParts.join(" \xB7 ")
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
      throw new Error("This Kindle spreadsheet file looks empty \u2014 there are no highlights or notes inside.");
    }
    let defaultTitle = fallbackTitleFromFileName(fileName);
    let defaultAuthors = [];
    let headerRowIndex = -1;
    const firstCell = model_default.cleanText(rows[0][0] || "");
    if (/^your kindle notes for:?$/i.test(firstCell)) {
      if (rows[1] && rows[1][0]) {
        defaultTitle = model_default.sanitizeSingleLine(rows[1][0]);
      }
      if (rows[2] && rows[2][0] && /^by\s+/i.test(rows[2][0].trim())) {
        const authorText = model_default.sanitizeSingleLine(rows[2][0].trim().replace(/^by\s+/i, ""));
        defaultAuthors = authorText ? authorText.includes(";") ? authorText.split(/\s*;\s*/).map(model_default.sanitizeSingleLine).filter(Boolean) : [authorText] : [];
      }
    }
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const normalized = rows[r].map((c) => c.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"));
      const hasAnnotationCol = normalized.some(
        (h) => ["annotation", "highlight", "quote", "text", "note"].includes(h)
      );
      const hasMetaCol = normalized.some(
        (h) => ["annotation_type", "type", "location", "page", "starred", "title", "book_title"].includes(h)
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
    const grouped = /* @__PURE__ */ new Map();
    let index = 0;
    for (let r = headerRowIndex + 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = (col.title != null ? model_default.sanitizeSingleLine(cells[col.title]) : "") || defaultTitle;
      const rowAuthor = col.author != null ? model_default.sanitizeSingleLine(cells[col.author]) : "";
      const authors = rowAuthor ? rowAuthor.includes(";") ? rowAuthor.split(/\s*;\s*/).map(model_default.sanitizeSingleLine).filter(Boolean) : [rowAuthor] : defaultAuthors;
      const rawType = col.type != null ? model_default.sanitizeSingleLine(cells[col.type]) : "";
      const rawLoc = col.location != null ? model_default.sanitizeSingleLine(cells[col.location]) : "";
      const rawPage = col.page != null ? model_default.sanitizeSingleLine(cells[col.page]) : "";
      const chapter = col.chapter != null ? model_default.sanitizeSingleLine(cells[col.chapter]) : "";
      let color = col.color != null ? model_default.sanitizeSingleLine(cells[col.color]).toLowerCase() : "";
      const rawAnnotation = col.annotation != null ? model_default.cleanText(cells[col.annotation]) : "";
      const rawNote = col.note != null ? model_default.cleanText(cells[col.note]) : "";
      const createdAt = col.timestamp != null ? model_default.normalizeTimestamp(cells[col.timestamp]) : "";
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
      const text2 = entryType === "HIGHLIGHT" ? rawAnnotation : "";
      const note = entryType === "NOTE" ? rawNote || rawAnnotation : rawNote;
      if (entryType === "HIGHLIGHT" && !text2) continue;
      if (entryType === "NOTE" && !note) continue;
      const group = getOrCreateGroup(grouped, title, authors);
      const record = {
        entryType,
        text: text2,
        note,
        locator: locParts.join(" \xB7 "),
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
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || /^\s*(?:<!doctype\s+html|<html\b|<div\b)/i.test(sample)) {
      const hasBookTitle = /\bclass\s*=\s*["'][^"']*\bbookTitle\b/i.test(sample);
      const hasNoteHeading = /\bclass\s*=\s*["'][^"']*\bnoteHeading\b/i.test(sample);
      const hasKindleBody = /\bclass\s*=\s*["'][^"']*\b(?:noteText|highlight_[a-z]+)\b/i.test(sample) || sampleLower.includes("notebook export") || sampleLower.includes("kindle");
      return hasBookTitle && (hasNoteHeading || hasKindleBody);
    }
    if (lowerName.endsWith(".csv")) {
      if (sampleLower.includes("your kindle notes for")) return true;
      const lines = sample.split(/\r\n|\r|\n/).slice(0, 12);
      for (const line of lines) {
        const lower = line.toLowerCase();
        if (lower.includes("annotation type") && lower.includes("annotation") && (lower.includes("location") || lower.includes("page") || lower.includes("starred"))) {
          return true;
        }
      }
      return false;
    }
    if (lowerName.endsWith(".txt") || sample.includes("==========")) {
      const hasDivider = /^={5,}\s*$/m.test(sample);
      const hasMeta = /(?:^|\n)\s*[-\u2013\u2014]\s*(?:your\s+(?:highlight|note|bookmark)|tu\s+(?:subrayado|resaltado|nota|marcador)|ihre?\s+(?:markierung|notiz|lesezeichen)|votre\s+(?:surlignement|note|signet))/i.test(
        sample
      );
      return hasDivider && hasMeta;
    }
    return false;
  }
  async function fetchPayloads7(ctx = {}) {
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
  function getSettingsSchema7() {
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
  var adapter7 = {
    id: "kindle",
    name: "Kindle",
    kind: "file",
    apiVersionTested: "My Clippings / Notebook HTML / CSV",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION7,
    fileAccept: ".txt,.html,.htm,.csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE,
    isConfigured: () => true,
    canHandleFile,
    fetch: fetchPayloads7,
    getSettingsSchema: getSettingsSchema7,
    parseClippings,
    parseHtml,
    parseCsv
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter7);
  }

  // src/adapters/koreader.js
  var EXPORT_GUIDE2 = "In KOReader, choose Tools \u2192 Export Highlights (save as JSON), or pick the metadata.epub.lua file inside the book's .sdr folder.";
  var SHORT_DESCRIPTION8 = "Highlights and notes exported from KOReader.";
  var MAX_LUA_SIZE = 10 * 1024 * 1024;
  var MAX_LUA_DEPTH = 40;
  var MAX_LUA_NODES = 2e5;
  function stripBom2(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName2(fileName) {
    if (!fileName) return "KOReader Import";
    let base = String(fileName).replace(/^.*[/\\]/, "");
    base = base.replace(/^metadata\.[^.]+\.lua$/i, "").replace(/\.sdr$/i, "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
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
      return model_default.normalizeIsbn13(m[1]);
    }
    if (/^[0-9Xx][0-9Xx\s-]{8,17}$/.test(str.trim())) {
      return model_default.normalizeIsbn13(str);
    }
    return "";
  }
  function parseAuthorsField(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map(model_default.sanitizeSingleLine).filter(Boolean);
    }
    const str = String(raw).replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!str) return [];
    if (str.includes("\n")) {
      return str.split("\n").map(model_default.sanitizeSingleLine).filter(Boolean);
    }
    if (str.includes(";")) {
      return str.split(/\s*;\s*/).map(model_default.sanitizeSingleLine).filter(Boolean);
    }
    return model_default.normalizeBook({ sourceId: "koreader", title: "_", authors: str }).authors;
  }
  function buildKOReaderSyncId(bookKey, entryType, anchor, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedAnchor = String(anchor || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText] : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
    return `koreader:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function parseLuaTable(source) {
    const src = stripBom2(source);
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
        "This KOReader file couldn't be read \u2014 it may be incomplete or corrupted. Try exporting your highlights from KOReader again."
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
        if (ch === " " || ch === "	" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v") {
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
      pos++;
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
            out += "	";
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
            if (code > 1114111) fail("unicode escape out of range");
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
        const val2 = Number(hexStr);
        if (Number.isNaN(val2)) {
          const parsed = parseInt(hexStr, 16);
          if (Number.isNaN(parsed)) fail(`invalid number '${hexStr}'`);
          return parsed;
        }
        return val2;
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
      if (ch >= "0" && ch <= "9" || (ch === "-" || ch === "+") && src[pos + 1] >= "0" && src[pos + 1] <= "9" || ch === "." && src[pos + 1] >= "0" && src[pos + 1] <= "9") {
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
      pos++;
      const dict = /* @__PURE__ */ Object.create(null);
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
            const val = readLongBracketContent(eqCount);
            if (val !== null) {
              dict[String(nextIndex)] = val;
              arrayItems.push(val);
            }
            nextIndex++;
          } else {
            pos++;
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
            pos++;
            const val = parseValue(depth + 1);
            hasNamedKey = true;
            if (val !== null && ident !== "__proto__" && ident !== "constructor" && ident !== "prototype") {
              dict[ident] = val;
            }
          } else {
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
      return Object.keys(col).sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return a.localeCompare(b);
      }).map((k) => col[k]);
    }
    return [];
  }
  function formatLocator2(chapter, page) {
    const parts = [];
    if (chapter) parts.push(chapter);
    if (page != null && String(page).trim() !== "") {
      parts.push(`page ${String(page).trim()}`);
    }
    return parts.join(" \xB7 ");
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
    const seen = /* @__PURE__ */ new Set();
    const entries = [];
    for (const item of filtered) {
      const anchor = item.pos0 || item.locator || item.createdAt;
      const syncId = buildKOReaderSyncId(book.externalBookId, item.entryType, anchor, item.text, item.note);
      if (seen.has(syncId)) continue;
      seen.add(syncId);
      entries.push(
        model_default.normalizeEntry({
          sourceId: "koreader",
          syncId,
          entryType: item.entryType,
          text: item.text,
          note: item.note,
          locator: item.locator,
          chapter: item.chapter,
          color: item.color,
          position: item.pageNum != null ? item.pageNum : void 0,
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
    const title = model_default.sanitizeSingleLine(props.title) || titleFromDocPath(data.doc_path) || fallbackTitleFromFileName2(fileName);
    const authors = parseAuthorsField(props.authors || props.author);
    const isbn = extractIsbnFromIdentifiers(props.identifiers || props.isbn);
    const md5 = model_default.cleanText(data.partial_md5_checksum || "");
    const book = model_default.normalizeBook({
      sourceId: "koreader",
      externalBookId: md5 ? `koreader:book:${md5}` : void 0,
      title,
      authors,
      isbn,
      publisher: model_default.sanitizeSingleLine(props.publisher || "")
    });
    const rawEntries = [];
    let index = 0;
    const annotations = valuesOfLuaCollection(data.annotations);
    for (const ann of annotations) {
      if (!ann || typeof ann !== "object") continue;
      const text2 = model_default.cleanText(ann.text || "");
      const note = model_default.cleanText(ann.note || "");
      const chapter = model_default.sanitizeSingleLine(ann.chapter || "");
      const pageRaw = ann.pageno != null ? ann.pageno : ann.page;
      const pageNum = extractNumericPage(pageRaw);
      const color = model_default.cleanText(ann.color || "");
      const createdAt = model_default.normalizeTimestamp(ann.datetime || ann.time || "");
      const updatedAt = model_default.normalizeTimestamp(ann.datetime_updated || createdAt);
      const pos0 = typeof ann.pos0 === "string" ? ann.pos0 : "";
      let entryType = "";
      if (text2) entryType = "HIGHLIGHT";
      else if (note) entryType = "NOTE";
      else entryType = "BOOKMARK";
      rawEntries.push({
        entryType,
        text: text2,
        note,
        chapter,
        color,
        locator: formatLocator2(chapter, pageNum != null ? pageNum : ""),
        pageNum,
        pos0,
        createdAt,
        updatedAt,
        index: index++
      });
    }
    if (annotations.length === 0 && data.highlight && typeof data.highlight === "object") {
      for (const pageKey of Object.keys(data.highlight)) {
        const pageNum = extractNumericPage(pageKey);
        const items = valuesOfLuaCollection(data.highlight[pageKey]);
        for (const h of items) {
          if (!h || typeof h !== "object") continue;
          const text2 = model_default.cleanText(h.text || "");
          const note = model_default.cleanText(h.note || "");
          const chapter = model_default.sanitizeSingleLine(h.chapter || "");
          const color = model_default.cleanText(h.color || "");
          const createdAt = model_default.normalizeTimestamp(h.datetime || "");
          const pos0 = typeof h.pos0 === "string" ? h.pos0 : "";
          if (!text2 && !note) continue;
          rawEntries.push({
            entryType: text2 ? "HIGHLIGHT" : "NOTE",
            text: text2,
            note,
            chapter,
            color,
            locator: formatLocator2(chapter, pageNum != null ? pageNum : ""),
            pageNum,
            pos0,
            createdAt,
            updatedAt: createdAt,
            index: index++
          });
        }
      }
    }
    const bookmarks = valuesOfLuaCollection(data.bookmarks);
    for (const bm of bookmarks) {
      if (!bm || typeof bm !== "object") continue;
      const chapter = model_default.sanitizeSingleLine(bm.chapter || "");
      const pageNum = extractNumericPage(bm.pageno != null ? bm.pageno : bm.page);
      const createdAt = model_default.normalizeTimestamp(bm.datetime || "");
      const note = model_default.cleanText(bm.notes || bm.note || "");
      rawEntries.push({
        entryType: "BOOKMARK",
        text: "",
        note,
        chapter,
        color: "",
        locator: formatLocator2(chapter, pageNum != null ? pageNum : ""),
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
    const title = model_default.sanitizeSingleLine(doc.title || props.title || "") || titleFromDocPath(doc.file || doc.doc_path) || fallbackTitleFromFileName2(fileName);
    const authors = parseAuthorsField(doc.author || doc.authors || props.authors || props.author);
    const isbn = extractIsbnFromIdentifiers(doc.isbn || doc.isbn13 || doc.identifiers || props.identifiers) || "";
    const md5 = model_default.cleanText(doc.md5sum || doc.partial_md5_checksum || "");
    const book = model_default.normalizeBook({
      sourceId: "koreader",
      externalBookId: md5 ? `koreader:book:${md5}` : void 0,
      title,
      authors,
      isbn,
      publisher: model_default.sanitizeSingleLine(doc.publisher || props.publisher || ""),
      year: model_default.extractYear(doc.year || doc.published || "")
    });
    const items = [];
    if (Array.isArray(doc.entries)) {
      for (let i = 0; i < doc.entries.length; i++) items.push(doc.entries[i]);
    }
    if (Array.isArray(doc.annotations)) {
      for (let i = 0; i < doc.annotations.length; i++) items.push(doc.annotations[i]);
    }
    if (Array.isArray(doc.highlights)) {
      for (let i = 0; i < doc.highlights.length; i++) items.push(doc.highlights[i]);
    }
    if (Array.isArray(doc.bookmarks)) {
      for (const b of doc.bookmarks) {
        if (b && typeof b === "object") items.push({ ...b, __forcedType: "BOOKMARK" });
      }
    }
    const rawEntries = [];
    let index = 0;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const text = model_default.cleanText(item.text || item.highlight || "");
      const note = model_default.cleanText(item.note || item.notes || "");
      const chapter = model_default.sanitizeSingleLine(item.chapter || "");
      const pageRaw = item.page != null ? item.page : item.pageno;
      const pageNum = extractNumericPage(pageRaw);
      const color = model_default.cleanText(item.color || "");
      const createdAt = model_default.normalizeTimestamp(item.time || item.datetime || item.created_at || "");
      const updatedAt = model_default.normalizeTimestamp(item.datetime_updated || item.updated_at || createdAt);
      const pos0 = typeof item.pos0 === "string" ? item.pos0 : "";
      const rawType = model_default.cleanText(item.__forcedType || item.type || item.entryType || item.kind || "").toUpperCase();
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
        locator: formatLocator2(chapter, pageNum != null ? pageNum : ""),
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
      data = JSON.parse(stripBom2(text));
    } catch (_) {
      throw new Error("We couldn't read this KOReader JSON file. Check that it is valid JSON.");
    }
    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (d) => d && typeof d === "object" && (Array.isArray(d.entries) || Array.isArray(d.annotations) || Array.isArray(d.highlights))
      );
      if (looksLikeBooks) {
        return data.flatMap((doc) => doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []);
      }
      const grouped = /* @__PURE__ */ new Map();
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model_default.sanitizeSingleLine(item.title || item.book || "") || fallbackTitleFromFileName2(fileName);
        const author = item.author || item.authors || "";
        const key = `${title.toLowerCase()}\0${String(author).toLowerCase()}`;
        if (!grouped.has(key)) {
          grouped.set(key, { title, author, isbn: item.isbn || "", entries: [] });
        }
        grouped.get(key).entries.push(item);
      }
      return Array.from(grouped.values()).flatMap((g) => parseJsonDocument(g, fileName, options));
    }
    if (data && typeof data === "object") {
      if (Array.isArray(data.documents)) {
        return data.documents.flatMap(
          (doc) => doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []
        );
      }
      if (Array.isArray(data.books)) {
        return data.books.flatMap(
          (doc) => doc && typeof doc === "object" ? parseJsonDocument(doc, fileName, options) : []
        );
      }
      return parseJsonDocument(data, fileName, options);
    }
    throw new Error("This file doesn't look like a KOReader highlight export.");
  }
  function canHandleFile2(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    const sample = stripBom2(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
    if (!sample) return false;
    if (lowerName.endsWith(".lua") || /^(--[^\n]*\n\s*)*return\s*\{/.test(sample)) {
      const hasKOReaderKey = /\["?(?:doc_props|annotations|partial_md5_checksum|doc_path|percent_finished|highlight|bookmarks)"?\]\s*=/.test(sample) || /\b(?:doc_props|annotations|partial_md5_checksum|doc_path|percent_finished)\s*=/.test(sample);
      return hasKOReaderKey;
    }
    if (lowerName.endsWith(".json") || sample.startsWith("{") || sample.startsWith("[")) {
      if (/"(?:readingJourney|titleId|overdrive)"\s*:/.test(sample) || /anno\.jsonld/i.test(sample) || /"schemaVersion"\s*:/.test(sample) && /"payloads"\s*:/.test(sample)) {
        return false;
      }
      let data;
      try {
        data = JSON.parse(sample);
      } catch (_) {
        if (/"book"\s*:\s*\{/.test(sample) && /"entries"\s*:\s*\[/.test(sample)) return false;
        const hasDocs = /"(?:documents|books)"\s*:\s*\[/.test(sample) && /"entries"\s*:\s*\[/.test(sample);
        const hasEntries = /"entries"\s*:\s*\[/.test(sample) && /"(?:page|pageno|chapter|time|datetime|drawer)"\s*:/.test(sample);
        const hasDocProps = /"doc_props"\s*:/.test(sample) || /"partial_md5_checksum"\s*:/.test(sample);
        return hasDocs || hasEntries || hasDocProps;
      }
      const isKOReaderDoc = (obj) => {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
        if (obj.readingJourney || obj.titleId || obj.overdrive) return false;
        if (obj.schemaVersion != null && Array.isArray(obj.payloads)) return false;
        if (obj.book && typeof obj.book === "object" && !Array.isArray(obj.book) && Array.isArray(obj.entries)) return false;
        const t = obj.type || obj["@type"];
        if (t === "Annotation" || t === "AnnotationPage" || t === "AnnotationCollection" || Array.isArray(t) && t.some((x) => x === "Annotation" || x === "AnnotationPage" || x === "AnnotationCollection")) {
          return false;
        }
        if (obj.doc_props || obj.partial_md5_checksum) return true;
        if (Array.isArray(obj.entries)) {
          return obj.entries.some(
            (e) => e && typeof e === "object" && (e.text !== void 0 || e.note !== void 0) && (e.page !== void 0 || e.pageno !== void 0 || e.time !== void 0 || e.datetime !== void 0 || e.chapter !== void 0 || e.drawer !== void 0)
          );
        }
        if (Array.isArray(obj.annotations)) {
          return obj.annotations.some(
            (e) => e && typeof e === "object" && (e.pageno !== void 0 || e.pos0 !== void 0 || e.datetime !== void 0 || e.drawer !== void 0)
          );
        }
        return false;
      };
      const isKOReaderFlatEntry = (e) => Boolean(
        e && typeof e === "object" && !Array.isArray(e) && (e.title || e.book) && (e.text !== void 0 || e.note !== void 0) && (e.pageno !== void 0 || e.pos0 !== void 0 || e.drawer !== void 0)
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
  async function fetchPayloads8(ctx = {}) {
    const fileText = stripBom2(ctx.fileText);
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
  function getSettingsSchema8() {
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
  var adapter8 = {
    id: "koreader",
    name: "KOReader",
    kind: "file",
    apiVersionTested: "JSON Export / Lua sdr",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION8,
    fileAccept: ".json,.lua",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE2,
    isConfigured: () => true,
    canHandleFile: canHandleFile2,
    fetch: fetchPayloads8,
    getSettingsSchema: getSettingsSchema8,
    parseJson,
    parseLua,
    parseLuaTable
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter8);
  }

  // src/adapters/kobo.js
  var SHORT_DESCRIPTION9 = "Highlights and notes exported from Kobo e-readers or Calibre.";
  var EXPORT_GUIDE3 = "Export your book annotations from Kobo (Digital Editions .annot file) or via Calibre / Kobo Utilities as JSON, CSV, or text.";
  function stripBom3(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName3(fileName) {
    if (!fileName) return "Kobo Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Kobo Import";
  }
  function buildKoboSyncId(bookKey, entryType, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model_default.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, anchor, normalizedText] : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `kobo:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function dedupeEntries(entries) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const entry of entries) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
      out.push(entry);
    }
    return out;
  }
  function normalizeGroupKey(title, author, isbn) {
    const normIsbn = model_default.sanitizeSingleLine(isbn).replace(/[\s-]+/g, "").toLowerCase();
    if (normIsbn) return `isbn:${normIsbn}`;
    const normTitle = model_default.sanitizeSingleLine(title).toLowerCase();
    const normAuthor = (Array.isArray(author) ? author.map(model_default.sanitizeSingleLine).filter(Boolean).join(", ") : model_default.sanitizeSingleLine(author)).toLowerCase();
    return `${normTitle}\0${normAuthor}`;
  }
  function normalizeEntryType(rawType, text, note, locator) {
    const t = model_default.cleanText(rawType).toUpperCase();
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
  function stripXmlPreambleAndComments(xml) {
    let s = stripBom3(xml);
    s = s.replace(/<\?xml[\s\S]*?\?>/gi, "");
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
  function decodeXmlEntities2(str) {
    if (!str) return "";
    return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) {
        const cp = parseInt(entity.slice(2), 16);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 1114111 && !(cp >= 55296 && cp <= 57343)) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
      if (entity.startsWith("#")) {
        const cp = parseInt(entity.slice(1), 10);
        if (Number.isInteger(cp) && cp >= 0 && cp <= 1114111 && !(cp >= 55296 && cp <= 57343)) {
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
        parts.push(decodeXmlEntities2(raw.slice(i).replace(/<[^>]*>/g, "")));
        break;
      }
      parts.push(decodeXmlEntities2(raw.slice(i, cdataStart).replace(/<[^>]*>/g, "")));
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
      attrs[key] = decodeXmlEntities2(val);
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
    return model_default.cleanText(decodeXmlTextWithCdata(blocks[0].inner));
  }
  function extractIsbnFromText(val) {
    const cleaned = model_default.cleanText(val);
    if (!cleaned) return "";
    const m = cleaned.match(/(?:urn:isbn:)?((?:97[89][-\s]?)?\d[-\s]?\d{2,5}[-\s]?\d{2,7}[-\s]?[\dX])/i);
    return m ? m[1].replace(/[-\s]+/g, "") : "";
  }
  function chapterHintFromStartAttr(startAttr) {
    const s = model_default.cleanText(startAttr);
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
    const title = extractFirstTagText(pubXml, ["dc:title", "title"]) || fallbackTitleFromFileName3(fileName);
    const authorBlocks = extractTagBlocks(pubXml, ["dc:creator", "creator", "dc:author", "author"]);
    const authors = authorBlocks.map((b) => model_default.cleanText(decodeXmlTextWithCdata(b.inner))).filter(Boolean);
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
    const book = model_default.normalizeBook({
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
      const highlightText = model_default.cleanText(
        decodeXmlTextWithCdata(
          extractTagBlocks(frag.inner, ["text"])[0]?.inner || extractTagBlocks(target.inner, ["text"])[0]?.inner || ""
        )
      );
      const noteText = model_default.cleanText(
        decodeXmlTextWithCdata(extractTagBlocks(content.inner, ["text"])[0]?.inner || "")
      );
      const chapter = model_default.cleanText(
        extractFirstTagText(frag.inner, ["chapter", "chapterTitle"]) || extractFirstTagText(target.inner, ["chapter", "chapterTitle"]) || frag.attrs.chapter || target.attrs.chapter || ""
      ) || chapterHintFromStartAttr(frag.attrs.start || target.attrs.start);
      const rawProgress = frag.attrs.progress || frag.attrs.percent || target.attrs.progress || target.attrs.percent || extractFirstTagText(frag.inner, ["progress", "percent"]) || extractFirstTagText(target.inner, ["progress", "percent"]) || "";
      const progressStr = formatProgress(rawProgress);
      let locator = "";
      if (chapter && progressStr) locator = `${chapter} (${progressStr})`;
      else locator = chapter || progressStr;
      const color = model_default.cleanText(
        ann.attrs.color || target.attrs.color || frag.attrs.color || content.attrs.color || extractFirstTagText(content.inner, ["color"]) || extractFirstTagText(inner, ["color"]) || ""
      );
      const timestamp = extractFirstTagText(content.inner, ["dc:date", "date", "created"]) || extractFirstTagText(inner, ["dc:date", "date", "created", "modified"]) || ann.attrs.date || "";
      const rawType = ann.attrs.type || content.attrs.type || extractFirstTagText(content.inner, ["type"]) || extractFirstTagText(inner, ["type"]) || "";
      const entryType = normalizeEntryType(rawType, highlightText, noteText, locator);
      if (!entryType) continue;
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!highlightText && !noteText && entryType !== "BOOKMARK") continue;
      const numericPos = (() => {
        const m = String(rawProgress || "").trim().match(/^(-?\d+(?:\.\d+)?)\s*%?$/);
        if (!m) return void 0;
        const n = Number(m[1]);
        return Number.isFinite(n) ? n : void 0;
      })();
      const entry = model_default.normalizeEntry({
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
  function parseCsvRows2(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const src = stripBom3(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
      const h = String(raw || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      if (["title", "book", "book_title"].includes(h) && idx.title == null) idx.title = i;
      if (["author", "authors", "creator", "book_author"].includes(h) && idx.author == null) idx.author = i;
      if (["annotation", "highlight", "quote", "text", "selected_text", "passage", "content"].includes(h) && idx.text == null) {
        idx.text = i;
      }
      if (["note", "notes", "comment", "comments"].includes(h) && idx.note == null) idx.note = i;
      if (["chapter", "chapter_title", "section"].includes(h) && idx.chapter == null) idx.chapter = i;
      if (["percent", "percentage", "progress", "chapter_progress", "location", "locator", "position"].includes(h) && idx.progress == null) {
        idx.progress = i;
      }
      if (["date", "date_created", "created", "created_at", "timestamp", "time", "highlighted_at"].includes(h) && idx.timestamp == null) {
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
  function parseCsv2(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rows = parseCsvRows2(text);
    if (rows.length < 2) {
      throw new Error("This Kobo CSV file looks empty \u2014 no annotation rows were found.");
    }
    const col = mapKoboCsvHeader(rows[0]);
    if (col.text == null && col.note == null) {
      throw new Error("Could not find highlight/annotation or note columns in this Kobo CSV file.");
    }
    const defaultTitle = fallbackTitleFromFileName3(fileName);
    const grouped = /* @__PURE__ */ new Map();
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = model_default.cleanText(col.title != null ? cells[col.title] : "") || defaultTitle;
      const author = model_default.cleanText(col.author != null ? cells[col.author] : "");
      const textVal = model_default.cleanText(col.text != null ? cells[col.text] : "");
      const note = model_default.cleanText(col.note != null ? cells[col.note] : "");
      const chapter = model_default.cleanText(col.chapter != null ? cells[col.chapter] : "");
      const rawProgress = model_default.cleanText(col.progress != null ? cells[col.progress] : "");
      const progressStr = formatProgress(rawProgress);
      const locator = chapter && progressStr ? `${chapter} (${progressStr})` : chapter || progressStr;
      const color = model_default.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model_default.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model_default.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const publisher = model_default.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model_default.cleanText(col.year != null ? cells[col.year] : "");
      const rawType = model_default.cleanText(col.type != null ? cells[col.type] : "");
      const entryType = normalizeEntryType(rawType, textVal, note, locator);
      if (!entryType) continue;
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!textVal && !note && entryType !== "BOOKMARK") continue;
      const key = normalizeGroupKey(title, author, isbn);
      if (!grouped.has(key)) {
        grouped.set(key, {
          book: model_default.normalizeBook({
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
        model_default.normalizeEntry({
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
    return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) })).filter((p) => p.entries.length > 0);
  }
  function extractKoboJsonEntry(bookKey, item, forcedType, includeBookmarks) {
    if (!item || typeof item !== "object") return null;
    const textVal = model_default.cleanText(
      item.text || item.highlight || item.quote || item.selectedText || item.annotation || ""
    );
    const note = model_default.cleanText(
      item.note || item.notes || item.comment || item.userNote || ""
    );
    const chapter = model_default.cleanText(item.chapter || item.chapterTitle || item.section || "");
    const rawProgress = item.percent != null ? item.percent : item.progress != null ? item.progress : item.chapterProgress != null ? item.chapterProgress : item.location != null ? item.location : "";
    const progressStr = formatProgress(rawProgress);
    const locator = chapter && progressStr ? `${chapter} (${progressStr})` : chapter || progressStr;
    const color = model_default.cleanText(item.color || item.colour || "");
    const timestamp = String(
      item.dateCreated || item.createdAt || item.date || item.timestamp || item.modified || ""
    );
    const entryType = normalizeEntryType(forcedType || item.type, textVal, note, locator);
    if (!entryType) return null;
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!textVal && !note && entryType !== "BOOKMARK") return null;
    const numericPos = typeof rawProgress === "number" && Number.isFinite(rawProgress) ? rawProgress : void 0;
    return model_default.normalizeEntry({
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
    if (!obj || typeof obj !== "object") return [];
    const includeBookmarks = options.includeBookmarks === true;
    const title = model_default.cleanText(obj.title || obj.bookTitle || obj.name) || fallbackTitleFromFileName3(fileName);
    const authors = obj.authors || obj.author || obj.creator || "";
    const isbn = model_default.cleanText(obj.isbn || obj.isbn13 || "");
    const publisher = model_default.cleanText(obj.publisher || "");
    const year = obj.year || obj.publishedDate || obj.publishDate || "";
    const bookId = model_default.cleanText(obj.volumeId || obj.bookId || obj.id || "");
    const book = model_default.normalizeBook({
      sourceId: "kobo",
      externalBookId: bookId ? `kobo:book:${model_default.stableHash(bookId)}` : void 0,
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
  function parseJson2(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    let data;
    try {
      data = JSON.parse(stripBom3(text));
    } catch (_) {
      throw new Error("We couldn't read this file. Try exporting it again from Kobo.");
    }
    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (item) => item && typeof item === "object" && (Array.isArray(item.annotations) || Array.isArray(item.highlights) || Array.isArray(item.notes) || Array.isArray(item.bookmarks))
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseKoboBookJson(item, fileName, options));
      }
      const grouped = /* @__PURE__ */ new Map();
      const defaultTitle = fallbackTitleFromFileName3(fileName);
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model_default.cleanText(item.bookTitle || item.title) || defaultTitle;
        const author = item.authors || item.author || item.creator || "";
        const isbn = model_default.cleanText(item.isbn || item.isbn13 || "");
        const key = normalizeGroupKey(title, author, isbn);
        if (!grouped.has(key)) {
          grouped.set(key, {
            book: model_default.normalizeBook({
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
      return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries(g.entries) })).filter((p) => p.entries.length > 0);
    }
    if (data && typeof data === "object") {
      if (Array.isArray(data.books)) {
        return data.books.flatMap((b) => parseKoboBookJson(b, fileName, options));
      }
      return parseKoboBookJson(data, fileName, options);
    }
    throw new Error("This file doesn't look like a Kobo highlights export.");
  }
  function parseTxt(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rawLines = stripBom3(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const nonEmptyStart = rawLines.findIndex((l) => l.trim() !== "");
    if (nonEmptyStart === -1) return [];
    let title = fallbackTitleFromFileName3(fileName);
    let author = "";
    let cursor = nonEmptyStart;
    const firstLine = rawLines[cursor].trim();
    const isMetaLine = (l) => /^(?:chapter|note|your note|comment|highlight|date|progress|color|bookmark)\s*:/i.test(l);
    const isSep = (l) => /^[-=_*]{3,}$/.test(l);
    if (!isMetaLine(firstLine) && !isSep(firstLine) && !firstLine.includes("\u2014")) {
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
            const afterNext = rawLines[cursor + 1] != null ? rawLines[cursor + 1].trim() : "";
            if (afterNext === "" || isSep(afterNext)) {
              author = nextLine;
              cursor++;
            }
          }
        }
      }
    }
    const book = model_default.normalizeBook({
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
      const textVal = model_default.cleanText(currentText.join("\n"));
      const noteVal = model_default.cleanText(currentNote.join("\n"));
      const progressStr = formatProgress(currentProgress);
      const locator = currentChapter && progressStr ? `${currentChapter} (${progressStr})` : currentChapter || progressStr;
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
        model_default.normalizeEntry({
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
      if (line.includes(" \u2014 ") && currentText.length === 0 && currentNote.length === 0) {
        const dashIdx = line.indexOf(" \u2014 ");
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
  function canHandleFile3(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const head = stripBom3(fileText).slice(0, 4096).trim();
    if (!head) return false;
    if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head)) return false;
    if (lowerName.endsWith(".annot")) return true;
    if (/<annotationSet\b/i.test(head)) return true;
    if ((lowerName.endsWith(".xml") || head.startsWith("<")) && /<annotation\b/i.test(head) && (/<target\b/i.test(head) || /<fragment\b/i.test(head) || /ns\.adobe\.com\/digitaleditions\/annotations/i.test(head))) {
      return true;
    }
    if (lowerName.endsWith(".json") || head.startsWith("{") || head.startsWith("[")) {
      if (/"(?:readingJourney|titleId|overdrive|booknotes|bookHash)"\s*:/i.test(head) || /anno\.jsonld/i.test(head) || /"schemaVersion"\s*:/.test(head) && /"payloads"\s*:/.test(head) || lowerName.includes("readest")) {
        return false;
      }
      if (lowerName.includes("kobo")) return true;
      try {
        const data = JSON.parse(head);
        const rawSamples = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray(data.books) ? data.books : [data];
        const isKoboObj = (sample) => {
          if (!sample || typeof sample !== "object" || Array.isArray(sample)) return false;
          if (sample.volumeId != null || sample.bookmarkId != null || sample.chapterProgress != null || sample.koboId != null) {
            return true;
          }
          if (Array.isArray(sample.annotations) && sample.annotations.length > 0) {
            return sample.annotations.some(
              (a) => a && typeof a === "object" && (a.chapterProgress != null || a.dateCreated != null || a.volumeId != null || a.bookmarkId != null || a.koboId != null || a.percent != null)
            );
          }
          return false;
        };
        if (rawSamples.some(isKoboObj)) return true;
      } catch (_) {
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
        headers = parseCsvRows2(firstLine)[0];
      } catch (_) {
        return false;
      }
      if (!headers || headers.length < 2) return false;
      const col = mapKoboCsvHeader(headers);
      const headerSet = new Set(
        headers.map(
          (raw) => String(raw || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")
        )
      );
      if (col.asin != null || col.locationType != null || headerSet.has("book_title") || headerSet.has("book_author") || headerSet.has("highlighted_at") || headerSet.has("tags") || headerSet.has("document_tags") || headerSet.has("titleid") || headerSet.has("title_id") || headerSet.has("overdrive") || headerSet.has("quote") && (headerSet.has("percent") || headerSet.has("percentage")) || headerSet.has("annotation_type") || headerSet.has("starred")) {
        return false;
      }
      const hasContent = col.text != null || col.note != null;
      if (!hasContent) return false;
      if (lowerName.includes("kobo")) return true;
      return Boolean(
        headerSet.has("chapter_progress") || headerSet.has("volume_id") || headerSet.has("date_created") || headerSet.has("progress") && headerSet.has("chapter")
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
  async function fetchPayloads9(ctx = {}) {
    const fileText = stripBom3(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "kobo-export.annot");
    if (!fileText) {
      throw new Error("Selected Kobo file is empty.");
    }
    const lowerName = fileName.toLowerCase();
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.koboIncludeBookmarks === true);
    const options = { includeBookmarks };
    if (lowerName.endsWith(".annot") || lowerName.endsWith(".xml") || /<annotationSet\b/i.test(fileText.slice(0, 4096))) {
      return parseAnnotXml(fileText, fileName, options);
    }
    if (lowerName.endsWith(".json") || fileText.startsWith("{") || fileText.startsWith("[")) {
      return parseJson2(fileText, fileName, options);
    }
    if (lowerName.endsWith(".csv")) {
      return parseCsv2(fileText, fileName, options);
    }
    return parseTxt(fileText, fileName, options);
  }
  function getSettingsSchema9() {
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
  var adapter9 = {
    id: "kobo",
    name: "Kobo",
    kind: "file",
    apiVersionTested: ".annot / JSON / CSV / TXT",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION9,
    fileAccept: ".annot,.xml,.json,.csv,.txt",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE3,
    isConfigured: () => true,
    canHandleFile: canHandleFile3,
    fetch: fetchPayloads9,
    getSettingsSchema: getSettingsSchema9,
    parseAnnotXml,
    parseJson: parseJson2,
    parseCsv: parseCsv2,
    parseTxt
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter9);
  }

  // src/adapters/readest.js
  var SHORT_DESCRIPTION10 = "Direct highlight exports from the Readest app (no server needed).";
  var EXPORT_GUIDE4 = "In Readest, open your book's Notebook / Annotations menu and export highlights as JSON or Markdown.";
  function stripBom4(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName4(fileName) {
    if (!fileName) return "Readest Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Readest Import";
  }
  function buildReadestSyncId(bookKey, entryType, itemId, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const cleanId = model_default.cleanText(itemId);
    const normalizedTs = model_default.normalizeTimestamp(timestamp);
    const anchor = cleanId || normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, anchor, normalizedText] : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `readest:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function dedupeEntries2(entries) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const entry of entries) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
      out.push(entry);
    }
    return out;
  }
  function normalizeForComparison(str) {
    return model_default.cleanText(str).replace(/\s+/g, " ").trim();
  }
  function dedupeCommentlessNote(text, note) {
    if (!text || !note) return note;
    if (normalizeForComparison(note) === normalizeForComparison(text)) {
      return "";
    }
    return note;
  }
  function formatReadestLocator(item) {
    const chapter = model_default.cleanText(item.chapter || item.chapterTitle || item.section || "");
    const parts = [];
    if (chapter) parts.push(chapter);
    if (item.page != null && item.page !== "") {
      parts.push(`p. ${model_default.cleanText(item.page)}`);
    } else if (item.pageNumber != null && item.pageNumber !== "") {
      parts.push(`p. ${model_default.cleanText(item.pageNumber)}`);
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
    if (parts.length > 0) return parts.join(" \xB7 ");
    return model_default.cleanText(item.locator || item.location || item.cfi || "");
  }
  function normalizeEntryType2(rawType, text, note, locator) {
    const t = model_default.cleanText(rawType).toUpperCase();
    if (t === "BOOKMARK" || t === "BOOKMARKS") return "BOOKMARK";
    if (t === "HIGHLIGHT" || t === "HIGHLIGHTS" || t === "EXCERPT") return text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
    if (t === "NOTE" || t === "NOTES") return text ? "HIGHLIGHT" : "NOTE";
    if (text) return "HIGHLIGHT";
    if (note) return "NOTE";
    if (locator) return "BOOKMARK";
    return "";
  }
  function normalizeGroupKey2(title, author, isbn, bookHash) {
    const cleanHash = model_default.cleanText(bookHash);
    if (cleanHash) return `readest:hash:${cleanHash}`;
    const normIsbn = model_default.sanitizeSingleLine(isbn).replace(/[\s-]+/g, "").toLowerCase();
    if (normIsbn) return `isbn:${normIsbn}`;
    const normTitle = model_default.sanitizeSingleLine(title).toLowerCase();
    const normAuthor = (Array.isArray(author) ? author.map(model_default.sanitizeSingleLine).filter(Boolean).join(", ") : model_default.sanitizeSingleLine(author)).toLowerCase();
    return `${normTitle}\0${normAuthor}`;
  }
  function normalizeReadestItem(bookKey, item, forcedType, includeBookmarks) {
    if (!item || typeof item !== "object") return null;
    if (item.deletedAt) return null;
    const text = model_default.cleanText(
      item.text || item.highlight || item.quote || item.selectedText || ""
    );
    const rawNote = model_default.cleanText(
      item.note || item.comment || item.annotation || ""
    );
    const note = dedupeCommentlessNote(text, rawNote);
    const locator = formatReadestLocator(item);
    const color = model_default.cleanText(item.color || item.colour || "");
    const style = model_default.cleanText(item.style || "");
    const timestamp = String(
      item.updatedAt || item.createdAt || item.updated_at || item.created_at || item.timestamp || item.date || ""
    );
    const createdAt = String(item.createdAt || item.created_at || item.timestamp || item.date || timestamp);
    const updatedAt = String(item.updatedAt || item.updated_at || timestamp);
    const itemId = item.id != null ? String(item.id) : "";
    const entryType = normalizeEntryType2(forcedType || item.type, text, note, locator);
    if (!entryType) return null;
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!text && !note && entryType !== "BOOKMARK") return null;
    const rawPos = item.progress != null ? item.progress : item.percent != null ? item.percent : item.page;
    const position = typeof rawPos === "number" && Number.isFinite(rawPos) ? rawPos : void 0;
    return model_default.normalizeEntry({
      sourceId: "readest",
      syncId: buildReadestSyncId(bookKey, entryType, itemId, createdAt, locator, text, note),
      entryType,
      text,
      note,
      locator,
      color,
      style: style || void 0,
      position,
      createdAt,
      updatedAt
    });
  }
  function parseBookObject(obj, fileName, options = {}) {
    if (!obj || typeof obj !== "object") return [];
    const includeBookmarks = options.includeBookmarks === true;
    const title = model_default.cleanText(obj.title || obj.bookTitle || obj.name) || fallbackTitleFromFileName4(fileName);
    const authors = obj.authors || obj.author || obj.creator || "";
    const isbn = model_default.cleanText(obj.isbn || obj.isbn13 || "");
    const publisher = model_default.cleanText(obj.publisher || "");
    const year = obj.year || obj.publishedDate || obj.publishDate || "";
    const url = obj.url || obj.externalUrl || "";
    const bookHash = model_default.cleanText(obj.bookHash || obj.hash || obj.id || "");
    const book = model_default.normalizeBook({
      sourceId: "readest",
      externalBookId: bookHash ? `readest:book:${bookHash}` : void 0,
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
    const deduped = dedupeEntries2(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }
  function parseJson3(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    let data;
    try {
      data = JSON.parse(stripBom4(text));
    } catch (_) {
      throw new Error("We couldn't read this file. Try exporting it again from Readest.");
    }
    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (item) => item && typeof item === "object" && (Array.isArray(item.booknotes) || Array.isArray(item.annotations) || Array.isArray(item.highlights) || Array.isArray(item.notes) || Array.isArray(item.bookmarks))
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseBookObject(item, fileName, options));
      }
      const grouped = /* @__PURE__ */ new Map();
      const defaultTitle = fallbackTitleFromFileName4(fileName);
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        const title = model_default.cleanText(item.bookTitle || item.title) || defaultTitle;
        const author = item.authors || item.author || item.creator || "";
        const isbn = model_default.cleanText(item.isbn || item.isbn13 || "");
        const bookHash = model_default.cleanText(item.bookHash || "");
        const key = normalizeGroupKey2(title, author, isbn, bookHash);
        if (!grouped.has(key)) {
          grouped.set(key, {
            book: model_default.normalizeBook({
              sourceId: "readest",
              externalBookId: bookHash ? `readest:book:${bookHash}` : void 0,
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
      return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries2(g.entries) })).filter((p) => p.entries.length > 0);
    }
    if (data && typeof data === "object") {
      if (Array.isArray(data.books)) {
        return data.books.flatMap((b) => parseBookObject(b, fileName, options));
      }
      return parseBookObject(data, fileName, options);
    }
    throw new Error("This file doesn't look like a Readest export. Try exporting it again from Readest as .json or .md.");
  }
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
    const normalized = stripBom4(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
      const textVal = model_default.cleanText(quoteLines.join("\n"));
      const rawNote = model_default.cleanText(noteLines.join("\n"));
      const noteVal = dedupeCommentlessNote(textVal, rawNote);
      const locParts = [];
      if (currentChapter) locParts.push(currentChapter);
      if (entryPage) locParts.push(`p. ${entryPage}`);
      if (entryLocation) locParts.push(entryLocation);
      const locator = locParts.join(" \xB7 ");
      const entryType = normalizeEntryType2(entryTypeHint, textVal, noteVal, locator);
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
      const bookTitle = currentBookMeta.title || fallbackTitleFromFileName4(fileName);
      const bookKey = model_default.normalizeBook({
        sourceId: "readest",
        title: bookTitle,
        authors: currentBookMeta.authors,
        isbn: currentBookMeta.isbn,
        publisher: currentBookMeta.publisher,
        year: currentBookMeta.year
      }).externalBookId;
      currentEntries.push(
        model_default.normalizeEntry({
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
      const deduped = dedupeEntries2(currentEntries);
      if (deduped.length > 0) {
        const book = model_default.normalizeBook({
          sourceId: "readest",
          title: currentBookMeta.title || fallbackTitleFromFileName4(fileName),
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
      if (!hasSeenBody && quoteLines.length === 0 && noteLines.length === 0) {
        const unstyled2 = trimmed.replace(/^\*\*|\*\*$/g, "").replace(/^\*|\*$/g, "").trim();
        const authorMatch = unstyled2.match(/^(?:author|authors)\s*:\s*(.+)$/i) || unstyled2.match(/^by\s+(.+)$/i);
        if (authorMatch) {
          currentBookMeta.authors = authorMatch[1].replace(/^\*\*|\*\*$/g, "").trim();
          continue;
        }
        const isbnMatch = unstyled2.match(/^isbn(?:-?1[03])?\s*:\s*(.+)$/i);
        if (isbnMatch) {
          currentBookMeta.isbn = isbnMatch[1].trim();
          continue;
        }
        const pubMatch = unstyled2.match(/^publisher\s*:\s*(.+)$/i);
        if (pubMatch) {
          currentBookMeta.publisher = pubMatch[1].trim();
          continue;
        }
        const yearMatch = unstyled2.match(/^(?:year|published|date)\s*:\s*(.+)$/i);
        if (yearMatch) {
          const y = model_default.extractYear(yearMatch[1]);
          if (y) currentBookMeta.year = y;
          continue;
        }
      }
      if (trimmed.startsWith(">")) {
        if (noteLines.length > 0 || quoteLines.length > 0 && i > 0 && lines[i - 1].trim() === "") {
          flushEntry();
        }
        hasSeenBody = true;
        quoteLines.push(trimmed.replace(/^>\s?/, ""));
        continue;
      }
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
      hasSeenBody = true;
      const noteText = trimmed.replace(/^(?:\*\*)?(?:note|comment)(?:\*\*)?\s*:\s*/i, "").trim();
      if (noteText) {
        noteLines.push(noteText);
      }
    }
    flushBook();
    return payloads;
  }
  function canHandleFile4(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const head = stripBom4(fileText).slice(0, 4096).trim();
    if (!head) return false;
    if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head)) return false;
    if (lowerName.endsWith(".json") || head.startsWith("{") || head.startsWith("[")) {
      if (/\"readingJourney\"\s*:|\"titleId\"\s*:/i.test(head) || /anno\.jsonld/i.test(head) || /\"schemaVersion\"\s*:/.test(head) && /\"payloads\"\s*:/.test(head)) {
        return false;
      }
      try {
        const data = JSON.parse(head);
        const samples = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray(data.books) ? data.books : [data];
        const isReadestSample = (sample) => {
          if (!sample || typeof sample !== "object" || Array.isArray(sample)) return false;
          if (Array.isArray(sample.booknotes)) return true;
          if (sample.bookHash != null || sample.cfi != null && (sample.text != null || sample.note != null)) {
            return true;
          }
          const list = Array.isArray(sample.annotations) && sample.annotations || Array.isArray(sample.highlights) && sample.highlights || null;
          if (list && list.length > 0) {
            const hasReadestItem = list.some(
              (first) => first && typeof first === "object" && (first.cfi != null || first.bookHash != null || first.style != null && first.createdAt != null)
            );
            if (hasReadestItem) return true;
          }
          if (lowerName.includes("readest") && (list || Array.isArray(sample.notes))) return true;
          return false;
        };
        if (samples.some(isReadestSample)) return true;
      } catch (_) {
        if (/\"booknotes\"\s*:\s*\[/i.test(head) || /\"bookHash\"\s*:/i.test(head) || /\"cfi\"\s*:/i.test(head) && /\"(?:text|note|highlight)\"\s*:/i.test(head) || lowerName.includes("readest") && /\"(?:annotations|highlights|notes)\"\s*:/i.test(head)) {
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
  async function fetchPayloads10(ctx = {}) {
    const fileText = stripBom4(ctx.fileText).trim();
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
      return parseJson3(fileText, fileName, options);
    }
    return parseMarkdown(fileText, fileName, options);
  }
  function getSettingsSchema10() {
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
  var adapter10 = {
    id: "readest",
    name: "Readest",
    kind: "file",
    apiVersionTested: "JSON / Markdown export",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION10,
    fileAccept: ".json,.md,.markdown",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE4,
    isConfigured: () => true,
    canHandleFile: canHandleFile4,
    fetch: fetchPayloads10,
    getSettingsSchema: getSettingsSchema10,
    parseJson: parseJson3,
    parseMarkdown
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter10);
  }

  // src/adapters/moonreader.js
  var SHORT_DESCRIPTION11 = "Highlights and notes exported from Moon+ Reader on Android.";
  var EXPORT_GUIDE5 = "In Moon+ Reader, open Bookmarks \u2192 Share / Export \u2192 save as a .mrexpt file.";
  function stripBom5(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName5(fileName) {
    if (!fileName) return "Moon+ Reader Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Moon+ Reader Import";
  }
  function buildMoonSyncId(bookKey, entryType, timestamp, position, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model_default.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(position != null ? position : "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, anchor, normalizedText] : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `moonreader:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function dedupeEntries3(entries) {
    const seen = /* @__PURE__ */ new Set();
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
  function argbIntToColorName(rawColor) {
    if (rawColor == null || rawColor === "") return "";
    const num = typeof rawColor === "number" ? rawColor : Number(String(rawColor).trim());
    if (!Number.isFinite(num) || num === 0) return "";
    const u = num >>> 0;
    const r = u >>> 16 & 255;
    const g = u >>> 8 & 255;
    const b = u & 255;
    const rgb = r << 16 | g << 8 | b;
    if (rgb === 16711935) return "pink";
    if (rgb === 16776960) return "yellow";
    if (rgb === 65280) return "green";
    if (rgb === 255) return "blue";
    if (rgb === 65535) return "blue";
    if (rgb === 16711680) return "red";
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
  function parseTimestampMs7(raw) {
    const s = String(raw || "").trim();
    if (!/^\d{12,15}$/.test(s)) return "";
    const num = Number(s);
    if (!Number.isFinite(num)) return "";
    return model_default.normalizeTimestamp(num);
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
    const timestamp = parseTimestampMs7(lines[tsIdx]);
    const noteRaw = lines[tsIdx + 1] != null ? decodeMoonBreaks(lines[tsIdx + 1]) : "";
    const highlightRaw = lines[tsIdx + 2] != null ? decodeMoonBreaks(lines[tsIdx + 2]) : "";
    const note = model_default.cleanText(noteRaw);
    const highlight = model_default.cleanText(highlightRaw);
    const hasNumericId = /^\d+$/.test(lines[0].trim()) && lines.length > 2 && !looksLikeFileName(lines[1]);
    const titleIdx = hasNumericId ? 1 : 0;
    const pathIdx = titleIdx + 1;
    const nameIdx = titleIdx + 2;
    const title = model_default.cleanText(lines[titleIdx]) || fallbackTitleFromFileName5(fileName);
    const bookPath = model_default.cleanText(lines[pathIdx]);
    const lowerFileName = model_default.cleanText(lines[nameIdx]);
    const metaSlice = lines.slice(nameIdx + 1, colorIdx).map((l) => l.trim());
    let chapter = "";
    let chapterIndex = "";
    let position = void 0;
    let length = void 0;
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
    if (!chapter && lines[tsIdx + 5] != null) {
      const candidate = model_default.cleanText(lines[tsIdx + 5]);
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
    const locator = locatorParts.join(" \xB7 ");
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
    const normalized = stripBom5(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
    const grouped = /* @__PURE__ */ new Map();
    for (const recLines of records) {
      while (recLines.length > 0 && recLines[recLines.length - 1] === "") {
        recLines.pop();
      }
      const parsed = parseMrexptRecord(recLines, fileName, includeBookmarks);
      if (!parsed) continue;
      const groupKey = parsed.bookTitle.toLowerCase();
      if (!grouped.has(groupKey)) {
        const book = model_default.normalizeBook({
          sourceId: "moonreader",
          title: parsed.bookTitle
        });
        grouped.set(groupKey, { book, entries: [] });
      }
      const g = grouped.get(groupKey);
      g.entries.push(
        model_default.normalizeEntry({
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
    return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries3(g.entries) })).filter((p) => p.entries.length > 0);
  }
  function parseTxt2(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rawLines = stripBom5(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const firstNonEmpty = rawLines.findIndex((l) => l.trim() !== "");
    if (firstNonEmpty === -1) return [];
    let title = fallbackTitleFromFileName5(fileName);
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
    const book = model_default.normalizeBook({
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
      const textVal = model_default.cleanText(currentText.join("\n"));
      const noteVal = model_default.cleanText(currentNote.join("\n"));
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
        model_default.normalizeEntry({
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
    const deduped = dedupeEntries3(entries);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }
  function hasMrexptStructure(head) {
    const lines = head.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const hashIdx = lines.findIndex((l) => l.trim() === "#");
    if (hashIdx === -1) return false;
    const afterHash = lines.slice(hashIdx + 1, hashIdx + 15);
    return afterHash.some((l, idx) => idx >= 5 && /^\d{12,15}$/.test(l.trim()) && isSignedColorInt(afterHash[idx - 1]));
  }
  function canHandleFile5(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const head = stripBom5(fileText).slice(0, 4096).trim();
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
  async function fetchPayloads11(ctx = {}) {
    const fileText = stripBom5(ctx.fileText).trim();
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
    return parseTxt2(fileText, fileName, options);
  }
  function getSettingsSchema11() {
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
  var adapter11 = {
    id: "moonreader",
    name: "Moon+ Reader",
    kind: "file",
    apiVersionTested: ".mrexpt / TXT",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION11,
    fileAccept: ".mrexpt,.txt",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE5,
    isConfigured: () => true,
    canHandleFile: canHandleFile5,
    fetch: fetchPayloads11,
    getSettingsSchema: getSettingsSchema11,
    parseMrexpt,
    parseTxt: parseTxt2,
    argbIntToColorName
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter11);
  }

  // src/adapters/libby.js
  var EXPORT_GUIDE6 = "In Libby: Shelf \u2192 Book \u2192 Reading Journey \u2192 Actions \u2192 Export Reading Data \u2192 JSON (or CSV).";
  var SHORT_DESCRIPTION12 = "Public library reading journey exports (.json or .csv).";
  function stripBom6(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function parseCsvRows3(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const src = stripBom6(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
  function fallbackTitleFromFileName6(fileName) {
    if (!fileName) return "Libby Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Libby Import";
  }
  function buildLibbySyncId(bookKey, entryType, timestamp, locator, text, note) {
    const normalizedBookKey = String(bookKey || "").trim().toLowerCase();
    const normalizedType = String(entryType || "HIGHLIGHT").trim().toUpperCase();
    const normalizedTs = model_default.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, anchor, normalizedText] : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `libby:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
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
    return wrapped.slice().sort((a, b) => {
      const aHas = a.pos != null;
      const bHas = b.pos != null;
      if (aHas && bHas) {
        if (a.pos !== b.pos) return a.pos - b.pos;
        return a.index - b.index;
      }
      if (aHas) return -1;
      if (bHas) return 1;
      return a.index - b.index;
    }).map((w) => w.entry);
  }
  function dedupeEntries4(entries) {
    const seen = /* @__PURE__ */ new Set();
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
      return rawAuthor.map(model_default.sanitizeSingleLine).filter(Boolean).join(", ").toLowerCase();
    }
    return model_default.sanitizeSingleLine(rawAuthor).toLowerCase();
  }
  function normalizeGroupIsbn(rawIsbn) {
    const cleaned = model_default.sanitizeSingleLine(rawIsbn);
    if (!cleaned) return "";
    return cleaned.replace(/[\s-]+/g, "").toLowerCase();
  }
  function buildBookGroupInfo(title, author, isbn, titleId) {
    const cleanTitleId = model_default.cleanText(titleId);
    const normTitle = model_default.sanitizeSingleLine(title).toLowerCase();
    const normAuthor = normalizeGroupAuthor(author);
    const normIsbn = normalizeGroupIsbn(isbn);
    if (cleanTitleId) {
      return { key: `libby:book:${cleanTitleId}`, normTitle, isUnqualified: false };
    }
    if (normIsbn) {
      return { key: `isbn:${normIsbn}`, normTitle, isUnqualified: false };
    }
    if (normAuthor) {
      return { key: `${normTitle}\0${normAuthor}`, normTitle, isUnqualified: false };
    }
    return { key: normTitle, normTitle, isUnqualified: true };
  }
  function mergeUnqualifiedTitleGroups(grouped) {
    const byTitle = /* @__PURE__ */ new Map();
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
        for (let ri = 0; ri < src.rawItems.length; ri++) {
          target.rawItems.push(src.rawItems[ri]);
        }
        grouped.delete(unqualified[0].key);
      }
    }
    return grouped;
  }
  function parseCsv3(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    const rows = parseCsvRows3(text);
    if (rows.length < 2) {
      throw new Error("This Libby spreadsheet file looks empty \u2014 there are no highlights or notes inside.");
    }
    const headers = rows[0];
    const col = mapCsvHeader(headers);
    if (col.text == null && col.note == null) {
      throw new Error("We couldn't find highlight or note columns in this spreadsheet. Make sure you exported Reading Data from Libby.");
    }
    const defaultTitle = fallbackTitleFromFileName6(fileName);
    const grouped = /* @__PURE__ */ new Map();
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = model_default.cleanText(col.title != null ? cells[col.title] : "") || defaultTitle;
      const author = model_default.cleanText(col.author != null ? cells[col.author] : "");
      const quote = model_default.cleanText(col.text != null ? cells[col.text] : "");
      const note = model_default.cleanText(col.note != null ? cells[col.note] : "");
      const locator = model_default.cleanText(col.locator != null ? cells[col.locator] : "");
      const rawPosition = col.position != null ? cells[col.position] : void 0;
      const color = model_default.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model_default.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model_default.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const publisher = model_default.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model_default.cleanText(col.year != null ? cells[col.year] : "");
      const url = model_default.cleanText(col.url != null ? cells[col.url] : "");
      const rawType = model_default.cleanText(col.type != null ? cells[col.type] : "").toUpperCase();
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
          book: model_default.normalizeBook({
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
    return Array.from(grouped.values()).map((g) => {
      const wrapped = g.rawItems.map((item) => {
        const pos = extractNumericPosition({
          percent: item.rawPosition != null && item.rawPosition !== "" ? item.rawPosition : void 0,
          position: item.locator || void 0
        });
        const entry = model_default.normalizeEntry({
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
          position: pos != null ? pos : void 0,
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
        entries: dedupeEntries4(sortEntriesByPosition(wrapped))
      };
    }).filter((p) => p.entries.length > 0);
  }
  function extractLibbyBookObject(obj, fileName) {
    const meta = unwrapMetaObject(obj);
    const titleObj = meta && meta.title && typeof meta.title === "object" ? meta.title : null;
    const objTitleObj = obj && obj.title && typeof obj.title === "object" ? obj.title : null;
    const coverObj = meta && meta.cover && typeof meta.cover === "object" ? meta.cover : null;
    const title = model_default.cleanText(
      titleObj && (titleObj.text || titleObj.title) || (typeof (meta && meta.title) === "string" ? meta.title : "") || objTitleObj && (objTitleObj.text || objTitleObj.title) || (typeof (obj && obj.title) === "string" ? obj.title : "") || coverObj && coverObj.title || meta && (meta.bookTitle || meta.name) || obj && (obj.bookTitle || obj.name) || fallbackTitleFromFileName6(fileName)
    );
    const rawTitleId = titleObj && (titleObj.titleId || titleObj.id) || objTitleObj && (objTitleObj.titleId || objTitleObj.id) || meta && meta.titleId || obj && obj.titleId || "";
    const titleId = model_default.cleanText(rawTitleId);
    const authorRaw = titleObj && (titleObj.author || titleObj.authors || titleObj.creator) || meta && (meta.author || meta.authors || meta.creator) || objTitleObj && (objTitleObj.author || objTitleObj.authors || objTitleObj.creator) || obj && (obj.author || obj.authors || obj.creator) || "";
    const isbn = titleObj && (titleObj.isbn || titleObj.isbn13) || meta && (meta.isbn || meta.isbn13) || objTitleObj && (objTitleObj.isbn || objTitleObj.isbn13) || obj && (obj.isbn || obj.isbn13) || "";
    const publisher = titleObj && (titleObj.publisher || titleObj.imprint) || meta && (meta.publisher || meta.imprint) || objTitleObj && (objTitleObj.publisher || objTitleObj.imprint) || obj && obj.publisher || "";
    const year = titleObj && (titleObj.year || titleObj.publishDate || titleObj.publishedDate) || meta && (meta.year || meta.publishDate || meta.publishedDate) || objTitleObj && (objTitleObj.year || objTitleObj.publishDate || objTitleObj.publishedDate) || obj && (obj.year || obj.publishDate || obj.publishedDate) || "";
    const url = titleObj && (titleObj.url || titleObj.externalUrl) || meta && (meta.url || meta.externalUrl) || objTitleObj && (objTitleObj.url || objTitleObj.externalUrl) || obj && (obj.url || obj.externalUrl) || "";
    return model_default.normalizeBook({
      sourceId: "libby",
      externalBookId: titleId ? `libby:book:${titleId}` : void 0,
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
    return model_default.cleanText(item.chapter || item.chapterTitle || "");
  }
  function extractEntryLocator(item, percentScale = "fraction") {
    if (!item || typeof item !== "object") return "";
    const chapter = extractEntryChapter(item);
    const rawPercent = item.percent != null ? item.percent : item.position;
    let percentStr = "";
    if (typeof rawPercent === "number" && Number.isFinite(rawPercent)) {
      const pct = percentScale === "percent" ? Math.round(rawPercent) : rawPercent >= 0 && rawPercent <= 1 ? Math.round(rawPercent * 100) : Math.round(rawPercent);
      percentStr = `${pct}%`;
    } else if (typeof rawPercent === "string" && rawPercent.trim()) {
      percentStr = rawPercent.trim();
    }
    if (chapter && percentStr) return `${chapter} (${percentStr})`;
    return chapter || percentStr || model_default.cleanText(item.location || "");
  }
  function normalizeLibbyItem(bookKey, item, forcedType, includeBookmarks = false, percentScale = "fraction") {
    if (!item || typeof item !== "object") return null;
    const text = model_default.cleanText(item.quote || item.text || item.selectedText || item.highlight || "");
    const note = model_default.cleanText(item.note || item.notes || item.comment || "");
    const chapter = extractEntryChapter(item);
    const locator = extractEntryLocator(item, percentScale);
    const color = model_default.cleanText(item.color || "");
    const ts = item.timestamp || item.createdAt || item.date || "";
    const tsStr = ts ? String(ts) : "";
    let entryType = forcedType || model_default.cleanText(item.type || "").toUpperCase();
    if (!entryType) {
      entryType = text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
    }
    if (entryType === "BOOKMARKS") entryType = "BOOKMARK";
    if (entryType === "HIGHLIGHTS") entryType = "HIGHLIGHT";
    if (entryType === "NOTES") entryType = "NOTE";
    if (entryType === "BOOKMARK" && !includeBookmarks) return null;
    if (!text && !note && entryType !== "BOOKMARK") return null;
    const position = extractNumericPosition(item);
    const entry = model_default.normalizeEntry({
      sourceId: "libby",
      syncId: buildLibbySyncId(bookKey, entryType, tsStr, locator, text, note),
      entryType,
      text,
      note,
      locator,
      color,
      position: position != null ? position : void 0,
      createdAt: tsStr,
      updatedAt: tsStr
    });
    if (chapter) {
      entry.chapter = chapter;
    }
    return entry;
  }
  function parseJsonObject(obj, fileName, options = {}) {
    if (!obj || typeof obj !== "object") return [];
    const includeBookmarks = options.includeBookmarks === true;
    if (obj && Array.isArray(obj.readingJourney)) {
      const first = obj.readingJourney[0];
      if (first && (first.title || first.highlights || first.bookmarks || first.notes)) {
        return obj.readingJourney.flatMap((entry) => parseJsonObject(entry, fileName, options)).filter((p) => p.entries.length > 0);
      }
    }
    const meta = unwrapMetaObject(obj);
    const book = extractLibbyBookObject(obj, fileName);
    const wrapped = [];
    const pickArray = (top, nested) => Array.isArray(top) && top.length > 0 ? top : Array.isArray(nested) ? nested : [];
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
    const deduped = dedupeEntries4(sorted);
    return deduped.length > 0 ? [{ book, entries: deduped }] : [];
  }
  function parseJson4(text, fileName, options = {}) {
    const includeBookmarks = options.includeBookmarks === true;
    let data;
    try {
      data = JSON.parse(stripBom6(text));
    } catch (_) {
      throw new Error(
        "We couldn't read this file. Make sure it's the JSON or CSV Reading Data file exported from Libby."
      );
    }
    if (Array.isArray(data)) {
      const looksLikeBooks = data.some(
        (item) => item && typeof item === "object" && (Array.isArray(item.highlights) || Array.isArray(item.bookmarks) || Array.isArray(item.notes) || Array.isArray(item.entries) || item.readingJourney && typeof item.readingJourney === "object")
      );
      if (looksLikeBooks) {
        return data.flatMap((item) => parseJsonObject(item, fileName, options));
      }
      const grouped = /* @__PURE__ */ new Map();
      const defaultTitle = fallbackTitleFromFileName6(fileName);
      for (let i = 0; i < data.length; i++) {
        const item = data[i];
        if (!item || typeof item !== "object") continue;
        const bookTitle = model_default.cleanText(item.bookTitle || item.title) || defaultTitle;
        const titleId = model_default.cleanText(item.titleId || "");
        const author = item.author || item.authors || "";
        const isbn = item.isbn || item.isbn13 || "";
        const groupInfo = buildBookGroupInfo(bookTitle, author, isbn, titleId);
        if (!grouped.has(groupInfo.key)) {
          grouped.set(groupInfo.key, {
            normTitle: groupInfo.normTitle,
            isUnqualified: groupInfo.isUnqualified,
            book: model_default.normalizeBook({
              sourceId: "libby",
              externalBookId: titleId ? `libby:book:${titleId}` : void 0,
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
      return Array.from(grouped.values()).map((g) => {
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
          entries: dedupeEntries4(sortEntriesByPosition(wrapped))
        };
      }).filter((p) => p.entries.length > 0);
    }
    if (data && typeof data === "object") {
      return parseJsonObject(data, fileName, options);
    }
    throw new Error(
      "This file doesn't look like a Libby Reading Journey export. Try exporting it again from Shelf \u2192 Book \u2192 Reading Journey \u2192 Actions \u2192 Export Reading Data."
    );
  }
  async function fetchPayloads12(ctx = {}) {
    const fileText = stripBom6(ctx.fileText).trim();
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
      return parseJson4(fileText, fileName, { includeBookmarks });
    }
    if (lowerName.endsWith(".csv") || !fileText.startsWith("{") && !fileText.startsWith("[")) {
      return parseCsv3(fileText, fileName, { includeBookmarks });
    }
    return parseJson4(fileText, fileName, { includeBookmarks });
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
    return item.quote !== void 0 || item.highlight !== void 0 || item.percent !== void 0 || item.chapter !== void 0 || item.chapterTitle !== void 0 || item.titleId !== void 0 || item.overdrive !== void 0 || typeof item.activity === "string" && item.activity.trim() !== "";
  }
  function isLibbyLikeEntry(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    if (item.titleId != null && String(item.titleId).trim() !== "") return true;
    if (item.overdrive != null && item.overdrive !== false && item.overdrive !== "") return true;
    const hasQuote = item.quote !== void 0 || item.highlight !== void 0 || item.selectedText !== void 0;
    const hasPercent = item.percent !== void 0;
    const hasChapterAndTitle = (item.chapter !== void 0 || item.chapterTitle !== void 0) && (item.title !== void 0 || item.bookTitle !== void 0);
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
    if (Array.isArray(obj.highlights) && obj.highlights.some(
      (h) => h && typeof h === "object" && (h.quote !== void 0 || h.percent !== void 0 || h.titleId !== void 0 || h.overdrive !== void 0)
    )) {
      return true;
    }
    if (Array.isArray(obj.bookmarks) && obj.bookmarks.length > 0 && (obj.titleId != null || obj.overdrive != null || obj.cover !== void 0 || obj.publisher !== void 0) && obj.bookmarks.some((b) => b && typeof b === "object" && (b.percent !== void 0 || b.chapter !== void 0))) {
      return true;
    }
    return false;
  }
  function canHandleFile6(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return false;
    const sample = stripBom6(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
    if (!sample) return false;
    if (lowerName.endsWith(".json") || sample.startsWith("{") || sample.startsWith("[")) {
      if (/anno\.jsonld/i.test(sample) || /"schemaVersion"\s*:/.test(sample) && /"payloads"\s*:/.test(sample)) {
        return false;
      }
      let data;
      try {
        data = JSON.parse(sample);
      } catch (_) {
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
      const hasBody = headerSet.has("quote") || headerSet.has("highlight") || headerSet.has("text") || headerSet.has("selected_text") || headerSet.has("passage") || headerSet.has("note") || headerSet.has("notes") || headerSet.has("comment") || headerSet.has("annotation");
      if (!hasBody) return false;
      const hasExplicitLibby = headerSet.has("titleid") || headerSet.has("title_id") || headerSet.has("overdrive") || headerSet.has("reading_journey");
      if (hasExplicitLibby) return true;
      if (headerSet.has("book_title") || headerSet.has("book_author") || headerSet.has("annotation_type") || headerSet.has("starred")) {
        return false;
      }
      const hasQuoteOrHighlight = headerSet.has("quote") || headerSet.has("highlight");
      const hasChapterOrPercent = headerSet.has("chapter") || headerSet.has("chapter_title") || headerSet.has("percent");
      const hasLibbyMeta = headerSet.has("cover") || headerSet.has("isbn") || headerSet.has("isbn13") || headerSet.has("isbn_13") || headerSet.has("publisher") || headerSet.has("creator");
      if (hasQuoteOrHighlight && hasChapterOrPercent && hasLibbyMeta) {
        return true;
      }
      if (headerSet.has("quote") && hasChapterOrPercent && (headerSet.has("title") || headerSet.has("author"))) {
        return true;
      }
      return false;
    }
    return false;
  }
  function getSettingsSchema12() {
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
  var adapter12 = {
    id: "libby",
    name: "Libby (Reading Journey)",
    kind: "file",
    apiVersionTested: "Reading Journey JSON / CSV",
    stability: "beta",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION12,
    fileAccept: ".json,.csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE6,
    isConfigured: () => true,
    canHandleFile: canHandleFile6,
    fetch: fetchPayloads12,
    getSettingsSchema: getSettingsSchema12,
    parseJson: parseJson4,
    parseCsv: parseCsv3
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter12);
  }

  // src/adapters/generic-json.js
  var SHORT_DESCRIPTION13 = "Normalized Reading Sync JSON v1 or W3C Web Annotation JSON-LD exports.";
  var EXPORT_GUIDE7 = "Choose a Reading Sync v1 JSON file (from watched folders, WebDAV drops, or custom scripts) or a W3C Web Annotation JSON-LD (.jsonld / .json) export.";
  var MAX_SELECTOR_DEPTH = 20;
  function stripBom7(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName7(fileName) {
    if (!fileName) return "JSON Import";
    return String(fileName).replace(/^.*[/\\]/, "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "JSON Import";
  }
  function fallbackTitleFromUrl(urlStr) {
    if (!urlStr || typeof urlStr !== "string") return "";
    try {
      const parsed = new URL(urlStr);
      const segs = parsed.pathname.split("/").filter(Boolean);
      if (segs.length === 0) return "";
      const last = decodeURIComponent(segs[segs.length - 1]).replace(/\.[^.]+$/, "");
      return model_default.sanitizeSingleLine(last.replace(/[_-]+/g, " "));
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
    if (obj.readingJourney || obj.titleId != null || obj.overdrive != null) return true;
    if (Array.isArray(obj.booknotes) || obj.bookHash != null) return true;
    if (obj.volumeId != null || obj.bookmarkId != null || obj.chapterProgress != null || obj.koboId != null) {
      return true;
    }
    if (obj.doc_props || obj.partial_md5_checksum != null) return true;
    if (Array.isArray(obj.annotations) && obj.annotations.some(
      (a) => a && typeof a === "object" && (a.pageno != null || a.pos0 != null || a.drawer != null || a.cfi != null || a.chapterProgress != null)
    )) {
      return true;
    }
    if (Array.isArray(obj.entries) && !obj.book && obj.entries.some(
      (e) => e && typeof e === "object" && (e.pageno != null || e.pos0 != null || e.drawer != null || e.cfi != null)
    )) {
      return true;
    }
    return false;
  }
  function isNormalizedPayloadEntry(item) {
    return Boolean(
      item && typeof item === "object" && !Array.isArray(item) && item.book && typeof item.book === "object" && !Array.isArray(item.book) && Array.isArray(item.entries)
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
      return data.length > 0 && data.every(
        (item) => item && typeof item === "object" && !Array.isArray(item) && hasTypeValue(item, /* @__PURE__ */ new Set(["Annotation"]))
      );
    }
    if (hasForeignAdapterMarkers(data)) return false;
    const hasContext = hasAnnoJsonLdContext(data);
    if (hasTypeValue(data, /* @__PURE__ */ new Set(["AnnotationPage", "AnnotationCollection"]))) {
      return hasContext || Array.isArray(data.items) || Boolean(data.first && typeof data.first === "object");
    }
    if (hasTypeValue(data, /* @__PURE__ */ new Set(["Annotation"]))) {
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
    const parts = normalizedText ? [normalizedBookKey, normalizedType, normalizedAnchor, normalizedText] : [normalizedBookKey, normalizedType, normalizedAnchor, "", normalizedNote];
    return `generic-json:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function dedupeEntries5(entries) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const entry of entries) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
      out.push(entry);
    }
    return out;
  }
  function normalizeEntryType3(rawType, text, note, motivation) {
    const t = model_default.cleanText(rawType).toUpperCase();
    if (t === "BOOKMARK" || t === "BOOKMARKS") return "BOOKMARK";
    if (t === "HIGHLIGHT" || t === "HIGHLIGHTS") return text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
    if (t === "NOTE" || t === "NOTES") return text ? "HIGHLIGHT" : "NOTE";
    const m = model_default.cleanText(motivation).toLowerCase();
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
    const sourceId = model_default.cleanText(rawBook.sourceId) || "generic-json";
    const externalUrl = rawBook.externalUrl || rawBook.url || "";
    const book = model_default.normalizeBook({
      ...rawBook,
      sourceId,
      externalUrl,
      title: model_default.sanitizeSingleLine(rawBook.title) || fallbackTitleFromFileName7(fileName)
    });
    const entries = [];
    for (const raw of rawEntries) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const entrySourceId = model_default.cleanText(raw.sourceId) || sourceId;
      const text = model_default.cleanText(raw.text);
      const note = model_default.cleanText(raw.note);
      const entryType = normalizeEntryType3(raw.entryType || raw.type, text, note, "");
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!text && !note && entryType !== "BOOKMARK") continue;
      const locator = model_default.sanitizeSingleLine(raw.locator);
      const createdAt = model_default.normalizeTimestamp(raw.createdAt);
      const updatedAt = model_default.normalizeTimestamp(raw.updatedAt || createdAt);
      const explicitSyncId = model_default.sanitizeSingleLine(raw.syncId);
      const syncId = explicitSyncId || buildGenericSyncId(book.externalBookId, entryType, createdAt || locator, text, note);
      entries.push(
        model_default.normalizeEntry({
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
    const deduped = dedupeEntries5(entries);
    return deduped.length > 0 ? { book, entries: deduped } : null;
  }
  function parseNormalizedReadingSync(data, fileName, options = {}) {
    if (typeof data.schemaVersion === "number" && data.schemaVersion !== 1) {
      throw new Error(
        `This Reading Sync JSON file uses unsupported schema version ${data.schemaVersion}. Expected schemaVersion 1.`
      );
    }
    const rawPayloads = Array.isArray(data.payloads) ? data.payloads : [data];
    const merged = /* @__PURE__ */ new Map();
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
    return Array.from(merged.values()).map((p) => ({ book: p.book, entries: dedupeEntries5(p.entries) })).filter((p) => p.entries.length > 0);
  }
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
      out.quote = model_default.cleanText(selector.exact);
    } else if (types.includes("FragmentSelector") && typeof selector.value === "string" && !out.fragment) {
      out.fragment = model_default.cleanText(selector.value);
    } else if (!out.quote && typeof selector.exact === "string") {
      out.quote = model_default.cleanText(selector.exact);
    }
    if (selector.refinedBy) {
      extractFromSelector(selector.refinedBy, out, depth + 1);
    }
  }
  function extractBodyNote(ann) {
    if (typeof ann.bodyValue === "string") {
      return model_default.cleanText(ann.bodyValue);
    }
    const bodies = Array.isArray(ann.body) ? ann.body : ann.body != null ? [ann.body] : [];
    const parts = [];
    for (const b of bodies) {
      if (typeof b === "string") {
        const cleaned = model_default.cleanText(b);
        if (cleaned) parts.push(cleaned);
      } else if (b && typeof b === "object") {
        const purpose = model_default.cleanText(b.purpose).toLowerCase();
        if (purpose === "tagging") continue;
        const val = typeof b.value === "string" ? b.value : typeof b.text === "string" ? b.text : "";
        const cleaned = model_default.cleanText(val);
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
        result.quote = model_default.cleanText(t.text);
      }
      if (!result.quote && typeof t.quote === "string") {
        result.quote = model_default.cleanText(t.quote);
      }
      if (!result.chapter) {
        result.chapter = model_default.sanitizeSingleLine(
          t.chapter || t.chapterTitle || t.section || (t.source && typeof t.source === "object" ? t.source.chapter : "") || ""
        );
      }
      if (!result.locator) {
        result.locator = model_default.sanitizeSingleLine(t.locator || "");
      }
    }
    return result;
  }
  function buildBookFromW3cContext(topDoc, ann, targetInfo, fileName) {
    const safeTop = topDoc && typeof topDoc === "object" && !Array.isArray(topDoc) ? topDoc : {};
    const topBook = safeTop.book && typeof safeTop.book === "object" ? safeTop.book : {};
    const srcObj = targetInfo.sourceObj || {};
    const metaObj = targetInfo.metaObj || {};
    const title = model_default.sanitizeSingleLine(
      srcObj.title || srcObj["dcterms:title"] || srcObj.name || metaObj.title || metaObj["dcterms:title"] || metaObj.name || ann["dcterms:title"] || ann.title || topBook.title || safeTop["dcterms:title"] || safeTop.title || safeTop.label || ""
    ) || fallbackTitleFromUrl(targetInfo.sourceUrl) || fallbackTitleFromFileName7(fileName);
    const authors = srcObj.authors || srcObj.author || srcObj["dcterms:creator"] || srcObj.creator || metaObj.authors || metaObj.author || metaObj["dcterms:creator"] || metaObj.creator || ann["dcterms:creator"] || ann.creator || topBook.authors || topBook.author || safeTop["dcterms:creator"] || safeTop.creator || safeTop.author || safeTop.authors || "";
    const isbn = srcObj.isbn || srcObj.isbn13 || metaObj.isbn || metaObj.isbn13 || topBook.isbn || topBook.isbn13 || safeTop.isbn || "";
    const publisher = srcObj.publisher || srcObj["dcterms:publisher"] || metaObj.publisher || metaObj["dcterms:publisher"] || topBook.publisher || safeTop["dcterms:publisher"] || safeTop.publisher || "";
    const year = srcObj.year || srcObj["dcterms:date"] || metaObj.year || metaObj["dcterms:date"] || topBook.year || safeTop["dcterms:date"] || safeTop.year || "";
    const externalUrl = model_default.sanitizeExternalUrl(targetInfo.sourceUrl) || model_default.sanitizeExternalUrl(srcObj.url || srcObj.externalUrl) || model_default.sanitizeExternalUrl(metaObj.url || metaObj.externalUrl) || model_default.sanitizeExternalUrl(topBook.externalUrl || topBook.url);
    return model_default.normalizeBook({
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
    } else if (hasTypeValue(data, /* @__PURE__ */ new Set(["Annotation"]))) {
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
    const grouped = /* @__PURE__ */ new Map();
    for (const ann of items) {
      if (!ann || typeof ann !== "object" || Array.isArray(ann)) continue;
      const targetInfo = extractTargetInfo(ann.target);
      const text = targetInfo.quote;
      const note = extractBodyNote(ann);
      const motivation = Array.isArray(ann.motivation) ? ann.motivation[0] : ann.motivation;
      const entryType = normalizeEntryType3("", text, note, motivation);
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;
      if (!text && !note && entryType !== "BOOKMARK") continue;
      const book = buildBookFromW3cContext(data, ann, targetInfo, fileName);
      const chapter = targetInfo.chapter;
      const locatorParts = [];
      if (chapter) locatorParts.push(chapter);
      if (targetInfo.locator && targetInfo.locator !== chapter) locatorParts.push(targetInfo.locator);
      else if (targetInfo.fragment && targetInfo.fragment !== chapter) locatorParts.push(targetInfo.fragment);
      const locator = locatorParts.join(" \xB7 ");
      const createdAt = model_default.normalizeTimestamp(ann.created || ann.createdAt || "");
      const updatedAt = model_default.normalizeTimestamp(ann.modified || ann.updatedAt || createdAt);
      const rawId = model_default.cleanText(ann.id || ann["@id"] || "");
      const syncId = rawId ? `generic-json:${entryType}:${model_default.stableHash(rawId)}` : buildGenericSyncId(book.externalBookId, entryType, createdAt || locator, text, note);
      const color = model_default.cleanText(ann.color || "");
      const entry = model_default.normalizeEntry({
        sourceId: "generic-json",
        syncId,
        entryType,
        text,
        note,
        locator,
        chapter: chapter || void 0,
        color,
        createdAt,
        updatedAt
      });
      if (!grouped.has(book.externalBookId)) {
        grouped.set(book.externalBookId, { book, entries: [] });
      }
      grouped.get(book.externalBookId).entries.push(entry);
    }
    return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries5(g.entries) })).filter((p) => p.entries.length > 0);
  }
  function parseJson5(text, fileName, options = {}) {
    let data;
    try {
      data = JSON.parse(stripBom7(text));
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
  function canHandleFile7(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || lowerName.endsWith(".csv") || lowerName.endsWith(".md") || lowerName.endsWith(".markdown") || lowerName.endsWith(".txt") || lowerName.endsWith(".lua") || lowerName.endsWith(".annot") || lowerName.endsWith(".xml") || lowerName.endsWith(".mrexpt")) {
      return false;
    }
    const sample = stripBom7(String(fileText == null ? "" : fileText).slice(0, 4096)).trimStart();
    if (!sample || !sample.startsWith("{") && !sample.startsWith("[")) return false;
    if (/"(?:readingJourney|titleId|overdrive|booknotes|bookHash|volumeId|bookmarkId|chapterProgress|koboId|doc_props|partial_md5_checksum)"\s*:/i.test(sample)) {
      return false;
    }
    let data;
    try {
      data = JSON.parse(sample);
    } catch (_) {
      if (/anno\.jsonld/i.test(sample)) return true;
      if (/"@?type"\s*:\s*"(?:AnnotationPage|AnnotationCollection)"/.test(sample)) return true;
      if (/"schemaVersion"\s*:\s*1\b/.test(sample) && /"payloads"\s*:\s*\[/.test(sample)) return true;
      if (/"book"\s*:\s*\{/.test(sample) && /"entries"\s*:\s*\[/.test(sample)) return true;
      return false;
    }
    return isW3cWebAnnotationDoc(data) || isNormalizedReadingSyncDoc(data);
  }
  async function fetchPayloads13(ctx = {}) {
    const fileText = stripBom7(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "reading-sync.json");
    if (!fileText) {
      throw new Error("Selected JSON file is empty.");
    }
    const includeBookmarks = Boolean(ctx.settings && ctx.settings.genericJsonIncludeBookmarks === true);
    return parseJson5(fileText, fileName, { includeBookmarks });
  }
  function getSettingsSchema13() {
    return [
      {
        key: "genericJsonHeading",
        type: "heading",
        title: "Normalized JSON / Web Annotation",
        default: null,
        description: "Import Reading Sync v1 JSON files or W3C Web Annotation JSON-LD exports."
      },
      {
        key: "genericJsonIncludeBookmarks",
        type: "boolean",
        default: false,
        title: "Include bookmarks from JSON imports",
        description: "When enabled, bookmarks are imported alongside highlights and notes from Normalized JSON and Web Annotation files."
      }
    ];
  }
  var adapter13 = {
    id: "generic-json",
    name: "Normalized JSON / Web Annotation",
    kind: "file",
    apiVersionTested: "ReadingSync v1 / W3C Web Annotation JSON-LD",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION13,
    fileAccept: ".json,.jsonld",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE7,
    isConfigured: () => true,
    canHandleFile: canHandleFile7,
    fetch: fetchPayloads13,
    getSettingsSchema: getSettingsSchema13,
    parseJson: parseJson5
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter13);
  }

  // src/adapters/readwise-csv.js
  var SHORT_DESCRIPTION14 = "Readwise CSV or any spreadsheet export (Apple Books, Google Play, etc.).";
  var EXPORT_GUIDE8 = "Choose a Readwise CSV export, or any CSV spreadsheet with Book Title, Highlight/Text, and optional Author, Note, Chapter, or Color columns.";
  function stripBom8(text) {
    return String(text == null ? "" : text).replace(/^\uFEFF/, "");
  }
  function fallbackTitleFromFileName8(fileName) {
    if (!fileName) return "CSV Import";
    return String(fileName).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "CSV Import";
  }
  function parseCsvRows4(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const src = stripBom8(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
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
    return String(raw || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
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
      if (["highlight", "quote", "text", "content", "selected_text", "passage", "excerpt", "annotation_text"].includes(h) && idx.text == null) {
        idx.text = i;
        idx._textKey = h;
      }
      if (["note", "notes", "comment", "comments", "annotation", "my_note"].includes(h) && idx.note == null) {
        idx.note = i;
      }
      if (["chapter", "chapter_title", "section", "heading", "part"].includes(h) && idx.chapter == null) {
        idx.chapter = i;
      }
      if (["location", "locator", "page", "page_number", "percent", "percentage", "progress", "position"].includes(h) && idx.location == null) {
        idx.location = i;
        idx._locationKey = h;
      }
      if (h === "location_type" && idx.locationType == null) {
        idx.locationType = i;
      }
      if (["color", "colour", "highlight_color"].includes(h) && idx.color == null) {
        idx.color = i;
      }
      if (["highlighted_at", "date", "timestamp", "created", "created_at", "date_created", "modified", "time"].includes(h) && idx.timestamp == null) {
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
    const cleanChapter = model_default.cleanText(chapter);
    const cleanLoc = model_default.cleanText(location);
    const cleanType = model_default.cleanText(locationType).toLowerCase();
    let locLabel = "";
    if (cleanLoc) {
      if (cleanType === "page" || locationKey === "page" || locationKey === "page_number") {
        locLabel = /^p\.?\s*/i.test(cleanLoc) ? cleanLoc : `p. ${cleanLoc}`;
      } else if (cleanType === "location") {
        locLabel = /^loc\.?\s*/i.test(cleanLoc) ? cleanLoc : `loc. ${cleanLoc}`;
      } else if (cleanType === "percent" || locationKey === "percent" || locationKey === "percentage") {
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
    const normalizedTs = model_default.normalizeTimestamp(timestamp);
    const anchor = normalizedTs || String(locator || "").trim();
    const normalizedText = String(text || "").trim();
    const normalizedNote = String(note || "").trim();
    const parts = normalizedText ? [normalizedBookKey, normalizedType, anchor, normalizedText] : [normalizedBookKey, normalizedType, anchor, "", normalizedNote];
    return `readwise-csv:${normalizedType}:${model_default.stableHash(parts.join(""))}`;
  }
  function dedupeEntries6(entries) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const entry of entries) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
      out.push(entry);
    }
    return out;
  }
  function parseCsv4(text, fileName) {
    const rows = parseCsvRows4(text);
    if (rows.length < 2) {
      throw new Error("This CSV file looks empty \u2014 there are no highlights or notes inside.");
    }
    const col = mapHeaders(rows[0]);
    if (col.text == null && col.note == null) {
      throw new Error(
        "We couldn't find highlight/text or note columns in this CSV file. Include a 'Book Title' and 'Highlight' (or 'Text'/'Quote') column."
      );
    }
    const defaultTitle = fallbackTitleFromFileName8(fileName);
    const grouped = /* @__PURE__ */ new Map();
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const title = model_default.cleanText(col.title != null ? cells[col.title] : "") || defaultTitle;
      const author = model_default.cleanText(col.author != null ? cells[col.author] : "");
      const textVal = model_default.cleanText(col.text != null ? cells[col.text] : "");
      const note = model_default.cleanText(col.note != null ? cells[col.note] : "");
      const chapter = model_default.cleanText(col.chapter != null ? cells[col.chapter] : "");
      const location = model_default.cleanText(col.location != null ? cells[col.location] : "");
      const locationType = model_default.cleanText(col.locationType != null ? cells[col.locationType] : "");
      const color = model_default.cleanText(col.color != null ? cells[col.color] : "");
      const timestamp = model_default.cleanText(col.timestamp != null ? cells[col.timestamp] : "");
      const isbn = model_default.cleanText(col.isbn != null ? cells[col.isbn] : "");
      const url = model_default.cleanText(col.url != null ? cells[col.url] : "");
      const publisher = model_default.cleanText(col.publisher != null ? cells[col.publisher] : "");
      const year = model_default.cleanText(col.year != null ? cells[col.year] : "");
      if (!textVal && !note) continue;
      const entryType = textVal ? "HIGHLIGHT" : "NOTE";
      const locator = formatLocation(chapter, location, locationType, col._locationKey);
      const normTitle = model_default.sanitizeSingleLine(title).toLowerCase();
      const normAuthor = model_default.sanitizeSingleLine(author).toLowerCase();
      const groupKey = `${normTitle}\0${normAuthor}`;
      if (!grouped.has(groupKey)) {
        const book = model_default.normalizeBook({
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
        model_default.normalizeEntry({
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
    return Array.from(grouped.values()).map((g) => ({ book: g.book, entries: dedupeEntries6(g.entries) })).filter((p) => p.entries.length > 0);
  }
  function canHandleFile8(fileName, fileText) {
    const lowerName = String(fileName || "").toLowerCase();
    if (!lowerName.endsWith(".csv")) return false;
    const head = stripBom8(fileText).slice(0, 4096).trim();
    if (!head) return false;
    const firstLine = head.split(/\r\n|\n|\r/, 1)[0] || "";
    let headerRow;
    try {
      headerRow = parseCsvRows4(firstLine)[0];
    } catch (_) {
      return false;
    }
    if (!headerRow || headerRow.length < 2) return false;
    const col = mapHeaders(headerRow);
    if (col._textKey === "highlight" && col._titleKey === "book_title") {
      return true;
    }
    return col.title != null && col.text != null;
  }
  async function fetchPayloads14(ctx = {}) {
    const fileText = stripBom8(ctx.fileText).trim();
    const fileName = String(ctx.fileName || "highlights.csv");
    if (!fileText) {
      throw new Error("Selected CSV file is empty.");
    }
    return parseCsv4(fileText, fileName);
  }
  function getSettingsSchema14() {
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
  var adapter14 = {
    id: "readwise-csv",
    name: "CSV / Universal Export",
    kind: "file",
    apiVersionTested: "Readwise CSV / generic CSV",
    stability: "stable",
    lastVerified: "2026-12-26",
    shortDescription: SHORT_DESCRIPTION14,
    fileAccept: ".csv",
    multipleFiles: true,
    exportGuide: EXPORT_GUIDE8,
    isConfigured: () => true,
    canHandleFile: canHandleFile8,
    fetch: fetchPayloads14,
    getSettingsSchema: getSettingsSchema14,
    parseCsv: parseCsv4,
    parseCsvRows: parseCsvRows4
  };
  if (registry_default && typeof registry_default.registerAdapter === "function") {
    registry_default.registerAdapter(adapter14);
  }

  // src/graph-writer.js
  async function insertBatchItemSequentially(logseqApi, targetUuid, item, insertOpts) {
    const created = await logseqApi.Editor.insertBlock(targetUuid, item.content, insertOpts);
    if (created && created.uuid && item.properties && typeof logseqApi?.Editor?.upsertBlockProperty === "function") {
      for (const [k, v] of Object.entries(item.properties)) {
        await logseqApi.Editor.upsertBlockProperty(created.uuid, k, v);
      }
    }
    if (created && created.uuid && Array.isArray(item.children) && item.children.length > 0) {
      const createdChildren = [];
      for (const child of item.children) {
        const childCreated = await insertBatchItemSequentially(logseqApi, created.uuid, child, {
          sibling: false
        });
        if (childCreated) createdChildren.push(childCreated);
      }
      created.children = createdChildren;
    }
    return created;
  }
  function createGraphWriter(logseqApi, isDbGraph) {
    const dbMode = Boolean(isDbGraph);
    async function insertBatchBlock(srcBlock, batch, opts) {
      if (typeof logseqApi?.Editor?.insertBatchBlock === "function") {
        return logseqApi.Editor.insertBatchBlock(srcBlock, batch, opts);
      }
      if (typeof logseqApi?.Editor?.insertBlock !== "function") {
        return null;
      }
      const items = Array.isArray(batch) ? batch : batch ? [batch] : [];
      if (items.length === 0) return [];
      const baseOpts = opts && typeof opts === "object" ? opts : {};
      const isSibling = baseOpts.sibling === true;
      const isBefore = baseOpts.before === true;
      const results = [];
      if (isBefore) {
        for (let i = items.length - 1; i >= 0; i--) {
          const created = await insertBatchItemSequentially(logseqApi, srcBlock, items[i], {
            ...baseOpts,
            before: true
          });
          if (created) results.unshift(created);
        }
        return results;
      }
      let anchorUuid = srcBlock;
      for (let i = 0; i < items.length; i++) {
        const itemOpts = isSibling ? { ...baseOpts, sibling: true, before: false } : { ...baseOpts, sibling: false };
        const created = await insertBatchItemSequentially(
          logseqApi,
          isSibling ? anchorUuid : srcBlock,
          items[i],
          itemOpts
        );
        if (created) {
          results.push(created);
          if (isSibling && created.uuid) {
            anchorUuid = created.uuid;
          }
        }
      }
      return results;
    }
    return {
      isDbGraph: dbMode,
      // Read primitives
      async getPage(nameOrUuid) {
        if (typeof logseqApi?.Editor?.getPage !== "function") return null;
        return logseqApi.Editor.getPage(nameOrUuid);
      },
      async getAllPages() {
        if (typeof logseqApi?.Editor?.getAllPages !== "function") return [];
        return await logseqApi.Editor.getAllPages() || [];
      },
      async getPageBlocksTree(pageUuid) {
        if (typeof logseqApi?.Editor?.getPageBlocksTree !== "function") return [];
        return await logseqApi.Editor.getPageBlocksTree(pageUuid) || [];
      },
      async getPageProperties(pageUuidOrName) {
        if (typeof logseqApi?.Editor?.getPageProperties !== "function") return null;
        return logseqApi.Editor.getPageProperties(pageUuidOrName);
      },
      async getBlock(uuid, opts) {
        if (typeof logseqApi?.Editor?.getBlock !== "function") return null;
        return logseqApi.Editor.getBlock(uuid, opts);
      },
      async getBlockProperties(uuid) {
        if (typeof logseqApi?.Editor?.getBlockProperties !== "function") return null;
        return logseqApi.Editor.getBlockProperties(uuid);
      },
      async getAllTags() {
        if (typeof logseqApi?.Editor?.getAllTags !== "function") return [];
        return await logseqApi.Editor.getAllTags() || [];
      },
      async getAllProperties() {
        if (typeof logseqApi?.Editor?.getAllProperties !== "function") return [];
        return await logseqApi.Editor.getAllProperties() || [];
      },
      async getProperty(key) {
        if (typeof logseqApi?.Editor?.getProperty !== "function") return null;
        return logseqApi.Editor.getProperty(key);
      },
      async query(datascriptQuery, ...args) {
        if (typeof logseqApi?.DB?.datascriptQuery !== "function") return [];
        return logseqApi.DB.datascriptQuery(datascriptQuery, ...args);
      },
      // Write primitives
      async createPage(name, properties, opts) {
        return logseqApi.Editor.createPage(name, properties, opts);
      },
      async createJournalPage(date) {
        return logseqApi.Editor.createJournalPage(date);
      },
      async createTag(tagName) {
        return logseqApi.Editor.createTag(tagName);
      },
      async upsertProperty(key, schema) {
        return logseqApi.Editor.upsertProperty(key, schema);
      },
      async addTagProperty(tagUuidOrId, propIdent) {
        if (typeof logseqApi?.Editor?.addTagProperty !== "function") return void 0;
        return logseqApi.Editor.addTagProperty(tagUuidOrId, propIdent);
      },
      async addBlockTag(blockUuid, tagUuidOrId) {
        if (typeof logseqApi?.Editor?.addBlockTag !== "function") return void 0;
        return logseqApi.Editor.addBlockTag(blockUuid, tagUuidOrId);
      },
      async insertBlock(targetUuid, content, opts) {
        return logseqApi.Editor.insertBlock(targetUuid, content, opts);
      },
      insertBatchBlock,
      async appendBlockInPage(pageUuid, content, opts) {
        return opts !== void 0 ? logseqApi.Editor.appendBlockInPage(pageUuid, content, opts) : logseqApi.Editor.appendBlockInPage(pageUuid, content);
      },
      async prependBlockInPage(pageUuid, content, opts) {
        return opts !== void 0 ? logseqApi.Editor.prependBlockInPage(pageUuid, content, opts) : logseqApi.Editor.prependBlockInPage(pageUuid, content);
      },
      async updateBlock(uuid, content, opts) {
        return opts !== void 0 ? logseqApi.Editor.updateBlock(uuid, content, opts) : logseqApi.Editor.updateBlock(uuid, content);
      },
      async upsertBlockProperty(uuid, key, value, opts) {
        if (typeof logseqApi?.Editor?.upsertBlockProperty !== "function") return void 0;
        return logseqApi.Editor.upsertBlockProperty(uuid, key, value, opts);
      }
    };
  }

  // src/engine/constants.js
  var PROP_SYNC_ID = "reading-sync-id";
  var PROP_CONTENT_HASH = "reading-sync-hash";
  var PROP_RENDERED_HASH = "reading-sync-rendered-hash";
  var PROP_ROLE = "reading-sync-role";
  var ROLE_SYNCED_CHILD = "synced-child";
  var DEFAULT_PLUGIN_ID = "logseq-reading-sync";
  var DEFAULT_META_PROP_NAMES = {
    author: "Author",
    year: "Year",
    url: "External URL",
    citation: "Citation",
    status: "Status",
    isbn: "ISBN"
  };
  var EDN_KEYWORD_RE = /^:[A-Za-z0-9_.*+!?'-]+(?:\/[A-Za-z0-9_.*+!?'-]+)?$/;
  var ENTITY_KIND_LABELS = /* @__PURE__ */ new Set(["property", "page", "class"]);
  var INLINE_PROP_RE = /^([A-Za-z0-9_.*+!?'\-\/]+)::\s*(.*)$/;
  var PULL_BLOCK_ATTRS = ":db/id :block/uuid :block/title :block/content :block/name :block/properties";
  var PULL_GLOBAL_PREFETCH_ATTRS = ":db/id :block/uuid :block/title :block/name :block/properties";
  var PULL_PROP_ATTRS = ":db/id :db/ident :block/title :logseq.property/type :db/cardinality :db/valueType :logseq.property/hide?";
  var ABORT_ERROR_CODE = "READING_SYNC_ABORTED";
  var TEMPLATE_POLL_DELAYS_MS = [30, 60, 120];
  var MAX_SAMPLE_NOTES = 3;
  var MAX_SAMPLE_TEXT_LEN = 240;
  var MAX_CREATED_BLOCKS = 500;
  var SOURCE_DISPLAY_NAMES = Object.assign(/* @__PURE__ */ Object.create(null), {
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
  var BARE_PERCENT_RE = /^\d+(?:\.\d+)?%$/;
  var STANDALONE_PAGE_OR_LOC_RE = /^(?:(?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\s*[-–—]\s*\d+)?)$/i;
  var CHAPTER_SUFFIX_RE = /^(.*?)\s*(?:,\s*|[-–—:]\s*|\s*\()((?:p\.?|pp\.?|pg\.?|page|loc\.?|location)\s*\d+(?:\s*[-–—]\s*\d+)?|\d+(?:\.\d+)?%)\)?\s*$/i;
  function stripLeadingColon(key) {
    return String(key == null ? "" : key).trim().replace(/^:+/, "");
  }
  function toEdnKeyword(key) {
    const stripped = stripLeadingColon(key);
    if (!stripped) return null;
    const kw = `:${stripped}`;
    return EDN_KEYWORD_RE.test(kw) ? kw : null;
  }
  function toCamelCase(raw) {
    const cleaned = stripLeadingColon(raw).trim();
    if (!cleaned) return "";
    const parts = cleaned.split(/[-_\s]+/).filter(Boolean);
    if (parts.length <= 1) return cleaned.toLowerCase();
    return parts.map((part, idx) => {
      const lower = part.toLowerCase();
      return idx === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    }).join("");
  }
  function getEntityId(entity) {
    if (!entity || typeof entity !== "object") return void 0;
    return entity.id !== void 0 ? entity.id : entity["db/id"];
  }
  function getEntityUuid(entity) {
    if (!entity || typeof entity !== "object") return void 0;
    return entity.uuid || entity["block/uuid"];
  }
  function getEntityIdent(entity) {
    if (!entity || typeof entity !== "object") return "";
    return stripLeadingColon(entity.ident || entity["db/ident"] || "");
  }
  function getEntityTitle(entity) {
    if (!entity || typeof entity !== "object") return "";
    return String(
      entity.title || entity["block/title"] || entity.originalName || entity.name || ""
    ).trim();
  }
  function createAbortError2() {
    const err = new Error("Sync cancelled (graph changed or aborted).");
    err.code = ABORT_ERROR_CODE;
    return err;
  }
  function isAbortError2(err) {
    return Boolean(err && err.code === ABORT_ERROR_CODE);
  }
  function assertNotAborted(shouldAbort) {
    if (typeof shouldAbort === "function" && shouldAbort()) {
      throw createAbortError2();
    }
  }
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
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
  function normalizeIsbn(raw) {
    if (model_default && typeof model_default.normalizeIsbn13 === "function") {
      const normalized = model_default.normalizeIsbn13(raw);
      if (normalized) return normalized;
    }
    return String(raw == null ? "" : raw).replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
  }
  function sanitizeWikiLinkText2(raw) {
    return String(raw == null ? "" : raw).replace(/\r\n?/g, " ").replace(/\n/g, " ").replace(/\[\[/g, "").replace(/\]\]/g, "").replace(/\s+/g, " ").trim();
  }
  function sanitizeTemplateValue(raw) {
    return formatter_default.sanitizeImportedText(sanitizeWikiLinkText2(raw)).replace(/\//g, " - ").replace(/\s+/g, " ").trim();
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
  function truncateSampleText(raw, maxLen = MAX_SAMPLE_TEXT_LEN) {
    const str = String(raw == null ? "" : raw);
    if (str.length <= maxLen) return str;
    return `${str.slice(0, maxLen - 1).trimEnd()}\u2026`;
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
  function recordSyncIdOccurrence(dupTracker, sid, blockKey) {
    if (!dupTracker || !sid || !blockKey) return;
    let set = dupTracker.get(sid);
    if (!set) {
      set = /* @__PURE__ */ new Set();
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
    const rawLocator = String(
      isObj ? entryOrLocator.locator || "" : entryOrLocator || ""
    ).trim();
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
        const rest = subLocator.slice(explicitChapter.length).replace(/^[\s,;:—–\-·|/]+/, "").trim();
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

  // src/engine/proxy.js
  var BLOCKED_TOP_LEVEL_METHODS = /* @__PURE__ */ new Set([
    "updateSettings",
    "useSettingsSchema"
  ]);
  var ALLOWED_TOP_LEVEL_PROPS = /* @__PURE__ */ new Set([
    "baseInfo",
    "settings",
    "Editor",
    "App",
    "DB"
  ]);
  var ALLOWED_EDITOR_METHODS = /* @__PURE__ */ new Set([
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
  var ALLOWED_APP_METHODS = /* @__PURE__ */ new Set([
    "getCurrentGraph",
    "getUserConfigs",
    "getCurrentThemeMode",
    "checkCurrentIsDbGraph",
    "getInfo"
  ]);
  var ALLOWED_DB_METHODS = /* @__PURE__ */ new Set([
    "datascriptQuery",
    "q",
    "customQuery"
  ]);
  function wrapReadOnlyNamespace(ns, allowedSet, prefix) {
    if (!ns || typeof ns !== "object" && typeof ns !== "function") {
      return ns;
    }
    return new Proxy(ns, {
      get(target, prop) {
        if (typeof prop === "string") {
          if (prop === "then" && !allowedSet.has(prop)) {
            return void 0;
          }
          if (!allowedSet.has(prop)) {
            const fullName = prefix ? `${prefix}.${prop}` : prop;
            return function() {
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
    if (!logseqApi || typeof logseqApi !== "object" && typeof logseqApi !== "function") {
      return logseqApi;
    }
    const namespaceConfigs = {
      Editor: ALLOWED_EDITOR_METHODS,
      App: ALLOWED_APP_METHODS,
      DB: ALLOWED_DB_METHODS
    };
    const namespaceProxies = /* @__PURE__ */ new Map();
    return new Proxy(logseqApi, {
      get(target, prop) {
        if (typeof prop === "string") {
          if (prop === "then") {
            return void 0;
          }
          if (BLOCKED_TOP_LEVEL_METHODS.has(prop)) {
            return function() {
              throw new Error(`Blocked write attempt during preview: ${prop}`);
            };
          }
          if (Object.prototype.hasOwnProperty.call(namespaceConfigs, prop)) {
            const sub = Reflect.get(target, prop, target);
            if (!sub || typeof sub !== "object" && typeof sub !== "function") {
              return sub;
            }
            let cached = namespaceProxies.get(prop);
            if (!cached || cached.raw !== sub) {
              cached = {
                raw: sub,
                proxy: wrapReadOnlyNamespace(sub, namespaceConfigs[prop], prop)
              };
              namespaceProxies.set(prop, cached);
            }
            return cached.proxy;
          }
          if (!ALLOWED_TOP_LEVEL_PROPS.has(prop)) {
            return function() {
              throw new Error(`Blocked write attempt during preview: ${String(prop)}`);
            };
          }
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
  }

  // src/engine/schema.js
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
    if (val === void 0 || val === null || depth > 5) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val === "number" || typeof val === "boolean") return String(val);
    if (Array.isArray(val)) {
      return val.map((item) => extractPropString(item, depth + 1)).filter((s) => s !== "").join(", ");
    }
    if (typeof val === "object") {
      if (val.title !== void 0 && val.title !== null) {
        return extractPropString(val.title, depth + 1);
      }
      if (val["block/title"] !== void 0 && val["block/title"] !== null) {
        return extractPropString(val["block/title"], depth + 1);
      }
      if (val.content !== void 0 && val.content !== null) {
        return extractPropString(val.content, depth + 1);
      }
      return "";
    }
    return "";
  }
  function extractKeywordIdent(val) {
    if (val === void 0 || val === null) return "";
    if (typeof val === "string") return stripLeadingColon(val).toLowerCase();
    if (typeof val === "object") {
      const inner = val["db/ident"] !== void 0 ? val["db/ident"] : val.ident !== void 0 ? val.ident : val.title !== void 0 ? val.title : val["block/title"];
      if (inner !== void 0 && inner !== null) {
        return stripLeadingColon(String(inner)).toLowerCase();
      }
    }
    return "";
  }
  function isDbRefProperty(prop) {
    if (!prop || typeof prop !== "object") return false;
    const nested = prop.properties && typeof prop.properties === "object" ? prop.properties : {};
    const vt = extractKeywordIdent(
      prop["db/valueType"] !== void 0 ? prop["db/valueType"] : nested["db/valueType"] !== void 0 ? nested["db/valueType"] : prop.valueType
    );
    if (vt === "db.type/ref") return true;
    const propType = extractKeywordIdent(
      prop["logseq.property/type"] !== void 0 ? prop["logseq.property/type"] : nested["logseq.property/type"]
    );
    if (propType === "default" && (!vt || vt === "db.type/ref")) return true;
    return false;
  }
  function isNodeProperty(propEntity) {
    if (!propEntity || typeof propEntity !== "object") return false;
    const nested = propEntity.properties && typeof propEntity.properties === "object" ? propEntity.properties : {};
    const explicitPropType = extractKeywordIdent(
      propEntity["logseq.property/type"] !== void 0 ? propEntity["logseq.property/type"] : nested["logseq.property/type"]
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
    const rawCard = propEntity["db/cardinality"] !== void 0 ? propEntity["db/cardinality"] : nested["db/cardinality"] !== void 0 ? nested["db/cardinality"] : propEntity["logseq.property/cardinality"] !== void 0 ? propEntity["logseq.property/cardinality"] : nested["logseq.property/cardinality"] !== void 0 ? nested["logseq.property/cardinality"] : propEntity.cardinality;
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
    const exactMatch = ident === targetLower || title === targetLower || name === targetLower || orig === targetLower;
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
      if (!bestScore || score.tier < bestScore.tier || score.tier === bestScore.tier && score.exactPenalty < bestScore.exactPenalty) {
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
    const seen = /* @__PURE__ */ new Set();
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
    if (v === void 0 || v === null) return false;
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === "object") return Object.keys(v).length > 0;
    return true;
  }
  function readPropValue(props, propEntity, fallbackName) {
    if (!props || typeof props !== "object") return void 0;
    const keys = buildCandidateKeys(propEntity, fallbackName);
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(props, k) && hasNonEmptyPropValue(props[k])) {
        return props[k];
      }
    }
    return void 0;
  }
  function isTruthyPropValue(val) {
    if (val === void 0 || val === null) return false;
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val !== 0;
    const str = extractPropString(val).toLowerCase();
    if (!str) return false;
    if (str === "false" || str === "0" || str === "no") return false;
    return str === "true" || str === "1" || str === "yes";
  }
  function parseInlineProperties(text) {
    const props = /* @__PURE__ */ Object.create(null);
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
    const out = /* @__PURE__ */ Object.create(null);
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
  function getBlockPropsMerged(block) {
    const fromTextValues = block && block.propertiesTextValues && typeof block.propertiesTextValues === "object" ? block.propertiesTextValues : null;
    const fromObj = block && block.properties && typeof block.properties === "object" ? block.properties : null;
    const fromText = parseInlineProperties(
      block && (block.content || block.title || block["block/title"] || "")
    );
    return mergeNonEmptyProps(fromText, fromTextValues, fromObj);
  }
  function getBlockRawText(block, isDbGraph) {
    if (!block) return "";
    if (isDbGraph) {
      if (typeof block.title === "string" && block.title.length > 0) return block.title;
      if (typeof block["block/title"] === "string" && block["block/title"].length > 0) {
        return block["block/title"];
      }
      if (typeof block.content === "string" && block.content.length > 0) return block.content;
      if (typeof block["block/content"] === "string" && block["block/content"].length > 0) {
        return block["block/content"];
      }
      return "";
    }
    if (typeof block.content === "string" && block.content.length > 0) return block.content;
    if (typeof block.title === "string" && block.title.length > 0) return block.title;
    if (typeof block["block/title"] === "string") return block["block/title"];
    return "";
  }
  function parseColorTagMap(raw) {
    const map = /* @__PURE__ */ Object.create(null);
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
  async function queryAllDbProperties(logseqApi) {
    if (typeof logseqApi?.DB?.datascriptQuery === "function") {
      const query = `[:find (pull ?p [${PULL_PROP_ATTRS}]) :where [?p :block/tags :logseq.class/Property]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query);
        if (Array.isArray(res) && res.length > 0) {
          const normalized = res.map((row) => normalizeSchemaEntity(Array.isArray(row) ? row[0] : row)).filter(Boolean);
          if (normalized.length > 0) {
            return normalized;
          }
        }
      } catch (_) {
      }
    }
    if (typeof logseqApi?.Editor?.getAllProperties === "function") {
      try {
        const all = await logseqApi.Editor.getAllProperties() || [];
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
    const returnedObj = upsertResult && typeof upsertResult === "object" ? normalizeSchemaEntity(upsertResult) : null;
    const returnedId = returnedObj ? getEntityId(returnedObj) : typeof upsertResult === "number" || typeof upsertResult === "string" && upsertResult.trim() !== "" ? upsertResult : void 0;
    const returnedUuid = returnedObj ? getEntityUuid(returnedObj) : void 0;
    const findMatch = (list) => {
      if (!Array.isArray(list) || list.length === 0) return null;
      if (returnedId !== void 0 || returnedUuid !== void 0) {
        const byId = list.find((p) => {
          const pid = getEntityId(p);
          const puuid = getEntityUuid(p);
          return returnedId !== void 0 && pid !== void 0 && String(pid) === String(returnedId) || returnedId !== void 0 && puuid !== void 0 && String(puuid) === String(returnedId) || returnedUuid !== void 0 && puuid !== void 0 && String(puuid) === String(returnedUuid);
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
        const all = (await logseqApi.Editor.getAllProperties() || []).map(normalizeSchemaEntity).filter(Boolean);
        if (all.length > 0) {
          const matchFromAll = findMatch(all);
          if (matchFromAll) {
            found = matchFromAll;
            schema.properties.push(matchFromAll);
          }
        }
      } catch (_) {
      }
    }
    if (!found) {
      const fallbackIdent = `plugin.property.${schema.pluginId}/${name}`;
      found = await queryPropertyByIdent(logseqApi, fallbackIdent) || await queryPropertyByIdent(logseqApi, name);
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
      propEntity["logseq.property/type"] !== void 0 ? propEntity["logseq.property/type"] : nested["logseq.property/type"]
    );
    if (explicit) return explicit.includes("/") ? explicit.split("/").pop() : explicit;
    const fallback = extractKeywordIdent(propEntity.type);
    if (!fallback || ENTITY_KIND_LABELS.has(fallback)) return "";
    return fallback.includes("/") ? fallback.split("/").pop() : fallback;
  }
  function parseYearValue(rawValue, metaDef) {
    const valueType = extractKeywordIdent(metaDef && metaDef.entity && metaDef.entity["db/valueType"]);
    const isNumber = Boolean(metaDef) && (metaDef.type === "number" || valueType === "db.type/number" || valueType === "db.type/long");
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
  async function entityHasTag(logseqApi, entity, tagEntity, isDbGraph, skipQuery = false) {
    if (!entity || !tagEntity) return false;
    const tagId = getEntityId(tagEntity);
    const tagUuid = getEntityUuid(tagEntity);
    const tagIdent = getEntityIdent(tagEntity).toLowerCase();
    const tagTitle = getEntityTitle(tagEntity).toLowerCase();
    const matchesTagRef = (ref) => {
      if (ref === void 0 || ref === null) return false;
      if (typeof ref === "string") {
        const lower = stripLeadingColon(ref).toLowerCase();
        return tagUuid && ref === tagUuid || tagIdent && lower === tagIdent || tagTitle && lower === tagTitle;
      }
      if (typeof ref === "number") {
        return tagId !== void 0 && ref === tagId;
      }
      if (typeof ref === "object") {
        const rId = getEntityId(ref);
        const rUuid = getEntityUuid(ref);
        const rIdent = getEntityIdent(ref).toLowerCase();
        const rTitle = getEntityTitle(ref).toLowerCase();
        return tagId !== void 0 && rId === tagId || tagUuid && rUuid === tagUuid || tagIdent && rIdent === tagIdent || tagTitle && rTitle === tagTitle;
      }
      return false;
    };
    const inlineTags = [].concat(Array.isArray(entity.tags) ? entity.tags : []).concat(Array.isArray(entity["block/tags"]) ? entity["block/tags"] : []);
    if (inlineTags.some(matchesTagRef)) {
      return true;
    }
    if (skipQuery) {
      return false;
    }
    const entityId = getEntityId(entity);
    if (isDbGraph && entityId !== void 0 && typeof logseqApi?.DB?.datascriptQuery === "function") {
      const query = `[:find (pull ?t [:db/id :db/ident :block/uuid :block/title]) :in $ ?p :where [?p :block/tags ?t]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query, entityId);
        if (Array.isArray(res)) {
          for (const row of res) {
            if (row && matchesTagRef(row[0])) return true;
          }
        }
      } catch (_) {
      }
    }
    return false;
  }
  async function addBlockTagIfMissing(logseqApi, entity, tagEntity, isDbGraph, shouldAbort, writer, skipQuery = false) {
    if (!entity || !tagEntity || typeof logseqApi?.Editor?.addBlockTag !== "function") return false;
    const entityUuid = getEntityUuid(entity);
    const tagId = getEntityUuid(tagEntity) || getEntityId(tagEntity);
    if (!entityUuid || tagId === void 0) return false;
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
  function detectTemplateTagCollision(settings, schema) {
    if (!schema || !schema.isDbGraph) return null;
    const s = settings && typeof settings === "object" ? settings : {};
    const rawTemplate = String(s.bookPageTitleTemplate || "{{title}}").trim() || "{{title}}";
    const collisionPolicy = String(s.pageTitleCollisionPolicy || "disambiguate").trim() || "disambiguate";
    let staticParents = [];
    if (rawTemplate.includes("/")) {
      const parentParts = rawTemplate.split("/").slice(0, -1);
      staticParents = parentParts.map((seg) => seg.trim()).filter((seg) => Boolean(seg) && !seg.includes("{{"));
    } else if (collisionPolicy === "namespace") {
      staticParents = ["Books"];
    }
    if (staticParents.length === 0) return null;
    const desiredBookTag = String(s.bookTag || "Book").trim().replace(/^#+/, "").trim();
    const suffix = String(s.collisionSuffix || "Book").trim() || "Book";
    const suggestedTemplate = `{{title}} (${suffix})`;
    const tags = Array.isArray(schema.tags) ? schema.tags : [];
    for (const seg of staticParents) {
      const matchesBookTag = Boolean(desiredBookTag) && seg.toLowerCase() === desiredBookTag.toLowerCase();
      const matchesExistingTag = Boolean(findBestTag(tags, seg));
      if (matchesBookTag || matchesExistingTag) {
        return {
          parentSegment: seg,
          template: rawTemplate,
          suggestedTemplate
        };
      }
    }
    return null;
  }
  async function resolveCreatedColorTag(logseqApi, writer, tagName, createdTag, schema) {
    const returnedObj = createdTag && typeof createdTag === "object" ? normalizeSchemaEntity(createdTag) : null;
    const returnedId = returnedObj ? getEntityId(returnedObj) : typeof createdTag === "number" || typeof createdTag === "string" && createdTag.trim() !== "" ? createdTag : void 0;
    const returnedUuid = returnedObj ? getEntityUuid(returnedObj) : void 0;
    if (returnedObj && (getEntityUuid(returnedObj) || getEntityId(returnedObj) !== void 0) && findBestTag([returnedObj], tagName)) {
      schema.tags.push(returnedObj);
      return returnedObj;
    }
    if (typeof logseqApi?.Editor?.getAllTags === "function") {
      try {
        const rawTags = writer ? await writer.getAllTags() || [] : await logseqApi.Editor.getAllTags() || [];
        const refreshed = rawTags.map(normalizeSchemaEntity).filter(Boolean);
        if (refreshed.length > 0) {
          schema.tags = refreshed;
        }
        if (returnedId !== void 0 || returnedUuid !== void 0) {
          const byId = schema.tags.find((t) => {
            const tid = getEntityId(t);
            const tuuid = getEntityUuid(t);
            return returnedId !== void 0 && tid !== void 0 && String(tid) === String(returnedId) || returnedId !== void 0 && tuuid !== void 0 && String(tuuid) === String(returnedId) || returnedUuid !== void 0 && tuuid !== void 0 && String(tuuid) === String(returnedUuid);
          });
          if (byId) return byId;
        }
        const byName = findBestTag(schema.tags, tagName);
        if (byName) return byName;
      } catch (_) {
      }
    }
    if (returnedObj && (getEntityUuid(returnedObj) || getEntityId(returnedObj) !== void 0)) {
      const hydrated = {
        ...returnedObj,
        title: returnedObj.title || tagName
      };
      schema.tags.push(hydrated);
      return hydrated;
    }
    if (typeof createdTag === "number") {
      const hydrated = { id: createdTag, "db/id": createdTag, title: tagName };
      schema.tags.push(hydrated);
      return hydrated;
    }
    if (typeof createdTag === "string" && createdTag.trim() !== "") {
      const trimmed = createdTag.trim();
      const hydrated = { uuid: trimmed, "block/uuid": trimmed, title: tagName };
      schema.tags.push(hydrated);
      return hydrated;
    }
    return null;
  }
  async function ensureMissingColorTags(logseqApi, writer, schema, settings, shouldAbort) {
    if (!schema || !schema.isDbGraph || !settings || settings.createMissingColorTags !== true || !Array.isArray(schema.missingColorTags) || schema.missingColorTags.length === 0 || typeof logseqApi?.Editor?.createTag !== "function") {
      return;
    }
    const effectiveWriter = writer || createGraphWriter(logseqApi, true);
    const missingCopy = [...schema.missingColorTags];
    for (const tagName of missingCopy) {
      if (findBestTag(schema.tags, tagName)) {
        schema.missingColorTags = schema.missingColorTags.filter(
          (t) => String(t).toLowerCase() !== String(tagName).toLowerCase()
        );
        continue;
      }
      assertNotAborted(shouldAbort);
      const createdTag = await effectiveWriter.createTag(tagName);
      const resolved = await resolveCreatedColorTag(
        logseqApi,
        effectiveWriter,
        tagName,
        createdTag,
        schema
      );
      if (resolved) {
        schema.missingColorTags = schema.missingColorTags.filter(
          (t) => String(t).toLowerCase() !== String(tagName).toLowerCase()
        );
      }
    }
  }
  async function resolveSchema(logseqApi, settings = {}, isDbGraph = false, opts = {}) {
    const dryRun = Boolean(opts && opts.dryRun);
    const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
    const writer = opts && opts.writer || createGraphWriter(logseqApi, isDbGraph);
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
      willCreateColorTags: [],
      templateTagCollision: null,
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
      const processedName2 = String(settings.processedProperty || "").trim();
      if (processedName2) {
        schema.processedProp = {
          name: processedName2,
          entity: null,
          key: processedName2,
          ident: processedName2,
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
        const rawTags = await logseqApi.Editor.getAllTags() || [];
        schema.tags = rawTags.map(normalizeSchemaEntity).filter(Boolean);
      } catch (_) {
        schema.tags = [];
      }
    }
    schema.properties = await queryAllDbProperties(logseqApi);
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
    schema.authorTag = findBestTag(schema.tags, "Author") || null;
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
      if (!existing && allowCreateMissing && !isOptionalIsbn && typeof logseqApi?.Editor?.upsertProperty === "function") {
        assertNotAborted(shouldAbort);
        const upsertSchema = field === "author" ? { type: "node", cardinality: "many" } : field === "url" ? { type: "url" } : field === "year" ? { type: "number" } : { type: "default" };
        const upsertResult = await writer.upsertProperty(name, upsertSchema);
        existing = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, null);
        if (existing) {
          const propIdent = getEntityIdent(existing) || getEntityTitle(existing) || name;
          if (schema.bookTag && typeof logseqApi?.Editor?.addTagProperty === "function") {
            const tagId = getEntityUuid(schema.bookTag) || getEntityId(schema.bookTag);
            if (tagId !== void 0) {
              try {
                assertNotAborted(shouldAbort);
                await writer.addTagProperty(tagId, propIdent);
              } catch (attachErr) {
                if (isAbortError2(attachErr)) throw attachErr;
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
    schema.quoteTag = findBestTag(schema.tags, desiredQuoteTag) || (desiredQuoteTag.toLowerCase() === "quote" ? findBestTag(schema.tags, "logseq.class/Quote-block") : null) || null;
    schema.quoteTagMatched = Boolean(schema.quoteTag);
    const locEntity = findBestProperty(schema.properties, desiredLocationProp, null);
    schema.locationProp = makeMetaDescriptor(locEntity, desiredLocationProp);
    schema.locationMatched = Boolean(schema.locationProp && schema.locationProp.entity);
    const srcEntity = findBestProperty(schema.properties, desiredSourceProp, null);
    schema.sourceProp = makeMetaDescriptor(srcEntity, desiredSourceProp);
    schema.sourceMatched = Boolean(schema.sourceProp && schema.sourceProp.entity);
    const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
    const seenMissingColor = /* @__PURE__ */ new Set();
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
    if (!dryRun && settings.createMissingColorTags === true) {
      await ensureMissingColorTags(logseqApi, writer, schema, settings, shouldAbort);
    }
    schema.willCreateColorTags = settings.createMissingColorTags === true ? [...schema.missingColorTags] : [];
    const processedName = String(settings.processedProperty || "").trim();
    if (processedName) {
      let procEntity = findBestProperty(schema.properties, processedName, null);
      if (!procEntity && allowCreateMissing && typeof logseqApi?.Editor?.upsertProperty === "function") {
        assertNotAborted(shouldAbort);
        const upsertResult = await writer.upsertProperty(processedName, { type: "checkbox" });
        procEntity = await resolveUpsertedProperty(
          logseqApi,
          processedName,
          upsertResult,
          schema,
          null
        );
      }
      schema.processedProp = makeMetaDescriptor(procEntity, processedName);
      if (!schema.processedProp && !schema.missingMetadataProps.includes(processedName)) {
        schema.missingMetadataProps.push(processedName);
      }
    }
    schema.templateTagCollision = detectTemplateTagCollision(settings, schema);
    return schema;
  }
  async function ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort) {
    if (!schema || !schema.isDbGraph) return schema;
    const s = settings || {};
    const effectiveWriter = writer || createGraphWriter(logseqApi, true);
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
        const upsertResult = await effectiveWriter.upsertProperty(name, {
          type: "string",
          hide: true
        });
        const created = await resolveUpsertedProperty(
          logseqApi,
          name,
          upsertResult,
          schema,
          pluginId
        );
        if (created) {
          schema.trackingProps[field] = makeTrackingDescriptor(created, name, pluginId, true);
        }
      }
    }
    const desiredBookTag = String(s.bookTag || "Book").trim();
    if (desiredBookTag && !schema.bookTag && typeof logseqApi?.Editor?.createTag === "function") {
      assertNotAborted(shouldAbort);
      const createdTag = await effectiveWriter.createTag(desiredBookTag);
      if (createdTag) {
        const normalized = normalizeSchemaEntity(createdTag);
        schema.tags.push(normalized);
        schema.bookTag = normalized;
      }
    }
    if (s.createMissingMetadataProperties === true && typeof logseqApi?.Editor?.upsertProperty === "function") {
      const propMappings = Object.entries(DEFAULT_META_PROP_NAMES).map(([field, fallback]) => [
        field,
        s[`${field}Property`] || fallback
      ]);
      for (const [field, rawName] of propMappings) {
        const name = String(rawName || "").trim();
        if (!name) continue;
        const isOptionalIsbn = field === "isbn" && !String(s.isbnProperty || "").trim();
        if (isOptionalIsbn || schema.metaProps[field]) continue;
        assertNotAborted(shouldAbort);
        const upsertSchema = field === "author" ? { type: "node", cardinality: "many" } : field === "url" ? { type: "url" } : field === "year" ? { type: "number" } : { type: "default" };
        const upsertResult = await effectiveWriter.upsertProperty(name, upsertSchema);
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
            if (tagId !== void 0) {
              try {
                assertNotAborted(shouldAbort);
                await effectiveWriter.addTagProperty(tagId, propIdent);
              } catch (attachErr) {
                if (isAbortError2(attachErr)) throw attachErr;
              }
            }
          }
        }
      }
      const processedName = String(s.processedProperty || "").trim();
      if (processedName && !schema.processedProp) {
        assertNotAborted(shouldAbort);
        const upsertResult = await effectiveWriter.upsertProperty(processedName, {
          type: "checkbox"
        });
        const created = await resolveUpsertedProperty(
          logseqApi,
          processedName,
          upsertResult,
          schema,
          null
        );
        if (created) {
          schema.processedProp = makeMetaDescriptor(created, processedName);
          schema.missingMetadataProps = schema.missingMetadataProps.filter(
            (m) => m !== processedName
          );
        }
      }
    }
    await ensureMissingColorTags(logseqApi, effectiveWriter, schema, s, shouldAbort);
    schema.willCreateColorTags = s.createMissingColorTags === true ? [...schema.missingColorTags || []] : [];
    schema.templateTagCollision = detectTemplateTagCollision(s, schema);
    return schema;
  }

  // src/engine/block-index.js
  function getTrackingAttrCandidates(trackingDesc, fallbackName, pluginId) {
    const descIdent = typeof trackingDesc === "string" ? trackingDesc : trackingDesc && trackingDesc.ident ? trackingDesc.ident : "";
    const baseName = trackingDesc && typeof trackingDesc === "object" && trackingDesc.name ? trackingDesc.name : fallbackName;
    const rawList = [descIdent, pluginId ? `plugin.property.${pluginId}/${baseName}` : "", baseName];
    const seen = /* @__PURE__ */ new Set();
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
  function buildBlockPullSpec(descriptors, modeOverride, baseAttrs = PULL_BLOCK_ATTRS) {
    const parts = [baseAttrs];
    const seen = /* @__PURE__ */ new Set();
    for (const desc of descriptors) {
      if (!desc) continue;
      const kw = toEdnKeyword(typeof desc === "string" ? desc : desc.ident);
      if (!kw || seen.has(kw)) continue;
      seen.add(kw);
      const useRef = modeOverride === "ref" ? true : modeOverride === "scalar" ? false : Boolean(desc.isRef);
      parts.push(useRef ? `{${kw} [:db/id :block/title]}` : kw);
    }
    return parts.join(" ");
  }
  function readDescriptorValue(raw, desc) {
    if (!raw || typeof raw !== "object" || !desc) return void 0;
    const val = readPropValue(raw, desc.ident, desc.name);
    if (val !== void 0) return val;
    if (raw.properties && typeof raw.properties === "object") {
      return readPropValue(raw.properties, desc.ident, desc.name);
    }
    return void 0;
  }
  function isUnresolvedRefObject(val) {
    return Boolean(val) && typeof val === "object" && !Array.isArray(val) && val["db/id"] !== void 0 && val.title === void 0 && val["block/title"] === void 0 && val.content === void 0;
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
    const seenKeys = /* @__PURE__ */ new Set();
    const collected = [];
    const pushHit = (hit) => {
      if (!hit || typeof hit !== "object") return;
      if (opts.entityKind === "page" && !(hit["block/name"] || hit.name)) return;
      if (opts.entityKind === "block" && (hit["block/name"] || hit.name)) return;
      const dedupKey = getEntityUuid(hit) || (getEntityId(hit) !== void 0 ? `id:${getEntityId(hit)}` : "");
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
        }
      }
    }
    return {
      match: collected[0] || null,
      matches: collected,
      duplicateCount: collected.length
    };
  }
  async function findMarkdownBlockBySyncIdGraphWide(logseqApi, syncId) {
    const empty = { match: null, matches: [], duplicateCount: 0 };
    if (!syncId) return empty;
    if (typeof logseqApi?.DB?.datascriptQuery !== "function") return empty;
    const queryFn = logseqApi.DB.datascriptQuery.bind(logseqApi.DB);
    const target = String(syncId);
    const seenKeys = /* @__PURE__ */ new Set();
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
    const dedupKey = uuid || (id !== void 0 ? `id:${id}` : "");
    if (!dedupKey) return;
    let list = cacheCtx.globalSyncIdMap.get(sid);
    if (!list) {
      list = [];
      cacheCtx.globalSyncIdMap.set(sid, list);
    }
    const alreadyExists = list.some((item) => {
      const existingKey = item.uuid || (item.id !== void 0 ? `id:${item.id}` : "");
      return existingKey && existingKey === dedupKey;
    });
    if (alreadyExists) return;
    const rawPage = pageIdOverride !== void 0 ? pageIdOverride : entity["block/page"] !== void 0 ? entity["block/page"] : entity.pageId;
    const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;
    list.push({ entity, id, uuid, pageId, isPage: Boolean(isPage) });
    if (!isPage && pageId !== void 0 && pageId !== null && cacheCtx.prefetchedBlockPageIds) {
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
    const direct = extractPropString(fromProps !== void 0 ? fromProps : fromTextProps);
    if (direct) return direct;
    const rawContent = hit["block/content"] || hit.content || hit.title || hit["block/title"] || "";
    if (rawContent) {
      const inline = parseInlineProperties(rawContent);
      return extractPropString(readPropValue(inline, null, PROP_SYNC_ID));
    }
    return "";
  }
  async function prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx) {
    const map = /* @__PURE__ */ new Map();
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
      }
    }
    cacheCtx.mdBlockPrefetchSupported = anySucceeded;
  }
  async function prefetchGlobalDbSyncIdMap(logseqApi, schema) {
    const map = /* @__PURE__ */ new Map();
    const blockPageIds = /* @__PURE__ */ new Set();
    if (!schema || !schema.isDbGraph || typeof logseqApi?.DB?.datascriptQuery !== "function") {
      return { supported: false, map, blockPageIds };
    }
    const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
    const attrKeywords = getTrackingAttrCandidates(syncIdDesc, PROP_SYNC_ID, schema.pluginId);
    const isRefHint = Boolean(syncIdDesc && typeof syncIdDesc === "object" && syncIdDesc.isRef);
    const seenPerSid = /* @__PURE__ */ new Map();
    let anyQuerySucceeded = false;
    const recordEntity = (raw, attrKw) => {
      if (!raw || typeof raw !== "object") return false;
      const rawSid = readDescriptorValue(raw, syncIdDesc) ?? readPropValue(raw, attrKw, PROP_SYNC_ID);
      if (rawSid === void 0 || isUnresolvedRefObject(rawSid)) return true;
      const sid = extractPropString(rawSid);
      if (!sid) return false;
      const uuid = getEntityUuid(raw);
      const id = getEntityId(raw);
      const dedupKey = uuid || (id !== void 0 ? `id:${id}` : "");
      if (!dedupKey) return false;
      let seen = seenPerSid.get(sid);
      if (!seen) {
        seen = /* @__PURE__ */ new Set();
        seenPerSid.set(sid, seen);
      }
      if (seen.has(dedupKey)) return false;
      seen.add(dedupKey);
      const isPage = Boolean(raw["block/name"] || raw.name);
      const rawPage = raw["block/page"] !== void 0 ? raw["block/page"] : raw.pageId;
      const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;
      let list = map.get(sid);
      if (!list) {
        list = [];
        map.set(sid, list);
      }
      list.push({ entity: raw, id, uuid, pageId, isPage });
      if (!isPage && pageId !== void 0 && pageId !== null) {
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
        }
      }
    }
    return { supported: anyQuerySucceeded, map, blockPageIds };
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
        tree = await logseqApi.Editor.getPageBlocksTree(page.uuid) || [];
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
          const prep = writer ? await writer.prependBlockInPage(page.uuid, "") : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
          return prep || tree[0];
        }
        if (typeof logseqApi?.Editor?.insertBlock === "function") {
          assertNotAborted(shouldAbort);
          const ins = writer ? await writer.insertBlock(tree[0].uuid, "", { before: true, sibling: true }) : await logseqApi.Editor.insertBlock(tree[0].uuid, "", { before: true, sibling: true });
          return ins || tree[0];
        }
      }
      return tree[0] && tree[0].uuid ? tree[0] : null;
    }
    if (!dryRun) {
      if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
        assertNotAborted(shouldAbort);
        const prep = writer ? await writer.prependBlockInPage(page.uuid, "") : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
        return prep || null;
      }
      if (typeof logseqApi?.Editor?.appendBlockInPage === "function") {
        assertNotAborted(shouldAbort);
        const app = writer ? await writer.appendBlockInPage(page.uuid, "") : await logseqApi.Editor.appendBlockInPage(page.uuid, "");
        return app || null;
      }
    }
    return null;
  }
  async function readPagePropsSafe(logseqApi, page, isDbGraph = true, pagePropsCache = null, scanOpts = null) {
    if (!page) return /* @__PURE__ */ Object.create(null);
    const cacheKey = page.uuid || "";
    const skipPreBlockWhenPropsPresent = Boolean(scanOpts && scanOpts.skipPreBlockWhenPropsPresent);
    const preBlockLoaded = scanOpts && scanOpts.preBlockLoaded instanceof Set ? scanOpts.preBlockLoaded : null;
    if (pagePropsCache && cacheKey && pagePropsCache.has(cacheKey)) {
      if (isDbGraph || skipPreBlockWhenPropsPresent || preBlockLoaded && preBlockLoaded.has(cacheKey)) {
        return pagePropsCache.get(cacheKey);
      }
    }
    let apiProps = null;
    if (typeof logseqApi?.Editor?.getPageProperties === "function") {
      try {
        const p = await logseqApi.Editor.getPageProperties(page.uuid || page.id || page.name);
        if (p && typeof p === "object") apiProps = p;
      } catch (_) {
      }
    }
    const baseProps = mergeNonEmptyProps(page.propertiesTextValues, page.properties, apiProps);
    const shouldSkipPreBlock = isDbGraph || !page.uuid || typeof logseqApi?.Editor?.getPageBlocksTree !== "function" || skipPreBlockWhenPropsPresent && Object.keys(baseProps).length > 0;
    let preBlockProps = null;
    let preBlockTextProps = null;
    let preBlockInlineProps = null;
    if (!shouldSkipPreBlock) {
      try {
        const tree = await logseqApi.Editor.getPageBlocksTree(page.uuid) || [];
        const preBlock = tree.find(
          (b) => b && (b["preBlock?"] === true || b["block/pre-block?"] === true || b.preBlock === true)
        ) || (tree[0] && isMarkdownPreBlock(tree[0]) ? tree[0] : null);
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
      }
    }
    return merged;
  }
  async function prefetchMarkdownPages(logseqApi, cacheCtx) {
    if (typeof logseqApi?.Editor?.getAllPages === "function") {
      const allMdPages = await logseqApi.Editor.getAllPages() || [];
      cacheCtx.allMdPages = allMdPages;
      cacheCtx.mdPageSyncIdMap = /* @__PURE__ */ new Map();
      const scanOpts = {
        skipPreBlockWhenPropsPresent: true,
        preBlockLoaded: cacheCtx.preBlockLoaded
      };
      for (const p of allMdPages) {
        const props = await readPagePropsSafe(
          logseqApi,
          p,
          false,
          cacheCtx.pagePropsCache,
          scanOpts
        );
        const sid = extractPropString(readPropValue(props, null, PROP_SYNC_ID));
        if (sid) {
          addToMdPageSyncIdMap(cacheCtx, sid, p);
        }
      }
    }
    await prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx);
  }
  async function loadDbBlockIndexForPage(logseqApi, pageId, pageUuid, schema, stats, dupTracker) {
    const index = /* @__PURE__ */ new Map();
    if (!schema || !schema.isDbGraph || pageId === void 0 || pageId === null || typeof logseqApi?.DB?.datascriptQuery !== "function") {
      return index;
    }
    const localDupTracker = dupTracker || /* @__PURE__ */ new Map();
    const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
    const contentHashDesc = schema.trackingProps && schema.trackingProps.contentHash;
    const renderedHashDesc = schema.trackingProps && schema.trackingProps.renderedHash;
    const roleDesc = schema.trackingProps && schema.trackingProps.role;
    const processedDesc = schema.processedProp;
    const trackingSet = new Set(
      [syncIdDesc, contentHashDesc, renderedHashDesc, roleDesc].filter(Boolean)
    );
    const descriptors = [
      syncIdDesc,
      contentHashDesc,
      renderedHashDesc,
      roleDesc,
      processedDesc
    ].filter(Boolean);
    const alternateDescriptors = descriptors.map(
      (desc) => trackingSet.has(desc) ? { ...desc, isRef: !Boolean(desc.isRef) } : desc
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
      const rawProcessed = processedDesc ? readDescriptorValue(raw, processedDesc) : void 0;
      const needsAltPull = isUnresolvedRefObject(rawSid) || isUnresolvedRefObject(rawContentHash) || isUnresolvedRefObject(rawRenderedHash) || isUnresolvedRefObject(rawRole);
      const sid = extractPropString(rawSid);
      if (!sid) return { needsAltPull };
      const blockUuid = getEntityUuid(raw);
      const blockId = getEntityId(raw);
      const blockKey = blockUuid || (blockId !== void 0 ? `id:${blockId}` : "");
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
        if (processedDesc && processedDesc.ident && rawProcessed !== void 0) {
          resolvedProps[processedDesc.ident] = rawProcessed;
        }
        index.set(sid, {
          block: {
            ...raw,
            id: blockId,
            uuid: blockUuid,
            title: raw.title !== void 0 ? raw.title : raw["block/title"] || "",
            content: raw.content !== void 0 ? raw.content : raw["block/content"] || "",
            properties: raw.properties || raw["block/properties"] || {}
          },
          resolvedProps
        });
      } else if (existing.resolvedProps) {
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
        if (existing.resolvedProps.processed === void 0 && rawProcessed !== void 0) {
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
          return await logseqApi.Editor.getBlock(maybeBlock[1], { includeChildren: true }) || null;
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
    const localDupTracker = dupTracker || /* @__PURE__ */ new Map();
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
        const blockKey = uuid || (blockId !== void 0 ? `id:${blockId}` : "");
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
            contentHash: contentHashDesc ? extractPropString(readPropValue(props, contentHashDesc.ident, PROP_CONTENT_HASH)) : extractPropString(readPropValue(props, null, PROP_CONTENT_HASH)),
            renderedHash: renderedHashDesc ? extractPropString(readPropValue(props, renderedHashDesc.ident, PROP_RENDERED_HASH)) : extractPropString(readPropValue(props, null, PROP_RENDERED_HASH)),
            role: roleDesc ? extractPropString(readPropValue(props, roleDesc.ident, PROP_ROLE)) : extractPropString(readPropValue(props, null, PROP_ROLE)),
            processed: processedDesc ? readPropValue(props, processedDesc.ident, processedDesc.name) : void 0
          }
        });
      }
      if (Array.isArray(blk.children) && blk.children.length > 0) {
        await indexBlocksRecursively(
          logseqApi,
          blk.children,
          bySyncId,
          byUuid,
          schema,
          stats,
          localDupTracker
        );
      }
    }
    if (!dupTracker) {
      flushSamePageDuplicateWarnings(localDupTracker, stats);
    }
  }

  // src/engine/book-page.js
  function renderBookPageTitle(book, settings) {
    const rawTemplate = sanitizeWikiLinkText2(settings && settings.bookPageTitleTemplate || "{{title}}") || "{{title}}";
    const values = Object.assign(/* @__PURE__ */ Object.create(null), {
      title: sanitizeTemplateValue(book && book.title) || "Untitled Book",
      author: getFirstAuthor(book),
      year: sanitizeTemplateValue(book && book.year),
      source: sanitizeTemplateValue(
        book && (book.sourceName || formatSourceDisplayName(book.sourceId)) || ""
      )
    });
    let rendered = rawTemplate.replace(/\{\{\s*(title|author|year|source)\s*\}\}/gi, (_, key) => {
      const k = key.toLowerCase();
      return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : "";
    });
    rendered = rendered.replace(/\/{2,}/g, "/").replace(/\(\s*(?:[,;:\-–—/|]\s*)+/g, "(").replace(/(?:\s*[,;:\-–—/|])+\s*\)/g, ")").replace(/\(\s*\)/g, "").replace(/\s+[-–—/|:]\s+(?=[-–—/|:]\s)/g, " ").replace(/^\s*[,;:\-–—/|]+\s*/, "").replace(/\s*[,;:\-–—/|]+\s*$/, "").replace(/\s+/g, " ").trim();
    return rendered || values.title;
  }
  function buildDisambiguationCandidates(baseTitle, book, opts = {}) {
    const candidates = [];
    const seen = /* @__PURE__ */ new Set();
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
      book && (book.sourceName || formatSourceDisplayName(book.sourceId)) || ""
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
  function defaultFilterEntries(entries, settings = {}) {
    const onlyNotes = settings.onlyEntriesWithNotes === true;
    const seen = /* @__PURE__ */ new Set();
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
  function planBatchBookTitles(payloads, settings, filterEntriesFn = defaultFilterEntries) {
    const plans = /* @__PURE__ */ new Map();
    const activeItems = [];
    for (let i = 0; i < payloads.length; i++) {
      const payload = payloads[i];
      if (!payload || !payload.book) continue;
      const entries = filterEntriesFn(payload.entries, settings);
      if (entries.length === 0) continue;
      const baseTitle = renderBookPageTitle(payload.book, settings);
      activeItems.push({ index: i, book: payload.book, baseTitle });
    }
    const groups = /* @__PURE__ */ new Map();
    for (const item of activeItems) {
      const key = item.baseTitle.toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const reservedLower = /* @__PURE__ */ new Set();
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
  function extractTagNamesFromMdProp(rawTags) {
    const out = [];
    if (!rawTags) return out;
    const list = Array.isArray(rawTags) ? rawTags : String(rawTags).split(/[,\n]+/);
    for (const item of list) {
      const cleaned = String(item || "").trim().replace(/^#+/, "").replace(/^\[\[/, "").replace(/\]\]$/, "").trim().toLowerCase();
      if (cleaned) out.push(cleaned);
    }
    return out;
  }
  function extractAliasList(rawAliases) {
    if (!rawAliases) return [];
    const list = Array.isArray(rawAliases) ? rawAliases : String(rawAliases).split(/[,\n]+/);
    return list.map((item) => sanitizeWikiLinkText2(String(item || "").replace(/^#+/, ""))).filter(Boolean);
  }
  var AUTHOR_SUFFIXES = /* @__PURE__ */ new Set([
    "jr",
    "sr",
    "ii",
    "iii",
    "iv",
    "v",
    "phd",
    "md",
    "esq"
  ]);
  function tokenizeAuthorName(raw) {
    const cleaned = String(raw || "").replace(/\[\[/g, "").replace(/\]\]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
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
    const parts = str.split(/(?:[,;\n]|\s+(?:&|and)\s+)/i).map((p) => p.trim()).filter(Boolean);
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
      if (val["db/id"] !== void 0 && typeof logseqApi?.Editor?.getPage === "function") {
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
    const isbnPropName = String(
      settings && settings.isbnProperty || DEFAULT_META_PROP_NAMES.isbn
    ).trim();
    if (schema.isDbGraph && typeof logseqApi?.DB?.datascriptQuery === "function") {
      const isbnDesc = schema.metaProps && schema.metaProps.isbn;
      const isbnProp = isbnDesc && isbnDesc.entity || findBestProperty(schema.properties, isbnPropName, null);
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
            return await logseqApi.Editor.getPage(hitUuid) || {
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
              }
            }
          }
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
            }
          }
        }
      }
      return null;
    }
    if (Array.isArray(allMdPages)) {
      const scanOpts = cacheCtx ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded } : { skipPreBlockWhenPropsPresent: true };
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
      const scanOpts = cacheCtx ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded } : { skipPreBlockWhenPropsPresent: true };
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
    const rawExistingIsbn = isbnPropDef ? readPropValue(props, isbnPropDef.entity, isbnPropDef.name) : readPropValue(props, null, isbnPropName);
    const existingIsbn = normalizeIsbn(
      await resolvePropDisplayString(logseqApi, rawExistingIsbn, schema.isDbGraph)
    );
    const bookIsbn = normalizeIsbn(book.isbn);
    const authorPropDef = schema.isDbGraph ? schema.metaProps.author : null;
    const authorPropName = String(settings.authorProperty || DEFAULT_META_PROP_NAMES.author).trim();
    const rawExistingAuthor = authorPropDef ? readPropValue(props, authorPropDef.entity, authorPropDef.name) : readPropValue(props, null, authorPropName);
    const existingAuthorStr = await resolvePropDisplayString(
      logseqApi,
      rawExistingAuthor,
      schema.isDbGraph
    );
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
    const cleanName = sanitizeWikiLinkText2(name);
    if (!cleanName) return null;
    let entityPage = await logseqApi.Editor.getPage(cleanName);
    if (!entityPage) {
      if (dryRun) return null;
      assertNotAborted(shouldAbort);
      entityPage = writer ? await writer.createPage(cleanName, {}, { redirect: false, createFirstBlock: false }) : await logseqApi.Editor.createPage(
        cleanName,
        {},
        { redirect: false, createFirstBlock: false }
      );
      if (entityPage && schema.isDbGraph && tagEntity) {
        await addBlockTagIfMissing(logseqApi, entityPage, tagEntity, true, shouldAbort, writer, true);
      }
    }
    return entityPage;
  }
  async function ensureBookPage(logseqApi, book, schema, settings, opts, stats) {
    const dryRun = Boolean(opts && opts.dryRun);
    const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
    const writer = opts && opts.writer || createGraphWriter(logseqApi, schema.isDbGraph);
    const titlePlan = opts && opts.titlePlan || null;
    const baseTitle = titlePlan && titlePlan.baseTitle || renderBookPageTitle(book, settings);
    let desiredTitle = titlePlan && titlePlan.targetTitle || baseTitle;
    let disambiguated = Boolean(titlePlan && titlePlan.disambiguated);
    let pageCollision = titlePlan && titlePlan.pageCollision || null;
    if (titlePlan && titlePlan.reason) {
      stats.warnings.push(titlePlan.reason);
    }
    const collisionPolicy = settings.pageTitleCollisionPolicy === "attach" || settings.pageTitleCollisionPolicy === "namespace" ? settings.pageTitleCollisionPolicy : "disambiguate";
    const collisionSuffix = String(settings.collisionSuffix || "Book").trim() || "Book";
    const cacheCtx = opts && opts.cacheCtx || null;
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
        page = await logseqApi.Editor.getPage(hitUuid) || {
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
        allMdPages = await logseqApi.Editor.getAllPages() || [];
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
    if (!page && book.isbn) {
      page = await findPageByIsbn(logseqApi, book.isbn, schema, allMdPages, settings, cacheCtx);
    }
    if (!page) {
      let existingCandidate = await findPageByTitleOrAlias(
        logseqApi,
        desiredTitle,
        allMdPages,
        cacheCtx
      );
      if (!existingCandidate && !disambiguated && book.title && book.title.toLowerCase() !== desiredTitle.toLowerCase()) {
        const fallbackCandidate = await findPageByTitleOrAlias(
          logseqApi,
          book.title,
          allMdPages,
          cacheCtx
        );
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
        const check = await inspectCandidatePage(
          logseqApi,
          existingCandidate,
          book,
          schema,
          settings,
          cacheCtx
        );
        if (check.verdict === "reuse") {
          page = existingCandidate;
        } else if (check.verdict === "conflict-concept" && collisionPolicy === "attach") {
          page = existingCandidate;
          pageCollision = "concept-page";
          const safeTitle = sanitizeWikiLinkText2(
            getEntityTitle(existingCandidate) || desiredTitle
          );
          stats.warnings.push(
            `Added this book's details and highlights to your existing "[[${safeTitle}]]" page, as set in your Settings.`
          );
        } else {
          const isConcept = check.verdict === "conflict-concept";
          const candidateNames = buildDisambiguationCandidates(baseTitle, book, {
            namespaceFirst: isConcept && collisionPolicy === "namespace",
            collisionSuffix: isConcept && collisionPolicy === "disambiguate" ? collisionSuffix : ""
          });
          let resolvedTitle = "";
          for (const altTitle of candidateNames) {
            const altExisting = await findPageByTitleOrAlias(
              logseqApi,
              altTitle,
              allMdPages,
              cacheCtx
            );
            if (!altExisting) {
              resolvedTitle = altTitle;
              break;
            }
            const altCheck = await inspectCandidatePage(
              logseqApi,
              altExisting,
              book,
              schema,
              settings,
              cacheCtx
            );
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
              const numExisting = await findPageByTitleOrAlias(
                logseqApi,
                numbered,
                allMdPages,
                cacheCtx
              );
              if (!numExisting) {
                resolvedTitle = numbered;
                break;
              }
              const numCheck = await inspectCandidatePage(
                logseqApi,
                numExisting,
                book,
                schema,
                settings,
                cacheCtx
              );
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
            isConcept ? `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" looks like a concept page; using "${desiredTitle}" for this book.` : `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" belongs to a different book; using "${desiredTitle}" instead.`
          );
        }
      }
    }
    if (!page && dryRun) {
      return {
        page: null,
        pageCreated: false,
        tagAdded: false,
        targetTitle: desiredTitle,
        disambiguated,
        pageCollision
      };
    }
    if (!page) {
      const initialProps = {};
      if (!schema.isDbGraph) {
        initialProps[PROP_SYNC_ID] = book.externalBookId;
        const desiredTag = sanitizeWikiLinkText2(settings.bookTag || "Book");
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
          const val = field === "author" && Array.isArray(rawValue) ? rawValue.map((a) => sanitizeWikiLinkText2(a)).filter(Boolean).map((a) => `[[${a}]]`).join(", ") : Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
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
        if (isAbortError2(createErr)) throw createErr;
        const errMsg = createErr && createErr.message ? createErr.message : String(createErr || "");
        if (schema.isDbGraph && desiredTitle.includes("/") && /all parents are pages/i.test(errMsg)) {
          const originalTitle = desiredTitle;
          const parts = originalTitle.split("/").map((seg) => seg.trim()).filter(Boolean);
          const parentSegments = parts.slice(0, -1);
          const collidingParent = parentSegments.find(
            (seg) => Boolean(findBestTag(schema.tags, seg))
          );
          if (!collidingParent && parentSegments.length > 0) {
            let prefix = "";
            for (const seg of parentSegments) {
              prefix = prefix ? `${prefix}/${seg}` : seg;
              try {
                const existingParent = typeof logseqApi?.Editor?.getPage === "function" ? await logseqApi.Editor.getPage(prefix) : null;
                if (!existingParent) {
                  assertNotAborted(shouldAbort);
                  await writer.createPage(
                    prefix,
                    {},
                    {
                      redirect: false,
                      createFirstBlock: false
                    }
                  );
                }
              } catch (parentErr) {
                if (isAbortError2(parentErr)) throw parentErr;
              }
            }
            try {
              assertNotAborted(shouldAbort);
              page = await writer.createPage(originalTitle, initialProps, {
                redirect: false,
                createFirstBlock: false
              });
            } catch (retryErr) {
              if (isAbortError2(retryErr)) throw retryErr;
              const retryMsg = retryErr && retryErr.message ? retryErr.message : String(retryErr || "");
              if (!/all parents are pages/i.test(retryMsg)) {
                throw retryErr;
              }
            }
          }
          if (!page) {
            const leaf = parts[parts.length - 1] || baseTitle;
            const suffix = sanitizeWikiLinkText2(settings.collisionSuffix || "Book") || "Book";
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
      return {
        page,
        pageCreated: false,
        tagAdded: false,
        targetTitle: desiredTitle,
        disambiguated,
        pageCollision
      };
    }
    if (schema.isDbGraph && schema.bookTag) {
      tagAdded = await addBlockTagIfMissing(
        logseqApi,
        page,
        schema.bookTag,
        true,
        shouldAbort,
        writer,
        pageCreated
      );
    }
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
      return mdPreBlock && mdPreBlock.uuid || page.uuid;
    };
    const syncIdKey = schema.trackingProps.syncId.ident;
    if (!extractPropString(readPropValue(existingProps, syncIdKey, PROP_SYNC_ID))) {
      const targetUuid = await getMdPropTargetUuid();
      await setPropertySafe(
        logseqApi,
        targetUuid,
        syncIdKey,
        book.externalBookId,
        void 0,
        shouldAbort,
        writer
      );
      invalidatePagePropsCache(page.uuid);
      if (schema.isDbGraph) {
        addToGlobalSyncIdMap(cacheCtx, book.externalBookId, page, true);
      } else {
        addToMdPageSyncIdMap(cacheCtx, book.externalBookId, page);
      }
    }
    if (!schema.isDbGraph && pageCollision === "concept-page" && collisionPolicy === "attach") {
      const desiredTag = sanitizeWikiLinkText2(settings.bookTag || "Book");
      if (desiredTag) {
        const currentTags = extractTagNamesFromMdProp(readPropValue(existingProps, null, "tags"));
        if (!currentTags.includes(desiredTag.toLowerCase())) {
          const formattedTag = /\s/.test(desiredTag) ? `[[${desiredTag}]]` : desiredTag;
          const existingRawTags = extractPropString(readPropValue(existingProps, null, "tags"));
          const nextTags = existingRawTags ? `${existingRawTags}, ${formattedTag}` : formattedTag;
          const targetUuid = await getMdPropTargetUuid();
          await setPropertySafe(
            logseqApi,
            targetUuid,
            "tags",
            nextTags,
            void 0,
            shouldAbort,
            writer
          );
          invalidatePagePropsCache(page.uuid);
        }
      }
    }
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
        if (currentVal !== void 0) continue;
        if (metaDef.isNode) {
          const names = Array.isArray(rawValue) ? rawValue.map((v) => sanitizeWikiLinkText2(v)).filter(Boolean) : [
            sanitizeWikiLinkText2(String(rawValue).replace(/^\[\[/, "").replace(/\]\]$/, ""))
          ].filter(Boolean);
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
              if (nodeId !== void 0) ids.push(nodeId);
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
            if (nodeId !== void 0) {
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
          await setPropertySafe(
            logseqApi,
            page.uuid,
            metaDef.key,
            val,
            void 0,
            shouldAbort,
            writer
          );
          invalidatePagePropsCache(page.uuid);
        }
      } else {
        const propName = String(
          settings[`${field}Property`] || DEFAULT_META_PROP_NAMES[field] || field
        ).trim();
        if (!propName) continue;
        const currentVal = readPropValue(existingProps, null, propName);
        if (currentVal !== void 0) continue;
        const val = field === "author" && Array.isArray(rawValue) ? rawValue.map((a) => sanitizeWikiLinkText2(a)).filter(Boolean).map((a) => `[[${a}]]`).join(", ") : Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
        if (!val) continue;
        const targetUuid = await getMdPropTargetUuid();
        await setPropertySafe(logseqApi, targetUuid, propName, val, void 0, shouldAbort, writer);
        invalidatePagePropsCache(page.uuid);
      }
    }
    return { page, pageCreated, tagAdded, targetTitle: desiredTitle, disambiguated, pageCollision };
  }
  async function ensureSectionBlock(logseqApi, page, tree, sectionHeading, isDbGraph, dryRun, shouldAbort, writer) {
    const cleanHeading = String(sectionHeading || "").trim();
    if (!cleanHeading) return null;
    const targetNorm = formatter_default.normalizeHeadingText(cleanHeading);
    const topBlocks = [];
    for (const rawTop of tree || []) {
      const topBlock = await resolveBlockTuple(logseqApi, rawTop);
      if (!topBlock) continue;
      if (formatter_default.normalizeHeadingText(getBlockRawText(topBlock, isDbGraph)) === targetNorm) {
        return topBlock;
      }
      topBlocks.push(topBlock);
    }
    for (const topBlock of topBlocks) {
      for (const rawChild of Array.isArray(topBlock.children) ? topBlock.children : []) {
        const childBlock = await resolveBlockTuple(logseqApi, rawChild);
        if (!childBlock) continue;
        if (formatter_default.normalizeHeadingText(getBlockRawText(childBlock, isDbGraph)) === targetNorm) {
          return childBlock;
        }
      }
    }
    if (dryRun) return null;
    const textToInsert = isDbGraph ? cleanHeading.replace(/^#{1,6}\s+/, "").trim() : cleanHeading;
    if (!textToInsert) return null;
    assertNotAborted(shouldAbort);
    return writer ? writer.appendBlockInPage(page.uuid, textToInsert) : logseqApi.Editor.appendBlockInPage(page.uuid, textToInsert);
  }
  async function ensureChapterBlock(logseqApi, page, sectionBlock, tree, locatorOrEntry, chapterCache, isDbGraph, dryRun, shouldAbort, writer) {
    const cleanLocator = formatter_default.sanitizeImportedText(extractChapterHeading(locatorOrEntry));
    if (!cleanLocator) return null;
    const norm = formatter_default.normalizeHeadingText(cleanLocator);
    if (!norm) return null;
    if (chapterCache.has(norm)) return chapterCache.get(norm);
    const candidates = sectionBlock ? Array.isArray(sectionBlock.children) ? sectionBlock.children : [] : Array.isArray(tree) ? tree : [];
    for (const rawChild of candidates) {
      const child = await resolveBlockTuple(logseqApi, rawChild);
      if (!child) continue;
      if (formatter_default.normalizeHeadingText(getBlockRawText(child, isDbGraph)) === norm) {
        chapterCache.set(norm, child);
        return child;
      }
    }
    if (dryRun) return null;
    assertNotAborted(shouldAbort);
    const created = sectionBlock ? writer ? await writer.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false }) : await logseqApi.Editor.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false }) : writer ? await writer.appendBlockInPage(page.uuid, cleanLocator) : await logseqApi.Editor.appendBlockInPage(page.uuid, cleanLocator);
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

  // src/engine/reconcile.js
  function preserveForeignInlineProps(existingRawText, nextContent) {
    const nextStr = String(nextContent == null ? "" : nextContent).replace(/\r\n/g, "\n");
    if (!existingRawText) return nextStr;
    const existingNextKeys = /* @__PURE__ */ new Set();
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
    return nextStr ? `${nextStr}
${preserved.join("\n")}` : preserved.join("\n");
  }
  function buildMdBlockWithForeignAndTracking(baseBody, existingRawText, trackingProps) {
    const withForeign = preserveForeignInlineProps(existingRawText, baseBody);
    const effectiveRenderedHash = model_default.stableHash(
      formatter_default.normalizeBlockTextForCompare(withForeign)
    );
    const lines = [];
    if (withForeign) lines.push(withForeign);
    for (const [k, v] of Object.entries({
      ...trackingProps,
      [PROP_RENDERED_HASH]: effectiveRenderedHash
    })) {
      if (v !== void 0 && v !== null && String(v).trim() !== "") {
        lines.push(`${k}:: ${v}`);
      }
    }
    return {
      content: lines.join("\n"),
      renderedHash: effectiveRenderedHash
    };
  }
  function buildMdBlockTextWithProps(body, propMap) {
    const lines = body ? [body] : [];
    for (const [k, v] of Object.entries(propMap)) {
      if (v !== void 0 && v !== null && String(v).trim() !== "") {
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
    return String(raw || fallback).trim().toLowerCase().replace(/\s+/g, "-") || fallback;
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
      return `${base}

${token}`;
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
      out = out ? `${out}
${propLines.join("\n")}` : propLines.join("\n");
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
      await setPropertySafe(
        logseqApi,
        blk.uuid,
        schema.locationProp.key,
        entryLocator,
        void 0,
        shouldAbort,
        writer
      );
    }
    if (schema.sourceProp && schema.sourceProp.entity && page) {
      const pageId = getEntityId(page);
      if (schema.sourceProp.isNode && pageId !== void 0) {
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
          await setPropertySafe(
            logseqApi,
            blk.uuid,
            schema.sourceProp.key,
            value,
            void 0,
            shouldAbort,
            writer
          );
        }
      }
    }
  }
  function formatEntryForSync(entry, schema, settings, opts) {
    const requestedQuoteStyle = opts && (opts.quoteStyle === "quote-tag" || opts.quoteStyle === "blockquote") ? opts.quoteStyle : settings.quoteStyle === "quote-tag" ? "quote-tag" : "blockquote";
    const hasQuoteTag = schema.isDbGraph ? Boolean(schema.quoteTag) : true;
    const quoteStyle = requestedQuoteStyle === "quote-tag" && !hasQuoteTag ? "blockquote" : requestedQuoteStyle;
    const suppressLocator = Boolean(opts && opts.suppressLocator);
    const hasDisplayLocator = Boolean(opts && opts.displayLocator !== void 0);
    const entryForFormat = hasDisplayLocator && opts.displayLocator !== entry.locator ? { ...entry, locator: opts.displayLocator } : entry;
    const colorTagMap = opts && opts.colorTagMap ? opts.colorTagMap : /* @__PURE__ */ Object.create(null);
    const entryColorKey = String(entry && entry.color || "").trim().toLowerCase();
    const matchedColorTag = entryColorKey && Object.prototype.hasOwnProperty.call(colorTagMap, entryColorKey) ? colorTagMap[entryColorKey] || "" : "";
    const sourceTitle = sanitizeWikiLinkText2(opts && opts.sourceTitle || "this book");
    const hasLocationProp = schema.isDbGraph ? Boolean(schema.locationProp && schema.locationProp.entity) : true;
    const formatted = formatter_default.formatEntryBlocks(entryForFormat, {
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
  async function reconcileEntry(logseqApi, page, parentContainer, entry, schema, settings, indexBySyncId, stats, bookStats, opts) {
    const dryRun = Boolean(opts && opts.dryRun);
    const shouldAbort = typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
    const writer = opts && opts.writer || createGraphWriter(logseqApi, schema.isDbGraph);
    const bookTitle = opts && opts.bookTitle || page && (page.title || page.name) || "this book";
    const sourceTitle = sanitizeWikiLinkText2(
      opts && opts.sourceTitle || page && (page.title || page.name) || bookTitle
    );
    const samplePageName = page && (page.title || page.name) || opts && opts.pageName || bookTitle || "Untitled";
    const {
      quoteStyle,
      matchedColorTag,
      parentText,
      childText,
      parentIsQuote,
      childIsQuote,
      entryLocator
    } = formatEntryForSync(entry, schema, settings, { ...opts || {}, sourceTitle });
    const mdProcessedName = !schema.isDbGraph && schema.processedProp ? schema.processedProp.name : "";
    const parentTextForHash = mdProcessedName ? `${parentText}
${mdProcessedName}:: false` : parentText;
    const parentRenderedHash = model_default.stableHash(
      formatter_default.normalizeBlockTextForCompare(parentTextForHash)
    );
    const childRenderedHash = childText ? model_default.stableHash(formatter_default.normalizeBlockTextForCompare(childText)) : "";
    const syncIdIdent = schema.trackingProps.syncId.ident;
    const contentHashIdent = schema.trackingProps.contentHash.ident;
    const renderedHashIdent = schema.trackingProps.renderedHash.ident;
    const roleIdent = schema.trackingProps.role.ident;
    const cacheCtx = opts && opts.cacheCtx || null;
    const tombstoneSyncIds = opts && opts.tombstoneSyncIds || null;
    const syncedEntryIdSet = opts && opts.syncedEntryIdSet || null;
    const recordSyncedEntryId = () => {
      if (syncedEntryIdSet && entry.syncId) syncedEntryIdSet.add(entry.syncId);
    };
    const indexed = indexBySyncId.get(entry.syncId) || null;
    let existing = indexed ? indexed.block || indexed : null;
    const resolvedProps = indexed && indexed.resolvedProps ? indexed.resolvedProps : null;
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
        existing = (typeof logseqApi?.Editor?.getBlock === "function" ? await logseqApi.Editor.getBlock(hitUuid, { includeChildren: true }) : null) || {
          id: getEntityId(hit),
          uuid: hitUuid,
          content: hit.content || hit["block/content"] || hit.title || hit["block/title"] || "",
          title: hit.title || hit["block/title"] || "",
          properties: hit.properties || hit["block/properties"] || {},
          propertiesTextValues: hit.propertiesTextValues || hit["block/properties-text-values"] || void 0,
          children: []
        };
      }
    }
    const recordAddedEntry = () => {
      stats.added++;
      bookStats.added++;
      const entryType = String(entry && entry.entryType || "").toUpperCase();
      if (entryType === "NOTE" || entryType === "BOOK_NOTE") {
        bookStats.addedNotes = (bookStats.addedNotes || 0) + 1;
      } else {
        bookStats.addedHighlights = (bookStats.addedHighlights || 0) + 1;
      }
      recordSyncedEntryId();
    };
    if (!existing) {
      if (settings.skipDeletedEntries === true && tombstoneSyncIds && entry.syncId && tombstoneSyncIds.has(entry.syncId)) {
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
      const contentToInsert = schema.isDbGraph ? parentText : buildMdBlockTextWithProps(parentText, mdProps);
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
              currentTree = await logseqApi.Editor.getPageBlocksTree(page.uuid) || [];
            } catch (_) {
              currentTree = [];
            }
          }
          const firstBlock = Array.isArray(currentTree) && currentTree[0] ? await resolveBlockTuple(logseqApi, currentTree[0]) : null;
          if (firstBlock && firstBlock.uuid && (firstBlock["preBlock?"] === true || firstBlock["block/pre-block?"] === true || isMarkdownPreBlock(firstBlock))) {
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
          await setPropertySafe(
            logseqApi,
            created.uuid,
            syncIdIdent,
            entry.syncId,
            void 0,
            shouldAbort,
            writer
          );
          await setPropertySafe(
            logseqApi,
            created.uuid,
            renderedHashIdent,
            parentRenderedHash,
            void 0,
            shouldAbort,
            writer
          );
          if (schema.processedProp && schema.processedProp.entity) {
            await setPropertySafe(
              logseqApi,
              created.uuid,
              schema.processedProp.key,
              false,
              void 0,
              shouldAbort,
              writer
            );
          }
          if (quoteStyle === "quote-tag" && parentIsQuote) {
            await applyQuoteTagMetadata(
              logseqApi,
              created,
              page,
              entryLocator,
              schema,
              shouldAbort,
              writer
            );
          }
          if (matchedColorTag) {
            const colorTag = findBestTag(schema.tags, matchedColorTag);
            if (colorTag) {
              await addBlockTagIfMissing(logseqApi, created, colorTag, true, shouldAbort, writer);
            }
          }
        }
        if (created && created.uuid && childText) {
          const childContent = schema.isDbGraph ? childText : buildMdBlockTextWithProps(childText, {
            [PROP_ROLE]: ROLE_SYNCED_CHILD,
            [PROP_RENDERED_HASH]: childRenderedHash
          });
          assertNotAborted(shouldAbort);
          const childCreated = await writer.insertBlock(created.uuid, childContent, {
            sibling: false
          });
          if (childCreated && childCreated.uuid && schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              childCreated.uuid,
              roleIdent,
              ROLE_SYNCED_CHILD,
              void 0,
              shouldAbort,
              writer
            );
            await setPropertySafe(
              logseqApi,
              childCreated.uuid,
              renderedHashIdent,
              childRenderedHash,
              void 0,
              shouldAbort,
              writer
            );
            if (quoteStyle === "quote-tag" && childIsQuote) {
              await applyQuoteTagMetadata(
                logseqApi,
                childCreated,
                page,
                entryLocator,
                schema,
                shouldAbort,
                writer
              );
            }
          }
        }
        if (created && created.uuid && schema.isDbGraph) {
          await setPropertySafe(
            logseqApi,
            created.uuid,
            contentHashIdent,
            entry.contentHash,
            void 0,
            shouldAbort,
            writer
          );
        }
      } catch (postInsertErr) {
        if (created && isAbortError2(postInsertErr)) {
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
          processed: schema.processedProp ? false : void 0
        };
        created.properties = {
          ...created.properties || {},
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
    const existingProps = await readBlockPropsSafe(logseqApi, existing);
    const storedHash = resolvedProps && resolvedProps.contentHash || extractPropString(readPropValue(existingProps, contentHashIdent, PROP_CONTENT_HASH));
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
    if (schema.processedProp) {
      const processedVal = resolvedProps && resolvedProps.processed !== void 0 ? resolvedProps.processed : readPropValue(existingProps, schema.processedProp.ident, schema.processedProp.name);
      if (isTruthyPropValue(processedVal)) {
        stats.skippedLocalEdit++;
        bookStats.skippedLocalEdit++;
        recordSyncedEntryId();
        return;
      }
    }
    const storedRenderedHash = resolvedProps && resolvedProps.renderedHash || extractPropString(readPropValue(existingProps, renderedHashIdent, PROP_RENDERED_HASH));
    const existingRawText = getBlockRawText(existing, schema.isDbGraph);
    const currentNormText = formatter_default.normalizeBlockTextForCompare(existingRawText);
    const currentRenderedHash = model_default.stableHash(currentNormText);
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
          void 0,
          shouldAbort,
          writer
        );
        if (quoteStyle === "quote-tag" && parentIsQuote) {
          await applyQuoteTagMetadata(
            logseqApi,
            existing,
            page,
            entryLocator,
            schema,
            shouldAbort,
            writer
          );
        }
        if (!storedHash) {
          if (schema.processedProp && schema.processedProp.entity) {
            const curProc = readPropValue(
              existingProps,
              schema.processedProp.ident,
              schema.processedProp.name
            );
            if (curProc === void 0) {
              await setPropertySafe(
                logseqApi,
                existing.uuid,
                schema.processedProp.key,
                false,
                void 0,
                shouldAbort,
                writer
              );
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
      const syncedChild = await findSyncedChild(logseqApi, existing, schema);
      if (childText) {
        if (schema.isDbGraph && quoteStyle === "quote-tag" && !parentIsQuote && schema.quoteTag && await entityHasTag(logseqApi, existing, schema.quoteTag, true)) {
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
          const currentChildNorm = formatter_default.normalizeBlockTextForCompare(childRawText);
          const currentChildHash = model_default.stableHash(currentChildNorm);
          const canUpdateChild = !currentChildNorm || storedChildRenderedHash && currentChildHash === storedChildRenderedHash || !storedHash && currentChildHash === childRenderedHash;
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
                void 0,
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
          const nextChildContent = schema.isDbGraph ? childText : buildMdBlockTextWithProps(childText, {
            [PROP_ROLE]: ROLE_SYNCED_CHILD,
            [PROP_RENDERED_HASH]: childRenderedHash
          });
          assertNotAborted(shouldAbort);
          const newChild = await writer.insertBlock(existing.uuid, nextChildContent, {
            sibling: false
          });
          if (newChild && newChild.uuid && schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              newChild.uuid,
              roleIdent,
              ROLE_SYNCED_CHILD,
              void 0,
              shouldAbort,
              writer
            );
            await setPropertySafe(
              logseqApi,
              newChild.uuid,
              renderedHashIdent,
              childRenderedHash,
              void 0,
              shouldAbort,
              writer
            );
            if (quoteStyle === "quote-tag" && childIsQuote) {
              await applyQuoteTagMetadata(
                logseqApi,
                newChild,
                page,
                entryLocator,
                schema,
                shouldAbort,
                writer
              );
            }
          }
        }
      } else if (syncedChild && syncedChild.uuid) {
        const childProps = await readBlockPropsSafe(logseqApi, syncedChild);
        const storedChildRenderedHash = extractPropString(
          readPropValue(childProps, renderedHashIdent, PROP_RENDERED_HASH)
        );
        const childRawText = getBlockRawText(syncedChild, schema.isDbGraph);
        const currentChildNorm = formatter_default.normalizeBlockTextForCompare(childRawText);
        if (currentChildNorm) {
          const currentChildHash = model_default.stableHash(currentChildNorm);
          if (storedChildRenderedHash && currentChildHash === storedChildRenderedHash) {
            const emptyHash = model_default.stableHash("");
            const clearedContent = schema.isDbGraph ? "" : buildMdBlockWithForeignAndTracking("", childRawText, {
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
                void 0,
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
        await setPropertySafe(
          logseqApi,
          existing.uuid,
          contentHashIdent,
          entry.contentHash,
          void 0,
          shouldAbort,
          writer
        );
      }
    } catch (postUpdateErr) {
      if (isAbortError2(postUpdateErr)) {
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

  // src/sync-engine.js
  function filterAndDedupeEntries(entries, settings = {}) {
    const onlyNotes = settings.onlyEntriesWithNotes === true;
    const seen = /* @__PURE__ */ new Set();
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
      }
    };
    const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
    const selectedBookIds = toIdSet(opts && opts.selectedBookIds);
    const ignoredBookIds = toIdSet(opts && opts.ignoredBookIds);
    const tombstoneSyncIds = toIdSet(opts && opts.tombstoneSyncIds);
    const skipDeletedEntries = settings.skipDeletedEntries === true;
    const syncedEntryIdSet = /* @__PURE__ */ new Set();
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
        missingColorTags: [],
        willCreateColorTags: [],
        templateTagCollision: null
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
    const incomingPrefetch = opts && opts.prefetchedState && typeof opts.prefetchedState === "object" && Boolean(opts.prefetchedState.isDbGraph) === Boolean(isDbGraph) && opts.prefetchedState.schema ? opts.prefetchedState : null;
    let schema;
    try {
      if (incomingPrefetch) {
        schema = incomingPrefetch.schema;
        if (!dryRun && isDbGraph) {
          await ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort);
        }
      } else {
        schema = await resolveSchema(logseqApi, settings, isDbGraph, {
          dryRun,
          shouldAbort,
          writer
        });
      }
    } catch (err) {
      if (isAbortError2(err) || shouldAbort()) {
        markAborted();
        stats.syncedEntryIds = Array.from(syncedEntryIdSet);
        emitProgress("done", 0, activePayloads.length, "");
        return stats;
      }
      throw err;
    }
    const missingColorTags = Array.isArray(schema.missingColorTags) ? [...schema.missingColorTags] : [];
    const templateTagCollision = detectTemplateTagCollision(settings, schema);
    schema.templateTagCollision = templateTagCollision;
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
      missingColorTags,
      willCreateColorTags: schema.isDbGraph && settings.createMissingColorTags === true ? [...missingColorTags] : [],
      templateTagCollision
    };
    if (dryRun && templateTagCollision) {
      const {
        parentSegment: seg,
        template: rawTemplate,
        suggestedTemplate
      } = templateTagCollision;
      stats.warnings.push(
        `Page title template "${rawTemplate}" uses "${seg}/" as a namespace, which conflicts with the #${seg} tag in Logseq DB graphs and will fall back to "${suggestedTemplate}". Consider using "${suggestedTemplate}" or a non-tag prefix like "Reading/{{title}}".`
      );
    }
    if (schema.isDbGraph && missingColorTags.length > 0 && !(dryRun && settings.createMissingColorTags === true)) {
      stats.warnings.push(
        `colorTagMap references tags not found in this DB graph: ${missingColorTags.join(", ")}.`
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
    const sectionHeading = settings.syncSectionHeading !== void 0 ? settings.syncSectionHeading : "Synced Highlights";
    const groupByChapter = settings.groupByChapter === true;
    const titlePlans = planBatchBookTitles(activePayloads, settings, filterAndDedupeEntries);
    const cacheCtx = {
      pagePropsCache: /* @__PURE__ */ new Map(),
      preBlockLoaded: /* @__PURE__ */ new Set(),
      allMdPages: null,
      mdPageSyncIdMap: null,
      mdBlockPrefetchSupported: false,
      mdBlockSyncIdMap: null,
      mdBlockLookupCache: /* @__PURE__ */ new Map(),
      globalSyncIdSupported: false,
      globalSyncIdMap: null,
      prefetchedBlockPageIds: null,
      templateEverMaterialized: false,
      consecutiveEmptyTemplateWaits: 0
    };
    if (incomingPrefetch) {
      if (schema.isDbGraph) {
        cacheCtx.globalSyncIdSupported = Boolean(incomingPrefetch.globalSyncIdSupported);
        cacheCtx.globalSyncIdMap = incomingPrefetch.globalSyncIdMap instanceof Map ? new Map(
          Array.from(incomingPrefetch.globalSyncIdMap.entries(), ([k, v]) => [
            k,
            Array.isArray(v) ? v.slice() : v
          ])
        ) : /* @__PURE__ */ new Map();
        cacheCtx.prefetchedBlockPageIds = incomingPrefetch.prefetchedBlockPageIds instanceof Set ? new Set(incomingPrefetch.prefetchedBlockPageIds) : /* @__PURE__ */ new Set();
      } else {
        cacheCtx.allMdPages = Array.isArray(incomingPrefetch.allMdPages) ? incomingPrefetch.allMdPages.slice() : null;
        cacheCtx.mdPageSyncIdMap = incomingPrefetch.mdPageSyncIdMap instanceof Map ? new Map(
          Array.from(incomingPrefetch.mdPageSyncIdMap.entries(), ([k, v]) => [
            k,
            Array.isArray(v) ? v.slice() : v
          ])
        ) : null;
        cacheCtx.mdBlockPrefetchSupported = Boolean(incomingPrefetch.mdBlockPrefetchSupported);
        cacheCtx.mdBlockSyncIdMap = incomingPrefetch.mdBlockSyncIdMap instanceof Map ? new Map(
          Array.from(incomingPrefetch.mdBlockSyncIdMap.entries(), ([k, v]) => [
            k,
            Array.isArray(v) ? v.slice() : v
          ])
        ) : null;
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
        const { page, pageCreated, tagAdded, targetTitle, disambiguated, pageCollision } = await ensureBookPage(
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
            if (skipDeletedEntries && tombstoneSyncIds && entry.syncId && tombstoneSyncIds.has(entry.syncId)) {
              stats.skippedDeleted++;
              bookStats.skippedDeleted++;
              continue;
            }
            stats.added++;
            bookStats.added++;
            if (entry.syncId) syncedEntryIdSet.add(entry.syncId);
            if (stats.sampleNotes.length < MAX_SAMPLE_NOTES) {
              const chapterInfo = groupByChapter ? splitChapterAndSubLocator(entry) : { chapter: "", subLocator: "" };
              let suppressLocator = false;
              let displayLocator = void 0;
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
        let tree = await logseqApi.Editor.getPageBlocksTree(page.uuid) || [];
        const shouldWaitForTemplate = tagAdded && !dryRun && schema.isDbGraph && String(sectionHeading || "").trim() && tree.length === 0 && (cacheCtx.templateEverMaterialized || cacheCtx.consecutiveEmptyTemplateWaits < 2);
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
            tree = await logseqApi.Editor.getPageBlocksTree(page.uuid) || [];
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
        const bySyncId = /* @__PURE__ */ new Map();
        const byUuid = /* @__PURE__ */ new Map();
        const dupTracker = /* @__PURE__ */ new Map();
        const pageId = getEntityId(page);
        const shouldLoadDbIndex = schema.isDbGraph && !pageCreated && (!cacheCtx.globalSyncIdSupported || cacheCtx.prefetchedBlockPageIds && cacheCtx.prefetchedBlockPageIds.has(pageId));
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
          const chapterCache = /* @__PURE__ */ new Map();
          const prepared = [];
          for (const entry of entries) {
            if (shouldAbort()) {
              markAborted();
              break;
            }
            try {
              let targetContainer = sectionBlock;
              let suppressLocator = false;
              let displayLocator = void 0;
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
              if (isAbortError2(prepErr) || shouldAbort()) {
                markAborted();
                break;
              }
              stats.errors.push(
                `${payload.book.title || "Book"} [${entry.syncId || "entry"}]: ${prepErr && prepErr.message ? prepErr.message : String(prepErr)}`
              );
            }
          }
          let orderedPrepared = prepared;
          if (settings.insertAt === "top" && !stats.aborted) {
            const buckets = /* @__PURE__ */ new Map();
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
                if (isAbortError2(entryErr) || shouldAbort()) {
                  markAborted();
                  break;
                }
                stats.errors.push(
                  `${payload.book.title || "Book"} [${item.entry.syncId || "entry"}]: ${entryErr && entryErr.message ? entryErr.message : String(entryErr)}`
                );
              }
            }
          }
        }
        if (bookStats.added > 0 && !dryRun) {
          booksWithNewEntries.push({
            pageTitle: sanitizeWikiLinkText2(page.title || payload.book.title),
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
        if (isAbortError2(err) || shouldAbort()) {
          markAborted();
          break;
        }
        stats.errors.push(
          `${payload.book.title || "Book"}: ${err && err.message ? err.message : String(err)}`
        );
      }
    }
    if (settings.linkNewHighlightsInJournal === true && booksWithNewEntries.length > 0 && !dryRun && !stats.aborted && !shouldAbort() && typeof logseqApi?.Editor?.createJournalPage === "function" && typeof logseqApi?.Editor?.appendBlockInPage === "function") {
      try {
        assertNotAborted(shouldAbort);
        const journal = await writer.createJournalPage(/* @__PURE__ */ new Date());
        if (journal && journal.uuid) {
          let parentBlock = null;
          if (typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
            try {
              const jTree = await logseqApi.Editor.getPageBlocksTree(journal.uuid) || [];
              for (const rawTop of jTree) {
                const top = await resolveBlockTuple(logseqApi, rawTop);
                if (!top) continue;
                const norm = formatter_default.normalizeHeadingText(getBlockRawText(top, schema.isDbGraph));
                if (norm === "reading sync") {
                  parentBlock = top;
                  break;
                }
              }
            } catch (_) {
            }
          }
          if (!parentBlock) {
            assertNotAborted(shouldAbort);
            parentBlock = await writer.appendBlockInPage(journal.uuid, "Reading Sync");
          }
          const canInsertChild = parentBlock && parentBlock.uuid && typeof logseqApi?.Editor?.insertBlock === "function";
          const linesToLog = [];
          if (booksWithNewEntries.length > 10) {
            const totalHighlights = booksWithNewEntries.reduce(
              (s, b) => s + b.addedHighlights,
              0
            );
            const totalNotes = booksWithNewEntries.reduce((s, b) => s + b.addedNotes, 0);
            const totalAdded = booksWithNewEntries.reduce((s, b) => s + b.added, 0);
            const countText = formatJournalEntryCounts(totalHighlights, totalNotes, totalAdded);
            linesToLog.push(`Imported notes from ${booksWithNewEntries.length} books (${countText})`);
          } else {
            for (const item of booksWithNewEntries) {
              const countText = formatJournalEntryCounts(
                item.addedHighlights,
                item.addedNotes,
                item.added
              );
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
        if (isAbortError2(journalErr) || shouldAbort()) {
          markAborted();
        } else {
          stats.warnings.push(
            `Could not log journal link: ${journalErr && journalErr.message ? journalErr.message : String(journalErr)}`
          );
        }
      }
    }
    stats.syncedEntryIds = Array.from(syncedEntryIdSet);
    emitProgress(
      "done",
      stats.aborted ? stats.booksProcessed : activePayloads.length,
      activePayloads.length,
      ""
    );
    return stats;
  }
  async function previewPayloads(logseqApi, payloads, settings = {}, opts = {}) {
    return syncPayloads(logseqApi, payloads, settings, { ...opts || {}, dryRun: true });
  }
  var sync_engine_default = {
    PROP_SYNC_ID,
    PROP_CONTENT_HASH,
    PROP_RENDERED_HASH,
    PROP_ROLE,
    ROLE_SYNCED_CHILD,
    createReadOnlyLogseqProxy,
    syncPayloads,
    previewPayloads,
    resolveSchema,
    ensureWritableSchema,
    detectTemplateTagCollision,
    filterAndDedupeEntries,
    findByName,
    extractPropString,
    isNodeProperty,
    isManyCardinality,
    parseColorTagMap,
    renderBookPageTitle,
    buildCandidateKeys
  };

  // src/ui.js
  var UI_KEY = "logseq-reading-sync-panel";
  var DEFAULT_UNCONFIGURED_STATUS = "Choose a highlight file or folder, or connect a library server.";
  var SESSION_ONLY_TRUST_NOTE = "Session-only: nothing is saved to disk. You'll sign in again after restarting Logseq.";
  var DEFAULT_PERSIST_TRUST_NOTE2 = "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plain browser storage (localStorage) in Logseq's profile on this computer (outside your synced graph folder).";
  var TRUSTED_HTML = /* @__PURE__ */ Symbol("logseq-reading-sync.trustedHtml");
  function escapeHtml(str) {
    return String(str == null ? "" : str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trustedHtml(raw) {
    const value = String(raw == null ? "" : raw);
    return {
      [TRUSTED_HTML]: true,
      value,
      toString() {
        return value;
      }
    };
  }
  function renderHtmlValue(value) {
    if (value == null || value === false || value === true) {
      return "";
    }
    if (Array.isArray(value)) {
      let out = "";
      for (let i = 0; i < value.length; i += 1) {
        out += renderHtmlValue(value[i]);
      }
      return out;
    }
    if (typeof value === "object" && value[TRUSTED_HTML] === true) {
      return String(value.value);
    }
    return escapeHtml(value);
  }
  function html(strings, ...values) {
    let out = "";
    for (let i = 0; i < strings.length; i += 1) {
      out += strings[i];
      if (i < values.length) {
        out += renderHtmlValue(values[i]);
      }
    }
    return out;
  }
  function joinNaturalList(items) {
    if (!Array.isArray(items) || items.length === 0) return "";
    if (items.length === 1) return items[0];
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
  }
  function formatBookCountSummary(book) {
    const parts = [];
    const added = Number(book && book.added) || 0;
    const updated = Number(book && book.updated) || 0;
    const unchanged = Number(book && book.unchanged) || 0;
    const skipped = Number(book && book.skippedLocalEdit) || 0;
    if (added > 0) parts.push(`${added} new`);
    if (updated > 0) parts.push(`${updated} updated`);
    if (parts.length === 0 && skipped > 0) parts.push(`${skipped} local edits kept`);
    if (parts.length === 0 && unchanged > 0) parts.push("up to date");
    if (parts.length === 0) parts.push("0 new");
    return parts.join(", ");
  }
  function formatPreviewBookSummary(book) {
    const added = Number(book && book.added) || 0;
    const updated = Number(book && book.updated) || 0;
    const unchanged = Number(book && book.unchanged) || 0;
    const skipped = Number(book && book.skippedLocalEdit) || 0;
    const skippedDeleted = Number(book && book.skippedDeleted) || 0;
    const parts = [`${added} new`];
    if (updated > 0) parts.push(`${updated} updated`);
    parts.push(`${unchanged} already synced`);
    if (skipped > 0) parts.push(`${skipped} local edits kept`);
    if (skippedDeleted > 0) parts.push(`${skippedDeleted} deleted notes skipped`);
    return parts.join(", ");
  }
  function isPreviewBookSelected(book) {
    return Boolean(book) && book.selected !== false;
  }
  function computePreviewTotals(preview) {
    const books = preview && Array.isArray(preview.syncedBooks) ? preview.syncedBooks : [];
    let selectedCount = 0;
    let selectedActionableBooks = 0;
    let selectableCount = 0;
    let newPageCount = 0;
    let totalAdded = 0;
    let totalUpdated = 0;
    let totalUnchanged = 0;
    let totalSkipped = 0;
    let totalSkippedDeleted = 0;
    let anyBookHasChanges = false;
    let hasSelectableBooks = false;
    for (const book of books) {
      if (book && book.externalBookId) {
        hasSelectableBooks = true;
        selectableCount += 1;
      }
      const added = Number(book && book.added) || 0;
      const updated = Number(book && book.updated) || 0;
      const hasBookChanges = added + updated > 0;
      if (hasBookChanges) {
        anyBookHasChanges = true;
      }
      if (!isPreviewBookSelected(book)) {
        continue;
      }
      selectedCount += 1;
      if (hasBookChanges) {
        selectedActionableBooks += 1;
        if (book && book.pageExists === false) {
          newPageCount += 1;
        }
      }
      totalAdded += added;
      totalUpdated += updated;
      totalUnchanged += Number(book && book.unchanged) || 0;
      totalSkipped += Number(book && book.skippedLocalEdit) || 0;
      totalSkippedDeleted += Number(book && book.skippedDeleted) || 0;
    }
    return {
      books,
      selectedCount,
      selectedActionableBooks,
      selectableCount,
      hasSelectableBooks,
      newPageCount,
      totalAdded,
      totalUpdated,
      totalUnchanged,
      totalSkipped,
      totalSkippedDeleted,
      selectedAdded: totalAdded,
      selectedUpdated: totalUpdated,
      anyBookHasChanges,
      hasChanges: totalAdded + totalUpdated > 0
    };
  }
  function formatPreviewImpactSummary(previewOrTotals) {
    const isTotalsObject = previewOrTotals && typeof previewOrTotals === "object" && Array.isArray(previewOrTotals.books) && typeof previewOrTotals.totalAdded === "number";
    const totals = isTotalsObject ? previewOrTotals : computePreviewTotals(previewOrTotals);
    const emptyHint = !isTotalsObject && previewOrTotals && previewOrTotals.emptyHint ? String(previewOrTotals.emptyHint) : "Nothing new will be added.";
    if (totals.books.length === 0) {
      return emptyHint;
    }
    const totalNotes = totals.totalAdded + totals.totalUpdated;
    const parenthetical = [];
    if (totals.totalSkipped > 0) {
      parenthetical.push(
        `${totals.totalSkipped} local edit${totals.totalSkipped === 1 ? " stays" : "s stay"} untouched`
      );
    }
    if (totals.totalSkippedDeleted > 0) {
      parenthetical.push(
        `${totals.totalSkippedDeleted} deleted note${totals.totalSkippedDeleted === 1 ? "" : "s"} skipped`
      );
    }
    const suffix = parenthetical.length > 0 ? ` (${parenthetical.join(", ")})` : "";
    if (totalNotes === 0) {
      if (totals.anyBookHasChanges) {
        return "Select at least one book with changes to preview what will be written.";
      }
      if (totals.totalSkipped > 0 || totals.totalSkippedDeleted > 0) {
        return `No new notes will be added${suffix}.`;
      }
      return emptyHint;
    }
    const clauses = [];
    if (totals.newPageCount > 0) {
      clauses.push(
        `create ${totals.newPageCount} new book page${totals.newPageCount === 1 ? "" : "s"}`
      );
    }
    if (totals.totalAdded > 0) {
      clauses.push(`add ${totals.totalAdded} note${totals.totalAdded === 1 ? "" : "s"}`);
    }
    if (totals.totalUpdated > 0) {
      clauses.push(`update ${totals.totalUpdated} note${totals.totalUpdated === 1 ? "" : "s"}`);
    }
    const selectionNote = totals.hasSelectableBooks && totals.selectedCount < totals.books.length ? ` \xB7 ${totals.selectedCount} of ${totals.books.length} books selected` : "";
    return `Will ${joinNaturalList(clauses)}${suffix}.${selectionNote}`;
  }
  function getSelectedFileAdapter(fileAdapters, selectedFileSource) {
    if (!selectedFileSource || selectedFileSource === "auto") return null;
    return fileAdapters.find((a) => a && a.id === selectedFileSource) || null;
  }
  function formatAutoImportGuide(fileAdapters) {
    const names = [];
    const seen = /* @__PURE__ */ new Set();
    for (const adapter15 of fileAdapters) {
      const rawName = String(adapter15 && adapter15.name || "").trim();
      if (!rawName) continue;
      let label = rawName.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
      if (/^CSV\s*\/\s*Universal Export$/i.test(label)) {
        label = "CSV spreadsheets";
      }
      if (!label || seen.has(label)) continue;
      seen.add(label);
      names.push(label);
    }
    if (names.length === 0) return "";
    return `Auto-detects files from ${joinNaturalList(names)}. Pick files or a folder to preview.`;
  }
  function computeFileAccept(fileAdapters, selectedAdapter) {
    if (selectedAdapter) {
      return selectedAdapter.fileAccept || ".json,.csv";
    }
    const tokens = [];
    const seen = /* @__PURE__ */ new Set();
    for (const adapter15 of fileAdapters) {
      const raw = String(adapter15 && adapter15.fileAccept || "");
      for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tokens.push(trimmed);
      }
    }
    return tokens.length > 0 ? tokens.join(",") : ".json,.csv";
  }
  function getIgnoredBookCount(state) {
    if (!state) return 0;
    if (Array.isArray(state.ignoredBooks) && state.ignoredBooks.length > 0) {
      return state.ignoredBooks.length;
    }
    const explicitCount = Number(state.ignoredBookCount) || 0;
    if (explicitCount > 0) return explicitCount;
    const previewCount = Number(state.preview && state.preview.ignoredBooksCount) || 0;
    return previewCount > 0 ? previewCount : 0;
  }
  function formatHistoryTimestamp(ts) {
    if (!ts) return "";
    const date = new Date(ts);
    if (Number.isNaN(date.getTime())) return String(ts);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mon = months[date.getMonth()];
    const day = date.getDate();
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${mon} ${day}, ${hh}:${mm}`;
  }
  function formatHistoryEntrySummary(entry) {
    if (!entry) return "";
    if (entry.ok === false || entry.error) {
      return entry.error ? `Error: ${entry.error}` : "Failed";
    }
    const parts = [];
    const bookCount = Number(entry.bookCount) || 0;
    const added = Number(entry.added) || 0;
    const updated = Number(entry.updated) || 0;
    const unchanged = Number(entry.unchanged) || 0;
    const skippedLocal = Number(entry.skippedLocalEdit) || 0;
    const skippedDeleted = Number(entry.skippedDeleted) || 0;
    if (bookCount > 0) parts.push(`${bookCount} ${bookCount === 1 ? "book" : "books"}`);
    if (added > 0) parts.push(`${added} new`);
    if (updated > 0) parts.push(`${updated} updated`);
    if (skippedLocal > 0) parts.push(`${skippedLocal} local edits kept`);
    if (skippedDeleted > 0) parts.push(`${skippedDeleted} deleted notes skipped`);
    if (added === 0 && updated === 0 && skippedLocal === 0 && skippedDeleted === 0) {
      parts.push(unchanged > 0 ? "up to date" : "0 changes");
    }
    return parts.join(", ");
  }
  function getRemoteAdaptersFromState(state) {
    if (state && Array.isArray(state.remoteAdapters)) {
      return state.remoteAdapters;
    }
    return [];
  }
  function getFileAdaptersFromState(state) {
    if (state && Array.isArray(state.fileAdapters)) {
      return state.fileAdapters;
    }
    return [];
  }
  function getPreferredRemoteAdapter(remoteAdapters) {
    return remoteAdapters.find((a) => a && a.quickSetup) || remoteAdapters[0] || null;
  }
  function resolveActiveTab(state, configuredRemotes) {
    if (state && (state.activeTab === "files" || state.activeTab === "server")) {
      return state.activeTab;
    }
    return configuredRemotes.length > 0 ? "server" : "files";
  }
  function renderTabs(activeTab, configuredRemotes, busy) {
    const isFiles = activeTab === "files";
    const isServer = activeTab === "server";
    const serverDot = configuredRemotes.length > 0 ? `<span class="lrs-tab-dot" aria-hidden="true"></span>` : "";
    const disabledAttr = busy ? "disabled" : "";
    return `
    <div class="lrs-tabs" role="tablist" aria-label="Reading sync mode">
      <button
        type="button"
        class="lrs-tab${isFiles ? " lrs-tab-active" : ""}"
        id="lrs-tab-files"
        data-tab="files"
        role="tab"
        aria-selected="${isFiles ? "true" : "false"}"
        aria-controls="lrs-tabpanel-files"
        tabindex="${isFiles ? "0" : "-1"}"
        ${disabledAttr}
      >
        <span class="lrs-tab-label">Import Files</span>
        <span class="lrs-tab-sub">Offline \xB7 No login</span>
      </button>
      <button
        type="button"
        class="lrs-tab${isServer ? " lrs-tab-active" : ""}"
        id="lrs-tab-server"
        data-tab="server"
        role="tab"
        aria-selected="${isServer ? "true" : "false"}"
        aria-controls="lrs-tabpanel-server"
        tabindex="${isServer ? "0" : "-1"}"
        ${disabledAttr}
      >
        <span class="lrs-tab-label">Library Server${serverDot}</span>
        <span class="lrs-tab-sub">Auto-sync \xB7 Sign-in</span>
      </button>
    </div>
  `;
  }
  function renderFilesTabPanel(state, fileAdapters, activeTab, busy) {
    const isHidden = activeTab !== "files";
    const selectedFileSource = state && typeof state.selectedFileSource === "string" ? state.selectedFileSource : "auto";
    const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
    const activeValue = selectedAdapter ? selectedAdapter.id : "auto";
    const dropzoneActive = Boolean(state && state.dropzoneActive);
    const optionsHtml = [
      `<option value="auto"${activeValue === "auto" ? " selected" : ""}>Auto-detect (all supported readers)</option>`,
      ...fileAdapters.map(
        (adapter15) => `<option value="${escapeHtml(adapter15.id)}"${activeValue === adapter15.id ? " selected" : ""}>${escapeHtml(adapter15.name)}</option>`
      )
    ].join("");
    const guideText = selectedAdapter ? selectedAdapter.exportGuide || selectedAdapter.shortDescription || "" : formatAutoImportGuide(fileAdapters);
    const controlsHtml = fileAdapters.length > 0 ? `
        <div class="lrs-field">
          <label class="lrs-field-label" for="lrs-file-source-select">Choose your e-reader or app</label>
          <select class="lrs-input lrs-select" id="lrs-file-source-select" ${busy ? "disabled" : ""}>
            ${optionsHtml}
          </select>
        </div>
        <div class="lrs-file-actions">
          <button type="button" class="lrs-btn lrs-btn-primary" id="lrs-import-file-btn" ${busy ? "disabled" : ""}>Choose File(s) to Preview\u2026</button>
          <button type="button" class="lrs-btn" id="lrs-import-folder-btn" ${busy ? "disabled" : ""}>Choose Folder\u2026</button>
        </div>
        <div class="lrs-dropzone${dropzoneActive ? " lrs-dropzone-active" : ""}" id="lrs-dropzone">
          Or drop highlight files or a folder here
        </div>
        <div class="lrs-helper" id="lrs-import-guide">${escapeHtml(guideText)}</div>
      ` : `<div class="lrs-helper">No file importers are currently enabled.</div>`;
    return `
    <div
      class="lrs-tabpanel"
      id="lrs-tabpanel-files"
      role="tabpanel"
      aria-labelledby="lrs-tab-files"
      ${isHidden ? "hidden" : ""}
    >
      <p class="lrs-tab-intro">Import highlights from files or folders on this computer. No server or login needed.</p>
      ${controlsHtml}
    </div>
  `;
  }
  function renderServerCard(adapter15, busy) {
    const id = escapeHtml(adapter15.id);
    const name = adapter15.name || adapter15.id || "Server";
    const isPaused = adapter15.paused === true && !adapter15.configured;
    const isExpired = !isPaused && adapter15.sessionExpired === true;
    const dotClass = isExpired || isPaused ? "lrs-status-dot lrs-status-dot-warn" : "lrs-status-dot lrs-status-dot-ok";
    const authPillClass = isExpired || isPaused ? "lrs-server-auth-pill lrs-server-auth-pill-warn" : "lrs-server-auth-pill";
    const metaParts = [];
    if (adapter15.connectionLabel) {
      metaParts.push(`<span class="lrs-server-card-meta">${escapeHtml(adapter15.connectionLabel)}</span>`);
    }
    const authLabel = adapter15.authStatusLabel || (isPaused ? "Paused" : "");
    if (authLabel) {
      metaParts.push(`<span class="${authPillClass}">${escapeHtml(authLabel)}</span>`);
    }
    const rawStability = typeof adapter15.stability === "string" ? adapter15.stability.trim().toLowerCase() : "";
    const tooltipParts = [];
    if (adapter15.apiVersionTested) {
      tooltipParts.push(`API tested: ${String(adapter15.apiVersionTested).trim()}`);
    }
    if (adapter15.lastVerified) {
      tooltipParts.push(`Verified: ${String(adapter15.lastVerified).trim()}`);
    }
    const tooltipAttr = tooltipParts.length > 0 ? html` title="${tooltipParts.join(" \xB7 ")}"` : "";
    const stabilityPillHtml = rawStability === "beta" || rawStability === "unofficial" ? html`<span class="lrs-stability-pill lrs-stability-pill-${rawStability}"${trustedHtml(
      tooltipAttr
    )}>${rawStability}</span>` : "";
    const nameTitleAttr = stabilityPillHtml ? "" : tooltipAttr;
    if (isPaused) {
      return `
      <div class="lrs-server-card lrs-server-card-paused" data-server-card-id="${id}">
        <div class="lrs-server-card-header">
          <div class="lrs-server-card-title-row">
            <span class="${dotClass}" aria-hidden="true"></span>
            <span class="lrs-server-card-name"${nameTitleAttr}>${escapeHtml(name)}</span>
            ${stabilityPillHtml}
          </div>
          ${metaParts.length > 0 ? `<div class="lrs-server-card-sub">${metaParts.join("")}</div>` : ""}
        </div>
        <button
          type="button"
          class="lrs-btn lrs-btn-primary"
          data-pause-adapter-id="${id}"
          ${busy ? "disabled" : ""}
        >${escapeHtml(`Resume ${name}`)}</button>
        <div class="lrs-server-card-actions">
          <button type="button" class="lrs-btn lrs-btn-subtle" data-setup-adapter-id="${id}" ${busy ? "disabled" : ""}>Update Login</button>
          <button type="button" class="lrs-btn lrs-btn-subtle" data-signout-adapter-id="${id}" ${busy ? "disabled" : ""}>Sign Out</button>
        </div>
      </div>
    `;
    }
    const expiredBanner = isExpired ? `
      <div class="lrs-server-expired" role="alert">
        <span>Session expired \u2014 sign in again to continue syncing.</span>
        <button
          type="button"
          class="lrs-btn lrs-btn-warn"
          data-setup-adapter-id="${id}"
          ${busy ? "disabled" : ""}
        >Sign In Again</button>
      </div>
    ` : "";
    const pauseBtn = `
    <button
      type="button"
      class="lrs-btn lrs-btn-subtle lrs-server-resync-btn"
      data-pause-adapter-id="${id}"
      title="Temporarily pause syncing for this server without signing out."
      ${busy ? "disabled" : ""}
    >Pause</button>
  `;
    const fullResyncBtn = adapter15.hasCursor === true ? `
        <button
          type="button"
          class="lrs-btn lrs-btn-subtle lrs-server-resync-btn"
          data-full-resync-id="${id}"
          title="Re-checks every book from the start \u2014 already synced notes won't duplicate."
          ${busy ? "disabled" : ""}
        >Full Resync</button>
      ` : "";
    return `
    <div class="lrs-server-card" data-server-card-id="${id}">
      <div class="lrs-server-card-header">
        <div class="lrs-server-card-title-row">
          <span class="${dotClass}" aria-hidden="true"></span>
          <span class="lrs-server-card-name"${nameTitleAttr}>${escapeHtml(name)}</span>
          ${stabilityPillHtml}
        </div>
        ${metaParts.length > 0 ? `<div class="lrs-server-card-sub">${metaParts.join("")}</div>` : ""}
      </div>
      ${expiredBanner}
      <button
        type="button"
        class="lrs-btn lrs-btn-primary"
        data-remote-sync-id="${id}"
        ${busy ? "disabled" : ""}
      >${busy ? "Working\u2026" : escapeHtml(`Sync ${name} Now`)}</button>
      <div class="lrs-server-card-actions">
        <button type="button" class="lrs-btn" data-remote-preview-id="${id}" ${busy ? "disabled" : ""}>Preview Changes</button>
        <button type="button" class="lrs-btn" data-remote-test-id="${id}" ${busy ? "disabled" : ""}>Test</button>
        <button type="button" class="lrs-btn lrs-btn-subtle" data-setup-adapter-id="${id}" ${busy ? "disabled" : ""}>Update Login</button>
        <button type="button" class="lrs-btn lrs-btn-subtle" data-signout-adapter-id="${id}" ${busy ? "disabled" : ""}>Sign Out</button>
      </div>
      <div class="lrs-server-card-extra">
        ${pauseBtn}
        ${fullResyncBtn}
      </div>
    </div>
  `;
  }
  function renderConnectServerCard(state, remoteAdapters, configuredRemotes, unconnectedRemotes, busy, showQuickSetup) {
    if (unconnectedRemotes.length === 0) return "";
    const preferredId = state && typeof state.selectedServerId === "string" ? state.selectedServerId : "";
    const selectedServer = unconnectedRemotes.find((a) => a && a.id === preferredId) || unconnectedRemotes[0] || remoteAdapters[0];
    if (!selectedServer) return "";
    const heading = configuredRemotes.length > 0 ? "Add another server" : "Connect a Library Server";
    const optionsHtml = unconnectedRemotes.map(
      (adapter15) => `<option value="${escapeHtml(adapter15.id)}"${adapter15.id === selectedServer.id ? " selected" : ""}>${escapeHtml(adapter15.name || adapter15.id)}</option>`
    ).join("");
    const description = selectedServer.shortDescription || "";
    const btnClass = configuredRemotes.length > 0 ? "lrs-btn" : "lrs-btn lrs-btn-primary";
    const btnLabel = `Connect ${selectedServer.name || "Server"}`;
    return `
    <div class="lrs-connect-card" id="lrs-connect-card">
      <div class="lrs-connect-card-title">${escapeHtml(heading)}</div>
      <div class="lrs-field">
        <label class="lrs-field-label" for="lrs-server-picker">Choose a library server</label>
        <select class="lrs-input lrs-select" id="lrs-server-picker" ${busy ? "disabled" : ""}>
          ${optionsHtml}
        </select>
      </div>
      <div class="lrs-helper" id="lrs-server-picker-desc">${escapeHtml(description)}</div>
      <button
        type="button"
        class="${btnClass}"
        id="lrs-open-setup-btn"
        data-setup-adapter-id="${escapeHtml(selectedServer.id)}"
        aria-expanded="${showQuickSetup ? "true" : "false"}"
        aria-controls="lrs-setup-drawer"
        ${busy ? "disabled" : ""}
      >${escapeHtml(btnLabel)}</button>
    </div>
  `;
  }
  function renderServerTabPanel(state, remoteAdapters, configuredRemotes, activeTab, busy, showQuickSetup) {
    const isHidden = activeTab !== "server";
    const pausedRemotes = remoteAdapters.filter((a) => a && !a.configured && a.paused);
    const activeOrPausedRemotes = [...configuredRemotes, ...pausedRemotes];
    const unconnectedRemotes = remoteAdapters.filter((a) => a && !a.configured && !a.paused);
    const autoSyncNotice = state && state.autoSyncNotice ? String(state.autoSyncNotice) : "";
    const noticeHtml = autoSyncNotice ? `<div class="lrs-autosync-pill">${escapeHtml(autoSyncNotice)}</div>` : "";
    const cardsHtml = activeOrPausedRemotes.map((adapter15) => renderServerCard(adapter15, busy)).join("");
    const connectHtml = renderConnectServerCard(
      state,
      remoteAdapters,
      activeOrPausedRemotes,
      unconnectedRemotes,
      busy,
      showQuickSetup
    );
    const emptyHtml = remoteAdapters.length === 0 ? `<div class="lrs-helper">No library servers are available.</div>` : "";
    return `
    <div
      class="lrs-tabpanel"
      id="lrs-tabpanel-server"
      role="tabpanel"
      aria-labelledby="lrs-tab-server"
      ${isHidden ? "hidden" : ""}
    >
      ${noticeHtml}
      ${cardsHtml}
      ${connectHtml}
      ${emptyHtml}
    </div>
  `;
  }
  function getQuickSetupFields(state, qs, hasSavedSecret) {
    if (Array.isArray(qs.fields) && qs.fields.length > 0) {
      return qs.fields;
    }
    return [
      {
        id: "url",
        label: "Server URL",
        type: "text",
        inputMode: "url",
        placeholder: qs.urlPlaceholder || "https://books.example.com",
        autocomplete: "url"
      },
      {
        id: "username",
        label: "Username",
        type: "text",
        placeholder: qs.usernamePlaceholder || state && state.quickSetupUsernamePlaceholder || "Your web login",
        autocomplete: "username"
      },
      {
        id: "password",
        label: "Password",
        type: "password",
        secret: true,
        placeholder: hasSavedSecret ? "Leave blank to keep saved password" : qs.passwordPlaceholder || "Enter password",
        autocomplete: "current-password"
      }
    ];
  }
  function renderQuickSetupDrawer(state, remoteAdapters) {
    if (!state || !state.showQuickSetup) return "";
    const busy = Boolean(state.busy);
    const values = state.quickSetupValues || {};
    const hasSavedPassword = Boolean(state.hasSavedPassword);
    const hasSavedSession = Boolean(state.hasSavedSession);
    const hasSavedSecret = hasSavedPassword || hasSavedSession;
    const drawerError = state.quickSetupError || "";
    const preferred = getPreferredRemoteAdapter(remoteAdapters || []);
    const targetName = state.quickSetupTargetName || preferred && preferred.name || "Library Server";
    const qs = state && state.quickSetup && typeof state.quickSetup === "object" ? state.quickSetup : {};
    const drawerTitle = qs.title || `${targetName} Sign-In`;
    const fields = getQuickSetupFields(state, qs, hasSavedSecret);
    const keepSignedIn = state.quickSetupKeepSignedIn !== void 0 ? Boolean(state.quickSetupKeepSignedIn) : state.keepSignedIn !== void 0 ? Boolean(state.keepSignedIn) : qs.defaultKeepSignedIn !== false;
    const trustNote = keepSignedIn ? qs.trustNote || qs.note || DEFAULT_PERSIST_TRUST_NOTE2 : SESSION_ONLY_TRUST_NOTE;
    const fieldsHtml = fields.map((field) => {
      if (!field || !field.id) return "";
      const fieldId = String(field.id);
      const domId = `lrs-setup-field-${fieldId}`;
      const isSecret = Boolean(field.secret || field.type === "password");
      const inputType = isSecret ? "password" : "text";
      const useUrlInputMode = field.inputMode === "url" || field.type === "url" || fieldId === "url";
      const rawValue = isSecret ? "" : values[fieldId] != null ? String(values[fieldId]) : "";
      const label = field.label || fieldId;
      const placeholder = isSecret && hasSavedSecret && !field.placeholder ? "Leave blank to keep saved login" : field.placeholder || "";
      const autocomplete = field.autocomplete || (isSecret ? "current-password" : "off");
      const helpHtml = field.helpText ? `<span class="lrs-field-help">${escapeHtml(field.helpText)}</span>` : "";
      return `
        <label class="lrs-field" for="${escapeHtml(domId)}">
          <span class="lrs-field-label">${escapeHtml(label)}</span>
          <input
            type="${inputType}"
            ${useUrlInputMode ? 'inputmode="url"' : ""}
            class="lrs-input"
            id="${escapeHtml(domId)}"
            data-setup-field="${escapeHtml(fieldId)}"
            placeholder="${escapeHtml(placeholder)}"
            autocomplete="${escapeHtml(autocomplete)}"
            value="${escapeHtml(rawValue)}"
            ${busy ? "disabled" : ""}
          />
          ${helpHtml}
        </label>
      `;
    }).join("");
    return `
    <div class="lrs-drawer" id="lrs-setup-drawer" aria-label="${escapeHtml(drawerTitle)}">
      <form id="lrs-setup-form" class="lrs-setup-form" novalidate>
        <div class="lrs-drawer-title">${escapeHtml(drawerTitle)}</div>
        ${fieldsHtml}
        <label class="lrs-checkbox-row" for="lrs-setup-keep-signed-in">
          <input
            type="checkbox"
            class="lrs-checkbox"
            id="lrs-setup-keep-signed-in"
            ${keepSignedIn ? "checked" : ""}
            ${busy ? "disabled" : ""}
          />
          <span>Keep me signed in on this computer</span>
        </label>
        <div class="lrs-drawer-note" id="lrs-setup-trust-note">${escapeHtml(trustNote)}</div>
        ${drawerError ? `<div class="lrs-drawer-error" id="lrs-setup-error" role="alert">${escapeHtml(drawerError)}</div>` : ""}
        <div class="lrs-drawer-actions">
          <button type="submit" class="lrs-btn lrs-btn-primary" id="lrs-setup-save-btn" ${busy ? "disabled" : ""}>
            ${busy ? "Testing\u2026" : "Sign In &amp; Test"}
          </button>
          <button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-setup-cancel-btn" ${busy ? "disabled" : ""}>
            Close
          </button>
        </div>
      </form>
    </div>
  `;
  }
  function renderSampleNotes(sampleNotes) {
    if (!Array.isArray(sampleNotes) || sampleNotes.length === 0) return "";
    const shown = sampleNotes.slice(0, 3);
    const cardsHtml = shown.map((sample) => {
      if (!sample) return "";
      const baseTitle = sample.bookTitle || sample.title || "";
      const bookTitle = sample.bookTitle && sample.pageName && sample.pageName !== sample.bookTitle ? `${sample.bookTitle} \u2192 ${sample.pageName}` : baseTitle || sample.pageName || "";
      const parentText = sample.parentText || "";
      const childText = sample.childText || "";
      let pillHtml = "";
      if (sample.isNewBook === true || sample.isNewPage === true || sample.status === "new page") {
        pillHtml = `<span class="lrs-pill lrs-pill-new">new page</span>`;
      } else if (sample.isUpdate === true || sample.isUpdated === true || sample.status === "updated") {
        pillHtml = `<span class="lrs-pill lrs-pill-muted">updated</span>`;
      }
      return `
        <div class="lrs-sample-card">
          ${bookTitle || pillHtml ? `<div class="lrs-sample-header"><span class="lrs-sample-book">${escapeHtml(
        bookTitle
      )}</span>${pillHtml}</div>` : ""}
          ${parentText ? `<div class="lrs-sample-parent">${escapeHtml(parentText)}</div>` : ""}
          ${childText ? `<div class="lrs-sample-child">${escapeHtml(childText)}</div>` : ""}
        </div>
      `;
    }).join("");
    if (!cardsHtml) return "";
    return `
    <div class="lrs-preview-samples" id="lrs-preview-samples">
      <div class="lrs-preview-samples-label">Sample formatted notes</div>
      ${cardsHtml}
    </div>
  `;
  }
  function renderPreviewSchema(report) {
    if (!report || typeof report !== "object") return "";
    const missingProps = Array.isArray(report.missingProperties) ? report.missingProperties : [];
    const matchedProps = Array.isArray(report.matchedProperties) ? report.matchedProperties : [];
    const willCreateColorTags = Array.isArray(report.willCreateColorTags) ? report.willCreateColorTags.filter(Boolean) : [];
    const missingColorTags = Array.isArray(report.missingColorTags) ? report.missingColorTags.filter(Boolean) : [];
    const templateCollision = report.templateTagCollision && typeof report.templateTagCollision === "object" ? report.templateTagCollision : null;
    if (!report.isDbGraph) {
      return `<div class="lrs-badges"><span class="lrs-badge lrs-badge-ok">Markdown graph</span></div>`;
    }
    const badges = [];
    const summaryTokens = [];
    const hasBookTagWarning = Boolean(report.bookTag && !report.matchedBookTag);
    let hasSkippedOptionalProps = false;
    let hasMissingColorTags = false;
    let hasExpandedNotice = false;
    if (report.bookTag) {
      const cls = report.matchedBookTag ? "lrs-badge-ok" : "lrs-badge-warn";
      const label = report.matchedBookTag ? `#${report.bookTag} matched` : `#${report.bookTag} will be created`;
      badges.push(`<span class="lrs-badge ${cls}">${escapeHtml(label)}</span>`);
      if (report.matchedBookTag) summaryTokens.push(`#${report.bookTag}`);
    }
    if (matchedProps.length > 0) {
      badges.push(
        `<span class="lrs-badge lrs-badge-ok">Matched: ${escapeHtml(matchedProps.join(", "))}</span>`
      );
      summaryTokens.push(`${matchedProps.length} prop${matchedProps.length === 1 ? "" : "s"}`);
    }
    if (report.quoteTagMatched) {
      const quoteTagName = String(report.quoteTagName || "Quote").replace(/^#+/, "") || "Quote";
      badges.push(`<span class="lrs-badge lrs-badge-ok">#${escapeHtml(quoteTagName)}</span>`);
      summaryTokens.push(`#${quoteTagName}`);
    }
    if (report.locationMatched) {
      const locationPropertyName = report.locationPropertyName || "Location";
      badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(locationPropertyName)}</span>`);
      summaryTokens.push(locationPropertyName);
    }
    if (report.sourceMatched) {
      const sourcePropertyName = report.sourcePropertyName || "Source";
      badges.push(`<span class="lrs-badge lrs-badge-ok">${escapeHtml(sourcePropertyName)}</span>`);
      summaryTokens.push(sourcePropertyName);
    }
    if (willCreateColorTags.length > 0) {
      hasExpandedNotice = true;
      const formatted = willCreateColorTags.map((t) => `#${String(t).replace(/^#+/, "")}`).join(", ");
      badges.push(
        `<span class="lrs-badge lrs-badge-ok">Color tags to create: ${escapeHtml(formatted)}</span>`
      );
    } else if (missingColorTags.length > 0) {
      hasSkippedOptionalProps = true;
      hasMissingColorTags = true;
      const formatted = missingColorTags.map((t) => `#${String(t).replace(/^#+/, "")}`).join(", ");
      badges.push(
        `<span class="lrs-badge lrs-badge-warn">Missing color tags (skipped): ${escapeHtml(
          formatted
        )}</span>`
      );
    }
    if (templateCollision) {
      hasExpandedNotice = true;
      const seg = String(templateCollision.parentSegment || report.bookTag || "Book");
      const suggested = String(templateCollision.suggestedTemplate || "{{title}} (Book)");
      badges.push(
        `<span class="lrs-badge lrs-badge-warn">Template namespace "${escapeHtml(
          seg
        )}/" conflicts with #${escapeHtml(seg)} tag (will use "${escapeHtml(suggested)}")</span>`
      );
    }
    if (missingProps.length > 0) {
      hasSkippedOptionalProps = true;
      badges.push(
        `<span class="lrs-badge lrs-badge-warn">Extra book details skipped (not in your graph yet): ${escapeHtml(
          missingProps.join(", ")
        )}</span>`
      );
    }
    if (badges.length === 0) return "";
    if (!hasSkippedOptionalProps && !hasBookTagWarning && !hasExpandedNotice) {
      const summaryText = summaryTokens.length > 0 ? summaryTokens.join(", ") : `${badges.length} matched`;
      return `
      <details class="lrs-schema-details">
        <summary>Book &amp; quote tags ready (${escapeHtml(summaryText)})</summary>
        <div class="lrs-badges">${badges.join("")}</div>
      </details>
    `;
    }
    let helperHtml = "";
    if (missingProps.length > 0 && hasMissingColorTags) {
      helperHtml = `<div class="lrs-helper">To create these automatically, turn on 'Create missing metadata properties' and 'Create missing highlight color tags' under Settings \u2192 Logseq Property Mapping.</div>`;
    } else if (hasMissingColorTags) {
      helperHtml = `<div class="lrs-helper">To create these automatically, turn on 'Create missing highlight color tags' under Settings \u2192 Logseq Property Mapping.</div>`;
    } else if (hasSkippedOptionalProps) {
      helperHtml = `<div class="lrs-helper">To fill these automatically, turn on 'Create missing metadata properties' under Settings \u2192 Logseq Property Mapping.</div>`;
    }
    return `
    <div class="lrs-badges">${badges.join("")}</div>
    ${helperHtml}
  `;
  }
  function renderPreviewCard(preview, state, busy) {
    if (!preview) return "";
    const totals = computePreviewTotals(preview);
    const books = totals.books;
    const isFilePreview = preview.sourceType === "file";
    const sourceLabel = preview.sourceLabel || preview.adapterName || (isFilePreview ? "File import" : "Library server");
    const graphName = preview.graphName || state && state.graphName || "";
    const contextParts = [`Source: ${sourceLabel}`];
    if (graphName) {
      contextParts.push(`Graph: ${graphName}`);
    }
    const impactText = formatPreviewImpactSummary(preview);
    const schemaHtml = renderPreviewSchema(preview.schemaReport);
    const samplesHtml = renderSampleNotes(preview.sampleNotes);
    const selectAllHtml = books.length > 1 && totals.hasSelectableBooks ? `
        <label class="lrs-checkbox-row lrs-preview-select-all-row" for="lrs-preview-select-all">
          <input
            type="checkbox"
            class="lrs-checkbox"
            id="lrs-preview-select-all"
            ${totals.selectedCount === totals.selectableCount ? "checked" : ""}
            ${busy ? "disabled" : ""}
          />
          <span>Select all (${totals.selectedCount} of ${totals.selectableCount})</span>
        </label>
      ` : "";
    const previewFilterQuery = state && typeof state.previewFilterQuery === "string" ? state.previewFilterQuery : "";
    const normalizedFilter = previewFilterQuery.trim().toLowerCase();
    const filterInputHtml = books.length > 3 ? html`<input type="search" id="lrs-preview-filter" class="lrs-input lrs-preview-filter" placeholder="Filter books…" aria-label="Filter preview books" value="${previewFilterQuery}" />` : "";
    const bookRows = books.length > 0 ? `<ul class="lrs-preview-list">${books.map((book) => {
      const title = book.title || book.pageName || "Untitled";
      const showTargetPage = book.disambiguated === true && Boolean(book.title) && Boolean(book.pageName) && book.pageName !== book.title;
      const displayTitle = showTargetPage ? `${title} \u2192 ${book.pageName}` : title;
      const titleLower = String(title).toLowerCase();
      const isHiddenByFilter = Boolean(normalizedFilter && !titleLower.includes(normalizedFilter));
      const hiddenAttr = isHiddenByFilter ? ' hidden style="display:none"' : "";
      const titleFilterAttr = html` data-book-title="${titleLower}"`;
      const pills = [];
      if (book.pageExists === false) {
        pills.push(`<span class="lrs-pill lrs-pill-new">new page</span>`);
      }
      if (book.disambiguated === true) {
        pills.push(`<span class="lrs-pill lrs-pill-warn">renamed to avoid conflict</span>`);
      }
      if (book.pageCollision === "concept-page") {
        pills.push(`<span class="lrs-pill lrs-pill-warn">matches existing page</span>`);
      }
      const pillsHtml = pills.length > 0 ? ` ${pills.join(" ")}` : "";
      const summaryHtml = `<span class="lrs-preview-counts">${escapeHtml(
        formatPreviewBookSummary(book)
      )}</span>`;
      if (book.externalBookId) {
        const extId = escapeHtml(book.externalBookId);
        const checkedAttr = book.selected === false ? "" : "checked";
        const disabledAttr = busy ? "disabled" : "";
        return `<li class="lrs-preview-item"${titleFilterAttr}${hiddenAttr}><div class="lrs-preview-row-top"><input type="checkbox" class="lrs-preview-checkbox" data-preview-book-id="${extId}" ${checkedAttr} ${disabledAttr} aria-label="Include ${escapeHtml(
          title
        )}" /><span class="lrs-preview-book">${escapeHtml(
          displayTitle
        )}${pillsHtml}</span><button type="button" class="lrs-preview-ignore-btn" data-ignore-book-id="${extId}" data-ignore-book-title="${escapeHtml(
          title
        )}" ${disabledAttr}>Ignore</button></div>${summaryHtml}</li>`;
      }
      return `<li class="lrs-preview-item"${titleFilterAttr}${hiddenAttr}><span class="lrs-preview-book">${escapeHtml(
        displayTitle
      )}${pillsHtml}</span>${summaryHtml}</li>`;
    }).join("")}</ul>` : "";
    const actionableNoteCount = totals.totalAdded + totals.totalUpdated;
    const actionableBookCount = totals.selectedActionableBooks;
    const verb = isFilePreview ? "Import" : "Sync";
    const busyConfirmLabel = isFilePreview ? "Importing\u2026" : "Syncing\u2026";
    const confirmText = `${verb} ${actionableNoteCount} Note${actionableNoteCount === 1 ? "" : "s"} (${actionableBookCount} Book${actionableBookCount === 1 ? "" : "s"})`;
    const primaryBtn = actionableNoteCount > 0 ? `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-confirm-sync-btn" ${busy ? "disabled" : ""}>${busy ? escapeHtml(busyConfirmLabel) : escapeHtml(confirmText)}</button>` : "";
    const emptyNoticeHtml = actionableNoteCount === 0 ? `<div class="lrs-preview-empty" id="lrs-preview-empty">Nothing new to import \u2014 everything selected is already up to date in Logseq.</div>` : "";
    const dismissBtnHtml = actionableNoteCount > 0 ? `<button type="button" class="lrs-btn" id="lrs-preview-dismiss-btn" aria-label="Discard preview" ${busy ? "disabled" : ""}>Discard Preview</button>` : `<button type="button" class="lrs-btn lrs-btn-primary" id="lrs-preview-dismiss-btn" aria-label="Discard preview" ${busy ? "disabled" : ""}>Done</button>`;
    return `
    <div class="lrs-preview" id="lrs-preview-card">
      <div class="lrs-preview-banner">Preview Only \u2014 Nothing has been written to Logseq yet</div>
      <div class="lrs-preview-context">${escapeHtml(contextParts.join(" \xB7 "))}</div>
      <div class="lrs-preview-totals">${escapeHtml(impactText)}</div>
      ${emptyNoticeHtml}
      ${schemaHtml}
      ${samplesHtml}
      ${selectAllHtml}
      ${filterInputHtml}
      ${bookRows}
      <div class="lrs-preview-footer">
        ${dismissBtnHtml}
        ${primaryBtn}
      </div>
    </div>
  `;
  }
  function renderWarnings(warnings) {
    if (!Array.isArray(warnings) || warnings.length === 0) return "";
    if (warnings.length > 2) {
      return `
      <details class="lrs-warnings" id="lrs-warnings">
        <summary>${warnings.length} notices \u2014 click to view details</summary>
        <ul class="lrs-warning-list">
          ${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}
        </ul>
      </details>
    `;
    }
    return `
    <div class="lrs-warnings" id="lrs-warnings">
      ${warnings.map((w) => `<div class="lrs-warning-item">${escapeHtml(w)}</div>`).join("")}
    </div>
  `;
  }
  function renderErrors(errors) {
    if (!Array.isArray(errors) || errors.length === 0) return "";
    if (errors.length === 1) {
      return `<div class="lrs-error-single" id="lrs-errors" role="alert">${escapeHtml(errors[0])}</div>`;
    }
    return `
    <details class="lrs-errors" id="lrs-errors" role="alert">
      <summary>${errors.length} errors \u2014 click to view details</summary>
      <ul class="lrs-error-list">
        ${errors.map((err) => `<li>${escapeHtml(err)}</li>`).join("")}
      </ul>
    </details>
  `;
  }
  function renderRecentBooks(recentBooks) {
    if (!Array.isArray(recentBooks) || recentBooks.length === 0) return "";
    const shown = recentBooks.slice(0, 8);
    const items = shown.map((book) => {
      const pageName = book.pageName || book.title || "";
      const title = book.title || pageName || "Untitled";
      const countText = formatBookCountSummary(book);
      return `
        <button
          type="button"
          class="lrs-book-item"
          data-page-name="${escapeHtml(pageName)}"
          title="Open ${escapeHtml(pageName)}"
        >
          <span class="lrs-book-title">${escapeHtml(title)}</span>
          <span class="lrs-book-meta">${escapeHtml(countText)} \u2192</span>
        </button>
      `;
    }).join("");
    const overflowNote = recentBooks.length > 8 ? `<div class="lrs-helper">Showing 8 of ${recentBooks.length}</div>` : "";
    return `
    <div class="lrs-section" id="lrs-recent-books">
      <div class="lrs-section-label">Recently Synced Books</div>
      <div class="lrs-book-list">${items}</div>
      ${overflowNote}
    </div>
  `;
  }
  function renderIgnoredBooks(state, busy) {
    const count = getIgnoredBookCount(state);
    if (count <= 0) return "";
    const label = `${count} ignored ${count === 1 ? "book" : "books"}`;
    return `
    <div class="lrs-ignored-row" id="lrs-ignored-books">
      <span>${escapeHtml(label)}</span>
      <button type="button" class="lrs-link-btn" id="lrs-clear-ignored-btn" ${busy ? "disabled" : ""}>Clear ignored</button>
    </div>
  `;
  }
  function renderHistoryManifest(entry) {
    if (!entry || typeof entry !== "object") return "";
    const parts = [];
    const hasManifestSummary = typeof entry.manifestSummary === "string" && entry.manifestSummary.trim();
    const hasCreatedCount = entry.createdCount != null && entry.createdCount !== "" && Number.isFinite(Number(entry.createdCount)) && Number(entry.createdCount) >= 0;
    if (hasManifestSummary) {
      parts.push(
        html`<div class="lrs-history-manifest-summary">${entry.manifestSummary}</div>`
      );
    } else if (hasCreatedCount) {
      const count = Number(entry.createdCount);
      parts.push(
        html`<div class="lrs-history-manifest-summary">${`${count} ${count === 1 ? "block" : "blocks"} added`}</div>`
      );
    }
    if (typeof entry.details === "string" && entry.details.trim()) {
      parts.push(html`<div class="lrs-history-manifest-text">${entry.details}</div>`);
    } else if (Array.isArray(entry.details) && entry.details.length > 0) {
      const detailItems = entry.details.map((item) => {
        if (item == null) return "";
        if (typeof item === "string") return html`<li>${item}</li>`;
        if (typeof item === "object") {
          const label = item.title || item.pageName || item.label || "";
          const added = Number(item.added);
          const text = label && Number.isFinite(added) && added > 0 ? `${label} (${added} added)` : String(label || "");
          return text ? html`<li>${text}</li>` : "";
        }
        return html`<li>${String(item)}</li>`;
      }).filter(Boolean);
      if (detailItems.length > 0) {
        parts.push(
          html`<ul class="lrs-history-manifest-list">${trustedHtml(detailItems.join(""))}</ul>`
        );
      }
    }
    if (parts.length === 0) return "";
    return html`<details class="lrs-history-manifest"><summary>Sync details</summary>${trustedHtml(
      parts.join("")
    )}</details>`;
  }
  function renderSyncHistory(history) {
    if (!Array.isArray(history) || history.length === 0) return "";
    const items = history.map((entry) => {
      const isError = Boolean(entry && (entry.ok === false || entry.error));
      const timeLabel = formatHistoryTimestamp(entry && entry.timestamp);
      const sourceLabel = entry && entry.source || "Sync";
      const metaText = formatHistoryEntrySummary(entry);
      const itemClass = isError ? "lrs-history-item lrs-history-item-error" : "lrs-history-item";
      const headerParts = [];
      if (timeLabel) headerParts.push(timeLabel);
      headerParts.push(sourceLabel);
      const manifestHtml = renderHistoryManifest(entry);
      return `<li class="${itemClass}"><span class="lrs-history-item-title">${escapeHtml(
        headerParts.join(" \xB7 ")
      )}</span><span class="lrs-history-item-meta">${escapeHtml(metaText)}</span>${manifestHtml}</li>`;
    }).join("");
    return `
    <details class="lrs-history" id="lrs-sync-history">
      <summary>Recent Sync Activity (${history.length})</summary>
      <ul class="lrs-history-list">${items}</ul>
    </details>
  `;
  }
  function renderHiddenFileInputs(fileAdapters, selectedFileSource) {
    if (fileAdapters.length === 0) return "";
    const selectedAdapter = getSelectedFileAdapter(fileAdapters, selectedFileSource);
    const accept = computeFileAccept(fileAdapters, selectedAdapter);
    return `
    <input type="file" class="lrs-file-input" id="lrs-file-input-unified" accept="${escapeHtml(
      accept
    )}" multiple hidden />
    <input type="file" class="lrs-file-input" id="lrs-folder-input-unified" webkitdirectory multiple hidden />
  `;
  }
  function renderPanelHtml(state) {
    const s = state || {};
    const busy = Boolean(s.busy);
    const showQuickSetup = Boolean(s.showQuickSetup);
    const remoteAdapters = getRemoteAdaptersFromState(s);
    const configuredRemotes = remoteAdapters.filter((a) => a && a.configured);
    const fileAdapters = getFileAdaptersFromState(s);
    const selectedFileSource = typeof s.selectedFileSource === "string" ? s.selectedFileSource : "auto";
    const hasNoConfiguredRemotes = configuredRemotes.length === 0;
    const hasPreview = Boolean(s.preview);
    const activeTab = resolveActiveTab(s, configuredRemotes);
    const rawStatusText = s.statusText;
    const statusText = hasNoConfiguredRemotes && (!rawStatusText || rawStatusText === "Ready to sync.") ? DEFAULT_UNCONFIGURED_STATUS : rawStatusText || "Ready to sync.";
    const statusLevel = s.statusLevel === "success" || s.statusLevel === "warning" || s.statusLevel === "error" ? s.statusLevel : "info";
    const lastSummary = s.lastSummary || "";
    const warnings = Array.isArray(s.warnings) ? s.warnings : [];
    const errors = Array.isArray(s.errors) ? s.errors : [];
    const recentBooks = Array.isArray(s.recentBooks) ? s.recentBooks : [];
    const syncHistory = Array.isArray(s.syncHistory) ? s.syncHistory : [];
    const showResetTombstonesBtn = s.skipDeletedEntries === true;
    const spinnerHtml = busy ? `<span class="lrs-spinner" aria-hidden="true"></span>` : "";
    const cancelBtn = busy && !hasPreview ? `<button type="button" class="lrs-btn lrs-btn-cancel" id="lrs-cancel-btn">Cancel</button>` : "";
    const resetTombstonesBtn = showResetTombstonesBtn ? `<button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-reset-tombstones-btn" title="Clears deleted-note memory so notes you deleted in Logseq can be re-imported on the next sync." ${busy ? "disabled" : ""}>Forget deleted notes</button>` : "";
    const mainControlsHtml = hasPreview ? renderPreviewCard(s.preview, s, busy) : `
        ${renderTabs(activeTab, configuredRemotes, busy)}
        ${renderQuickSetupDrawer(s, remoteAdapters)}
        ${renderFilesTabPanel(s, fileAdapters, activeTab, busy)}
        ${renderServerTabPanel(s, remoteAdapters, configuredRemotes, activeTab, busy, showQuickSetup)}
        ${cancelBtn}
      `;
    return `
    <div class="lrs-backdrop" id="lrs-backdrop"></div>
    <div class="lrs-panel" id="lrs-panel" role="dialog" aria-modal="true" aria-labelledby="lrs-title">
      <div class="lrs-header">
        <h2 class="lrs-title" id="lrs-title">Reading Sync</h2>
        <button type="button" class="lrs-close" id="lrs-close-btn" title="Close" aria-label="Close">\u2715</button>
      </div>

      <div class="lrs-body">
        ${mainControlsHtml}

        <div class="lrs-status" id="lrs-status" data-level="${escapeHtml(statusLevel)}" role="status">
          ${spinnerHtml}<span id="lrs-status-text">${escapeHtml(statusText)}</span>
        </div>
        <div class="lrs-summary" id="lrs-summary" ${lastSummary ? "" : 'style="display:none"'}>
          ${escapeHtml(lastSummary)}
        </div>

        ${renderWarnings(warnings)}
        ${renderErrors(errors)}
        ${renderIgnoredBooks(s, busy)}
        ${renderRecentBooks(recentBooks)}
        ${renderSyncHistory(syncHistory)}

        <div class="lrs-footer">
          ${resetTombstonesBtn}
          <button type="button" class="lrs-btn lrs-btn-subtle" id="lrs-settings-btn">
            Settings
          </button>
        </div>
      </div>

      ${renderHiddenFileInputs(fileAdapters, selectedFileSource)}
    </div>
  `;
  }
  function getHostStyles() {
    return `
    .lrs-toolbar-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 6px;
      color: var(--ls-primary-text-color);
      opacity: 0.85;
      cursor: pointer;
    }
    .lrs-toolbar-btn:hover {
      opacity: 1;
      background: var(--ls-tertiary-background-color, rgba(128, 128, 128, 0.15));
    }
  `;
  }
  function getIframeStyles() {
    return `
    html {
      color-scheme: dark;
    }
    html[data-theme="light"] {
      color-scheme: light;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: transparent;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .lrs-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    .lrs-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.12);
    }
    .lrs-panel {
      --lrs-bg: #1c222d;
      --lrs-surface: #252d3b;
      --lrs-surface-hover: #2f394a;
      --lrs-fg: #e5e7eb;
      --lrs-fg-muted: #b0b8c5;
      --lrs-border: #374151;
      --lrs-btn-bg: #2a3344;
      --lrs-btn-hover-bg: #354055;
      --lrs-btn-primary-hover-bg: #1d4ed8;
      --lrs-btn-border: #4b5563;
      --lrs-input-bg: #141922;
      --lrs-tab-track: #141922;
      --lrs-tab-active-bg: #2a3344;
      --lrs-dot-ok: #22c55e;
      --lrs-dot-warn: #f59e0b;
      --lrs-dropzone-bg: rgba(59, 130, 246, 0.05);
      --lrs-dropzone-active-bg: rgba(59, 130, 246, 0.16);
      --lrs-dropzone-active-border: #60a5fa;
      --lrs-sample-bg: rgba(128, 128, 128, 0.09);
      --lrs-shadow: 0 14px 36px rgba(0, 0, 0, 0.42);
      --lrs-info-bg: rgba(59, 130, 246, 0.14);
      --lrs-info-border: rgba(96, 165, 250, 0.45);
      --lrs-info-fg: #bfdbfe;
      --lrs-success-bg: rgba(34, 197, 94, 0.14);
      --lrs-success-border: rgba(74, 222, 128, 0.45);
      --lrs-success-fg: #bbf7d0;
      --lrs-warning-bg: rgba(245, 158, 11, 0.16);
      --lrs-warning-border: rgba(251, 191, 36, 0.5);
      --lrs-warning-fg: #fde68a;
      --lrs-error-bg: rgba(239, 68, 68, 0.16);
      --lrs-error-border: rgba(248, 113, 113, 0.5);
      --lrs-error-fg: #fecaca;

      position: fixed;
      top: 52px;
      right: 18px;
      width: 380px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 72px);
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      padding: 14px;
      border-radius: 10px;
      background: var(--lrs-bg);
      color: var(--lrs-fg);
      border: 1px solid var(--lrs-border);
      box-shadow: var(--lrs-shadow);
      font-size: 13px;
      line-height: 1.45;
      z-index: 2;
    }
    html[data-theme="light"] .lrs-panel {
      --lrs-bg: #ffffff;
      --lrs-surface: #f8fafc;
      --lrs-surface-hover: #eef2f6;
      --lrs-fg: #1f2937;
      --lrs-fg-muted: #4b5563;
      --lrs-border: #d1d5db;
      --lrs-btn-bg: #f3f4f6;
      --lrs-btn-hover-bg: #e5e7eb;
      --lrs-btn-primary-hover-bg: #1d4ed8;
      --lrs-btn-border: #cbd5e1;
      --lrs-input-bg: #ffffff;
      --lrs-tab-track: #eef2f6;
      --lrs-tab-active-bg: #ffffff;
      --lrs-dot-ok: #16a34a;
      --lrs-dot-warn: #d97706;
      --lrs-dropzone-bg: #f8fafc;
      --lrs-dropzone-active-bg: #eff6ff;
      --lrs-dropzone-active-border: #2563eb;
      --lrs-sample-bg: #f1f5f9;
      --lrs-shadow: 0 14px 36px rgba(15, 23, 42, 0.18);
      --lrs-info-bg: #eff6ff;
      --lrs-info-border: #93c5fd;
      --lrs-info-fg: #1e40af;
      --lrs-success-bg: #f0fdf4;
      --lrs-success-border: #86efac;
      --lrs-success-fg: #166534;
      --lrs-warning-bg: #fffbeb;
      --lrs-warning-border: #fcd34d;
      --lrs-warning-fg: #92400e;
      --lrs-error-bg: #fef2f2;
      --lrs-error-border: #fca5a5;
      --lrs-error-fg: #991b1b;
    }
    .lrs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 10px;
      flex-shrink: 0;
    }
    .lrs-title {
      margin: 0;
      font-weight: 600;
      font-size: 14.5px;
    }
    .lrs-close {
      background: transparent;
      border: none;
      color: inherit;
      opacity: 0.75;
      cursor: pointer;
      font-size: 14px;
      padding: 2px 6px;
      border-radius: 5px;
    }
    .lrs-close:hover {
      opacity: 1;
      background: var(--lrs-surface-hover);
    }
    .lrs-tab:focus-visible,
    .lrs-btn:focus-visible,
    .lrs-close:focus-visible,
    .lrs-book-item:focus-visible,
    .lrs-preview-dismiss:focus-visible,
    .lrs-preview-ignore-btn:focus-visible,
    .lrs-link-btn:focus-visible,
    select:focus-visible,
    input:focus-visible,
    input[type="checkbox"]:focus-visible,
    summary:focus-visible {
      outline: 2px solid #2563eb;
      outline-offset: 2px;
    }
    .lrs-body {
      display: flex;
      flex-direction: column;
      gap: 9px;
      overflow-y: auto;
      padding-right: 1px;
    }
    .lrs-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      padding: 3px;
      border-radius: 9px;
      background: var(--lrs-tab-track);
      border: 1px solid var(--lrs-border);
    }
    .lrs-tab {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--lrs-fg-muted);
      cursor: pointer;
      font-family: inherit;
      text-align: center;
    }
    .lrs-tab:hover:not(:disabled):not(.lrs-tab-active) {
      color: var(--lrs-fg);
      background: var(--lrs-surface-hover);
    }
    .lrs-tab:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-tab-active {
      background: var(--lrs-tab-active-bg);
      color: var(--lrs-fg);
      border-color: var(--lrs-border);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
    }
    .lrs-tab-label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.25;
    }
    .lrs-tab-sub {
      font-size: 10.5px;
      line-height: 1.2;
      opacity: 0.85;
    }
    .lrs-tab-dot,
    .lrs-status-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 999px;
      flex-shrink: 0;
      background: var(--lrs-dot-ok);
    }
    .lrs-status-dot-warn {
      background: var(--lrs-dot-warn);
    }
    .lrs-tabpanel {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .lrs-tabpanel[hidden] {
      display: none;
    }
    .lrs-tab-intro {
      margin: 0;
      font-size: 12.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.4;
    }
    .lrs-file-actions {
      display: grid;
      grid-template-columns: 1.3fr 1fr;
      gap: 6px;
    }
    .lrs-dropzone {
      padding: 12px 10px;
      border-radius: 8px;
      border: 1.5px dashed var(--lrs-btn-border);
      background: var(--lrs-dropzone-bg);
      color: var(--lrs-fg-muted);
      font-size: 12px;
      text-align: center;
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .lrs-dropzone-active {
      background: var(--lrs-dropzone-active-bg);
      border-color: var(--lrs-dropzone-active-border);
      color: var(--lrs-info-fg);
    }
    .lrs-autosync-pill {
      align-self: flex-start;
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
    }
    .lrs-server-card,
    .lrs-connect-card {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .lrs-server-card-header {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .lrs-server-card-title-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .lrs-server-card-name,
    .lrs-connect-card-title {
      font-weight: 600;
      font-size: 13px;
    }
    .lrs-server-card-sub {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-server-card-meta {
      word-break: break-word;
    }
    .lrs-server-auth-pill {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 11px;
      border: 1px solid var(--lrs-border);
      background: rgba(128, 128, 128, 0.1);
      color: var(--lrs-fg-muted);
    }
    .lrs-server-auth-pill-warn {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-stability-pill {
      display: inline-block;
      margin-left: auto;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.02em;
      border: 1px solid var(--lrs-border);
      background: rgba(128, 128, 128, 0.12);
      color: var(--lrs-fg-muted);
      cursor: help;
    }
    .lrs-stability-pill-beta {
      border-color: var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
    }
    .lrs-stability-pill-unofficial {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-server-expired {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      font-size: 12px;
    }
    .lrs-server-card-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 5px;
    }
    .lrs-server-card-extra {
      display: flex;
      gap: 5px;
    }
    .lrs-server-resync-btn {
      font-size: 11.5px;
      padding: 5px 8px;
    }
    .lrs-drawer {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
    }
    .lrs-setup-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 0;
    }
    .lrs-drawer-title {
      font-weight: 600;
      font-size: 13px;
    }
    .lrs-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .lrs-field-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--lrs-fg-muted);
    }
    .lrs-field-help {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.3;
    }
    .lrs-checkbox-row {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      color: var(--lrs-fg);
      cursor: pointer;
    }
    .lrs-input {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-btn-border);
      background: var(--lrs-input-bg);
      color: var(--lrs-fg);
      font-size: 12.5px;
      font-family: inherit;
    }
    .lrs-input:focus {
      outline: 2px solid #2563eb;
      outline-offset: -1px;
    }
    .lrs-select {
      cursor: pointer;
      appearance: auto;
    }
    .lrs-select:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-drawer-note {
      font-size: 12px;
      color: var(--lrs-fg-muted);
      line-height: 1.35;
    }
    .lrs-drawer-error {
      font-size: 12.5px;
      color: var(--lrs-error-fg);
      background: var(--lrs-error-bg);
      border: 1px solid var(--lrs-error-border);
      border-radius: 6px;
      padding: 6px 8px;
    }
    .lrs-drawer-actions {
      display: flex;
      gap: 6px;
    }
    .lrs-btn {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border-radius: 7px;
      border: 1px solid var(--lrs-btn-border);
      background: var(--lrs-btn-bg);
      color: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      text-align: center;
    }
    .lrs-btn:hover:not(:disabled) {
      background: var(--lrs-btn-hover-bg);
    }
    .lrs-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-btn-primary {
      background: #2563eb;
      border-color: #1d4ed8;
      color: #ffffff;
    }
    .lrs-btn-primary:hover:not(:disabled) {
      background: var(--lrs-btn-primary-hover-bg);
    }
    .lrs-btn-warn {
      background: var(--lrs-warning-bg);
      border-color: var(--lrs-warning-border);
      color: var(--lrs-warning-fg);
    }
    .lrs-btn-warn:hover:not(:disabled) {
      border-color: var(--lrs-warning-fg);
    }
    .lrs-btn-cancel {
      background: var(--lrs-error-bg);
      border-color: var(--lrs-error-border);
      color: var(--lrs-error-fg);
    }
    .lrs-btn-cancel:hover:not(:disabled) {
      background: var(--lrs-error-bg);
      border-color: var(--lrs-error-fg);
    }
    .lrs-btn-subtle {
      background: transparent;
    }
    .lrs-btn-subtle:hover:not(:disabled) {
      background: var(--lrs-surface-hover);
    }
    .lrs-status {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12.5px;
      line-height: 1.4;
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      word-break: break-word;
    }
    .lrs-status[data-level="success"] {
      border-color: var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
    }
    .lrs-status[data-level="warning"] {
      border-color: var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
    }
    .lrs-status[data-level="error"] {
      border-color: var(--lrs-error-border);
      background: var(--lrs-error-bg);
      color: var(--lrs-error-fg);
    }
    .lrs-spinner {
      width: 13px;
      height: 13px;
      border-radius: 999px;
      border: 2px solid currentColor;
      border-right-color: transparent;
      flex-shrink: 0;
      animation: lrs-spin 0.75s linear infinite;
    }
    @keyframes lrs-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .lrs-spinner {
        animation: none;
        border-right-color: currentColor;
        opacity: 0.65;
      }
      .lrs-dropzone {
        transition: none;
      }
    }
    .lrs-summary {
      font-size: 12.5px;
      color: var(--lrs-fg-muted);
      line-height: 1.4;
      word-break: break-word;
    }
    .lrs-warnings {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-warning-border);
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      font-size: 12.5px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-warnings summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-warning-list {
      margin: 6px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-error-single,
    .lrs-errors {
      padding: 7px 9px;
      border-radius: 7px;
      border: 1px solid var(--lrs-error-border);
      background: var(--lrs-error-bg);
      color: var(--lrs-error-fg);
      font-size: 12.5px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-errors summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-error-list {
      margin: 6px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-preview {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .lrs-preview-banner {
      padding: 6px 9px;
      border-radius: 6px;
      border: 1px solid var(--lrs-info-border);
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      font-size: 12px;
      font-weight: 600;
      text-align: center;
    }
    .lrs-preview-context {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
      word-break: break-word;
    }
    .lrs-preview-totals {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--lrs-fg);
      line-height: 1.35;
    }
    .lrs-preview-empty {
      padding: 7px 9px;
      border-radius: 6px;
      border: 1px solid var(--lrs-success-border);
      background: var(--lrs-success-bg);
      color: var(--lrs-success-fg);
      font-size: 12px;
      line-height: 1.35;
    }
    .lrs-schema-details {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-schema-details summary {
      cursor: pointer;
      font-weight: 500;
    }
    .lrs-schema-details .lrs-badges {
      margin-top: 5px;
    }
    .lrs-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .lrs-badge {
      display: inline-block;
      font-size: 11.5px;
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid transparent;
    }
    .lrs-badge-ok {
      background: var(--lrs-success-bg);
      border-color: var(--lrs-success-border);
      color: var(--lrs-success-fg);
    }
    .lrs-badge-warn {
      background: var(--lrs-warning-bg);
      border-color: var(--lrs-warning-border);
      color: var(--lrs-warning-fg);
    }
    .lrs-preview-samples {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .lrs-preview-samples-label {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-sample-card {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--lrs-border);
      background: var(--lrs-sample-bg);
      font-size: 12px;
      word-break: break-word;
    }
    .lrs-sample-header {
      display: flex;
      align-items: center;
      gap: 4px;
      font-weight: 600;
      font-size: 11.5px;
    }
    .lrs-sample-book {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .lrs-sample-parent {
      color: var(--lrs-fg);
      line-height: 1.35;
    }
    .lrs-sample-child {
      margin-left: 10px;
      padding-left: 8px;
      border-left: 2px solid var(--lrs-border);
      color: var(--lrs-fg-muted);
      font-size: 11.5px;
      line-height: 1.35;
    }
    .lrs-preview-select-all-row {
      font-weight: 500;
      color: var(--lrs-fg-muted);
      padding: 0 2px;
    }
    .lrs-preview-filter {
      padding: 5px 8px;
      font-size: 12px;
    }
    .lrs-preview-list {
      margin: 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 5px;
      max-height: 200px;
      overflow-y: auto;
    }
    .lrs-preview-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 12.5px;
      padding: 5px 6px;
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
    }
    .lrs-preview-row-top {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .lrs-checkbox,
    .lrs-preview-checkbox {
      margin: 0;
      flex-shrink: 0;
      cursor: pointer;
      accent-color: #2563eb;
    }
    .lrs-checkbox:disabled,
    .lrs-preview-checkbox:disabled {
      cursor: wait;
    }
    .lrs-preview-book {
      font-weight: 500;
      word-break: break-word;
      flex: 1 1 auto;
      min-width: 0;
    }
    .lrs-preview-ignore-btn {
      margin-left: auto;
      flex-shrink: 0;
      background: transparent;
      border: 1px solid transparent;
      color: var(--lrs-fg-muted);
      font-size: 11px;
      font-weight: 500;
      padding: 1px 5px;
      border-radius: 4px;
      cursor: pointer;
    }
    .lrs-preview-ignore-btn:hover:not(:disabled) {
      color: var(--lrs-fg);
      border-color: var(--lrs-btn-border);
      background: var(--lrs-surface-hover);
    }
    .lrs-preview-ignore-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-preview-counts {
      font-size: 12px;
      color: var(--lrs-fg-muted);
    }
    .lrs-preview-footer {
      display: grid;
      grid-template-columns: 1fr 1.35fr;
      gap: 6px;
      padding-top: 4px;
      border-top: 1px solid var(--lrs-border);
    }
    .lrs-preview-footer .lrs-btn:only-child {
      grid-column: 1 / -1;
    }
    .lrs-preview-dismiss {
      background: transparent;
      border: none;
      color: var(--lrs-fg-muted);
      cursor: pointer;
      font-size: 12.5px;
      padding: 1px 5px;
      border-radius: 4px;
    }
    .lrs-preview-dismiss:hover {
      color: var(--lrs-fg);
      background: var(--lrs-surface-hover);
    }
    .lrs-ignored-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--lrs-fg-muted);
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 6px;
      padding: 5px 8px;
    }
    .lrs-link-btn {
      background: transparent;
      border: none;
      padding: 0;
      color: var(--lrs-info-fg);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      text-decoration: none;
    }
    .lrs-link-btn:hover:not(:disabled) {
      text-decoration: underline;
    }
    .lrs-link-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .lrs-pill,
    .lrs-pill-new {
      display: inline-block;
      font-size: 11px;
      font-weight: 500;
      padding: 0 5px;
      border-radius: 4px;
      margin-left: 4px;
      vertical-align: middle;
    }
    .lrs-pill-new {
      background: var(--lrs-info-bg);
      color: var(--lrs-info-fg);
      border: 1px solid var(--lrs-info-border);
    }
    .lrs-pill-muted {
      background: rgba(128, 128, 128, 0.14);
      color: var(--lrs-fg-muted);
      border: 1px solid var(--lrs-border);
    }
    .lrs-pill-warn {
      background: var(--lrs-warning-bg);
      color: var(--lrs-warning-fg);
      border: 1px solid var(--lrs-warning-border);
    }
    .lrs-section {
      display: flex;
      flex-direction: column;
      gap: 5px;
      border-top: 1px solid var(--lrs-border);
      padding-top: 9px;
    }
    .lrs-section-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-book-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-book-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: var(--lrs-surface);
      color: var(--lrs-fg);
      font-size: 12.5px;
      cursor: pointer;
      text-align: left;
    }
    .lrs-book-item:hover {
      border-color: var(--lrs-btn-border);
      background: var(--lrs-surface-hover);
    }
    .lrs-book-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .lrs-book-meta {
      flex-shrink: 0;
      font-size: 12px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history {
      background: var(--lrs-surface);
      border: 1px solid var(--lrs-border);
      border-radius: 8px;
      padding: 7px 9px;
      font-size: 12px;
      color: var(--lrs-fg);
    }
    .lrs-history summary {
      cursor: pointer;
      font-weight: 600;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-list {
      margin: 6px 0 0;
      padding: 0;
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 140px;
      overflow-y: auto;
    }
    .lrs-history-item {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding: 4px 6px;
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
      word-break: break-word;
    }
    .lrs-history-item-title {
      font-weight: 500;
    }
    .lrs-history-item-meta {
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-item-error .lrs-history-item-meta {
      color: var(--lrs-error-fg);
    }
    .lrs-history-manifest {
      margin-top: 3px;
      font-size: 11.5px;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-manifest summary {
      cursor: pointer;
      font-weight: 500;
      color: var(--lrs-fg-muted);
    }
    .lrs-history-manifest-summary,
    .lrs-history-manifest-text {
      margin-top: 3px;
      line-height: 1.35;
      word-break: break-word;
    }
    .lrs-history-manifest-list {
      margin: 3px 0 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .lrs-helper {
      font-size: 12px;
      color: var(--lrs-fg-muted);
      line-height: 1.35;
      padding: 0 2px;
    }
    .lrs-footer {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      border-top: 1px solid var(--lrs-border);
      padding-top: 8px;
    }
    .lrs-footer .lrs-btn {
      flex: 1 1 calc(50% - 3px);
      width: auto;
      min-width: 120px;
    }
  `;
  }
  var ui_default = {
    UI_KEY,
    DEFAULT_PERSIST_TRUST_NOTE: DEFAULT_PERSIST_TRUST_NOTE2,
    escapeHtml,
    trustedHtml,
    html,
    formatAutoImportGuide,
    formatPreviewImpactSummary,
    computePreviewTotals,
    renderPanelHtml,
    getHostStyles,
    getIframeStyles,
    getStyles: getHostStyles
  };

  // src/runtime/constants.js
  var MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;
  var MAX_IMPORT_BATCH_BYTES = 50 * 1024 * 1024;
  var MIN_AUTO_SYNC_MINUTES = 1;
  var MAX_AUTO_SYNC_MINUTES = 10080;
  var MAX_BACKOFF_MULTIPLIER = 8;
  var STARTUP_JITTER_MIN_MS = 8e3;
  var STARTUP_JITTER_MAX_MS = 15e3;
  var SETTINGS_DEBOUNCE_MS = 500;
  var STORAGE_KEY_PREFIX = "logseq-reading-sync:state:";
  var TOMBSTONES_KEY_PREFIX = "logseq-reading-sync:tombstones:v1:";
  var ACTIVE_TAB_STORAGE_KEY = "logseq-reading-sync:ui:v1:activeTab";
  var SESSION_ONLY_TRUST_NOTE2 = "Session-only: nothing is saved to disk. You'll sign in again after restarting Logseq.";
  var DEFAULT_PERSIST_TRUST_NOTE3 = auth_store_default && auth_store_default.DEFAULT_PERSIST_TRUST_NOTE || "Your credentials are never written to Logseq Settings. Session tokens are stored locally in plaintext browser storage (localStorage) in Logseq's local Electron profile on this computer (outside your synced graph folder).";
  var AUTO_DETECT_ORDER = [
    "kindle",
    "koreader",
    "kobo",
    "readest",
    "moonreader",
    "libby",
    "generic-json",
    "readwise-csv"
  ];
  var NON_HIGHLIGHT_EXTENSIONS = /* @__PURE__ */ new Set([
    ".epub",
    ".pdf",
    ".mobi",
    ".azw3",
    ".azw",
    ".fb2",
    ".cbz",
    ".cbr",
    ".jpg",
    ".jpeg",
    ".png",
    ".gif",
    ".svg",
    ".webp",
    ".css",
    ".js",
    ".ttf",
    ".otf",
    ".woff",
    ".woff2",
    ".opf",
    ".ncx",
    ".ds_store",
    ".zip",
    ".mp3",
    ".m4b"
  ]);
  var MAX_TOMBSTONES = 1e5;
  var MAX_HISTORY_ENTRIES = 10;
  var MAX_MANIFEST_BOOKS = 20;
  var MAX_CREATED_BLOCKS2 = 500;
  var UNIFIED_DEFAULT_ACCEPT = ".txt,.html,.htm,.csv,.json,.jsonld,.lua,.annot,.xml,.md,.markdown,.mrexpt";
  var SECRET_FIELD_KEY_RE = /password|token|apikey|api_key|clientsecret|client_secret|secret/i;
  var STARTER_QUERIES = [
    ";; === Logseq Database (DB) Graph Queries ===",
    ";; Reading Sync \u2014 All Synced Books (Logseq DB)",
    "{{query (page-tags #Book)}}",
    "",
    ";; Reading Sync \u2014 All Synced Quotes (Logseq DB, when using #Quote style)",
    "{{query (and #Quote (property :Source))}}",
    "",
    ";; Reading Sync \u2014 Synced Books via Datalog (Logseq DB)",
    "#+BEGIN_QUERY",
    '{:title "All Synced Books (Logseq DB)"',
    " :query [:find (pull ?p [*])",
    "         :where",
    "         [?p :block/tags ?t]",
    '         [?t :block/title "Book"]]}',
    "#+END_QUERY",
    "",
    ";; === Logseq Markdown Graph Queries ===",
    ";; Reading Sync \u2014 All Synced Books (Logseq Markdown)",
    '{{query (page-property :tags "Book")}}',
    "",
    ";; Reading Sync \u2014 Recent Synced Highlights (Markdown & Datalog)",
    "#+BEGIN_QUERY",
    '{:title "Recent Reading Sync Highlights"',
    " :query [:find (pull ?b [*])",
    "         :where",
    "         [?b :block/properties ?p]",
    "         [(get ?p :reading-sync-id)]",
    '         [(get ?p :reading-sync-role "") ?role]',
    '         [(not= ?role "synced-child")]]',
    " :result-transform (fn [result] (take 25 (reverse result)))}",
    "#+END_QUERY",
    "",
    ";; Reading Sync \u2014 Unreviewed Highlights (Markdown, with Processed? property enabled)",
    "#+BEGIN_QUERY",
    '{:title "Unreviewed Highlights"',
    " :query [:find (pull ?b [*])",
    "         :where",
    "         [?b :block/properties ?p]",
    "         [(get ?p :reading-sync-id)]",
    '         [(get ?p :reading-sync-role "") ?role]',
    '         [(not= ?role "synced-child")]',
    "         [(get ?p :processed? false) ?done]",
    "         [(not= ?done true)]]}",
    "#+END_QUERY"
  ].join("\n");
  function getSafeLocalStorage() {
    try {
      if (typeof globalThis === "undefined") return null;
      const isNode = typeof process !== "undefined" && process && process.versions && Boolean(process.versions.node);
      const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      if (!desc) return null;
      if (isNode && typeof desc.get === "function" && !("value" in desc)) {
        const hasFileFlag = Array.isArray(process.execArgv) && process.execArgv.some((a) => String(a).startsWith("--localstorage-file"));
        if (!hasFileFlag) return null;
      }
      const ls = "value" in desc ? desc.value : globalThis.localStorage;
      if (!ls || typeof ls.getItem !== "function" || typeof ls.setItem !== "function") {
        return null;
      }
      return ls;
    } catch (_) {
      return null;
    }
  }
  function getUtf8ByteLength(str) {
    const value = String(str || "");
    if (typeof TextEncoder === "function") {
      return new TextEncoder().encode(value).length;
    }
    if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
      return Buffer.byteLength(value, "utf8");
    }
    return value.length;
  }
  function createAbortControllerSafe() {
    if (typeof AbortController === "function") {
      return new AbortController();
    }
    return null;
  }
  function isAbortError3(err) {
    return Boolean(err && err.name === "AbortError");
  }
  function isSessionExpiredError(err) {
    return Boolean(err && (err.code === "SESSION_EXPIRED" || err.sessionExpired === true));
  }
  function normalizeBookId(raw) {
    return String(raw == null ? "" : raw).trim();
  }
  function normalizeIsbnValue(raw) {
    if (model_default && typeof model_default.normalizeIsbn13 === "function") {
      const normalized = model_default.normalizeIsbn13(raw);
      if (normalized) return normalized;
    }
    return String(raw == null ? "" : raw).replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
  }
  function unwrapPropValue(val, depth = 0) {
    if (val === void 0 || val === null || depth > 5) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val === "number" || typeof val === "boolean") return String(val);
    if (Array.isArray(val)) {
      for (const item of val) {
        const s = unwrapPropValue(item, depth + 1);
        if (s) return s;
      }
      return "";
    }
    if (typeof val === "object") {
      for (const field of ["title", "block/title", "value", "content", "name", "block/name"]) {
        if (val[field] !== void 0 && val[field] !== null) {
          const s = unwrapPropValue(val[field], depth + 1);
          if (s) return s;
        }
      }
    }
    return "";
  }
  function normalizePropSuffix(raw) {
    const stripped = String(raw == null ? "" : raw).replace(/^:+/, "").trim();
    const slashIdx = stripped.lastIndexOf("/");
    const tail = slashIdx !== -1 ? stripped.slice(slashIdx + 1) : stripped;
    return tail.replace(/[-_\s]+/g, "").toLowerCase();
  }
  function findPagePropValue(pageProps, candidateNames) {
    if (!pageProps || typeof pageProps !== "object") return "";
    const targets = new Set(
      (candidateNames || []).map((n) => normalizePropSuffix(n)).filter(Boolean)
    );
    for (const name of candidateNames || []) {
      if (!name) continue;
      if (Object.prototype.hasOwnProperty.call(pageProps, name)) {
        const val = unwrapPropValue(pageProps[name]);
        if (val) return val;
      }
    }
    for (const [k, v] of Object.entries(pageProps)) {
      if (targets.has(normalizePropSuffix(k))) {
        const val = unwrapPropValue(v);
        if (val) return val;
      }
    }
    return "";
  }
  function formatBookTitlesHint(books, maxTitles = 3) {
    if (!Array.isArray(books) || books.length === 0) return "";
    const changed = books.filter((b) => (Number(b.added) || 0) > 0 || (Number(b.updated) || 0) > 0);
    const source = changed.length > 0 ? changed : books;
    const titles = source.map((b) => String(b.title || b.pageName || "").trim()).filter(Boolean);
    if (titles.length === 0) return "";
    const shown = titles.slice(0, maxTitles);
    const remaining = titles.length - shown.length;
    return remaining > 0 ? `${shown.join(", ")} +${remaining} more` : shown.join(", ");
  }
  function getOrderedFileAdapters2(registry) {
    const files = registry && typeof registry.getFileAdapters === "function" ? registry.getFileAdapters() : [];
    const rank = (adapter15) => {
      if (!adapter15 || !adapter15.id) return 500;
      if (adapter15.id === "readwise-csv") return 1e3;
      if (adapter15.id === "libby") return 900;
      const idx = AUTO_DETECT_ORDER.indexOf(adapter15.id);
      return idx !== -1 ? idx : 500;
    };
    return files.slice().sort((a, b) => rank(a) - rank(b));
  }
  function appendAll(target, source) {
    if (!Array.isArray(target) || !Array.isArray(source)) return;
    for (let i = 0; i < source.length; i++) {
      target.push(source[i]);
    }
  }
  function safeLogError(prefix, err) {
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error(prefix, redactError(err));
    }
  }
  function safeLogWarn(prefix, err) {
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(prefix, redactError(err));
    }
  }
  function formatErrorWithCorsHint(err, url) {
    const rawMsg = err && err.message ? String(err.message) : String(err || "");
    if (!url || /cors|cross-origin/i.test(rawMsg)) {
      return rawMsg;
    }
    const hint = detectCorsError(err, url);
    if (!hint) return rawMsg;
    return rawMsg ? `${rawMsg} ${hint}` : hint;
  }
  function formatStats(label, stats) {
    const parts = [
      `${stats.added} added`,
      `${stats.updated} updated`,
      `${stats.unchanged} unchanged`
    ];
    if (stats.skippedLocalEdit > 0) {
      parts.push(`${stats.skippedLocalEdit} local edits kept`);
    }
    if (stats.skippedDeleted > 0) {
      parts.push(`${stats.skippedDeleted} deleted notes skipped`);
    }
    const base = `${label}: ${parts.join(", ")}`;
    return stats.errors && stats.errors.length > 0 ? `${base} (${stats.errors.length} error${stats.errors.length === 1 ? "" : "s"})` : base;
  }

  // src/runtime/settings-schema.js
  var FALLBACK_CONNECTION_SCHEMA = [
    {
      key: "grimmoryEnabled",
      type: "boolean",
      default: false,
      title: "Enable Grimmory sync",
      description: "When enabled, Grimmory highlights and notes are synced automatically and on demand."
    },
    {
      key: "grimmoryUrl",
      type: "string",
      default: "",
      title: "Grimmory server URL",
      description: "The web address of your Grimmory library (e.g., https://books.example.com)."
    },
    {
      key: "grimmoryUsername",
      type: "string",
      default: "",
      title: "Grimmory username",
      description: "The username you use to sign in to Grimmory in a web browser (not your OPDS e-reader download login)."
    },
    {
      key: "grimmoryIncludeBookmarks",
      type: "boolean",
      default: false,
      title: "Include bookmarks from Grimmory",
      description: "When enabled, plain bookmarks are also synced alongside highlights and notes."
    },
    {
      key: "grimmoryIncludeBookNotes",
      type: "boolean",
      default: false,
      title: "Include general book notes from Grimmory",
      description: "When enabled, also syncs book-level notebook entries alongside highlights and reading notes."
    }
  ];
  var ADVANCED_SETTING_KEYS = /* @__PURE__ */ new Set([
    "targetGraph",
    "allowInsecureHttp",
    "bookPageTitleTemplate",
    "pageTitleCollisionPolicy",
    "collisionSuffix",
    "includeSourceLink",
    "syncSectionHeading",
    "insertAt",
    "processedProperty",
    "colorTagMap"
  ]);
  function buildAutoSyncSafetySchema() {
    return [
      {
        key: "autoSyncSafetyHeading",
        type: "heading",
        title: "Automatic Sync & Safety (Library Servers Only)",
        default: null,
        description: "Background auto-sync applies only to connected Library Servers. Offline file imports are always manual and previewed first."
      },
      {
        key: "autoSyncOnStartup",
        type: "boolean",
        default: false,
        title: "Auto-sync on Logseq startup",
        description: "Runs a quiet sync 8\u201315 seconds after Logseq opens. Off by default until you complete your first manual sync."
      },
      {
        key: "autoSyncIntervalMinutes",
        type: "number",
        default: 0,
        title: "Auto-sync interval (minutes)",
        description: "How often to check remote sources in the background (up to 1 week / 10,080 minutes). Set to 0 to turn off."
      },
      {
        key: "targetGraph",
        type: "string",
        default: "",
        title: "Target graph for auto-sync (optional)",
        description: "When set, automatic background sync runs only while this graph name is open. Manual sync still works in any graph."
      },
      {
        key: "updateEditedEntries",
        type: "boolean",
        default: true,
        title: "Update entries edited in your reader",
        description: "Updates previously synced highlights and notes if you edit them in your reader and have not edited them in Logseq."
      },
      {
        key: "skipDeletedEntries",
        type: "boolean",
        default: true,
        title: "Don't re-import notes you delete in Logseq",
        description: "Remembers notes that have already been synced so deleting one in Logseq won't bring it back on the next sync."
      },
      {
        key: "allowInsecureHttp",
        type: "boolean",
        default: false,
        title: "Allow insecure HTTP connections",
        description: "Allow connecting to http:// servers outside this computer (like on your home Wi-Fi). Warning: your password and highlights travel unencrypted and can be intercepted on the network. Use https:// whenever possible."
      }
    ];
  }
  function buildNoteLayoutSchema() {
    return [
      {
        key: "noteLayoutHeading",
        type: "heading",
        title: "Note Layout & Organization",
        default: null,
        description: "Control how book pages are named and how your highlights and notes appear on each page."
      },
      {
        key: "bookPageTitleTemplate",
        type: "string",
        default: "{{title}}",
        title: "Book page title template",
        description: "Pattern for new book page names. Supports {{title}}, {{author}}, {{year}}, and {{source}} (for example, '{{title}} (Book)' or 'Reading/{{title}}'). In Logseq Database graphs, do not use your Book tag name as a folder prefix (avoid 'Book/{{title}}' when Book tag is 'Book')."
      },
      {
        key: "pageTitleCollisionPolicy",
        type: "enum",
        default: "disambiguate",
        enumChoices: ["disambiguate", "attach", "namespace"],
        enumPicker: "select",
        title: "When a book shares a name with an existing note page",
        description: "Choose what happens if a book title matches a non-book page like 'Flow'. 'disambiguate' creates a separate book page (e.g., 'Flow (Book)'). 'attach' adds highlights to the existing page. 'namespace' creates a namespaced page ('Reading/Flow' or 'Books/Flow'; avoid matching your Book tag name in Database graphs)."
      },
      {
        key: "collisionSuffix",
        type: "string",
        default: "Book",
        title: "Extra label for duplicate book names",
        description: "Added in parentheses when a book has the same name as an existing note page (for example, 'Book' turns 'Flow' into 'Flow (Book)')."
      },
      {
        key: "entryLayout",
        type: "enum",
        default: "note-first",
        enumChoices: ["note-first", "quote-first", "flat"],
        enumPicker: "select",
        title: "Highlight & note block layout",
        description: "'note-first' puts your note on top with the quote nested below. 'quote-first' puts the quote on top with your note nested below. 'flat' keeps both together in one block."
      },
      {
        key: "quoteStyle",
        type: "enum",
        default: "blockquote",
        enumChoices: ["blockquote", "quote-tag"],
        enumPicker: "select",
        title: "Quote formatting style",
        description: "'blockquote' prefixes quotes with '> ' so they stand out visually. 'quote-tag' creates plain blocks tagged with your #Quote tag (works in both Logseq Database and Markdown graphs)."
      },
      {
        key: "includeSourceLink",
        type: "boolean",
        default: false,
        title: "Link quotes back to the book page",
        description: "When enabled, adds a link or Source property pointing back to the book page on synced quotes."
      },
      {
        key: "syncSectionHeading",
        type: "string",
        default: "Synced Highlights",
        title: "Section heading for synced notes",
        description: "Heading block on each book page where synced highlights are placed (for example, 'Synced Highlights'). Leave blank to append directly to the bottom of the page."
      },
      {
        key: "groupByChapter",
        type: "boolean",
        default: false,
        title: "Group entries by chapter",
        description: "When enabled, adds a sub-heading for each chapter and groups highlights underneath it."
      },
      {
        key: "insertAt",
        type: "enum",
        default: "bottom",
        enumChoices: ["bottom", "top"],
        enumPicker: "select",
        title: "Insert new entries at",
        description: "Choose whether newly synced highlights appear at the bottom or top of the section."
      },
      {
        key: "onlyEntriesWithNotes",
        type: "boolean",
        default: false,
        title: "Only sync entries that have a note",
        description: "Skip highlights that don't have a written note attached."
      },
      {
        key: "processedProperty",
        type: "string",
        default: "",
        title: "Processed checkbox property (optional)",
        description: "Optional checkbox property name (for example, 'Processed?'). Once you check it on a block, future syncs leave that block alone."
      },
      {
        key: "linkNewHighlightsInJournal",
        type: "boolean",
        default: false,
        title: "Log newly synced books in today's journal",
        description: "When enabled, adds a short summary link (like '[[Meditations]] (+2 new notes)') nested under a grouped 'Reading Sync' parent block on today's journal page."
      },
      {
        key: "colorTagMap",
        type: "string",
        default: "",
        title: "Highlight color to tag mapping (optional)",
        description: "Optionally tag highlights by color using comma-separated pairs (for example, 'yellow=Reference, pink=Question')."
      },
      {
        key: "showAdvancedSettings",
        type: "boolean",
        default: false,
        title: "Show advanced settings",
        description: "Reveal optional property mappings, custom page-title templates, per-reader bookmark toggles, and network overrides."
      }
    ];
  }
  function buildPropertyMappingSchema() {
    return [
      {
        key: "propertyMappingHeading",
        type: "heading",
        title: "Logseq Property Mapping (Optional / Advanced)",
        default: null,
        description: "Most users don't need to change these. Adjust only if your graph uses different tag or property names."
      },
      {
        key: "bookTag",
        type: "string",
        default: "Book",
        title: "Book tag",
        description: "Tag applied to created or matched book pages (for example, Book or Reference)."
      },
      {
        key: "authorProperty",
        type: "string",
        default: "Author",
        title: "Author property name",
        description: "Existing property name to fill with the book's author(s)."
      },
      {
        key: "yearProperty",
        type: "string",
        default: "Year",
        title: "Year property name",
        description: "Existing property name to fill with the publication year."
      },
      {
        key: "urlProperty",
        type: "string",
        default: "External URL",
        title: "URL property name",
        description: "Existing property name to fill with the book link."
      },
      {
        key: "citationProperty",
        type: "string",
        default: "Citation",
        title: "Citation property name",
        description: "Existing property name to fill with an auto-generated citation when blank."
      },
      {
        key: "statusProperty",
        type: "string",
        default: "Status",
        title: "Status property name",
        description: "Existing property name to fill when a default book status is set."
      },
      {
        key: "defaultBookStatus",
        type: "string",
        default: "",
        title: "Default status for new books (optional)",
        description: "Leave blank to leave Status untouched on new book pages."
      },
      {
        key: "isbnProperty",
        type: "string",
        default: "",
        title: "ISBN property name (optional)",
        description: "Optional existing property name to fill with the book's ISBN-13 or ISBN-10 when available."
      },
      {
        key: "quoteTag",
        type: "string",
        default: "Quote",
        title: "Quote tag name",
        description: "Tag name used when quote formatting style is set to 'quote-tag' in a Logseq Database graph."
      },
      {
        key: "locationProperty",
        type: "string",
        default: "Location",
        title: "Location property name",
        description: "Existing property name to fill with chapter or location info on #Quote blocks."
      },
      {
        key: "sourceProperty",
        type: "string",
        default: "Source",
        title: "Source property name",
        description: "Existing property name to fill with the book page link on #Quote blocks."
      },
      {
        key: "createMissingMetadataProperties",
        type: "boolean",
        default: false,
        title: "Create missing metadata properties",
        description: "When off (recommended), only existing Database properties are filled. Turn on to create missing properties and attach them to your book tag."
      },
      {
        key: "createMissingColorTags",
        type: "boolean",
        default: false,
        title: "Create missing highlight color tags",
        description: "When off, highlight color tags in colorTagMap must already exist in your Database graph. Turn on to create missing color tags automatically."
      }
    ];
  }
  function isSecretSchemaItem(item) {
    if (!item || !item.key) return false;
    return SECRET_FIELD_KEY_RE.test(String(item.key));
  }
  function collectAdapterSchemaItems(adapters2, seenKeys, opts = {}) {
    const skipHeadings = Boolean(opts.skipHeadings);
    const normalizeFileBookmarkTitle = Boolean(opts.normalizeFileBookmarkTitle);
    const collected = [];
    for (const adapter15 of adapters2) {
      if (!adapter15 || typeof adapter15.getSettingsSchema !== "function") continue;
      let items;
      try {
        items = adapter15.getSettingsSchema();
      } catch (_) {
        items = null;
      }
      if (!Array.isArray(items)) continue;
      for (const rawItem of items) {
        if (!rawItem || !rawItem.key || seenKeys.has(rawItem.key)) continue;
        if (isSecretSchemaItem(rawItem)) continue;
        if (skipHeadings && rawItem.type === "heading") continue;
        let item = rawItem;
        if (normalizeFileBookmarkTitle && /IncludeBookmarks$/i.test(String(rawItem.key))) {
          const readerLabel = String(adapter15.name || "").replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+Import$/i, "").trim();
          if (readerLabel) {
            item = {
              ...rawItem,
              title: `Include bookmarks: ${readerLabel}`
            };
          }
        }
        seenKeys.add(item.key);
        collected.push(item);
      }
    }
    return collected;
  }
  function buildSettingsSchema(activeRegistry, opts = {}) {
    if (opts && opts.showAdvanced === false) {
      const autoSyncItems = buildAutoSyncSafetySchema().filter(
        (item) => !ADVANCED_SETTING_KEYS.has(item.key)
      );
      const noteLayoutItems = buildNoteLayoutSchema().filter(
        (item) => !ADVANCED_SETTING_KEYS.has(item.key)
      );
      return [...autoSyncItems, ...noteLayoutItems];
    }
    const seenKeys = /* @__PURE__ */ new Set();
    const remoteAdapters = activeRegistry && typeof activeRegistry.getRemoteAdapters === "function" ? activeRegistry.getRemoteAdapters() : [];
    const fileAdapters = activeRegistry && typeof activeRegistry.getFileAdapters === "function" ? activeRegistry.getFileAdapters() : [];
    const remoteSectionHeading = {
      key: "remoteConnectionsHeading",
      type: "heading",
      title: "Library Server Sync (Automatic)",
      default: null,
      description: "Non-secret preferences for connected library servers. Sign in and manage tokens from the Reading Sync toolbar panel \u2014 passwords and API keys are never stored in Logseq settings."
    };
    seenKeys.add(remoteSectionHeading.key);
    let remoteSchema = collectAdapterSchemaItems(remoteAdapters, seenKeys, { skipHeadings: true });
    if (remoteSchema.length === 0) {
      remoteSchema = [];
      for (const item of FALLBACK_CONNECTION_SCHEMA) {
        if (!seenKeys.has(item.key) && !isSecretSchemaItem(item) && item.type !== "heading") {
          seenKeys.add(item.key);
          remoteSchema.push(item);
        }
      }
    }
    const fileSectionHeading = {
      key: "fileSourcesHeading",
      type: "heading",
      title: "Offline File Imports (No Server Needed)",
      default: null,
      description: "Choose whether plain bookmarks are included when importing exported files from each reader."
    };
    seenKeys.add(fileSectionHeading.key);
    const fileSchema = collectAdapterSchemaItems(fileAdapters, seenKeys, {
      skipHeadings: true,
      normalizeFileBookmarkTitle: true
    });
    return [
      remoteSectionHeading,
      ...remoteSchema,
      fileSectionHeading,
      ...fileSchema,
      ...buildAutoSyncSafetySchema(),
      ...buildNoteLayoutSchema(),
      ...buildPropertyMappingSchema()
    ];
  }
  var SETTINGS_SCHEMA = buildSettingsSchema(registry_default);
  function isNonHighlightFileName(fileName) {
    const lower = String(fileName || "").trim().toLowerCase();
    if (!lower) return false;
    if (lower === ".ds_store" || lower.endsWith("/.ds_store") || lower.endsWith("\\.ds_store")) {
      return true;
    }
    const base = lower.split(/[\\/]/).pop() || lower;
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx === -1) return false;
    const ext = base.slice(dotIdx);
    return NON_HIGHLIGHT_EXTENSIONS.has(ext);
  }
  function filterFolderFiles(files) {
    const list = Array.from(files || []).filter(Boolean);
    const kept = [];
    let skippedCount = 0;
    for (const file of list) {
      const name = file && (file.webkitRelativePath || file.name) || "";
      if (isNonHighlightFileName(name)) {
        skippedCount++;
      } else {
        kept.push(file);
      }
    }
    return { kept, skippedCount };
  }
  function extractConnectionLabel(adapter15, settings, session) {
    if (!adapter15) return "";
    if (adapter15.id === "readwise") return "readwise.io";
    const urlProp = `${adapter15.id}Url`;
    const rawUrl = session && session.baseUrl || settings && settings[urlProp] || "";
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
      return parsed.host || trimmed;
    } catch (_) {
      return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    }
  }
  function formatConfirmActionLabel(sourceType, noteCount, bookCount) {
    const verb = sourceType === "file" ? "Import" : "Sync";
    const n = Math.max(0, Number(noteCount) || 0);
    const m = Math.max(0, Number(bookCount) || 0);
    return `${verb} ${n} ${n === 1 ? "Note" : "Notes"} (${m} ${m === 1 ? "Book" : "Books"})`;
  }
  function computeAutoSyncNotice(settings) {
    const s = settings || {};
    const minutes = Number(s.autoSyncIntervalMinutes);
    const hasInterval = Number.isFinite(minutes) && minutes > 0;
    const onStartup = s.autoSyncOnStartup === true;
    if (onStartup && hasInterval) {
      return `Background auto-sync is on (startup + every ${minutes} min)`;
    }
    if (hasInterval) {
      return `Background auto-sync is on (every ${minutes} min)`;
    }
    if (onStartup) {
      return "Startup auto-sync is on";
    }
    return "";
  }
  function buildNonSecretSettingsPatch(adapterId, values) {
    const v = values && typeof values === "object" ? values : {};
    const id = String(adapterId || "").trim();
    const patch = {};
    if (id === "grimmory") {
      patch.grimmoryEnabled = true;
      if (v.url) patch.grimmoryUrl = String(v.url);
      if (v.username) patch.grimmoryUsername = String(v.username);
    } else if (id === "readwise") {
      patch.readwiseEnabled = true;
    } else if (id === "kavita") {
      patch.kavitaEnabled = true;
      if (v.url) patch.kavitaUrl = String(v.url);
    } else if (id === "wallabag") {
      patch.wallabagEnabled = true;
      if (v.url) patch.wallabagUrl = String(v.url);
    } else if (id === "karakeep") {
      patch.karakeepEnabled = true;
      if (v.url) patch.karakeepUrl = String(v.url);
    } else if (id === "webdav") {
      patch.webdavEnabled = true;
      if (v.url) patch.webdavUrl = String(v.url);
    } else if (id) {
      patch[`${id}Enabled`] = true;
      if (v.url) patch[`${id}Url`] = String(v.url);
      if (v.username) patch[`${id}Username`] = String(v.username);
    }
    for (const key of Object.keys(patch)) {
      if (SECRET_FIELD_KEY_RE.test(key)) {
        delete patch[key];
      }
    }
    return patch;
  }
  function checkInsecureHttp(url) {
    if (model_default && typeof model_default.isInsecureHttpUrl === "function") {
      return model_default.isInsecureHttpUrl(url);
    }
    try {
      const parsed = new URL(String(url || "").trim());
      if (parsed.protocol !== "http:") return false;
      const host = String(parsed.hostname || "").toLowerCase();
      return host !== "localhost" && host !== "127.0.0.1" && host !== "::1" && host !== "[::1]";
    } catch (_) {
      return false;
    }
  }
  function computeSettingsHash(settings) {
    const s = settings && typeof settings === "object" ? settings : {};
    const keys = Object.keys(s).filter((k) => !SECRET_FIELD_KEY_RE.test(k)).sort();
    const normalized = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      normalized[k] = s[k];
    }
    try {
      return JSON.stringify(normalized);
    } catch (_) {
      return String(keys.length);
    }
  }
  function collectInsecureHttpWarnings(settings, remotes) {
    const warnings = [];
    for (const adapter15 of remotes || []) {
      if (!adapter15 || typeof adapter15.getSecurityWarnings !== "function") continue;
      let result;
      try {
        result = adapter15.getSecurityWarnings(settings);
      } catch (_) {
        result = null;
      }
      if (!result) continue;
      const list = Array.isArray(result) ? result : [result];
      for (const item of list) {
        const msg = String(item || "").trim();
        if (msg && !warnings.includes(msg)) {
          warnings.push(msg);
        }
      }
    }
    return warnings;
  }
  function getUnifiedAcceptString(activeRegistry, selectedSource) {
    const src = String(selectedSource || "auto").trim() || "auto";
    const files = getOrderedFileAdapters2(activeRegistry);
    if (src !== "auto") {
      const adapter15 = files.find((a) => a && a.id === src);
      return adapter15 && adapter15.fileAccept || ".json,.csv,.txt";
    }
    const tokens = [];
    const seen = /* @__PURE__ */ new Set();
    for (const adapter15 of files) {
      const accept = String(adapter15 && adapter15.fileAccept || "");
      for (const raw of accept.split(",")) {
        const tok = raw.trim().toLowerCase();
        if (!tok || seen.has(tok)) continue;
        seen.add(tok);
        tokens.push(tok);
      }
    }
    return tokens.length > 0 ? tokens.join(",") : UNIFIED_DEFAULT_ACCEPT;
  }
  function getImportGuideForSource(activeRegistry, selectedSource) {
    const src = String(selectedSource || "auto").trim() || "auto";
    const files = getOrderedFileAdapters2(activeRegistry);
    if (src !== "auto") {
      const adapter15 = files.find((a) => a && a.id === src);
      return adapter15 && adapter15.exportGuide || "";
    }
    const names = [];
    const seen = /* @__PURE__ */ new Set();
    for (const adapter15 of files) {
      const rawName = String(adapter15 && adapter15.name || "").trim();
      if (!rawName) continue;
      let label = rawName.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
      if (/^CSV\s*\/\s*Universal Export$/i.test(label)) {
        label = "CSV spreadsheets";
      }
      if (!label || seen.has(label)) continue;
      seen.add(label);
      names.push(label);
    }
    if (names.length === 0) {
      return "Select one or more exported highlight files to import.";
    }
    const listText = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
    return `Auto-detects files from ${listText}. Pick one or more files to preview.`;
  }
  function formatSupportedAppsList(activeRegistry) {
    const files = getOrderedFileAdapters2(activeRegistry);
    const names = files.map((a) => a && a.name).filter(Boolean);
    if (names.length === 0) return "Kindle, KOReader, Kobo, Readest, Moon+ Reader, Libby, Readwise CSV";
    return names.join(", ");
  }

  // src/runtime/state-store.js
  function createStateStore({ uiState, getCurrentGraphName, onRender }) {
    let cursors = {};
    let syncHistory = [];
    let ignoredBooks = [];
    let tombstoneSyncIds = [];
    let tombstoneSet = /* @__PURE__ */ new Set();
    let storageWarnings = [];
    let hasCompletedManualSync = false;
    function renderIfAvailable() {
      if (typeof onRender === "function") {
        onRender();
      }
    }
    function resolveGraphName(graphName) {
      if (graphName) return String(graphName);
      if (typeof getCurrentGraphName === "function") {
        return String(getCurrentGraphName() || "");
      }
      return "";
    }
    function getStorageKey(graphName) {
      const suffix = resolveGraphName(graphName).trim().toLowerCase() || "default";
      return `${STORAGE_KEY_PREFIX}${suffix}`;
    }
    function getTombstonesStorageKey(graphName) {
      const suffix = resolveGraphName(graphName).trim().toLowerCase() || "default";
      return `${TOMBSTONES_KEY_PREFIX}${suffix}`;
    }
    function addStorageWarning(msg) {
      const clean = String(msg || "").trim();
      if (!clean) return;
      if (!storageWarnings.includes(clean)) {
        storageWarnings.push(clean);
      }
      if (!Array.isArray(uiState.warnings)) {
        uiState.warnings = [];
      }
      if (!uiState.warnings.includes(clean)) {
        uiState.warnings.push(clean);
      }
    }
    function mergeStorageWarnings(warnings) {
      const out = [];
      if (Array.isArray(warnings)) {
        for (let i = 0; i < warnings.length; i++) {
          const w = String(warnings[i] || "").trim();
          if (w && !out.includes(w)) out.push(w);
        }
      }
      for (let i = 0; i < storageWarnings.length; i++) {
        const w = storageWarnings[i];
        if (w && !out.includes(w)) out.push(w);
      }
      return out;
    }
    function hasAnyCursor() {
      return Object.keys(cursors).some((k) => Boolean(cursors[k]));
    }
    function getCursor(adapterId) {
      return adapterId && cursors[adapterId] ? cursors[adapterId] : void 0;
    }
    function applyPendingCursors(pendingCursors) {
      if (!pendingCursors || typeof pendingCursors !== "object") return;
      const keys = Object.keys(pendingCursors);
      if (keys.length === 0) return;
      for (const key of keys) {
        cursors[key] = pendingCursors[key];
      }
      uiState.hasCursor = hasAnyCursor();
    }
    function getIgnoredBookIdSet() {
      return new Set(ignoredBooks.map((b) => normalizeBookId(b && b.id)).filter(Boolean));
    }
    function getTombstoneSetForSettings(settings) {
      if (!settings || settings.skipDeletedEntries !== true) return null;
      if (tombstoneSet.size === 0) return null;
      return tombstoneSet;
    }
    function loadTombstoneArray(rawList) {
      tombstoneSyncIds = [];
      tombstoneSet = /* @__PURE__ */ new Set();
      if (!Array.isArray(rawList)) return;
      for (let i = 0; i < rawList.length; i++) {
        const id = String(rawList[i] == null ? "" : rawList[i]).trim();
        if (!id || tombstoneSet.has(id)) continue;
        tombstoneSet.add(id);
        tombstoneSyncIds.push(id);
      }
      if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
        const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
        const evicted = tombstoneSyncIds.splice(0, overflow);
        for (let i = 0; i < evicted.length; i++) {
          tombstoneSet.delete(evicted[i]);
        }
        addStorageWarning(
          `Deleted-note memory exceeded ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${evicted.length === 1 ? "ID" : "IDs"}.`
        );
      }
    }
    function saveTombstones() {
      try {
        const ls = getSafeLocalStorage();
        if (!ls) return;
        ls.setItem(getTombstonesStorageKey(), JSON.stringify(tombstoneSyncIds));
      } catch (err) {
        safeLogWarn("[Reading Sync] Could not save deleted-note memory:", err);
        addStorageWarning(
          "Browser storage is full \u2014 deleted-note memory could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
        );
      }
    }
    function recordTombstones(entryIds) {
      if (!Array.isArray(entryIds) || entryIds.length === 0) return false;
      let added = false;
      for (let i = 0; i < entryIds.length; i++) {
        const raw = entryIds[i];
        const id = String(raw == null ? "" : raw).trim();
        if (!id || tombstoneSet.has(id)) continue;
        tombstoneSet.add(id);
        tombstoneSyncIds.push(id);
        added = true;
      }
      if (tombstoneSyncIds.length > MAX_TOMBSTONES) {
        const overflow = tombstoneSyncIds.length - MAX_TOMBSTONES;
        const evicted = tombstoneSyncIds.splice(0, overflow);
        for (let i = 0; i < evicted.length; i++) {
          tombstoneSet.delete(evicted[i]);
        }
        const warnMsg = `Deleted-note memory reached ${MAX_TOMBSTONES.toLocaleString()} entries; dropped ${evicted.length} oldest ${evicted.length === 1 ? "ID" : "IDs"}. Older deleted notes could reappear on a full resync.`;
        safeLogWarn("[Reading Sync]", warnMsg);
        addStorageWarning(warnMsg);
      }
      uiState.tombstoneCount = tombstoneSet.size;
      return added;
    }
    function resetTombstones() {
      tombstoneSyncIds = [];
      tombstoneSet = /* @__PURE__ */ new Set();
      uiState.tombstoneCount = 0;
      storageWarnings = storageWarnings.filter((w) => !/deleted-note memory/i.test(w));
      uiState.warnings = mergeStorageWarnings(
        (uiState.warnings || []).filter((w) => !/deleted-note memory/i.test(w))
      );
      saveTombstones();
      uiState.statusText = "Deleted-note memory cleared. Notes deleted in Logseq can be re-imported on the next sync.";
      uiState.statusLevel = "info";
      renderIfAvailable();
    }
    function buildHistoryManifest(stats) {
      const s = stats && typeof stats === "object" ? stats : {};
      const createdBlocks = Array.isArray(s.createdBlocks) ? s.createdBlocks : [];
      const totalFromStats = Number(s.createdBlocksTotal);
      const createdCount = Number.isFinite(totalFromStats) && totalFromStats > 0 ? totalFromStats : createdBlocks.length;
      if (createdCount <= 0 && createdBlocks.length === 0) {
        return null;
      }
      const byBook = /* @__PURE__ */ new Map();
      for (let i = 0; i < createdBlocks.length; i++) {
        const block = createdBlocks[i];
        if (!block || typeof block !== "object") continue;
        const label = String(block.bookTitle || block.pageName || "Untitled").trim();
        if (!label) continue;
        byBook.set(label, (byBook.get(label) || 0) + 1);
      }
      let bookCount = byBook.size;
      if (bookCount === 0 && Array.isArray(s.syncedBooks)) {
        bookCount = s.syncedBooks.filter((b) => (Number(b && b.added) || 0) > 0).length;
      }
      const manifestSummary = bookCount > 0 ? `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added across ${bookCount} ${bookCount === 1 ? "book" : "books"}` : `${createdCount} ${createdCount === 1 ? "block" : "blocks"} added`;
      const details = [];
      for (const [title, added] of byBook.entries()) {
        details.push({ title, added });
        if (details.length >= MAX_MANIFEST_BOOKS) break;
      }
      return { createdCount, manifestSummary, details };
    }
    function recordSyncHistory(entry) {
      if (!entry || typeof entry !== "object") return;
      const rec = {
        timestamp: entry.timestamp || (/* @__PURE__ */ new Date()).toISOString(),
        source: String(entry.source || "Sync"),
        added: Number(entry.added) || 0,
        updated: Number(entry.updated) || 0,
        unchanged: Number(entry.unchanged) || 0,
        skippedLocalEdit: Number(entry.skippedLocalEdit) || 0,
        skippedDeleted: Number(entry.skippedDeleted) || 0,
        bookCount: Number(entry.bookCount) || 0,
        ok: Boolean(entry.ok)
      };
      if (entry.error) {
        rec.error = String(entry.error);
      }
      if (Number.isFinite(Number(entry.createdCount)) && Number(entry.createdCount) > 0) {
        rec.createdCount = Number(entry.createdCount);
      }
      if (typeof entry.manifestSummary === "string" && entry.manifestSummary.trim()) {
        rec.manifestSummary = entry.manifestSummary.trim();
      }
      if (Array.isArray(entry.details) && entry.details.length > 0) {
        rec.details = entry.details.slice(0, MAX_MANIFEST_BOOKS);
      }
      syncHistory.unshift(rec);
      if (syncHistory.length > MAX_HISTORY_ENTRIES) {
        syncHistory.length = MAX_HISTORY_ENTRIES;
      }
      uiState.syncHistory = syncHistory.slice();
    }
    function recordSyncedBooks(books) {
      if (!Array.isArray(books) || books.length === 0) return;
      const merged = [];
      const seen = /* @__PURE__ */ new Set();
      const sorted = books.slice().sort((a, b) => {
        const scoreA = (Number(a.added) || 0) + (Number(a.updated) || 0);
        const scoreB = (Number(b.added) || 0) + (Number(b.updated) || 0);
        return scoreB - scoreA;
      });
      for (const item of [...sorted, ...uiState.recentBooks]) {
        const key = String(item && (item.pageName || item.title) || "").toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push({
          title: item.title || item.pageName,
          pageName: item.pageName || item.title,
          added: Number(item.added) || 0,
          updated: Number(item.updated) || 0,
          unchanged: Number(item.unchanged) || 0,
          skippedLocalEdit: Number(item.skippedLocalEdit) || 0
        });
        if (merged.length >= 12) break;
      }
      uiState.recentBooks = merged;
    }
    function savePersistedState() {
      try {
        const ls = getSafeLocalStorage();
        if (!ls) return;
        ls.setItem(
          getStorageKey(),
          JSON.stringify({
            lastSyncedAt: uiState.lastSyncedAt || "",
            lastSummary: uiState.lastSummary || "",
            hasCompletedManualSync: Boolean(hasCompletedManualSync),
            lastSyncedBooks: Array.isArray(uiState.recentBooks) ? uiState.recentBooks.slice(0, 12) : [],
            ignoredBooks: ignoredBooks.slice(),
            adapterCursors: { ...cursors },
            syncHistory: syncHistory.slice(0, MAX_HISTORY_ENTRIES)
          })
        );
      } catch (err) {
        safeLogWarn("[Reading Sync] Could not save sync state:", err);
        addStorageWarning(
          "Browser storage is full \u2014 sync cursors and history could not be saved. Free storage space or reset deleted-note memory in Reading Sync."
        );
      }
    }
    function loadPersistedState(graphName) {
      try {
        const ls = getSafeLocalStorage();
        if (!ls) return;
        const tombRaw = ls.getItem(getTombstonesStorageKey(graphName));
        let hasDedicatedTombstones = false;
        if (tombRaw !== null && tombRaw !== void 0) {
          try {
            const parsedTomb = JSON.parse(tombRaw);
            if (Array.isArray(parsedTomb)) {
              loadTombstoneArray(parsedTomb);
              hasDedicatedTombstones = true;
            }
          } catch (err) {
            safeLogWarn("[Reading Sync] Could not parse stored tombstones:", err);
          }
        }
        const raw = ls.getItem(getStorageKey(graphName));
        let migratedLegacyTombstones = false;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            if (typeof parsed.lastSyncedAt === "string") uiState.lastSyncedAt = parsed.lastSyncedAt;
            if (typeof parsed.lastSummary === "string") uiState.lastSummary = parsed.lastSummary;
            if (typeof parsed.hasCompletedManualSync === "boolean") {
              hasCompletedManualSync = parsed.hasCompletedManualSync;
            }
            if (Array.isArray(parsed.lastSyncedBooks)) {
              uiState.recentBooks = parsed.lastSyncedBooks.slice(0, 12);
            }
            if (Array.isArray(parsed.ignoredBooks)) {
              const seen = /* @__PURE__ */ new Set();
              ignoredBooks = [];
              for (const item of parsed.ignoredBooks) {
                if (!item || typeof item !== "object") continue;
                const id = normalizeBookId(item.id);
                if (!id || seen.has(id)) continue;
                seen.add(id);
                ignoredBooks.push({ id, title: String(item.title || id).trim() });
              }
            }
            if (parsed.adapterCursors && typeof parsed.adapterCursors === "object" && !Array.isArray(parsed.adapterCursors)) {
              cursors = {};
              for (const [k, v] of Object.entries(parsed.adapterCursors)) {
                if (typeof k === "string" && typeof v === "string" && v.trim()) {
                  cursors[k] = v.trim();
                }
              }
            }
            if (!hasDedicatedTombstones && Array.isArray(parsed.tombstoneSyncIds)) {
              loadTombstoneArray(parsed.tombstoneSyncIds);
              migratedLegacyTombstones = true;
            }
            if (Array.isArray(parsed.syncHistory)) {
              syncHistory = parsed.syncHistory.filter((item) => item && typeof item === "object").slice(0, MAX_HISTORY_ENTRIES);
            }
          }
        }
        uiState.ignoredBooks = ignoredBooks.slice();
        uiState.hasCursor = hasAnyCursor();
        uiState.tombstoneCount = tombstoneSet.size;
        uiState.syncHistory = syncHistory.slice();
        if (migratedLegacyTombstones) {
          saveTombstones();
          savePersistedState();
        }
      } catch (err) {
        safeLogWarn("[Reading Sync] Could not load persisted state:", err);
      }
    }
    function ignoreBook(id, title) {
      const cleanId = normalizeBookId(id);
      if (!cleanId) return;
      if (!ignoredBooks.some((b) => normalizeBookId(b && b.id) === cleanId)) {
        ignoredBooks.push({ id: cleanId, title: String(title || cleanId).trim() });
        uiState.ignoredBooks = ignoredBooks.slice();
        savePersistedState();
      }
    }
    function clearIgnoredBooks() {
      ignoredBooks = [];
      uiState.ignoredBooks = [];
      savePersistedState();
      uiState.statusText = "Cleared ignored books list.";
      uiState.statusLevel = "info";
      renderIfAvailable();
    }
    function loadPersistedActiveTab() {
      try {
        const ls = getSafeLocalStorage();
        if (!ls) return "";
        const raw = ls.getItem(ACTIVE_TAB_STORAGE_KEY);
        if (raw === "files" || raw === "server") return raw;
      } catch (_) {
      }
      return "";
    }
    function persistActiveTab(tab) {
      try {
        const ls = getSafeLocalStorage();
        if (!ls) return;
        ls.setItem(ACTIVE_TAB_STORAGE_KEY, tab === "server" ? "server" : "files");
      } catch (_) {
      }
    }
    function resetForGraphSwitch() {
      hasCompletedManualSync = false;
      ignoredBooks = [];
      cursors = {};
      tombstoneSyncIds = [];
      tombstoneSet = /* @__PURE__ */ new Set();
      storageWarnings = [];
      syncHistory = [];
      uiState.preview = null;
      uiState.warnings = [];
      uiState.errors = [];
      uiState.recentBooks = [];
      uiState.lastSummary = "";
      uiState.lastSyncedAt = "";
      uiState.ignoredBooks = [];
      uiState.hasCursor = false;
      uiState.tombstoneCount = 0;
      uiState.syncHistory = [];
    }
    return {
      get cursors() {
        return cursors;
      },
      get syncHistory() {
        return syncHistory;
      },
      get ignoredBooks() {
        return ignoredBooks;
      },
      get tombstoneSyncIds() {
        return tombstoneSyncIds;
      },
      get tombstoneSet() {
        return tombstoneSet;
      },
      get storageWarnings() {
        return storageWarnings;
      },
      getHasCompletedManualSync: () => hasCompletedManualSync,
      setHasCompletedManualSync: (val) => {
        hasCompletedManualSync = Boolean(val);
      },
      getCursor,
      applyPendingCursors,
      hasAnyCursor,
      getIgnoredBookIdSet,
      getTombstoneSetForSettings,
      addStorageWarning,
      mergeStorageWarnings,
      loadPersistedState,
      savePersistedState,
      saveTombstones,
      loadTombstoneArray,
      recordTombstones,
      resetTombstones,
      recordSyncHistory,
      buildHistoryManifest,
      recordSyncedBooks,
      ignoreBook,
      clearIgnoredBooks,
      loadPersistedActiveTab,
      persistActiveTab,
      resetForGraphSwitch
    };
  }

  // src/runtime/scheduler.js
  function createScheduler({ api, getSettings, runAutoSync }) {
    let startupTimer = null;
    let intervalTimer = null;
    let settingsChangeTimer = null;
    let autoSyncConsecutiveFailures = 0;
    let autoSyncSkipTicksRemaining = 0;
    function recordAutoSyncFailure() {
      autoSyncConsecutiveFailures++;
      autoSyncSkipTicksRemaining = Math.min(
        MAX_BACKOFF_MULTIPLIER,
        Math.pow(2, autoSyncConsecutiveFailures - 1)
      );
    }
    function recordAutoSyncSuccess() {
      autoSyncConsecutiveFailures = 0;
      autoSyncSkipTicksRemaining = 0;
    }
    function resetBackoff() {
      autoSyncConsecutiveFailures = 0;
      autoSyncSkipTicksRemaining = 0;
    }
    async function checkTargetGraphGuard(isAutoSync) {
      if (!isAutoSync) return true;
      const target = String(getSettings().targetGraph || "").trim();
      if (!target) return true;
      if (!api || !api.App || typeof api.App.getCurrentGraph !== "function") return true;
      try {
        const current = await api.App.getCurrentGraph();
        const name = current && current.name ? String(current.name).trim() : "";
        if (!name) return false;
        return name.toLowerCase() === target.toLowerCase();
      } catch (_) {
        return false;
      }
    }
    function clearIntervalTimer() {
      if (intervalTimer !== null) {
        clearInterval(intervalTimer);
        intervalTimer = null;
      }
    }
    function clearTimers() {
      if (startupTimer !== null) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      clearIntervalTimer();
      if (settingsChangeTimer !== null) {
        clearTimeout(settingsChangeTimer);
        settingsChangeTimer = null;
      }
    }
    function configureSchedule() {
      clearIntervalTimer();
      const settings = getSettings();
      const rawMinutes = Number(settings.autoSyncIntervalMinutes);
      if (Number.isFinite(rawMinutes) && rawMinutes > 0) {
        const clampedMinutes = Math.min(
          MAX_AUTO_SYNC_MINUTES,
          Math.max(MIN_AUTO_SYNC_MINUTES, rawMinutes)
        );
        intervalTimer = setInterval(() => {
          if (autoSyncSkipTicksRemaining > 0) {
            autoSyncSkipTicksRemaining--;
            return;
          }
          runAutoSync().catch((e) => {
            recordAutoSyncFailure();
            safeLogError("[Reading Sync]", e);
          });
        }, clampedMinutes * 60 * 1e3);
      }
    }
    function scheduleStartupSyncIfEnabled() {
      if (getSettings().autoSyncOnStartup === true) {
        const jitterMs = STARTUP_JITTER_MIN_MS + Math.floor(Math.random() * (STARTUP_JITTER_MAX_MS - STARTUP_JITTER_MIN_MS + 1));
        startupTimer = setTimeout(() => {
          startupTimer = null;
          runAutoSync().catch((e) => safeLogError("[Reading Sync]", e));
        }, jitterMs);
      }
    }
    function scheduleDebouncedSettingsSync(fn, delayMs = SETTINGS_DEBOUNCE_MS) {
      if (settingsChangeTimer !== null) {
        clearTimeout(settingsChangeTimer);
      }
      settingsChangeTimer = setTimeout(() => {
        settingsChangeTimer = null;
        fn();
      }, delayMs);
    }
    return {
      get autoSyncConsecutiveFailures() {
        return autoSyncConsecutiveFailures;
      },
      get autoSyncSkipTicksRemaining() {
        return autoSyncSkipTicksRemaining;
      },
      recordAutoSyncFailure,
      recordAutoSyncSuccess,
      resetBackoff,
      checkTargetGraphGuard,
      configureSchedule,
      scheduleStartupSyncIfEnabled,
      scheduleDebouncedSettingsSync,
      clearIntervalTimer,
      clearTimers
    };
  }

  // src/runtime/import-pipeline.js
  function createImportPipeline({
    api,
    registry,
    engine,
    uiState,
    runtimeState,
    stateStore,
    getSettings,
    notify,
    clearPendingPreviewCache,
    getPanelController
  }) {
    async function readEntryFilesRecursive(entry, out) {
      if (!entry) return;
      if (entry.isFile && typeof entry.file === "function") {
        await new Promise((resolve) => {
          entry.file(
            (file) => {
              if (file) out.push(file);
              resolve();
            },
            () => resolve()
          );
        });
        return;
      }
      if (entry.isDirectory && typeof entry.createReader === "function") {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((resolve) => {
            reader.readEntries(
              (entries) => resolve(Array.isArray(entries) ? entries : []),
              () => resolve([])
            );
          });
          for (const child of batch) {
            await readEntryFilesRecursive(child, out);
          }
        } while (batch.length > 0);
      }
    }
    async function extractFilesFromDataTransfer(dt) {
      if (!dt) return { files: [], hasDirectory: false };
      const items = dt.items ? Array.from(dt.items) : [];
      const entries = items.map(
        (item) => item && typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null
      ).filter(Boolean);
      if (entries.length > 0) {
        const hasDirectory = entries.some((e) => Boolean(e && e.isDirectory));
        const collected = [];
        for (const entry of entries) {
          await readEntryFilesRecursive(entry, collected);
        }
        return { files: collected, hasDirectory };
      }
      return { files: Array.from(dt.files || []).filter(Boolean), hasDirectory: false };
    }
    async function handleFolderOrDropImport(files, opts = {}) {
      const panel = getPanelController();
      const rawFiles = Array.from(files || []).filter(Boolean);
      if (rawFiles.length === 0) return null;
      const shouldFilter = Boolean(opts.fromFolder || opts.filterNoise);
      let targetFiles = rawFiles;
      let skippedCount = 0;
      if (shouldFilter) {
        const filtered = filterFolderFiles(rawFiles);
        targetFiles = filtered.kept;
        skippedCount = filtered.skippedCount;
        if (targetFiles.length === 0) {
          const msg = skippedCount > 0 ? `No supported highlight files found in folder (skipped ${skippedCount} non-highlight file${skippedCount === 1 ? "" : "s"}).` : "No highlight files found in folder.";
          uiState.statusText = msg;
          uiState.statusLevel = "info";
          panel.renderPanel();
          return {
            booksProcessed: 0,
            added: 0,
            updated: 0,
            unchanged: 0,
            skippedLocalEdit: 0,
            skippedDeleted: 0,
            skippedNoiseFiles: skippedCount,
            errors: []
          };
        }
      }
      const importOpts = {
        dryRun: true,
        fromPanel: true,
        fromDrop: Boolean(opts.fromDrop),
        fromFolder: Boolean(opts.fromFolder)
      };
      const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
      const result = selected !== "auto" ? await importFilesWithAdapter(selected, targetFiles, importOpts) : await autoDetectAndImportFiles(targetFiles, importOpts);
      if (result && typeof result === "object" && skippedCount > 0) {
        result.skippedNoiseFiles = skippedCount;
      }
      return result;
    }
    async function commitFilePayloads(pending, opts = {}) {
      const panel = getPanelController();
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
      const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
      const providedPrefetchedState = opts && opts.prefetchedState && typeof opts.prefetchedState === "object" ? opts.prefetchedState : null;
      if (runtimeState.syncInProgress) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
        return null;
      }
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      const shouldAbort = () => runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      uiState.warnings = stateStore.mergeStorageWarnings([]);
      uiState.errors = [];
      uiState.statusLevel = "info";
      uiState.statusText = `Importing ${pending.adapterName}\u2026`;
      panel.renderPanel();
      const settings = getSettings();
      const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
      const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
      const onProgress = panel.createProgressHandler("Importing");
      try {
        const stats = await engine.syncPayloads(api, pending.payloads, settings, {
          dryRun: false,
          shouldAbort,
          onProgress,
          selectedBookIds: hasExplicitSelectedIds ? explicitSelectedIds : void 0,
          ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : void 0,
          tombstoneSyncIds: tombstoneIds || void 0,
          prefetchedState: providedPrefetchedState || void 0
        });
        const allErrors = [...pending.fileErrors || [], ...stats.errors || []];
        stats.errors = allErrors;
        uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.errors = allErrors;
        if (stats.aborted || runtimeState.graphEpoch !== myEpoch) {
          uiState.preview = null;
          uiState.previewFilterQuery = "";
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Import cancelled.";
          uiState.statusLevel = "warning";
          return stats;
        }
        uiState.preview = null;
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
        if (stateStore.recordTombstones(stats.syncedEntryIds)) {
          stateStore.saveTombstones();
        }
        const manifest = stateStore.buildHistoryManifest(stats);
        stateStore.recordSyncHistory({
          source: pending.adapterName,
          added: stats.added,
          updated: stats.updated,
          unchanged: stats.unchanged,
          skippedLocalEdit: stats.skippedLocalEdit,
          skippedDeleted: stats.skippedDeleted,
          bookCount: stats.booksProcessed,
          ok: allErrors.length === 0,
          error: allErrors.length > 0 ? allErrors[0] : void 0,
          ...manifest || {}
        });
        const timeStr = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        const summary = formatStats(`Imported ${pending.adapterName}`, stats);
        const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
        uiState.lastSyncedAt = timeStr;
        uiState.lastSummary = `${summary} \xB7 ${timeStr}`;
        uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
        uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
        if (allErrors.length === 0) {
          stateStore.setHasCompletedManualSync(true);
        }
        stateStore.recordSyncedBooks(stats.syncedBooks);
        stateStore.savePersistedState();
        stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.warnings = stats.warnings;
        const toastMsg = stats.added > 0 && bookTitlesHint ? `Reading Sync \u2014 Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}` : `Reading Sync \u2014 ${summary}`;
        await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
        return stats;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        stateStore.recordSyncHistory({
          source: pending.adapterName,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          bookCount: 0,
          ok: false,
          error: msg
        });
        stateStore.savePersistedState();
        uiState.statusText = "Import failed.";
        uiState.statusLevel = "error";
        uiState.lastSummary = msg;
        uiState.errors = [msg];
        await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
        throw err;
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    function shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors) {
      const isDropOrFolder = Boolean(opts && (opts.fromDrop === true || opts.fromFolder === true));
      if (!isDropOrFolder) return false;
      const actionableCount = (Number(stats && stats.added) || 0) + (Number(stats && stats.updated) || 0);
      const hasWarnings = Boolean(stats && Array.isArray(stats.warnings) && stats.warnings.length > 0);
      return actionableCount === 0 && allErrors.length === 0 && !hasWarnings && (Number(stats && stats.booksProcessed) || 0) > 0;
    }
    async function autoDetectAndImportFiles(files, opts = {}) {
      const panel = getPanelController();
      const isDryRun = Boolean(opts && opts.dryRun === true);
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      if (runtimeState.syncInProgress) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
        return null;
      }
      const fileList = Array.from(files || []).filter(Boolean);
      if (fileList.length === 0) return null;
      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
      const declaredBatchBytes = fileList.reduce(
        (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
        0
      );
      if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
        const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(
          1
        )} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
        uiState.errors = [msg];
        uiState.statusText = "Import failed.";
        uiState.statusLevel = "error";
        uiState.lastSummary = msg;
        panel.renderPanel();
        await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors: [msg]
        };
      }
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      const shouldAbort = () => runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      uiState.warnings = stateStore.mergeStorageWarnings([]);
      uiState.errors = [];
      uiState.statusLevel = "info";
      uiState.statusText = fileList.length === 1 ? `${isDryRun ? "Detecting format of" : "Importing"} ${fileList[0].name || "file"}\u2026` : `${isDryRun ? "Detecting formats of" : "Importing"} ${fileList.length} files\u2026`;
      panel.renderPanel();
      const settings = getSettings();
      const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
      const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
      const orderedAdapters = getOrderedFileAdapters2(registry);
      const grouped = /* @__PURE__ */ new Map();
      const combinedPayloads = [];
      const errors = [];
      let totalReadBytes = 0;
      const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Importing");
      try {
        for (let i = 0; i < fileList.length; i++) {
          const file = fileList[i];
          if (shouldAbort()) break;
          const fileName = String(file && file.name || "import.txt");
          panel.updateStatusInPlace(`Checking ${fileName} (${i + 1}/${fileList.length})\u2026`, "info");
          try {
            const size = file && typeof file.size === "number" ? file.size : 0;
            if (size > MAX_IMPORT_FILE_BYTES) {
              throw new Error(
                `File is too large (${(size / (1024 * 1024)).toFixed(
                  1
                )} MB). Maximum allowed size is 25 MB.`
              );
            }
            if (!file || typeof file.text !== "function") {
              throw new Error("Could not read file contents.");
            }
            const fileText = await file.text();
            const fileBytesCount = getUtf8ByteLength(fileText);
            if (fileBytesCount > MAX_IMPORT_FILE_BYTES) {
              throw new Error("File contents exceed the 25 MB safety limit.");
            }
            totalReadBytes += fileBytesCount;
            if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
              throw new Error(
                "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
              );
            }
            const matchedAdapter = orderedAdapters.find(
              (a) => a && typeof a.canHandleFile === "function" && a.canHandleFile(fileName, fileText)
            );
            if (!matchedAdapter) {
              throw new Error(
                `Could not recognize this file format. Supported apps: ${formatSupportedAppsList(
                  registry
                )}. You can also choose the app manually from the dropdown.`
              );
            }
            let fileBytes;
            if (matchedAdapter.readAsBinary === true && typeof file.arrayBuffer === "function") {
              const buf = await file.arrayBuffer();
              if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
                throw new Error("Binary file contents exceed the 25 MB safety limit.");
              }
              fileBytes = new Uint8Array(buf);
            }
            if (!grouped.has(matchedAdapter.id)) {
              grouped.set(matchedAdapter.id, { adapter: matchedAdapter, items: [] });
            }
            grouped.get(matchedAdapter.id).items.push({ fileName, fileText, fileBytes });
          } catch (fileErr) {
            errors.push(
              `${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`
            );
          }
        }
        const matchedAdapterNames = [];
        for (const { adapter: adapter15, items } of grouped.values()) {
          if (shouldAbort()) break;
          matchedAdapterNames.push(adapter15.name || adapter15.id);
          for (const item of items) {
            if (shouldAbort()) break;
            try {
              const payloads = await adapter15.fetch({
                settings,
                fileName: item.fileName,
                fileText: item.fileText,
                fileBytes: item.fileBytes,
                logger: console
              });
              if (Array.isArray(payloads)) {
                appendAll(combinedPayloads, payloads);
              }
            } catch (parseErr) {
              errors.push(
                `${item.fileName}: ${parseErr && parseErr.message ? parseErr.message : String(parseErr)}`
              );
            }
          }
        }
        if (shouldAbort()) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Import cancelled.";
          uiState.statusLevel = "warning";
          return {
            booksProcessed: 0,
            added: 0,
            updated: 0,
            unchanged: 0,
            skippedLocalEdit: 0,
            skippedDeleted: 0,
            aborted: true,
            errors
          };
        }
        if (combinedPayloads.length === 0) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.errors = errors;
          if (errors.length > 0) {
            uiState.statusText = "Import failed.";
            uiState.statusLevel = "error";
            uiState.lastSummary = errors[0];
            await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
          } else {
            uiState.statusText = "No highlights or notes found in selected file(s).";
            uiState.statusLevel = "info";
            uiState.lastSummary = fileList.map((f) => f.name).filter(Boolean).join(", ");
            await notify(
              "Reading Sync: no highlights or notes found in selected file(s).",
              "info",
              notifyOpts
            );
          }
          return {
            booksProcessed: 0,
            added: 0,
            updated: 0,
            unchanged: 0,
            skippedLocalEdit: 0,
            skippedDeleted: 0,
            errors
          };
        }
        const adapterLabel = matchedAdapterNames.length > 0 ? matchedAdapterNames.join(", ") : "Auto-Detect Import";
        const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
          dryRun: isDryRun,
          shouldAbort,
          onProgress,
          ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : void 0,
          tombstoneSyncIds: tombstoneIds || void 0
        });
        const allErrors = [...errors, ...stats.errors || []];
        stats.errors = allErrors;
        uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.errors = allErrors;
        if (stats.aborted) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Import cancelled.";
          uiState.statusLevel = "warning";
          return stats;
        }
        if (isDryRun) {
          const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
          const sourceLabel = fileList.length === 1 && firstFileName ? `${adapterLabel} (${firstFileName})` : `${adapterLabel} (${fileList.length} files)`;
          const adapterIdResolved = matchedAdapterNames.length === 1 ? Array.from(grouped.keys())[0] : "auto";
          if (shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors)) {
            runtimeState.pendingFilePayloads = null;
            clearPendingPreviewCache();
            uiState.preview = null;
            runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
            uiState.statusText = `Everything in ${sourceLabel} is already synced (${stats.unchanged || 0} already in Logseq \u2014 nothing new to import).`;
            uiState.statusLevel = "success";
            await notify(`Reading Sync: ${uiState.statusText}`, "success", notifyOpts);
            return {
              ...stats,
              sourceType: "file",
              sourceLabel,
              adapterId: adapterIdResolved,
              detectedAdapters: matchedAdapterNames,
              totalAdded: 0,
              totalUpdated: 0,
              skippedPreview: true
            };
          }
          const preview = panel.buildPreviewState(stats, {
            sourceType: "file",
            sourceLabel,
            adapterId: adapterIdResolved,
            detectedAdapters: matchedAdapterNames,
            errors: allErrors
          });
          runtimeState.pendingFilePayloads = preview.totalAdded + preview.totalUpdated > 0 ? {
            adapterId: preview.adapterId,
            adapterName: adapterLabel,
            payloads: combinedPayloads,
            fileErrors: errors
          } : null;
          if (runtimeState.pendingFilePayloads && stats && stats.prefetchedState) {
            runtimeState.pendingPreviewCache = {
              prefetchedState: stats.prefetchedState,
              graphEpoch: myEpoch,
              settingsHash: computeSettingsHash(settings),
              sourceType: "file",
              adapterId: preview.adapterId
            };
          }
          uiState.preview = preview;
          uiState.statusText = `Preview ready (${adapterLabel}) \u2014 ${stats.added} new, ${stats.updated} updated across ${stats.booksProcessed} book${stats.booksProcessed === 1 ? "" : "s"}.`;
          uiState.statusLevel = allErrors.length > 0 || stats.warnings && stats.warnings.length > 0 ? "warning" : "info";
          await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
          return preview;
        }
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
        if (stateStore.recordTombstones(stats.syncedEntryIds)) {
          stateStore.saveTombstones();
        }
        const manifest = stateStore.buildHistoryManifest(stats);
        stateStore.recordSyncHistory({
          source: adapterLabel,
          added: stats.added,
          updated: stats.updated,
          unchanged: stats.unchanged,
          skippedLocalEdit: stats.skippedLocalEdit,
          skippedDeleted: stats.skippedDeleted,
          bookCount: stats.booksProcessed,
          ok: allErrors.length === 0,
          error: allErrors.length > 0 ? allErrors[0] : void 0,
          ...manifest || {}
        });
        const timeStr = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        const summary = formatStats(`Imported ${adapterLabel}`, stats);
        const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
        uiState.lastSyncedAt = timeStr;
        uiState.lastSummary = `${summary} \xB7 ${timeStr}`;
        uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
        uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
        if (allErrors.length === 0) {
          stateStore.setHasCompletedManualSync(true);
        }
        stateStore.recordSyncedBooks(stats.syncedBooks);
        stateStore.savePersistedState();
        stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.warnings = stats.warnings;
        const toastMsg = stats.added > 0 && bookTitlesHint ? `Reading Sync \u2014 Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}` : `Reading Sync \u2014 ${summary}`;
        await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
        return stats;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        uiState.statusText = "Import failed.";
        uiState.statusLevel = "error";
        uiState.lastSummary = msg;
        uiState.errors = [msg];
        await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
        throw err;
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    async function importFilesWithAdapter(adapterId, files, opts = {}) {
      const panel = getPanelController();
      const isDryRun = Boolean(opts && opts.dryRun === true);
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      if (runtimeState.syncInProgress) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
        return null;
      }
      const adapter15 = registry.getAdapter(adapterId);
      if (!adapter15) {
        throw new Error(`Adapter not found: ${adapterId}`);
      }
      const fileList = Array.from(files || []).filter(Boolean);
      if (fileList.length === 0) return null;
      runtimeState.pendingFilePayloads = null;
      clearPendingPreviewCache();
      uiState.preview = null;
      runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
      const declaredBatchBytes = fileList.reduce(
        (sum, f) => sum + (f && typeof f.size === "number" && f.size > 0 ? f.size : 0),
        0
      );
      if (declaredBatchBytes > MAX_IMPORT_BATCH_BYTES) {
        const msg = `Selected files total ${(declaredBatchBytes / (1024 * 1024)).toFixed(
          1
        )} MB, which exceeds the 50 MB per-batch import limit. Please import them in smaller batches.`;
        uiState.errors = [msg];
        uiState.statusText = "Import failed.";
        uiState.statusLevel = "error";
        uiState.lastSummary = msg;
        panel.renderPanel();
        await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
        return {
          booksProcessed: 0,
          added: 0,
          updated: 0,
          unchanged: 0,
          skippedLocalEdit: 0,
          skippedDeleted: 0,
          errors: [msg]
        };
      }
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      const shouldAbort = () => runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      uiState.warnings = stateStore.mergeStorageWarnings([]);
      uiState.errors = [];
      uiState.statusLevel = "info";
      uiState.statusText = fileList.length === 1 ? `${isDryRun ? "Previewing" : "Importing"} ${fileList[0].name || "file"}\u2026` : `${isDryRun ? "Previewing" : "Importing"} ${fileList.length} files\u2026`;
      panel.renderPanel();
      const settings = getSettings();
      const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
      const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
      const combinedPayloads = [];
      const errors = [];
      let totalReadBytes = 0;
      const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Importing");
      try {
        for (let i = 0; i < fileList.length; i++) {
          const file = fileList[i];
          if (shouldAbort()) break;
          const fileName = String(file && file.name || "import.json");
          panel.updateStatusInPlace(
            `${isDryRun ? "Reading" : "Importing"} ${fileName} (${i + 1}/${fileList.length})\u2026`,
            "info"
          );
          try {
            const size = file && typeof file.size === "number" ? file.size : 0;
            if (size > MAX_IMPORT_FILE_BYTES) {
              throw new Error(
                `File is too large (${(size / (1024 * 1024)).toFixed(
                  1
                )} MB). Maximum allowed size is 25 MB.`
              );
            }
            if (!file || typeof file.text !== "function") {
              throw new Error("Could not read file contents.");
            }
            const fileText = await file.text();
            const fileBytes = getUtf8ByteLength(fileText);
            if (fileBytes > MAX_IMPORT_FILE_BYTES) {
              throw new Error("File contents exceed the 25 MB safety limit.");
            }
            totalReadBytes += fileBytes;
            if (totalReadBytes > MAX_IMPORT_BATCH_BYTES) {
              throw new Error(
                "Selected files exceed the 50 MB per-batch import limit. Please import them in smaller batches."
              );
            }
            let binaryBytes;
            if (adapter15.readAsBinary === true && typeof file.arrayBuffer === "function") {
              const buf = await file.arrayBuffer();
              if (buf && buf.byteLength > MAX_IMPORT_FILE_BYTES) {
                throw new Error("Binary file contents exceed the 25 MB safety limit.");
              }
              binaryBytes = new Uint8Array(buf);
            }
            const payloads = await adapter15.fetch({
              settings,
              fileName,
              fileText,
              fileBytes: binaryBytes,
              logger: console
            });
            if (Array.isArray(payloads)) {
              appendAll(combinedPayloads, payloads);
            }
          } catch (fileErr) {
            errors.push(
              `${fileName}: ${fileErr && fileErr.message ? fileErr.message : String(fileErr)}`
            );
          }
        }
        if (shouldAbort()) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Import cancelled.";
          uiState.statusLevel = "warning";
          return {
            booksProcessed: 0,
            added: 0,
            updated: 0,
            unchanged: 0,
            skippedLocalEdit: 0,
            skippedDeleted: 0,
            aborted: true,
            errors
          };
        }
        if (combinedPayloads.length === 0) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.errors = errors;
          if (errors.length > 0) {
            uiState.statusText = "Import failed.";
            uiState.statusLevel = "error";
            uiState.lastSummary = errors[0];
            await notify(`Reading Sync import failed: ${errors[0]}`, "error", notifyOpts);
          } else {
            uiState.statusText = "No highlights or notes found in selected file(s).";
            uiState.statusLevel = "info";
            uiState.lastSummary = fileList.map((f) => f.name).filter(Boolean).join(", ");
            await notify(
              "Reading Sync: no highlights or notes found in selected file(s).",
              "info",
              notifyOpts
            );
          }
          return {
            booksProcessed: 0,
            added: 0,
            updated: 0,
            unchanged: 0,
            skippedLocalEdit: 0,
            skippedDeleted: 0,
            errors
          };
        }
        const stats = await engine.syncPayloads(api, combinedPayloads, settings, {
          dryRun: isDryRun,
          shouldAbort,
          onProgress,
          ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : void 0,
          tombstoneSyncIds: tombstoneIds || void 0
        });
        const allErrors = [...errors, ...stats.errors || []];
        stats.errors = allErrors;
        uiState.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.errors = allErrors;
        if (stats.aborted) {
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          uiState.preview = null;
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Import cancelled.";
          uiState.statusLevel = "warning";
          return stats;
        }
        if (isDryRun) {
          const firstFileName = fileList[0] && fileList[0].name ? String(fileList[0].name) : "";
          const sourceLabel = fileList.length === 1 && firstFileName ? `${adapter15.name} (${firstFileName})` : `${adapter15.name} (${fileList.length} files)`;
          if (shouldBypassEmptyDropOrFolderPreview(opts, stats, allErrors)) {
            runtimeState.pendingFilePayloads = null;
            clearPendingPreviewCache();
            uiState.preview = null;
            runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
            uiState.statusText = `Everything in ${sourceLabel} is already synced (${stats.unchanged || 0} already in Logseq \u2014 nothing new to import).`;
            uiState.statusLevel = "success";
            await notify(`Reading Sync: ${uiState.statusText}`, "success", notifyOpts);
            return {
              ...stats,
              sourceType: "file",
              sourceLabel,
              adapterId,
              totalAdded: 0,
              totalUpdated: 0,
              skippedPreview: true
            };
          }
          const preview = panel.buildPreviewState(stats, {
            sourceType: "file",
            sourceLabel,
            adapterId,
            errors: allErrors
          });
          runtimeState.pendingFilePayloads = preview.totalAdded + preview.totalUpdated > 0 ? {
            adapterId,
            adapterName: adapter15.name,
            payloads: combinedPayloads,
            fileErrors: errors
          } : null;
          if (runtimeState.pendingFilePayloads && stats && stats.prefetchedState) {
            runtimeState.pendingPreviewCache = {
              prefetchedState: stats.prefetchedState,
              graphEpoch: myEpoch,
              settingsHash: computeSettingsHash(settings),
              sourceType: "file",
              adapterId
            };
          }
          uiState.preview = preview;
          uiState.statusText = `Preview ready \u2014 ${stats.added} new, ${stats.updated} updated across ${stats.booksProcessed} book${stats.booksProcessed === 1 ? "" : "s"}.`;
          uiState.statusLevel = allErrors.length > 0 || stats.warnings && stats.warnings.length > 0 ? "warning" : "info";
          await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
          return preview;
        }
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        uiState.preview = null;
        runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
        if (stateStore.recordTombstones(stats.syncedEntryIds)) {
          stateStore.saveTombstones();
        }
        const manifest = stateStore.buildHistoryManifest(stats);
        stateStore.recordSyncHistory({
          source: adapter15.name,
          added: stats.added,
          updated: stats.updated,
          unchanged: stats.unchanged,
          skippedLocalEdit: stats.skippedLocalEdit,
          skippedDeleted: stats.skippedDeleted,
          bookCount: stats.booksProcessed,
          ok: allErrors.length === 0,
          error: allErrors.length > 0 ? allErrors[0] : void 0,
          ...manifest || {}
        });
        const timeStr = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        const summary = formatStats(`Imported ${adapter15.name}`, stats);
        const bookTitlesHint = formatBookTitlesHint(stats.syncedBooks, 3);
        uiState.lastSyncedAt = timeStr;
        uiState.lastSummary = `${summary} \xB7 ${timeStr}`;
        uiState.statusText = allErrors.length > 0 ? "Import finished with warnings." : "Import complete.";
        uiState.statusLevel = allErrors.length > 0 ? "warning" : "success";
        if (allErrors.length === 0) {
          stateStore.setHasCompletedManualSync(true);
        }
        stateStore.recordSyncedBooks(stats.syncedBooks);
        stateStore.savePersistedState();
        stats.warnings = stateStore.mergeStorageWarnings(stats.warnings || []);
        uiState.warnings = stats.warnings;
        const toastMsg = stats.added > 0 && bookTitlesHint ? `Reading Sync \u2014 Imported ${stats.added} new note${stats.added === 1 ? "" : "s"} in ${bookTitlesHint}` : `Reading Sync \u2014 ${summary}`;
        await notify(toastMsg, allErrors.length > 0 ? "warning" : "success", notifyOpts);
        return stats;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        uiState.statusText = "Import failed.";
        uiState.statusLevel = "error";
        uiState.lastSummary = msg;
        uiState.errors = [msg];
        await notify(`Reading Sync import failed: ${msg}`, "error", notifyOpts);
        throw err;
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    async function importFileWithAdapter(adapterId, fileName, fileText, opts = {}) {
      const text = String(fileText == null ? "" : fileText);
      const pseudoFile = {
        name: fileName || "import.json",
        size: getUtf8ByteLength(text),
        async text() {
          return text;
        }
      };
      return importFilesWithAdapter(adapterId, [pseudoFile], opts);
    }
    return {
      readEntryFilesRecursive,
      extractFilesFromDataTransfer,
      handleFolderOrDropImport,
      autoDetectAndImportFiles,
      importFilesWithAdapter,
      importFileWithAdapter,
      commitFilePayloads
    };
  }

  // src/runtime/remote-sync.js
  function createRemoteSyncController({
    api,
    registry,
    engine,
    fetchFn,
    uiState,
    runtimeState,
    stateStore,
    scheduler,
    auth,
    getSettings,
    notify,
    clearPendingPreviewCache,
    getPanelController,
    getImportPipeline,
    getPreferredRemoteAdapter: getPreferredRemoteAdapter2
  }) {
    let legacyMigrationPromise = null;
    function getRemoteEmptyHint(remotes) {
      const withHint = (remotes || []).find((r) => r && r.emptyHint);
      return withHint && withHint.emptyHint || "No highlights or notes were returned by this source yet.";
    }
    function getSessionExpiredFallbackMsg(adapter15) {
      const name = adapter15 && adapter15.name || "your server";
      return `Your ${name} session expired. Sign in again from the Library Server tab.`;
    }
    async function safeCheckIsDbGraph2() {
      if (!api || !api.App || typeof api.App.checkCurrentIsDbGraph !== "function") {
        return null;
      }
      try {
        return Boolean(await api.App.checkCurrentIsDbGraph());
      } catch (_) {
        return null;
      }
    }
    async function resolveEmptySchemaReport(settings) {
      const isDbGraph = await safeCheckIsDbGraph2();
      if (isDbGraph === null) return null;
      if (isDbGraph === false) {
        return {
          isDbGraph: false,
          bookTag: String(settings.bookTag || "Book").trim(),
          matchedBookTag: false,
          matchedProperties: [],
          missingProperties: []
        };
      }
      if (engine && typeof engine.resolveSchema === "function") {
        try {
          const schema = await engine.resolveSchema(api, settings, true, { dryRun: true });
          return {
            isDbGraph: Boolean(schema && schema.isDbGraph),
            bookTag: String(settings.bookTag || "Book").trim(),
            matchedBookTag: Boolean(schema && schema.matchedBookTag),
            matchedProperties: Array.isArray(schema && schema.matchedMetadataProps) ? [...schema.matchedMetadataProps] : [],
            missingProperties: Array.isArray(schema && schema.missingMetadataProps) ? [...schema.missingMetadataProps] : []
          };
        } catch (_) {
          return null;
        }
      }
      return null;
    }
    function needsLegacyGrimmoryMigration() {
      const settings = getSettings();
      const legacyPassword = settings && typeof settings.grimmoryPassword === "string" ? settings.grimmoryPassword : "";
      const url = settings && settings.grimmoryUrl ? String(settings.grimmoryUrl).trim() : "";
      const username = settings && settings.grimmoryUsername ? String(settings.grimmoryUsername).trim() : "";
      if (!legacyPassword || !url || !username) return false;
      const grimmory = registry && typeof registry.getAdapter === "function" ? registry.getAdapter("grimmory") : null;
      if (!grimmory || typeof grimmory.signIn !== "function") return false;
      if (auth.getSession("grimmory")) return false;
      return true;
    }
    async function maybeMigrateLegacyGrimmoryPassword() {
      if (legacyMigrationPromise) {
        return legacyMigrationPromise;
      }
      if (!needsLegacyGrimmoryMigration()) {
        return { migrated: false };
      }
      const settings = getSettings();
      const legacyPassword = String(settings.grimmoryPassword);
      const url = String(settings.grimmoryUrl).trim();
      const username = String(settings.grimmoryUsername).trim();
      const grimmory = registry.getAdapter("grimmory");
      legacyMigrationPromise = (async () => {
        try {
          const res = await grimmory.signIn({
            url,
            username,
            password: legacyPassword,
            settings,
            fetchFn
          });
          if (!res || res.ok === false || !res.session) {
            return { migrated: false };
          }
          auth.setSession("grimmory", res.session, {
            persist: true,
            allowBasicSecret: false
          });
          delete runtimeState.sessionExpiredMap.grimmory;
          const scrubPatch = { grimmoryPassword: "" };
          runtimeState.pendingSettingsPatch = {
            ...runtimeState.pendingSettingsPatch || {},
            ...scrubPatch
          };
          runtimeState.selfSettingsUpdateUntil = Date.now() + 2e3;
          if (api && typeof api.updateSettings === "function") {
            await api.updateSettings(scrubPatch);
          } else if (api) {
            api.settings = { ...api.settings || {}, ...scrubPatch };
          }
          return { migrated: true };
        } catch (err) {
          safeLogWarn("[Reading Sync] Legacy Grimmory password migration deferred:", err);
          return { migrated: false };
        } finally {
          legacyMigrationPromise = null;
        }
      })();
      return legacyMigrationPromise;
    }
    async function signOutAdapter(adapterId) {
      const id = String(adapterId || "").trim();
      if (!id) return false;
      const adapter15 = registry && typeof registry.getAdapter === "function" ? registry.getAdapter(id) : null;
      const adapterName = adapter15 && adapter15.name || id;
      if (adapter15 && typeof adapter15.signOut === "function") {
        try {
          await adapter15.signOut({
            settings: getSettings(),
            session: auth.getSession(id),
            fetchFn
          });
        } catch (_) {
        }
      }
      auth.clearSession(id);
      delete runtimeState.sessionExpiredMap[id];
      if (uiState.showQuickSetup && uiState.quickSetupAdapterId === id) {
        uiState.showQuickSetup = false;
        uiState.quickSetupError = "";
      }
      uiState.statusText = `Signed out of ${adapterName}.`;
      uiState.statusLevel = "info";
      getPanelController().renderPanel();
      return true;
    }
    async function toggleServerEnabled(adapterId, explicitEnabled) {
      const id = String(adapterId || "").trim();
      if (!id) return false;
      const adapter15 = registry && typeof registry.getAdapter === "function" ? registry.getAdapter(id) : null;
      const adapterName = adapter15 && adapter15.name || id;
      const settings = getSettings();
      const enabledKey = `${id}Enabled`;
      const currentlyEnabled = settings[enabledKey] !== false;
      const nextEnabled = typeof explicitEnabled === "boolean" ? explicitEnabled : !currentlyEnabled;
      const patch = { [enabledKey]: nextEnabled };
      const prevPending = runtimeState.pendingSettingsPatch;
      runtimeState.pendingSettingsPatch = {
        ...runtimeState.pendingSettingsPatch || {},
        ...patch
      };
      runtimeState.selfSettingsUpdateUntil = Date.now() + 2e3;
      try {
        if (api && typeof api.updateSettings === "function") {
          await api.updateSettings(patch);
        } else if (api) {
          api.settings = { ...api.settings || {}, ...patch };
        }
      } catch (err) {
        runtimeState.pendingSettingsPatch = prevPending;
        runtimeState.selfSettingsUpdateUntil = 0;
        throw err;
      }
      uiState.statusText = nextEnabled ? `Resumed ${adapterName} sync.` : `Paused ${adapterName} sync (login saved).`;
      uiState.statusLevel = nextEnabled ? "success" : "info";
      getPanelController().renderPanel();
      return nextEnabled;
    }
    async function saveQuickSetup(adapterIdOrValues, maybeValues, keepSignedInArg) {
      const panel = getPanelController();
      let adapterId = "";
      let rawValues = {};
      let keepSignedInOverride;
      if (typeof adapterIdOrValues === "string") {
        adapterId = adapterIdOrValues.trim();
        rawValues = maybeValues && typeof maybeValues === "object" ? { ...maybeValues } : {};
        if (typeof keepSignedInArg === "boolean") {
          keepSignedInOverride = keepSignedInArg;
        } else if (typeof rawValues.keepSignedIn === "boolean") {
          keepSignedInOverride = rawValues.keepSignedIn;
        }
      } else if (adapterIdOrValues && typeof adapterIdOrValues === "object") {
        rawValues = { ...adapterIdOrValues };
        adapterId = String(rawValues.adapterId || "").trim();
        if (typeof rawValues.keepSignedIn === "boolean") {
          keepSignedInOverride = rawValues.keepSignedIn;
        } else if (typeof maybeValues === "boolean") {
          keepSignedInOverride = maybeValues;
        }
      }
      if (!adapterId) {
        adapterId = uiState.quickSetupAdapterId || (registry && typeof registry.getAdapter === "function" && registry.getAdapter("grimmory") ? "grimmory" : getPreferredRemoteAdapter2() && getPreferredRemoteAdapter2().id || "grimmory");
      }
      const adapter15 = registry && typeof registry.getAdapter === "function" ? registry.getAdapter(adapterId) : null;
      const adapterName = adapter15 && adapter15.name || adapterId;
      const authType = adapter15 && adapter15.authType || "";
      const defaultKeepSignedIn = adapter15 && adapter15.quickSetup && typeof adapter15.quickSetup.defaultKeepSignedIn === "boolean" ? adapter15.quickSetup.defaultKeepSignedIn : true;
      const keepSignedIn = typeof keepSignedInOverride === "boolean" ? keepSignedInOverride : defaultKeepSignedIn;
      uiState.quickSetupAdapterId = adapterId;
      if (runtimeState.syncInProgress) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = "A sync or connection test is already running. Please wait a moment and try again.";
        panel.renderPanel();
        return null;
      }
      const settings = getSettings();
      const values = { ...rawValues };
      delete values.adapterId;
      delete values.keepSignedIn;
      const schemaFields = adapter15 && adapter15.quickSetup && Array.isArray(adapter15.quickSetup.fields) ? adapter15.quickSetup.fields : null;
      if (values.url != null) {
        values.url = String(values.url).trim();
      }
      if (values.username != null) {
        values.username = String(values.username).trim();
      }
      if (schemaFields) {
        for (const field of schemaFields) {
          if (!field || !field.id || !field.required) continue;
          const val = values[field.id] != null ? String(values[field.id]).trim() : "";
          if (!val) {
            uiState.showQuickSetup = true;
            uiState.quickSetupError = adapterId === "grimmory" ? "Please enter your server URL, web username, and password." : `Please fill in ${field.label || field.id}.`;
            panel.renderPanel();
            return null;
          }
        }
      } else if (adapterId === "grimmory") {
        if (!values.url || !values.username || !values.password) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Please enter your server URL, web username, and password.";
          panel.renderPanel();
          return null;
        }
      }
      if (values.url) {
        let normalizedUrl = values.url.replace(/\/+$/, "");
        if (model_default && typeof model_default.normalizeBaseUrl === "function") {
          try {
            normalizedUrl = model_default.normalizeBaseUrl(values.url);
          } catch (err) {
            uiState.showQuickSetup = true;
            uiState.quickSetupError = err && err.message ? err.message : String(err);
            panel.renderPanel();
            return null;
          }
        }
        if (!normalizedUrl) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "Please enter a valid server URL.";
          panel.renderPanel();
          return null;
        }
        values.url = normalizedUrl;
      }
      const nonSecretPatch = buildNonSecretSettingsPatch(adapterId, values);
      const candidateSettings = { ...settings, ...nonSecretPatch };
      if (values.url && checkInsecureHttp(values.url) && !candidateSettings.allowInsecureHttp) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = 'Unencrypted http:// URLs are blocked for security. Use https://, or enable "Allow insecure HTTP connections" under Automatic Sync & Safety (Library Servers Only) in Settings.';
        panel.renderPanel();
        return null;
      }
      uiState.quickSetupError = "";
      if (!adapter15) {
        uiState.showQuickSetup = true;
        uiState.quickSetupError = `Could not find the ${adapterId === "grimmory" ? "Grimmory" : adapterName} connection module. Try reloading the plugin.`;
        panel.renderPanel();
        return null;
      }
      if (typeof adapter15.onSettingsChanged === "function") {
        try {
          adapter15.onSettingsChanged();
        } catch (_) {
        }
      }
      const allowBasicSecret = authType === "webdav";
      let sessionToPersist = null;
      let returnResults = null;
      if (typeof adapter15.signIn === "function") {
        const myEpoch = runtimeState.graphEpoch;
        const controller = createAbortControllerSafe();
        runtimeState.activeAbortController = controller;
        runtimeState.syncInProgress = true;
        uiState.busy = true;
        panel.renderPanel();
        try {
          const signInCtx = {
            ...values,
            credentials: values,
            fields: values,
            settings: candidateSettings,
            fetchFn,
            logger: console,
            signal: controller ? controller.signal : void 0,
            onSessionUpdated: (next) => auth.updateSessionTokens(adapterId, next)
          };
          const res = await adapter15.signIn(signInCtx);
          if (runtimeState.graphEpoch !== myEpoch) {
            uiState.showQuickSetup = true;
            uiState.quickSetupError = "Graph changed during sign-in.";
            return { ok: false, aborted: true, error: "Graph changed during sign-in." };
          }
          if (!res || res.ok === false || !res.session) {
            const errMsg = res && res.error || "Check your server address, username, and password.";
            uiState.showQuickSetup = true;
            uiState.quickSetupError = errMsg;
            return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
          }
          sessionToPersist = res.session;
          returnResults = [
            {
              adapter: adapterName,
              id: adapterId,
              ok: true,
              ...res.info && typeof res.info === "object" ? res.info : {}
            }
          ];
        } catch (err) {
          if (isAbortError3(err)) {
            uiState.showQuickSetup = true;
            uiState.quickSetupError = "Sign-in cancelled.";
            return { ok: false, aborted: true, error: "Sign-in cancelled." };
          }
          const errMsg = formatErrorWithCorsHint(err, values.url || "");
          uiState.showQuickSetup = true;
          uiState.quickSetupError = errMsg;
          return [{ adapter: adapterName, id: adapterId, ok: false, error: errMsg }];
        } finally {
          if (!allowBasicSecret) {
            values.password = "";
            values.clientSecret = "";
          }
          runtimeState.syncInProgress = false;
          runtimeState.activeAbortController = null;
          uiState.busy = false;
        }
      } else {
        const candidateSession = {};
        for (const [k, v] of Object.entries(values)) {
          if (v !== void 0 && v !== null && v !== "") candidateSession[k] = v;
        }
        const results = await testRemoteConnection({
          settingsOverride: candidateSettings,
          sessionOverride: { [adapterId]: candidateSession },
          adapterId,
          suppressFeedback: true
        });
        if (results === null) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = "A sync or connection test is already running. Please wait a moment and try again.";
          panel.renderPanel();
          return null;
        }
        if (results && results.aborted) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = results.error || "Connection test cancelled.";
          panel.renderPanel();
          return results;
        }
        const adapterResult = Array.isArray(results) ? results.find((r) => r && r.id === adapterId) : null;
        if (!adapterResult || !adapterResult.ok) {
          uiState.showQuickSetup = true;
          uiState.quickSetupError = adapterResult && adapterResult.error || results && results.error || "Check your server address, username, and password.";
          panel.renderPanel();
          return results;
        }
        sessionToPersist = candidateSession;
        returnResults = results;
      }
      auth.setSession(adapterId, sessionToPersist, {
        persist: keepSignedIn,
        allowBasicSecret
      });
      if (!allowBasicSecret) {
        values.password = "";
        values.clientSecret = "";
      }
      delete runtimeState.sessionExpiredMap[adapterId];
      if (adapterId === "grimmory" && settings && settings.grimmoryPassword) {
        nonSecretPatch.grimmoryPassword = "";
      }
      const prevPending = runtimeState.pendingSettingsPatch;
      runtimeState.pendingSettingsPatch = {
        ...runtimeState.pendingSettingsPatch || {},
        ...nonSecretPatch
      };
      runtimeState.selfSettingsUpdateUntil = Date.now() + 2e3;
      try {
        if (api && typeof api.updateSettings === "function") {
          await api.updateSettings(nonSecretPatch);
        } else if (api) {
          api.settings = { ...api.settings || {}, ...nonSecretPatch };
        }
      } catch (err) {
        runtimeState.pendingSettingsPatch = prevPending;
        runtimeState.selfSettingsUpdateUntil = 0;
        uiState.showQuickSetup = true;
        uiState.quickSetupError = err && err.message ? err.message : "Could not save plugin settings.";
        panel.renderPanel();
        return null;
      }
      uiState.selectedServerId = adapterId;
      uiState.showQuickSetup = false;
      uiState.quickSetupError = "";
      uiState.statusText = `Connected to ${adapterName}.`;
      uiState.statusLevel = "success";
      panel.renderPanel();
      return returnResults;
    }
    async function testRemoteConnection(opts = {}) {
      const panel = getPanelController();
      const settingsOverride = opts && opts.settingsOverride ? opts.settingsOverride : null;
      const sessionOverride = opts && opts.sessionOverride ? opts.sessionOverride : null;
      const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
      const suppressFeedback = Boolean(opts && opts.suppressFeedback);
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      if (runtimeState.syncInProgress) {
        if (!suppressFeedback) {
          await notify("Reading Sync is already running.", "info", notifyOpts);
        }
        return null;
      }
      const settings = settingsOverride || getSettings();
      const resolveSession = (id) => {
        if (sessionOverride && Object.prototype.hasOwnProperty.call(sessionOverride, id)) {
          return sessionOverride[id];
        }
        return auth.getSession(id);
      };
      let remotes = registry.getRemoteAdapters().filter((a) => Boolean(a.isConfigured(settings, resolveSession(a.id))));
      if (targetAdapterId) {
        remotes = remotes.filter((a) => a.id === targetAdapterId);
      }
      if (remotes.length === 0) {
        if (!suppressFeedback) {
          uiState.statusText = "Connect a library server on the Library Server tab first.";
          uiState.statusLevel = "warning";
          uiState.warnings = [];
          uiState.errors = [];
          panel.renderPanel();
          await notify(
            "Reading Sync: please configure a remote source first.",
            "warning",
            notifyOpts
          );
        }
        return null;
      }
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      if (!suppressFeedback) {
        uiState.statusText = "Testing connection to " + remotes.map((r) => r.name).join(", ") + "\u2026";
        uiState.statusLevel = "info";
        uiState.warnings = stateStore.mergeStorageWarnings(
          collectInsecureHttpWarnings(settings, remotes)
        );
        uiState.errors = [];
      }
      panel.renderPanel();
      const collectedWarnings = suppressFeedback ? [] : uiState.warnings;
      try {
        const results = [];
        for (const adapter15 of remotes) {
          if (runtimeState.graphEpoch !== myEpoch || controller && controller.signal.aborted) {
            break;
          }
          const adapterSession = resolveSession(adapter15.id);
          const adapterUrl = adapterSession && adapterSession.baseUrl || settings && settings[`${adapter15.id}Url`] || "";
          try {
            const onSessionUpdated = (next) => auth.updateSessionTokens(adapter15.id, next);
            let info;
            if (typeof adapter15.testConnection === "function") {
              info = await adapter15.testConnection({
                settings,
                session: adapterSession,
                onSessionUpdated,
                fetchFn,
                logger: console,
                signal: controller ? controller.signal : void 0
              });
            } else {
              const payloads = await adapter15.fetch({
                settings,
                session: adapterSession,
                onSessionUpdated,
                fetchFn,
                logger: console,
                signal: controller ? controller.signal : void 0
              });
              const entryCount = (payloads || []).reduce(
                (sum, p) => sum + (Array.isArray(p && p.entries) ? p.entries.length : 0),
                0
              );
              info = { ok: true, bookCount: (payloads || []).length, entryCount };
            }
            if (info && info.ok !== false) {
              delete runtimeState.sessionExpiredMap[adapter15.id];
            } else if (info && isSessionExpiredError(info)) {
              runtimeState.sessionExpiredMap[adapter15.id] = true;
            }
            if (info && info.insecureHttp) {
              const warn = `${adapter15.name}: Connected over unencrypted http://. Use https:// for security.`;
              if (!collectedWarnings.includes(warn)) {
                collectedWarnings.push(warn);
              }
            }
            results.push({
              adapter: adapter15.name,
              id: adapter15.id,
              emptyHint: adapter15.emptyHint || "",
              ...info
            });
          } catch (err) {
            if (isAbortError3(err)) {
              if (!suppressFeedback) {
                uiState.statusText = "Connection test cancelled.";
                uiState.statusLevel = "warning";
              }
              return { ok: false, aborted: true, error: "Connection test cancelled." };
            }
            if (isSessionExpiredError(err)) {
              runtimeState.sessionExpiredMap[adapter15.id] = true;
            }
            const msg2 = err && err.message ? formatErrorWithCorsHint(err, adapterUrl) : isSessionExpiredError(err) ? getSessionExpiredFallbackMsg(adapter15) : formatErrorWithCorsHint(err, adapterUrl);
            results.push({
              adapter: adapter15.name,
              id: adapter15.id,
              ok: false,
              code: err && err.code ? err.code : void 0,
              error: msg2
            });
          }
        }
        if (runtimeState.graphEpoch !== myEpoch) {
          return { ok: false, aborted: true, error: "Graph changed during connection test." };
        }
        const succeeded = results.filter((r) => r.ok);
        const failed = results.filter((r) => !r.ok);
        const totalEntries = succeeded.reduce((sum, r) => sum + (Number(r.entryCount) || 0), 0);
        const perAdapterSummary = results.map((r) => {
          if (!r.ok) return `${r.adapter}: failed (${r.error})`;
          return `${r.adapter}: ${r.entryCount} highlight${r.entryCount === 1 ? "" : "s"}/note${r.entryCount === 1 ? "" : "s"} across ${r.bookCount} book${r.bookCount === 1 ? "" : "s"}`;
        });
        if (succeeded.length === 0) {
          if (!suppressFeedback) {
            const msg2 = failed[0] ? failed[0].error : "Connection failed.";
            uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
            uiState.statusText = "Connection failed.";
            uiState.statusLevel = "error";
            uiState.lastSummary = perAdapterSummary.join(" \xB7 ");
            await notify(`Reading Sync connection failed: ${msg2}`, "error", notifyOpts);
          }
          return results;
        }
        if (suppressFeedback && failed.length > 0) {
          return results;
        }
        uiState.errors = failed.map((r) => `${r.adapter}: ${r.error}`);
        if (suppressFeedback) {
          uiState.warnings = collectedWarnings;
        }
        const hasWarnings = failed.length > 0 || uiState.warnings.length > 0;
        const connectedNames = succeeded.map((r) => r.adapter).join(", ");
        const msg = succeeded.length === 1 && failed.length === 0 ? `Connected to ${succeeded[0].adapter} \u2014 found ${succeeded[0].entryCount} highlight${succeeded[0].entryCount === 1 ? "" : "s"}/note${succeeded[0].entryCount === 1 ? "" : "s"} across ${succeeded[0].bookCount} book${succeeded[0].bookCount === 1 ? "" : "s"}.` : `Connected to ${connectedNames} (${succeeded.length}/${results.length} succeeded).`;
        uiState.statusText = msg;
        uiState.statusLevel = hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success";
        uiState.lastSummary = totalEntries === 0 && failed.length === 0 ? getRemoteEmptyHint(succeeded) : `${perAdapterSummary.join(" \xB7 ")} \xB7 Checked at ${(/* @__PURE__ */ new Date()).toLocaleTimeString()}`;
        if (!suppressFeedback) {
          await notify(
            `Reading Sync: ${msg}${hasWarnings && failed.length > 0 ? " " + failed[0].error : ""}`,
            hasWarnings ? "warning" : totalEntries === 0 ? "info" : "success",
            notifyOpts
          );
        }
        return results;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        if (!suppressFeedback) {
          uiState.statusText = isAbortError3(err) ? "Connection test cancelled." : "Connection failed.";
          uiState.statusLevel = isAbortError3(err) ? "warning" : "error";
          uiState.lastSummary = msg;
          uiState.errors = isAbortError3(err) ? [] : [msg];
          await notify(
            `Reading Sync connection failed: ${msg}`,
            isAbortError3(err) ? "warning" : "error",
            notifyOpts
          );
        }
        return { ok: false, error: msg };
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    async function runRemoteSync(opts = {}) {
      const panel = getPanelController();
      const isSilent = Boolean(opts && opts.silent);
      const isDryRun = Boolean(opts && opts.dryRun);
      const isFullResync = Boolean(opts && opts.fullResync);
      const providedPrefetchedState = opts && opts.prefetchedState && typeof opts.prefetchedState === "object" ? opts.prefetchedState : null;
      const hasExplicitSelectedIds = Boolean(opts && Array.isArray(opts.selectedBookIds));
      const explicitSelectedIds = hasExplicitSelectedIds ? opts.selectedBookIds : null;
      const targetAdapterId = opts && opts.adapterId ? String(opts.adapterId) : "";
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      if (isSilent) {
        const allowed = await scheduler.checkTargetGraphGuard(true);
        if (!allowed) return null;
      }
      if (runtimeState.syncInProgress) {
        if (!isSilent) await notify("Reading Sync is already running.", "info", notifyOpts);
        return null;
      }
      if (needsLegacyGrimmoryMigration()) {
        runtimeState.syncInProgress = true;
        try {
          await maybeMigrateLegacyGrimmoryPassword();
        } finally {
          runtimeState.syncInProgress = false;
        }
      }
      const settings = getSettings();
      let remotes = registry.getRemoteAdapters().filter((a) => Boolean(a.isConfigured(settings, auth.getSession(a.id))));
      if (targetAdapterId) {
        remotes = remotes.filter((a) => a.id === targetAdapterId);
      }
      if (remotes.length === 0) {
        uiState.statusText = "Connect a library server on the Library Server tab first.";
        uiState.statusLevel = "warning";
        panel.renderPanel();
        if (!isSilent) {
          await notify(
            "Reading Sync: please configure a remote source first.",
            "warning",
            notifyOpts
          );
        }
        return null;
      }
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      const shouldAbort = () => runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);
      if (isDryRun || !providedPrefetchedState) {
        clearPendingPreviewCache();
      }
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      uiState.warnings = stateStore.mergeStorageWarnings(
        collectInsecureHttpWarnings(settings, remotes)
      );
      uiState.errors = [];
      uiState.statusLevel = "info";
      uiState.statusText = (isDryRun ? "Previewing sync from " : isFullResync ? "Running full resync from " : "Syncing from ") + remotes.map((r) => r.name).join(", ") + "\u2026";
      panel.renderPanel();
      const combined = {
        dryRun: isDryRun,
        booksProcessed: 0,
        added: 0,
        updated: 0,
        unchanged: 0,
        skippedLocalEdit: 0,
        skippedDeleted: 0,
        syncedEntryIds: [],
        createdBlocks: [],
        createdBlocksTotal: 0,
        fetchedEntries: 0,
        aborted: false,
        syncedBooks: [],
        sampleNotes: [],
        schemaReport: null,
        warnings: [...uiState.warnings],
        errors: []
      };
      const pendingCursors = {};
      const onProgress = panel.createProgressHandler(isDryRun ? "Previewing" : "Syncing");
      let succeededAdapters = 0;
      let cachedDryRunPrefetch = null;
      const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
      const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
      try {
        for (const adapter15 of remotes) {
          if (shouldAbort()) {
            combined.aborted = true;
            break;
          }
          const adapterSession = auth.getSession(adapter15.id);
          const adapterUrl = adapterSession && adapterSession.baseUrl || settings && settings[`${adapter15.id}Url`] || "";
          try {
            panel.updateStatusInPlace(
              `${isDryRun ? "Fetching preview from" : "Fetching from"} ${adapter15.name}\u2026`,
              "info"
            );
            const existingCursor = !isFullResync ? stateStore.getCursor(adapter15.id) : void 0;
            const fetchResult = await adapter15.fetch({
              settings,
              session: adapterSession,
              onSessionUpdated: (next) => auth.updateSessionTokens(adapter15.id, next),
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : void 0,
              cursor: existingCursor,
              since: existingCursor,
              returnEnvelope: true,
              fullResync: isFullResync
            });
            if (shouldAbort()) {
              combined.aborted = true;
              break;
            }
            delete runtimeState.sessionExpiredMap[adapter15.id];
            let payloads;
            let nextCursor = null;
            let envelopeWarnings = [];
            if (Array.isArray(fetchResult)) {
              payloads = fetchResult;
            } else if (fetchResult && typeof fetchResult === "object") {
              payloads = Array.isArray(fetchResult.payloads) ? fetchResult.payloads : [];
              if (typeof fetchResult.nextCursor === "string" && fetchResult.nextCursor.trim()) {
                nextCursor = fetchResult.nextCursor.trim();
              }
              if (Array.isArray(fetchResult.warnings)) {
                envelopeWarnings = fetchResult.warnings;
              }
            } else {
              payloads = [];
            }
            for (let i = 0; i < envelopeWarnings.length; i++) {
              const w = String(envelopeWarnings[i] || "").trim();
              if (w && !combined.warnings.includes(w)) {
                combined.warnings.push(w);
              }
            }
            for (let i = 0; i < payloads.length; i++) {
              const p = payloads[i];
              combined.fetchedEntries += Array.isArray(p && p.entries) ? p.entries.length : 0;
            }
            const stats = await engine.syncPayloads(api, payloads, settings, {
              dryRun: isDryRun,
              shouldAbort,
              onProgress,
              selectedBookIds: !isDryRun && hasExplicitSelectedIds ? explicitSelectedIds : void 0,
              ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : void 0,
              tombstoneSyncIds: tombstoneIds || void 0,
              prefetchedState: !isDryRun && remotes.length === 1 && providedPrefetchedState ? providedPrefetchedState : void 0
            });
            succeededAdapters++;
            if (isDryRun && remotes.length === 1 && stats && stats.prefetchedState) {
              cachedDryRunPrefetch = stats.prefetchedState;
            }
            combined.booksProcessed += stats.booksProcessed || 0;
            combined.added += stats.added || 0;
            combined.updated += stats.updated || 0;
            combined.unchanged += stats.unchanged || 0;
            combined.skippedLocalEdit += stats.skippedLocalEdit || 0;
            combined.skippedDeleted += stats.skippedDeleted || 0;
            if (Array.isArray(stats.syncedEntryIds) && stats.syncedEntryIds.length > 0) {
              appendAll(combined.syncedEntryIds, stats.syncedEntryIds);
            }
            if (Array.isArray(stats.createdBlocks) && stats.createdBlocks.length > 0) {
              const remaining = MAX_CREATED_BLOCKS2 - combined.createdBlocks.length;
              if (remaining > 0) {
                const limit = Math.min(remaining, stats.createdBlocks.length);
                for (let i = 0; i < limit; i++) {
                  combined.createdBlocks.push(stats.createdBlocks[i]);
                }
              }
            }
            if (Number.isFinite(Number(stats.createdBlocksTotal)) && Number(stats.createdBlocksTotal) > 0) {
              combined.createdBlocksTotal += Number(stats.createdBlocksTotal);
            } else if (Array.isArray(stats.createdBlocks)) {
              combined.createdBlocksTotal += stats.createdBlocks.length;
            }
            if (stats.aborted) combined.aborted = true;
            if (stats.schemaReport && !combined.schemaReport) {
              combined.schemaReport = stats.schemaReport;
            }
            if (Array.isArray(stats.syncedBooks) && stats.syncedBooks.length > 0) {
              appendAll(combined.syncedBooks, stats.syncedBooks);
            }
            if (Array.isArray(stats.sampleNotes) && stats.sampleNotes.length > 0 && combined.sampleNotes.length < 3) {
              appendAll(
                combined.sampleNotes,
                stats.sampleNotes.slice(0, 3 - combined.sampleNotes.length)
              );
            }
            if (Array.isArray(stats.warnings)) {
              for (const w of stats.warnings) {
                if (!combined.warnings.includes(w)) combined.warnings.push(w);
              }
            }
            const adapterHadErrors = Array.isArray(stats.errors) && stats.errors.length > 0;
            if (adapterHadErrors) {
              appendAll(combined.errors, stats.errors);
            } else if (!isDryRun && !stats.aborted && nextCursor) {
              let allNonIgnoredSelected = true;
              if (hasExplicitSelectedIds) {
                const selectedSet = new Set(
                  explicitSelectedIds.map((id) => normalizeBookId(id)).filter(Boolean)
                );
                const ignoredSet = new Set(ignoredBookIds);
                for (const p of payloads || []) {
                  const extId = normalizeBookId(p && p.book && p.book.externalBookId);
                  if (!extId || ignoredSet.has(extId)) continue;
                  if (!selectedSet.has(extId)) {
                    allNonIgnoredSelected = false;
                    break;
                  }
                }
              }
              if (allNonIgnoredSelected) {
                pendingCursors[adapter15.id] = nextCursor;
              }
            }
          } catch (err) {
            if (isAbortError3(err) || shouldAbort()) {
              combined.aborted = true;
              break;
            }
            if (isSessionExpiredError(err)) {
              runtimeState.sessionExpiredMap[adapter15.id] = true;
            }
            combined.errors.push(
              `${adapter15.name}: ${err && err.message ? formatErrorWithCorsHint(err, adapterUrl) : isSessionExpiredError(err) ? getSessionExpiredFallbackMsg(adapter15) : formatErrorWithCorsHint(err, adapterUrl)}`
            );
          }
        }
        if (runtimeState.graphEpoch !== myEpoch) {
          combined.aborted = true;
          clearPendingPreviewCache();
          uiState.statusText = "Sync cancelled because the graph changed.";
          uiState.statusLevel = "warning";
          return combined;
        }
        uiState.warnings = stateStore.mergeStorageWarnings(combined.warnings);
        uiState.errors = combined.errors;
        if (combined.aborted) {
          clearPendingPreviewCache();
          uiState.statusText = "Sync cancelled.";
          uiState.statusLevel = "warning";
          if (!isSilent) await notify("Reading Sync cancelled.", "warning", notifyOpts);
          return combined;
        }
        if (isDryRun) {
          runtimeState.pendingFilePayloads = null;
          if (succeededAdapters === 0 && combined.errors.length > 0) {
            clearPendingPreviewCache();
            uiState.preview = null;
            runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
            uiState.statusText = "Preview failed.";
            uiState.statusLevel = "error";
            uiState.lastSummary = combined.errors[0];
            if (!isSilent) {
              await notify(
                `Reading Sync preview failed: ${combined.errors[0]}`,
                "error",
                notifyOpts
              );
            }
            return combined;
          }
          if (cachedDryRunPrefetch) {
            runtimeState.pendingPreviewCache = {
              prefetchedState: cachedDryRunPrefetch,
              graphEpoch: myEpoch,
              settingsHash: computeSettingsHash(settings),
              sourceType: "remote",
              adapterId: targetAdapterId || remotes[0] && remotes[0].id || ""
            };
          }
          if (combined.fetchedEntries === 0) {
            const hint = getRemoteEmptyHint(remotes);
            if (combined.booksProcessed === 0) {
              combined.schemaReport = await resolveEmptySchemaReport(settings);
            }
            const remoteSourceLabel2 = remotes.map((r) => `${r.name} Server`).join(", ");
            uiState.lastSummary = hint;
            uiState.preview = panel.buildPreviewState(combined, {
              sourceType: "remote",
              sourceLabel: remoteSourceLabel2,
              adapterId: targetAdapterId || void 0,
              emptyHint: hint
            });
            uiState.statusText = "Preview ready \u2014 0 highlights/notes found on server.";
            uiState.statusLevel = combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
            if (!isSilent) {
              await notify(
                `Reading Sync: ${uiState.statusText} ${hint}`,
                uiState.statusLevel,
                notifyOpts
              );
            }
            return combined;
          }
          const remoteSourceLabel = remotes.map((r) => `${r.name} Server`).join(", ");
          uiState.preview = panel.buildPreviewState(combined, {
            sourceType: "remote",
            sourceLabel: remoteSourceLabel,
            adapterId: targetAdapterId || void 0
          });
          uiState.statusText = `Preview ready \u2014 ${combined.added} new, ${combined.updated} updated across ${combined.booksProcessed} book${combined.booksProcessed === 1 ? "" : "s"}.`;
          uiState.statusLevel = combined.errors.length > 0 || combined.warnings.length > 0 ? "warning" : "info";
          if (!isSilent) {
            await notify(`Reading Sync: ${uiState.statusText}`, uiState.statusLevel, notifyOpts);
          }
          return combined;
        }
        uiState.preview = null;
        runtimeState.pendingFilePayloads = null;
        clearPendingPreviewCache();
        runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
        if (succeededAdapters === 0 && combined.errors.length > 0) {
          if (isSilent) {
            scheduler.recordAutoSyncFailure();
          }
        } else if (succeededAdapters > 0 && combined.errors.length === 0) {
          scheduler.recordAutoSyncSuccess();
        }
        stateStore.applyPendingCursors(pendingCursors);
        if (stateStore.recordTombstones(combined.syncedEntryIds)) {
          stateStore.saveTombstones();
        }
        const manifest = stateStore.buildHistoryManifest(combined);
        const sourceLabel = remotes.map((r) => r.name).join(", ");
        stateStore.recordSyncHistory({
          source: sourceLabel,
          added: combined.added,
          updated: combined.updated,
          unchanged: combined.unchanged,
          skippedLocalEdit: combined.skippedLocalEdit,
          skippedDeleted: combined.skippedDeleted,
          bookCount: combined.booksProcessed,
          ok: combined.errors.length === 0,
          error: combined.errors.length > 0 ? combined.errors[0] : void 0,
          ...manifest || {}
        });
        if (combined.errors.length === 0 && combined.fetchedEntries === 0) {
          const hint = getRemoteEmptyHint(remotes);
          uiState.statusText = "Connected \u2014 0 highlights/notes found on server.";
          uiState.statusLevel = combined.warnings.length > 0 ? "warning" : "info";
          uiState.lastSummary = hint;
          if (!isSilent && succeededAdapters > 0) {
            stateStore.setHasCompletedManualSync(true);
          }
          stateStore.savePersistedState();
          combined.warnings = stateStore.mergeStorageWarnings(combined.warnings);
          uiState.warnings = combined.warnings;
          if (!isSilent) {
            await notify(
              `Reading Sync: Connected to ${sourceLabel}, but found 0 highlights/notes on the server. ${hint}`,
              uiState.statusLevel,
              notifyOpts
            );
          }
          return combined;
        }
        const timeStr = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        const summary = formatStats("Synced", combined);
        const bookTitlesHint = formatBookTitlesHint(combined.syncedBooks, 3);
        const toastDetails = combined.added > 0 || combined.updated > 0 ? `${combined.added > 0 ? `${combined.added} new` : ""}${combined.added > 0 && combined.updated > 0 ? ", " : ""}${combined.updated > 0 ? `${combined.updated} updated` : ""}${bookTitlesHint ? ` in ${bookTitlesHint}` : ""}` : summary;
        uiState.lastSyncedAt = timeStr;
        uiState.lastSummary = combined.errors.length > 0 ? `${summary} \u2014 ${combined.errors[0]}` : `${summary} \xB7 ${timeStr}`;
        if (!isSilent && succeededAdapters > 0 && combined.errors.length === 0) {
          stateStore.setHasCompletedManualSync(true);
        }
        stateStore.recordSyncedBooks(combined.syncedBooks);
        stateStore.savePersistedState();
        combined.warnings = stateStore.mergeStorageWarnings(combined.warnings);
        uiState.warnings = combined.warnings;
        if (combined.errors.length > 0) {
          uiState.statusText = "Completed with warnings.";
          uiState.statusLevel = "warning";
          await notify(`Reading Sync: ${summary}. ${combined.errors[0]}`, "warning", notifyOpts);
        } else {
          uiState.statusText = "Sync complete.";
          uiState.statusLevel = uiState.warnings.length > 0 ? "warning" : "success";
          if (!isSilent || combined.added > 0 || combined.updated > 0) {
            await notify(`Reading Sync \u2014 ${toastDetails}`, uiState.statusLevel, notifyOpts);
          }
        }
        return combined;
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    async function syncCurrentBook(opts = {}) {
      const panel = getPanelController();
      const notifyOpts = {
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      };
      if (runtimeState.syncInProgress) {
        await notify("Reading Sync is already running.", "info", notifyOpts);
        return null;
      }
      const page = api && api.Editor && typeof api.Editor.getCurrentPage === "function" ? await api.Editor.getCurrentPage() : null;
      if (!page) {
        const msg = "Open a book page in Logseq to sync just that book.";
        uiState.statusText = msg;
        uiState.statusLevel = "info";
        panel.renderPanel();
        await notify(`Reading Sync: ${msg}`, "info", notifyOpts);
        return null;
      }
      const settings = getSettings();
      const remotes = registry.getRemoteAdapters().filter((a) => Boolean(a.isConfigured(settings, auth.getSession(a.id))));
      if (remotes.length === 0) {
        const msg = "Configure a remote source first to sync the current book.";
        uiState.statusText = msg;
        uiState.statusLevel = "warning";
        panel.renderPanel();
        await notify(`Reading Sync: ${msg}`, "warning", notifyOpts);
        return null;
      }
      let pageProps = page.properties && typeof page.properties === "object" ? { ...page.properties } : {};
      if (api && api.Editor && typeof api.Editor.getPageProperties === "function") {
        try {
          const extraProps = await api.Editor.getPageProperties(page.uuid || page.name);
          if (extraProps && typeof extraProps === "object") {
            pageProps = { ...pageProps, ...extraProps };
          }
        } catch (_) {
        }
      }
      const pageTitle = String(page.title || page.originalName || page.name || "").trim();
      const titleHint = pageTitle.toLowerCase();
      const syncIdHint = findPagePropValue(pageProps, [
        engine.PROP_SYNC_ID,
        "reading-sync-id",
        "readingSyncId"
      ]).toLowerCase();
      const isbnPropName = String(settings.isbnProperty || "ISBN").trim() || "ISBN";
      const rawIsbn = findPagePropValue(pageProps, [isbnPropName, "ISBN", "isbn"]);
      const isbnHint = normalizeIsbnValue(rawIsbn);
      const myEpoch = runtimeState.graphEpoch;
      const controller = createAbortControllerSafe();
      runtimeState.activeAbortController = controller;
      const shouldAbort = () => runtimeState.graphEpoch !== myEpoch || Boolean(controller && controller.signal.aborted);
      runtimeState.syncInProgress = true;
      uiState.busy = true;
      uiState.warnings = stateStore.mergeStorageWarnings(
        collectInsecureHttpWarnings(settings, remotes)
      );
      uiState.errors = [];
      uiState.statusLevel = "info";
      uiState.statusText = `Looking for "${pageTitle || "current page"}"\u2026`;
      panel.renderPanel();
      try {
        let matchedPayload = null;
        let matchedAdapter = null;
        const errors = [];
        for (const adapter15 of remotes) {
          if (shouldAbort()) break;
          const adapterSession = auth.getSession(adapter15.id);
          const adapterUrl = adapterSession && adapterSession.baseUrl || settings && settings[`${adapter15.id}Url`] || "";
          try {
            const fetchResult = await adapter15.fetch({
              settings,
              session: adapterSession,
              onSessionUpdated: (next) => auth.updateSessionTokens(adapter15.id, next),
              fetchFn,
              logger: console,
              signal: controller ? controller.signal : void 0,
              fullResync: true,
              returnEnvelope: true
            });
            const payloads = Array.isArray(fetchResult) ? fetchResult : fetchResult && Array.isArray(fetchResult.payloads) ? fetchResult.payloads : [];
            if (fetchResult && !Array.isArray(fetchResult) && Array.isArray(fetchResult.warnings)) {
              uiState.warnings = stateStore.mergeStorageWarnings([
                ...uiState.warnings,
                ...fetchResult.warnings
              ]);
            }
            for (const p of payloads) {
              if (!p || !p.book) continue;
              const extId = normalizeBookId(p.book.externalBookId).toLowerCase();
              const bookIsbn = normalizeIsbnValue(p.book.isbn);
              const bookTitle = String(p.book.title || "").trim().toLowerCase();
              const renderedTitle = typeof engine.renderBookPageTitle === "function" ? String(engine.renderBookPageTitle(p.book, settings) || "").trim().toLowerCase() : bookTitle;
              const matchesId = Boolean(syncIdHint && extId && extId === syncIdHint);
              const matchesIsbn = Boolean(isbnHint && bookIsbn && bookIsbn === isbnHint);
              const matchesTitle = Boolean(
                titleHint && (bookTitle === titleHint || renderedTitle === titleHint)
              );
              if (matchesId || matchesIsbn || matchesTitle) {
                matchedPayload = p;
                matchedAdapter = adapter15;
                break;
              }
            }
            if (matchedPayload) break;
          } catch (err) {
            if (isAbortError3(err) || shouldAbort()) break;
            if (isSessionExpiredError(err)) {
              runtimeState.sessionExpiredMap[adapter15.id] = true;
            }
            errors.push(
              `${adapter15.name}: ${err && err.message ? formatErrorWithCorsHint(err, adapterUrl) : isSessionExpiredError(err) ? getSessionExpiredFallbackMsg(adapter15) : formatErrorWithCorsHint(err, adapterUrl)}`
            );
          }
        }
        if (shouldAbort()) {
          uiState.statusText = "Sync cancelled.";
          uiState.statusLevel = "warning";
          return { aborted: true, errors };
        }
        if (!matchedPayload || !matchedAdapter) {
          const msg = `Could not find a matching book for "${pageTitle || "current page"}" in your connected sources.`;
          uiState.errors = errors;
          uiState.statusText = msg;
          uiState.statusLevel = errors.length > 0 ? "warning" : "info";
          await notify(`Reading Sync: ${msg}`, uiState.statusLevel, notifyOpts);
          return null;
        }
        const targetBookId = normalizeBookId(matchedPayload.book.externalBookId);
        const ignoredBookIds = Array.from(stateStore.getIgnoredBookIdSet());
        const tombstoneIds = stateStore.getTombstoneSetForSettings(settings);
        const stats = await engine.syncPayloads(api, [matchedPayload], settings, {
          dryRun: false,
          shouldAbort,
          onProgress: panel.createProgressHandler("Syncing"),
          selectedBookIds: targetBookId ? [targetBookId] : void 0,
          ignoredBookIds: ignoredBookIds.length > 0 ? ignoredBookIds : void 0,
          tombstoneSyncIds: tombstoneIds || void 0
        });
        stats.errors = [...errors, ...stats.errors || []];
        uiState.errors = stats.errors;
        if (stats.ignoredBooksCount > 0 && stats.booksProcessed === 0) {
          const bookLabel = matchedPayload.book.title || pageTitle;
          const ignoredMsg = `"${bookLabel}" is on your Ignore list. Click "Clear ignored" in Reading Sync to sync it again.`;
          uiState.statusText = ignoredMsg;
          uiState.statusLevel = stats.errors.length > 0 ? "warning" : "info";
          uiState.lastSummary = ignoredMsg;
          await notify(`Reading Sync: ${ignoredMsg}`, uiState.statusLevel, notifyOpts);
          return stats;
        }
        if (stateStore.recordTombstones(stats.syncedEntryIds)) {
          stateStore.saveTombstones();
        }
        const manifest = stateStore.buildHistoryManifest(stats);
        stateStore.recordSyncHistory({
          source: `${matchedAdapter.name} (${matchedPayload.book.title || pageTitle})`,
          added: stats.added,
          updated: stats.updated,
          unchanged: stats.unchanged,
          skippedLocalEdit: stats.skippedLocalEdit,
          skippedDeleted: stats.skippedDeleted,
          bookCount: stats.booksProcessed,
          ok: stats.errors.length === 0,
          error: stats.errors.length > 0 ? stats.errors[0] : void 0,
          ...manifest || {}
        });
        stateStore.recordSyncedBooks(stats.syncedBooks);
        const timeStr = (/* @__PURE__ */ new Date()).toLocaleTimeString();
        const summary = formatStats(`Synced "${matchedPayload.book.title || pageTitle}"`, stats);
        uiState.lastSyncedAt = timeStr;
        uiState.lastSummary = `${summary} \xB7 ${timeStr}`;
        uiState.statusText = stats.errors.length > 0 ? "Completed with warnings." : "Sync complete.";
        uiState.statusLevel = stats.errors.length > 0 ? "warning" : "success";
        stateStore.savePersistedState();
        stats.warnings = stateStore.mergeStorageWarnings([
          ...uiState.warnings,
          ...stats.warnings || []
        ]);
        uiState.warnings = stats.warnings;
        await notify(`Reading Sync \u2014 ${summary}`, uiState.statusLevel, notifyOpts);
        return stats;
      } finally {
        runtimeState.syncInProgress = false;
        runtimeState.activeAbortController = null;
        uiState.busy = false;
        panel.renderPanel();
      }
    }
    async function confirmPendingPreview(opts = {}) {
      const panel = getPanelController();
      const hasPreviewBooks = Boolean(
        uiState.preview && Array.isArray(uiState.preview.syncedBooks) && uiState.preview.syncedBooks.length > 0
      );
      const chosenIds = hasPreviewBooks ? Array.from(runtimeState.selectedBookIds) : void 0;
      if (hasPreviewBooks && chosenIds.length === 0) {
        uiState.statusText = "No books selected to sync.";
        uiState.statusLevel = "warning";
        panel.renderPanel();
        return null;
      }
      const sourceType = uiState.preview && uiState.preview.sourceType === "file" ? "file" : "remote";
      const currentSettingsHash = computeSettingsHash(getSettings());
      let reusablePrefetch = null;
      const cache = runtimeState.pendingPreviewCache;
      if (cache && cache.graphEpoch === runtimeState.graphEpoch && cache.settingsHash === currentSettingsHash && cache.sourceType === sourceType) {
        reusablePrefetch = cache.prefetchedState;
      }
      clearPendingPreviewCache();
      if (sourceType === "file" && runtimeState.pendingFilePayloads) {
        const pending = runtimeState.pendingFilePayloads;
        return getImportPipeline().commitFilePayloads(pending, {
          ...opts,
          selectedBookIds: chosenIds,
          prefetchedState: reusablePrefetch || void 0
        });
      }
      const previewAdapterId = uiState.preview && uiState.preview.adapterId ? String(uiState.preview.adapterId) : void 0;
      runtimeState.pendingFilePayloads = null;
      return runRemoteSync({
        silent: false,
        dryRun: false,
        adapterId: previewAdapterId,
        selectedBookIds: chosenIds,
        prefetchedState: reusablePrefetch || void 0,
        fromPanel: Boolean(opts && opts.fromPanel),
        forceToast: Boolean(opts && opts.forceToast)
      });
    }
    return {
      needsLegacyGrimmoryMigration,
      maybeMigrateLegacyGrimmoryPassword,
      saveQuickSetup,
      signOutAdapter,
      toggleServerEnabled,
      toggleAdapterAutoSync: toggleServerEnabled,
      testRemoteConnection,
      runRemoteSync,
      syncCurrentBook,
      confirmPendingPreview
    };
  }

  // src/runtime/panel-controller.js
  function createPanelController({
    api,
    registry,
    ui,
    uiState,
    runtimeState,
    stateStore,
    auth,
    getSettings,
    clearPendingPreviewCache,
    cancelActiveSync,
    getImportPipeline,
    getRemoteSync,
    getRemoteAdapterById,
    getPreferredRemoteAdapter: getPreferredRemoteAdapter2
  }) {
    let panelOpen = false;
    let keydownBound = false;
    function isPanelOpen() {
      return panelOpen;
    }
    function setPanelOpen(val) {
      panelOpen = Boolean(val);
    }
    function isAdapterConfigured(adapter15, settings) {
      if (!adapter15 || typeof adapter15.isConfigured !== "function") return false;
      const session = auth.getSession(adapter15.id);
      try {
        return Boolean(adapter15.isConfigured(settings, session));
      } catch (_) {
        return false;
      }
    }
    function formatAuthStatusLabel(adapter15, configured, session, sessionExpired, settings) {
      if (sessionExpired) return "Session expired \u2014 sign in again";
      if (!configured) return "Not connected";
      if (session) {
        if (adapter15 && adapter15.authType === "api-token") return "API key saved";
        return "Signed in";
      }
      if (adapter15 && adapter15.id === "grimmory" && settings && settings.grimmoryPassword) {
        return "Old saved login \u2014 will update automatically";
      }
      return "Connected";
    }
    function refreshAdapterDescriptors() {
      const settings = getSettings();
      const remotes = registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
      const files = getOrderedFileAdapters2(registry);
      uiState.remoteAdapters = remotes.map((a) => {
        const session = auth.getSession(a.id);
        const configured = isAdapterConfigured(a, settings);
        const expired = Boolean(runtimeState.sessionExpiredMap[a.id]);
        const explicitlyDisabled = Boolean(settings && settings[`${a.id}Enabled`] === false);
        const paused = Boolean(!configured && explicitlyDisabled && session);
        return {
          id: a.id,
          name: a.name,
          shortDescription: a.shortDescription || "",
          configured,
          paused,
          emptyHint: a.emptyHint || "",
          quickSetup: a.quickSetup || null,
          authType: a.authType || "",
          stability: a.stability || "",
          apiVersionTested: a.apiVersionTested || "",
          lastVerified: a.lastVerified || "",
          connectionLabel: extractConnectionLabel(a, settings, session),
          authStatusLabel: paused ? "Paused" : formatAuthStatusLabel(a, configured, session, expired, settings),
          sessionExpired: expired,
          hasCursor: Boolean(stateStore.getCursor(a.id))
        };
      });
      uiState.fileAdapters = files.map((a) => ({
        id: a.id,
        name: a.name,
        shortDescription: a.shortDescription || "",
        fileAccept: a.fileAccept || ".json,.csv",
        multipleFiles: Boolean(a.multipleFiles),
        exportGuide: a.exportGuide || "",
        stability: a.stability || "",
        apiVersionTested: a.apiVersionTested || "",
        lastVerified: a.lastVerified || ""
      }));
      if (!runtimeState.activeTabInitialized) {
        const savedTab = stateStore.loadPersistedActiveTab();
        if (savedTab === "files" || savedTab === "server") {
          uiState.activeTab = savedTab;
        } else {
          uiState.activeTab = uiState.remoteAdapters.some((r) => r.configured) ? "server" : "files";
        }
        runtimeState.activeTabInitialized = true;
      }
      if (!uiState.selectedServerId || !remotes.some((a) => a && a.id === uiState.selectedServerId)) {
        const firstUnconfigured = uiState.remoteAdapters.find((r) => !r.configured && !r.paused);
        uiState.selectedServerId = firstUnconfigured && firstUnconfigured.id || remotes[0] && remotes[0].id || "";
      }
      const activeSetupAdapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter2();
      uiState.quickSetupTargetName = activeSetupAdapter && activeSetupAdapter.name || "Remote Source";
      uiState.quickSetup = activeSetupAdapter && activeSetupAdapter.quickSetup || null;
      uiState.hasCompletedManualSync = stateStore.getHasCompletedManualSync();
      const hasLegacyGrimmoryPassword = Boolean(
        activeSetupAdapter && activeSetupAdapter.id === "grimmory" && settings.grimmoryPassword
      );
      uiState.hasSavedPassword = Boolean(
        hasLegacyGrimmoryPassword || auth.getSession(activeSetupAdapter && activeSetupAdapter.id)
      );
      uiState.keepSignedIn = uiState.quickSetupKeepSignedIn !== false;
      uiState.autoSyncNotice = computeAutoSyncNotice(settings);
      uiState.ignoredBooks = stateStore.ignoredBooks.slice();
      uiState.hasCursor = stateStore.hasAnyCursor();
      uiState.skipDeletedEntries = settings.skipDeletedEntries === true;
      uiState.tombstoneCount = stateStore.tombstoneSet.size;
      uiState.syncHistory = stateStore.syncHistory.slice();
    }
    function ensureLiveRegion() {
      if (typeof document === "undefined") return null;
      let live = document.getElementById("lrs-live-region");
      if (live) return live;
      if (typeof document.createElement !== "function") return null;
      const parent = document.body && typeof document.body.appendChild === "function" ? document.body : null;
      if (!parent) return null;
      live = document.createElement("div");
      live.id = "lrs-live-region";
      live.className = "lrs-sr-only";
      if (typeof live.setAttribute === "function") {
        live.setAttribute("aria-live", "polite");
        live.setAttribute("aria-atomic", "true");
      }
      parent.appendChild(live);
      return live;
    }
    function announceStatus(text) {
      const live = ensureLiveRegion();
      if (live) {
        live.textContent = String(text || "");
      }
    }
    function updateStatusInPlace(text, level) {
      const msg = String(text || "");
      uiState.statusText = msg;
      if (level) uiState.statusLevel = level;
      if (typeof document !== "undefined") {
        const statusTextEl = document.getElementById("lrs-status-text");
        if (statusTextEl) {
          statusTextEl.textContent = msg;
        }
        const statusEl = document.getElementById("lrs-status");
        if (statusEl) {
          if (level && typeof statusEl.setAttribute === "function") {
            statusEl.setAttribute("data-level", level);
          }
          if (!statusTextEl) {
            statusEl.textContent = msg;
          }
        }
      }
      announceStatus(msg);
    }
    function createProgressHandler(prefix) {
      const verb = prefix || "Syncing";
      return (info) => {
        if (!info || typeof info !== "object") return;
        const rawPhase = info.phase ? String(info.phase) : "";
        if (rawPhase === "schema") {
          updateStatusInPlace("Checking your graph\u2026", "info");
          return;
        }
        if (rawPhase === "done") {
          updateStatusInPlace("Finishing up\u2026", "info");
          return;
        }
        const completed = Number(info.completed);
        const total = Number(info.total);
        const currentBook = info.currentBook ? String(info.currentBook).trim() : "";
        let msg = rawPhase === "book" ? verb : rawPhase || verb;
        if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
          const displayIndex = rawPhase === "book" ? Math.min(total, Math.max(1, completed + 1)) : completed;
          msg = `${msg} (${displayIndex}/${total})`;
        }
        if (currentBook) {
          msg = `${msg}: ${currentBook}\u2026`;
        }
        updateStatusInPlace(msg, "info");
      };
    }
    function focusElementById(id) {
      if (typeof document === "undefined" || !id) return false;
      const el = document.getElementById(id);
      if (el && typeof el.focus === "function") {
        el.focus();
        return true;
      }
      return false;
    }
    function getFocusableElements(container) {
      if (!container || typeof container.querySelectorAll !== "function") return [];
      const selector = [
        "button:not([disabled])",
        "[href]",
        'input:not([disabled]):not([type="hidden"])',
        "select:not([disabled])",
        "textarea:not([disabled])",
        '[tabindex]:not([tabindex="-1"])'
      ].join(", ");
      const nodes = Array.from(container.querySelectorAll(selector));
      return nodes.filter((el) => {
        if (!el) return false;
        if (el.hidden) return false;
        if (typeof el.getAttribute === "function" && el.getAttribute("aria-hidden") === "true") {
          return false;
        }
        if (el.style && (el.style.display === "none" || el.style.visibility === "hidden")) {
          return false;
        }
        return true;
      });
    }
    function focusPrimaryPanelControl() {
      if (uiState.showQuickSetup) {
        const adapter15 = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter2();
        const firstField = adapter15 && adapter15.quickSetup && Array.isArray(adapter15.quickSetup.fields) ? adapter15.quickSetup.fields[0] : null;
        if (firstField && firstField.id && focusElementById(`lrs-setup-field-${firstField.id}`)) {
          return;
        }
        if (focusElementById("lrs-setup-url")) return;
      }
      if (focusElementById(`lrs-tab-${uiState.activeTab || "files"}`)) return;
      if (focusElementById("lrs-close-btn")) return;
      if (typeof document === "undefined") return;
      const panel = document.getElementById("lrs-panel");
      const focusables = getFocusableElements(panel);
      if (focusables.length > 0 && typeof focusables[0].focus === "function") {
        focusables[0].focus();
      }
    }
    function recomputePreviewTotals(preview) {
      if (!preview) return;
      const books = Array.isArray(preview.syncedBooks) ? preview.syncedBooks : [];
      let added = 0;
      let updated = 0;
      let unchanged = 0;
      let skippedLocalEdit = 0;
      let skippedDeleted = 0;
      let selectedAdded = 0;
      let selectedUpdated = 0;
      let selectedCount = 0;
      let selectedChangedBookCount = 0;
      for (const b of books) {
        const bAdd = Number(b && b.added) || 0;
        const bUpd = Number(b && b.updated) || 0;
        added += bAdd;
        updated += bUpd;
        unchanged += Number(b && b.unchanged) || 0;
        skippedLocalEdit += Number(b && b.skippedLocalEdit) || 0;
        skippedDeleted += Number(b && b.skippedDeleted) || 0;
        if (b && b.selected !== false) {
          selectedAdded += bAdd;
          selectedUpdated += bUpd;
          selectedCount++;
          if (bAdd + bUpd > 0) selectedChangedBookCount++;
        }
      }
      preview.booksProcessed = books.length;
      preview.added = added;
      preview.updated = updated;
      preview.unchanged = unchanged;
      preview.skippedLocalEdit = skippedLocalEdit;
      preview.skippedDeleted = skippedDeleted;
      preview.totalAdded = selectedAdded;
      preview.totalUpdated = selectedUpdated;
      preview.selectedCount = selectedCount;
      preview.selectedChangedBookCount = selectedChangedBookCount;
    }
    function formatPreviewTotalsText(preview) {
      const books = Array.isArray(preview && preview.syncedBooks) ? preview.syncedBooks : [];
      const count = books.length;
      const hasSelectable = books.some((b) => Boolean(b && b.externalBookId));
      const selectedCount = Number(preview && preview.selectedCount) || 0;
      const bookLabel = hasSelectable && selectedCount < count ? `${selectedCount} of ${count} books selected` : `${count} ${count === 1 ? "book" : "books"}`;
      let totalUnchanged = 0;
      let totalSkipped = 0;
      let totalSkippedDeleted = 0;
      for (const b of books) {
        if (!b || b.selected === false) continue;
        totalUnchanged += Number(b.unchanged) || 0;
        totalSkipped += Number(b.skippedLocalEdit) || 0;
        totalSkippedDeleted += Number(b.skippedDeleted) || 0;
      }
      const parts = [bookLabel, `${Number(preview && preview.totalAdded) || 0} new`];
      const totalUpdated = Number(preview && preview.totalUpdated) || 0;
      if (totalUpdated > 0) parts.push(`${totalUpdated} updated`);
      parts.push(`${totalUnchanged} already synced`);
      if (totalSkipped > 0) parts.push(`${totalSkipped} local kept`);
      if (totalSkippedDeleted > 0) parts.push(`${totalSkippedDeleted} deleted notes skipped`);
      return parts.join(" \xB7 ");
    }
    function updateConfirmButtonInPlace() {
      if (typeof document === "undefined" || !uiState.preview) return;
      recomputePreviewTotals(uiState.preview);
      const totalsEl = typeof document.querySelector === "function" ? document.querySelector(".lrs-preview-totals") : null;
      if (totalsEl) {
        totalsEl.textContent = typeof ui.formatPreviewImpactSummary === "function" ? ui.formatPreviewImpactSummary(uiState.preview) : formatPreviewTotalsText(uiState.preview);
      }
      const selectAllEl = document.getElementById("lrs-preview-select-all");
      if (selectAllEl) {
        const allBooks = Array.isArray(uiState.preview.syncedBooks) ? uiState.preview.syncedBooks : [];
        const selectableBooks = allBooks.filter((b) => Boolean(b && b.externalBookId));
        const selCount = selectableBooks.filter((b) => b.selected !== false).length;
        const totalSelectable = selectableBooks.length;
        selectAllEl.checked = totalSelectable > 0 && selCount === totalSelectable;
        selectAllEl.indeterminate = selCount > 0 && selCount < totalSelectable;
        const labelText = `Select all (${selCount} of ${totalSelectable})`;
        if (selectAllEl.parentElement && typeof selectAllEl.parentElement.querySelector === "function") {
          const spanEl = selectAllEl.parentElement.querySelector("span");
          if (spanEl) spanEl.textContent = labelText;
        } else if (typeof document.querySelector === "function") {
          const spanEl = document.querySelector(".lrs-preview-select-all-row span");
          if (spanEl) spanEl.textContent = labelText;
        }
      }
      const confirmBtn = document.getElementById("lrs-confirm-sync-btn");
      if (!confirmBtn) return;
      const selectedCount = Number(uiState.preview.selectedCount) || 0;
      const noteCount = (Number(uiState.preview.totalAdded) || 0) + (Number(uiState.preview.totalUpdated) || 0);
      const changedBooks = Number(uiState.preview.selectedChangedBookCount) || 0;
      const hasSelectedChanges = noteCount > 0;
      confirmBtn.disabled = Boolean(uiState.busy || selectedCount === 0 || !hasSelectedChanges);
      if (selectedCount === 0) {
        confirmBtn.textContent = "No books selected";
      } else if (!hasSelectedChanges) {
        confirmBtn.textContent = "No changes selected";
      } else {
        confirmBtn.textContent = formatConfirmActionLabel(
          uiState.preview.sourceType,
          noteCount,
          changedBooks || selectedCount
        );
      }
    }
    function buildPreviewState(stats, extras = {}) {
      uiState.previewFilterQuery = "";
      const rawBooks = Array.isArray(stats && stats.syncedBooks) ? stats.syncedBooks : [];
      runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
      let changedBookCount = 0;
      const syncedBooks = rawBooks.map((book) => {
        const extId = normalizeBookId(book && book.externalBookId);
        if (extId) runtimeState.selectedBookIds.add(extId);
        if ((Number(book && book.added) || 0) + (Number(book && book.updated) || 0) > 0) {
          changedBookCount++;
        }
        return {
          ...book,
          selected: true
        };
      });
      const added = Number(stats && stats.added) || 0;
      const updated = Number(stats && stats.updated) || 0;
      const noteCount = added + updated;
      const sourceType = extras.sourceType || "remote";
      const defaultConfirmLabel = formatConfirmActionLabel(
        sourceType,
        noteCount,
        changedBookCount || syncedBooks.length
      );
      return {
        ...stats || {},
        syncedBooks,
        totalAdded: added,
        totalUpdated: updated,
        selectedCount: syncedBooks.length,
        selectedChangedBookCount: changedBookCount,
        graphName: runtimeState.currentGraphName || "",
        sampleNotes: Array.isArray(stats && stats.sampleNotes) ? stats.sampleNotes : [],
        confirmLabel: extras.confirmLabel || defaultConfirmLabel,
        ...extras
      };
    }
    function captureQuickSetupInputs() {
      if (typeof document === "undefined" || !uiState.showQuickSetup) return { secrets: {} };
      const adapter15 = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter2();
      const fields = adapter15 && adapter15.quickSetup && Array.isArray(adapter15.quickSetup.fields) ? adapter15.quickSetup.fields : null;
      const secrets = {};
      if (fields) {
        for (const field of fields) {
          if (!field || !field.id) continue;
          const el = document.getElementById(`lrs-setup-field-${field.id}`) || (typeof document.querySelector === "function" ? document.querySelector(`[data-setup-field="${field.id}"]`) : null);
          if (!el) continue;
          if (field.secret || field.type === "password" || SECRET_FIELD_KEY_RE.test(field.id)) {
            secrets[field.id] = el.value || "";
          } else {
            uiState.quickSetupValues[field.id] = el.value || "";
          }
        }
      }
      const urlInput = document.getElementById("lrs-setup-url");
      const userInput = document.getElementById("lrs-setup-username");
      const passInput = document.getElementById("lrs-setup-password");
      if (urlInput) uiState.quickSetupValues.url = urlInput.value;
      if (userInput) uiState.quickSetupValues.username = userInput.value;
      if (passInput && !secrets.password) secrets.password = passInput.value || "";
      const keepEl = document.getElementById("lrs-setup-keep-signed-in");
      if (keepEl && typeof keepEl.checked === "boolean") {
        uiState.quickSetupKeepSignedIn = keepEl.checked;
        uiState.keepSignedIn = keepEl.checked;
      }
      return { secrets, password: secrets.password || "" };
    }
    function readQuickSetupFormValues(adapter15) {
      const values = {};
      const fields = adapter15 && adapter15.quickSetup && Array.isArray(adapter15.quickSetup.fields) ? adapter15.quickSetup.fields : [];
      if (typeof document !== "undefined") {
        for (const field of fields) {
          if (!field || !field.id) continue;
          const el = document.getElementById(`lrs-setup-field-${field.id}`) || (typeof document.querySelector === "function" ? document.querySelector(`[data-setup-field="${field.id}"]`) : null);
          if (el) {
            values[field.id] = el.value != null ? String(el.value) : "";
          }
        }
        const urlInput = document.getElementById("lrs-setup-url");
        const userInput = document.getElementById("lrs-setup-username");
        const passInput = document.getElementById("lrs-setup-password");
        if (urlInput && values.url === void 0) values.url = urlInput.value || "";
        if (userInput && values.username === void 0) values.username = userInput.value || "";
        if (passInput && values.password === void 0) values.password = passInput.value || "";
      }
      const keepEl = typeof document !== "undefined" ? document.getElementById("lrs-setup-keep-signed-in") : null;
      const defaultKeep = adapter15 && adapter15.quickSetup && typeof adapter15.quickSetup.defaultKeepSignedIn === "boolean" ? adapter15.quickSetup.defaultKeepSignedIn : true;
      const keepSignedIn = keepEl && typeof keepEl.checked === "boolean" ? keepEl.checked : defaultKeep;
      return { values, keepSignedIn };
    }
    function openSetupForAdapter(adapterId) {
      const settings = getSettings();
      const adapter15 = getRemoteAdapterById(adapterId) || getRemoteAdapterById(uiState.selectedServerId) || getPreferredRemoteAdapter2();
      if (!adapter15) return;
      const isSameOpen = uiState.showQuickSetup && uiState.quickSetupAdapterId === adapter15.id;
      uiState.showQuickSetup = !isSameOpen;
      uiState.quickSetupAdapterId = adapter15.id;
      uiState.selectedServerId = adapter15.id;
      uiState.quickSetupError = "";
      const urlProp = `${adapter15.id}Url`;
      const userProp = `${adapter15.id}Username`;
      uiState.quickSetupValues = {
        url: settings && settings[urlProp] || "",
        username: settings && settings[userProp] || ""
      };
      uiState.quickSetupKeepSignedIn = adapter15.quickSetup && typeof adapter15.quickSetup.defaultKeepSignedIn === "boolean" ? adapter15.quickSetup.defaultKeepSignedIn : true;
      uiState.keepSignedIn = uiState.quickSetupKeepSignedIn;
      uiState.hasSavedPassword = Boolean(
        auth.getSession(adapter15.id) || adapter15.id === "grimmory" && settings.grimmoryPassword
      );
      renderPanel();
      if (uiState.showQuickSetup) {
        focusPrimaryPanelControl();
      } else {
        focusElementById("lrs-open-setup-btn");
      }
    }
    function setActiveTab(tab, opts = {}) {
      const next = tab === "server" ? "server" : "files";
      uiState.activeTab = next;
      runtimeState.activeTabInitialized = true;
      stateStore.persistActiveTab(next);
      if (opts.render !== false) {
        renderPanel();
      }
    }
    function triggerUnifiedFilePicker() {
      if (typeof document === "undefined") return;
      const input = document.getElementById("lrs-file-input-unified");
      if (!input) return;
      input.value = "";
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        if (files.length === 0) return;
        const selected = String(uiState.selectedFileSource || "auto").trim() || "auto";
        const pipeline = getImportPipeline();
        try {
          if (selected !== "auto") {
            await pipeline.importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
          } else {
            await pipeline.autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
          }
        } catch (err) {
          safeLogError("[Reading Sync] File import failed:", err);
        }
      };
      input.click();
    }
    function triggerFilePicker(adapterId) {
      if (typeof document === "undefined") return;
      const input = document.getElementById("lrs-file-input-unified");
      if (!input) return;
      const requested = String(adapterId || "").trim();
      const filesList = getOrderedFileAdapters2(registry);
      const matchedAdapter = requested && requested !== "auto" ? filesList.find((a) => a && a.id === requested) : null;
      const effectiveSource = matchedAdapter ? matchedAdapter.id : "auto";
      uiState.selectedFileSource = effectiveSource;
      const sourceSelect = document.getElementById("lrs-file-source-select");
      if (sourceSelect) {
        sourceSelect.value = effectiveSource;
      }
      const guideEl = document.getElementById("lrs-import-guide");
      if (guideEl) {
        guideEl.textContent = getImportGuideForSource(registry, effectiveSource);
      }
      const nextAccept = getUnifiedAcceptString(registry, effectiveSource);
      if (typeof input.setAttribute === "function") {
        input.setAttribute("accept", nextAccept);
      } else {
        input.accept = nextAccept;
      }
      input.value = "";
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        if (files.length === 0) return;
        const selected = effectiveSource || String(uiState.selectedFileSource || "auto").trim() || "auto";
        const pipeline = getImportPipeline();
        try {
          if (selected !== "auto") {
            await pipeline.importFilesWithAdapter(selected, files, { dryRun: true, fromPanel: true });
          } else {
            await pipeline.autoDetectAndImportFiles(files, { dryRun: true, fromPanel: true });
          }
        } catch (err) {
          safeLogError(`[Reading Sync] ${selected} import failed:`, err);
        }
      };
      input.click();
    }
    function applyTheme(mode) {
      if (typeof document === "undefined" || !document.documentElement) return;
      document.documentElement.setAttribute("data-theme", mode === "light" ? "light" : "dark");
    }
    async function syncThemeFromHost() {
      if (!api || !api.App || typeof api.App.getUserConfigs !== "function") return;
      try {
        const cfg = await api.App.getUserConfigs();
        if (cfg && cfg.preferredThemeMode) {
          applyTheme(cfg.preferredThemeMode);
        }
      } catch (_) {
      }
    }
    async function navigateToBookPage(pageName) {
      closePanel();
      if (api && api.App && typeof api.App.pushState === "function") {
        try {
          await api.App.pushState("page", { name: pageName });
        } catch (err) {
          safeLogError("[Reading Sync] Could not navigate to page:", err);
        }
      }
    }
    function bindPanelEvents() {
      if (typeof document === "undefined") return;
      const remoteSync = getRemoteSync();
      const pipeline = getImportPipeline();
      const backdrop = document.getElementById("lrs-backdrop");
      const closeBtn = document.getElementById("lrs-close-btn");
      const settingsBtn = document.getElementById("lrs-settings-btn");
      const cancelBtn = document.getElementById("lrs-cancel-btn");
      const openSetupBtn = document.getElementById("lrs-open-setup-btn");
      const setupSaveBtn = document.getElementById("lrs-setup-save-btn");
      const setupCancelBtn = document.getElementById("lrs-setup-cancel-btn");
      const previewBtn = document.getElementById("lrs-preview-btn");
      const previewDismissBtn = document.getElementById("lrs-preview-dismiss-btn");
      const confirmSyncBtn = document.getElementById("lrs-confirm-sync-btn");
      const testBtn = document.getElementById("lrs-test-btn");
      if (backdrop) backdrop.addEventListener("click", () => closePanel());
      if (closeBtn) closeBtn.addEventListener("click", () => closePanel());
      if (cancelBtn) cancelBtn.addEventListener("click", () => cancelActiveSync());
      const tabFilesBtn = document.getElementById("lrs-tab-files");
      const tabServerBtn = document.getElementById("lrs-tab-server");
      const onTabKeyDown = (e) => {
        if (!e) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          if (typeof e.preventDefault === "function") e.preventDefault();
          const nextTab = uiState.activeTab === "files" ? "server" : "files";
          setActiveTab(nextTab);
          focusElementById(`lrs-tab-${nextTab}`);
        }
      };
      if (tabFilesBtn) {
        tabFilesBtn.addEventListener("click", () => setActiveTab("files"));
        tabFilesBtn.addEventListener("keydown", onTabKeyDown);
      }
      if (tabServerBtn) {
        tabServerBtn.addEventListener("click", () => setActiveTab("server"));
        tabServerBtn.addEventListener("keydown", onTabKeyDown);
      }
      const serverPicker = document.getElementById("lrs-server-picker");
      if (serverPicker) {
        serverPicker.addEventListener("change", () => {
          const nextId = String(serverPicker.value || "").trim();
          uiState.selectedServerId = nextId;
          const selected = uiState.remoteAdapters.find((a) => a && a.id === nextId);
          const descEl = document.getElementById("lrs-server-picker-desc");
          if (descEl && selected) {
            descEl.textContent = selected.shortDescription || "";
          }
          const setupBtn = document.getElementById("lrs-open-setup-btn");
          if (setupBtn && selected) {
            setupBtn.textContent = `Connect ${selected.name}`;
            if (typeof setupBtn.setAttribute === "function") {
              setupBtn.setAttribute("data-setup-adapter-id", selected.id);
            }
          }
        });
      }
      if (openSetupBtn) {
        openSetupBtn.addEventListener("click", () => {
          const attrAdapterId = typeof openSetupBtn.getAttribute === "function" ? openSetupBtn.getAttribute("data-setup-adapter-id") || "" : "";
          openSetupForAdapter(attrAdapterId || uiState.selectedServerId);
        });
      }
      const setupAdapterButtons = document.querySelectorAll("[data-setup-adapter-id]");
      setupAdapterButtons.forEach((btn) => {
        if (btn === openSetupBtn) return;
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-setup-adapter-id") || "";
          if (adapterId) openSetupForAdapter(adapterId);
        });
      });
      const signOutButtons = document.querySelectorAll("[data-signout-adapter-id]");
      signOutButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-signout-adapter-id") || "";
          if (adapterId) {
            remoteSync.signOutAdapter(adapterId).catch((e) => safeLogError("[Reading Sync]", e));
          }
        });
      });
      const pauseButtons = document.querySelectorAll("[data-pause-adapter-id]");
      pauseButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-pause-adapter-id") || "";
          if (adapterId) {
            remoteSync.toggleServerEnabled(adapterId).catch((e) => safeLogError("[Reading Sync]", e));
          }
        });
      });
      if (setupCancelBtn) {
        setupCancelBtn.addEventListener("click", () => {
          uiState.showQuickSetup = false;
          uiState.quickSetupError = "";
          renderPanel();
          focusElementById("lrs-open-setup-btn");
        });
      }
      const setupKeepEl = document.getElementById("lrs-setup-keep-signed-in");
      if (setupKeepEl) {
        setupKeepEl.addEventListener("change", () => {
          const checked = Boolean(setupKeepEl.checked);
          uiState.quickSetupKeepSignedIn = checked;
          uiState.keepSignedIn = checked;
          const trustNoteEl = document.getElementById("lrs-setup-trust-note");
          if (trustNoteEl) {
            const activeAdapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getRemoteAdapterById(uiState.selectedServerId) || getPreferredRemoteAdapter2();
            const qs = activeAdapter && activeAdapter.quickSetup || uiState.quickSetup || {};
            trustNoteEl.textContent = checked ? qs.trustNote || qs.note || DEFAULT_PERSIST_TRUST_NOTE3 : SESSION_ONLY_TRUST_NOTE2;
          }
        });
      }
      const triggerQuickSetupSave = () => {
        const activeAdapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getRemoteAdapterById(uiState.selectedServerId) || getPreferredRemoteAdapter2();
        const adapterId = activeAdapter ? activeAdapter.id : "grimmory";
        const { values, keepSignedIn } = readQuickSetupFormValues(activeAdapter);
        remoteSync.saveQuickSetup(adapterId, values, keepSignedIn).catch((e) => safeLogError("[Reading Sync]", e));
      };
      const setupForm = document.getElementById("lrs-setup-form");
      if (setupForm) {
        setupForm.addEventListener("submit", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          if (!uiState.busy) {
            triggerQuickSetupSave();
          }
        });
      }
      if (setupSaveBtn && (!setupForm || setupSaveBtn.type !== "submit")) {
        setupSaveBtn.addEventListener("click", triggerQuickSetupSave);
      }
      if (!setupForm) {
        const setupInputs = [
          document.getElementById("lrs-setup-url"),
          document.getElementById("lrs-setup-username"),
          document.getElementById("lrs-setup-password")
        ];
        for (const input of setupInputs) {
          if (!input) continue;
          input.addEventListener("keydown", (e) => {
            if (e && e.key === "Enter") {
              e.preventDefault();
              if (!uiState.busy) {
                triggerQuickSetupSave();
              }
            }
          });
        }
      }
      const syncButtons = document.querySelectorAll("[data-remote-sync-id], #lrs-sync-btn");
      const seenSyncBtns = /* @__PURE__ */ new Set();
      syncButtons.forEach((btn) => {
        if (seenSyncBtns.has(btn)) return;
        seenSyncBtns.add(btn);
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-remote-sync-id") || void 0;
          remoteSync.runRemoteSync({ silent: false, adapterId, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      });
      const previewButtons = document.querySelectorAll("[data-remote-preview-id]");
      previewButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-remote-preview-id") || void 0;
          remoteSync.runRemoteSync({ silent: false, dryRun: true, adapterId, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      });
      if (previewBtn) {
        previewBtn.addEventListener("click", () => {
          remoteSync.runRemoteSync({ silent: false, dryRun: true, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      }
      if (previewDismissBtn) {
        previewDismissBtn.addEventListener("click", () => {
          uiState.preview = null;
          uiState.previewFilterQuery = "";
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          uiState.statusText = "Preview discarded \u2014 no changes were made to Logseq.";
          uiState.statusLevel = "info";
          renderPanel();
        });
      }
      if (confirmSyncBtn) {
        confirmSyncBtn.addEventListener("click", () => {
          remoteSync.confirmPendingPreview({ fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      }
      const previewFilterInput = document.getElementById("lrs-preview-filter");
      if (previewFilterInput) {
        previewFilterInput.addEventListener("input", () => {
          const rawQuery = String(previewFilterInput.value || "");
          uiState.previewFilterQuery = rawQuery;
          const query = rawQuery.trim().toLowerCase();
          const items = document.querySelectorAll(".lrs-preview-item");
          items.forEach((item) => {
            if (!item) return;
            const titleAttr = typeof item.getAttribute === "function" ? String(item.getAttribute("data-book-title") || "").toLowerCase() : "";
            const visible = !query || titleAttr.includes(query);
            if (item.style) {
              item.style.display = visible ? "" : "none";
            }
            item.hidden = !visible;
          });
        });
      }
      const selectAllCheckbox = document.getElementById("lrs-preview-select-all");
      if (selectAllCheckbox) {
        selectAllCheckbox.addEventListener("change", () => {
          if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
          const checked = Boolean(selectAllCheckbox.checked);
          const query = String(uiState.previewFilterQuery || "").trim().toLowerCase();
          if (!query) {
            runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
          }
          const matchedIds = /* @__PURE__ */ new Set();
          for (const book of uiState.preview.syncedBooks) {
            const titleLower = String(book && (book.title || book.pageName) || "").toLowerCase();
            if (query && !titleLower.includes(query)) continue;
            book.selected = checked;
            const id = normalizeBookId(book && book.externalBookId);
            if (id) {
              matchedIds.add(id);
              if (checked) runtimeState.selectedBookIds.add(id);
              else runtimeState.selectedBookIds.delete(id);
            }
          }
          const rowBoxes = document.querySelectorAll(".lrs-preview-checkbox");
          rowBoxes.forEach((box) => {
            if (!query) {
              box.checked = checked;
              return;
            }
            const rawId = typeof box.getAttribute === "function" ? normalizeBookId(box.getAttribute("data-preview-book-id") || "") : "";
            if (rawId && matchedIds.has(rawId)) {
              box.checked = checked;
            }
          });
          updateConfirmButtonInPlace();
        });
      }
      const previewCheckboxes = document.querySelectorAll(".lrs-preview-checkbox");
      previewCheckboxes.forEach((checkbox) => {
        checkbox.addEventListener("change", () => {
          if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
          const rawId = typeof checkbox.getAttribute === "function" ? checkbox.getAttribute("data-preview-book-id") || "" : "";
          const idxAttr = !rawId && typeof checkbox.getAttribute === "function" ? checkbox.getAttribute("data-book-index") || checkbox.getAttribute("data-index") : null;
          const bookId = normalizeBookId(rawId);
          let idx = idxAttr !== null && idxAttr !== "" ? Number(idxAttr) : -1;
          if (!(idx >= 0 && idx < uiState.preview.syncedBooks.length) && bookId) {
            idx = uiState.preview.syncedBooks.findIndex(
              (b) => normalizeBookId(b && b.externalBookId) === bookId
            );
          }
          if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
            const target = uiState.preview.syncedBooks[idx];
            const checked = Boolean(checkbox.checked);
            target.selected = checked;
            const targetId = normalizeBookId(target.externalBookId) || bookId;
            if (targetId) {
              if (checked) {
                runtimeState.selectedBookIds.add(targetId);
              } else {
                runtimeState.selectedBookIds.delete(targetId);
              }
            }
            updateConfirmButtonInPlace();
          }
        });
      });
      const ignoreButtons = document.querySelectorAll(".lrs-preview-ignore-btn");
      ignoreButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          if (!uiState.preview || !Array.isArray(uiState.preview.syncedBooks)) return;
          const rawId = typeof btn.getAttribute === "function" ? btn.getAttribute("data-ignore-book-id") || "" : "";
          const rawTitle = typeof btn.getAttribute === "function" ? btn.getAttribute("data-ignore-book-title") || "" : "";
          const bookId = normalizeBookId(rawId);
          let idx = -1;
          if (bookId) {
            idx = uiState.preview.syncedBooks.findIndex(
              (b) => normalizeBookId(b && b.externalBookId) === bookId
            );
          }
          if (idx === -1 && !bookId && typeof btn.getAttribute === "function") {
            const idxAttr = btn.getAttribute("data-book-index") || btn.getAttribute("data-index");
            if (idxAttr !== null && idxAttr !== "") idx = Number(idxAttr);
          }
          if (idx >= 0 && idx < uiState.preview.syncedBooks.length) {
            const book = uiState.preview.syncedBooks[idx];
            const id = normalizeBookId(book.externalBookId) || bookId;
            const title = String(
              rawTitle || book.title || book.pageName || id || "Untitled Book"
            ).trim();
            if (id) {
              stateStore.ignoreBook(id, title);
            }
            uiState.preview.syncedBooks.splice(idx, 1);
            runtimeState.selectedBookIds.delete(id);
            recomputePreviewTotals(uiState.preview);
            uiState.statusText = `Ignored "${title}". Future syncs will skip it.`;
            uiState.statusLevel = "info";
            renderPanel();
          }
        });
      });
      const clearIgnoredBtn = document.getElementById("lrs-clear-ignored-btn");
      if (clearIgnoredBtn) {
        clearIgnoredBtn.addEventListener("click", () => {
          stateStore.clearIgnoredBooks();
        });
      }
      const fullResyncButtons = document.querySelectorAll("[data-full-resync-id]");
      fullResyncButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-full-resync-id") || void 0;
          remoteSync.runRemoteSync({ silent: false, fullResync: true, adapterId, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      });
      const fullResyncBtn = document.getElementById("lrs-full-resync-btn");
      if (fullResyncBtn) {
        fullResyncBtn.addEventListener("click", () => {
          remoteSync.runRemoteSync({ silent: false, fullResync: true, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      }
      const resetTombstonesBtn = document.getElementById("lrs-reset-tombstones-btn");
      if (resetTombstonesBtn) {
        resetTombstonesBtn.addEventListener("click", () => {
          stateStore.resetTombstones();
        });
      }
      const fileSourceSelect = document.getElementById("lrs-file-source-select");
      if (fileSourceSelect) {
        fileSourceSelect.addEventListener("change", () => {
          const nextSource = String(fileSourceSelect.value || "auto").trim() || "auto";
          uiState.selectedFileSource = nextSource;
          const guideEl = document.getElementById("lrs-import-guide");
          if (guideEl) {
            guideEl.textContent = getImportGuideForSource(registry, nextSource);
          }
          const unifiedInput = document.getElementById("lrs-file-input-unified");
          if (unifiedInput) {
            const nextAccept = getUnifiedAcceptString(registry, nextSource);
            if (typeof unifiedInput.setAttribute === "function") {
              unifiedInput.setAttribute("accept", nextAccept);
            } else {
              unifiedInput.accept = nextAccept;
            }
          }
        });
      }
      const unifiedImportBtn = document.getElementById("lrs-import-file-btn");
      if (unifiedImportBtn) {
        unifiedImportBtn.addEventListener("click", () => {
          triggerUnifiedFilePicker();
        });
      }
      const importFolderBtn = document.getElementById("lrs-import-folder-btn");
      const folderInput = document.getElementById("lrs-folder-input-unified");
      if (importFolderBtn && folderInput) {
        importFolderBtn.addEventListener("click", () => {
          folderInput.value = "";
          folderInput.onchange = async () => {
            const files = Array.from(folderInput.files || []);
            if (files.length === 0) return;
            try {
              await pipeline.handleFolderOrDropImport(files, { fromFolder: true });
            } catch (err) {
              safeLogError("[Reading Sync] Folder import failed:", err);
            }
          };
          folderInput.click();
        });
      }
      const dropzone = document.getElementById("lrs-dropzone");
      if (dropzone) {
        const setDragOver = (active) => {
          if (dropzone.classList && typeof dropzone.classList.toggle === "function") {
            dropzone.classList.toggle("lrs-dropzone-active", active);
          }
          if (typeof dropzone.setAttribute === "function") {
            dropzone.setAttribute("data-dragover", active ? "true" : "false");
          }
        };
        dropzone.addEventListener("dragenter", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          setDragOver(true);
        });
        dropzone.addEventListener("dragover", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          setDragOver(true);
        });
        dropzone.addEventListener("dragleave", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          setDragOver(false);
        });
        dropzone.addEventListener("drop", (e) => {
          if (e && typeof e.preventDefault === "function") e.preventDefault();
          setDragOver(false);
          const dt = e && e.dataTransfer ? e.dataTransfer : null;
          pipeline.extractFilesFromDataTransfer(dt).then(({ files, hasDirectory }) => {
            if (files.length === 0) return;
            return pipeline.handleFolderOrDropImport(files, {
              fromDrop: true,
              fromFolder: hasDirectory || files.length > 1
            });
          }).catch((err) => safeLogError("[Reading Sync] Drop import failed:", err));
        });
      }
      const remoteTestButtons = document.querySelectorAll("[data-remote-test-id]");
      remoteTestButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const adapterId = btn.getAttribute("data-remote-test-id") || void 0;
          remoteSync.testRemoteConnection({ adapterId, fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      });
      if (testBtn) {
        testBtn.addEventListener("click", () => {
          remoteSync.testRemoteConnection({ fromPanel: true }).catch((e) => safeLogError("[Reading Sync]", e));
        });
      }
      const bookButtons = document.querySelectorAll(".lrs-book-item[data-page-name]");
      bookButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const pageName = btn.getAttribute("data-page-name");
          if (pageName) {
            navigateToBookPage(pageName).catch((e) => safeLogError("[Reading Sync]", e));
          }
        });
      });
      if (settingsBtn) {
        settingsBtn.addEventListener("click", () => {
          closePanel();
          if (api && typeof api.showSettingsUI === "function") {
            api.showSettingsUI();
          }
        });
      }
    }
    function onKeyDown(e) {
      if (!e) return;
      if (e.key === "Escape") {
        if (uiState.showQuickSetup) {
          if (typeof e.preventDefault === "function") e.preventDefault();
          uiState.showQuickSetup = false;
          uiState.quickSetupError = "";
          renderPanel();
          focusElementById("lrs-open-setup-btn");
          return;
        }
        closePanel();
        return;
      }
      if (e.key === "Tab" && typeof document !== "undefined") {
        const panel = document.getElementById("lrs-panel");
        if (!panel) return;
        const focusables = getFocusableElements(panel);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        const inside = active && typeof panel.contains === "function" ? panel.contains(active) : focusables.includes(active);
        if (e.shiftKey) {
          if (!inside || active === first) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            if (typeof last.focus === "function") last.focus();
          }
        } else if (!inside || active === last) {
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof first.focus === "function") first.focus();
        }
      }
    }
    function unbindKeyDown() {
      if (keydownBound && typeof document !== "undefined") {
        document.removeEventListener("keydown", onKeyDown);
        keydownBound = false;
      }
    }
    function renderPanel() {
      refreshAdapterDescriptors();
      if (typeof document === "undefined") return;
      const root = document.getElementById("lrs-root");
      if (!root) return;
      if (!document.getElementById("lrs-iframe-styles")) {
        const styleEl = document.createElement("style");
        styleEl.id = "lrs-iframe-styles";
        styleEl.textContent = typeof ui.getIframeStyles === "function" ? ui.getIframeStyles() : "";
        document.head.appendChild(styleEl);
      }
      ensureLiveRegion();
      const saved = captureQuickSetupInputs();
      const activeElId = document.activeElement && document.activeElement.id;
      root.innerHTML = ui.renderPanelHtml(uiState);
      bindPanelEvents();
      announceStatus(uiState.statusText);
      if (uiState.showQuickSetup) {
        const activeAdapter = getRemoteAdapterById(uiState.quickSetupAdapterId) || getPreferredRemoteAdapter2();
        const fields = activeAdapter && activeAdapter.quickSetup && Array.isArray(activeAdapter.quickSetup.fields) ? activeAdapter.quickSetup.fields : [];
        for (const field of fields) {
          if (!field || !field.id) continue;
          const secretVal = saved.secrets && saved.secrets[field.id];
          if (!secretVal) continue;
          const el = document.getElementById(`lrs-setup-field-${field.id}`) || (typeof document.querySelector === "function" ? document.querySelector(`[data-setup-field="${field.id}"]`) : null);
          if (el) el.value = secretVal;
        }
        const passInput = document.getElementById("lrs-setup-password");
        if (passInput && saved.password) {
          passInput.value = saved.password;
        }
        if (activeElId) {
          const nextFocus = document.getElementById(activeElId);
          if (nextFocus && typeof nextFocus.focus === "function") {
            nextFocus.focus();
          }
        }
      }
      if (!keydownBound) {
        document.addEventListener("keydown", onKeyDown);
        keydownBound = true;
      }
    }
    function closePanel() {
      panelOpen = false;
      if (api && typeof api.hideMainUI === "function") {
        api.hideMainUI({ restoreEditingCursor: true });
      }
    }
    function openPanel() {
      panelOpen = true;
      renderPanel();
      if (api && typeof api.showMainUI === "function") {
        api.showMainUI({ autoFocus: true });
      }
      focusPrimaryPanelControl();
    }
    function togglePanel() {
      if (api && typeof api.isMainUIVisible === "boolean") {
        panelOpen = api.isMainUIVisible;
      }
      panelOpen = !panelOpen;
      renderPanel();
      if (api && typeof api.toggleMainUI === "function") {
        api.toggleMainUI();
      } else if (api && typeof api.showMainUI === "function") {
        api.showMainUI({ autoFocus: true });
      }
      if (panelOpen) {
        focusPrimaryPanelControl();
      }
    }
    return {
      isPanelOpen,
      setPanelOpen,
      setActiveTab,
      renderPanel,
      bindPanelEvents,
      openPanel,
      closePanel,
      togglePanel,
      onKeyDown,
      unbindKeyDown,
      getFocusableElements,
      focusPrimaryPanelControl,
      recomputePreviewTotals,
      formatPreviewTotalsText,
      updateConfirmButtonInPlace,
      buildPreviewState,
      readQuickSetupFormValues,
      captureQuickSetupInputs,
      triggerUnifiedFilePicker,
      triggerFilePicker,
      ensureLiveRegion,
      announceStatus,
      updateStatusInPlace,
      createProgressHandler,
      refreshAdapterDescriptors,
      applyTheme,
      syncThemeFromHost,
      navigateToBookPage
    };
  }

  // index.js
  function createRuntime(deps = {}) {
    const api = deps.logseq;
    const registry = deps.registry;
    const engine = deps.engine;
    const ui = deps.ui;
    const fetchFn = deps.fetchFn;
    const authStore = Object.prototype.hasOwnProperty.call(deps, "authStore") ? deps.authStore : auth_store_default;
    const auth = {
      getSession(adapterId) {
        if (!authStore || typeof authStore.getSession !== "function" || !adapterId) return null;
        try {
          return authStore.getSession(adapterId) || null;
        } catch (_) {
          return null;
        }
      },
      setSession(adapterId, session, opts) {
        if (!authStore || typeof authStore.setSession !== "function" || !adapterId) return null;
        try {
          return authStore.setSession(adapterId, session, opts);
        } catch (_) {
          return null;
        }
      },
      updateSessionTokens(adapterId, next) {
        if (!authStore || typeof authStore.updateSessionTokens !== "function" || !adapterId) {
          return null;
        }
        try {
          return authStore.updateSessionTokens(adapterId, next);
        } catch (_) {
          return null;
        }
      },
      clearSession(adapterId) {
        if (!authStore || typeof authStore.clearSession !== "function" || !adapterId) return;
        try {
          authStore.clearSession(adapterId);
        } catch (_) {
        }
      },
      clearAllMemory() {
        if (!authStore || typeof authStore.clearAllMemory !== "function") return;
        try {
          authStore.clearAllMemory();
        } catch (_) {
        }
      }
    };
    const runtimeState = {
      syncInProgress: false,
      graphEpoch: 0,
      activeAbortController: null,
      selfSettingsUpdateUntil: 0,
      pendingSettingsPatch: null,
      pendingFilePayloads: null,
      pendingPreviewCache: null,
      selectedBookIds: /* @__PURE__ */ new Set(),
      sessionExpiredMap: {},
      currentGraphName: "",
      activeTabInitialized: false
    };
    const disposers = [];
    const uiState = {
      busy: false,
      activeTab: "files",
      selectedServerId: "",
      statusText: "Ready to sync.",
      statusLevel: "info",
      lastSummary: "",
      lastSyncedAt: "",
      recentBooks: [],
      warnings: [],
      errors: [],
      preview: null,
      previewFilterQuery: "",
      hasCompletedManualSync: false,
      selectedFileSource: "auto",
      ignoredBooks: [],
      hasCursor: false,
      skipDeletedEntries: true,
      tombstoneCount: 0,
      syncHistory: [],
      autoSyncNotice: "",
      showQuickSetup: false,
      quickSetupAdapterId: "",
      quickSetupValues: { url: "", username: "" },
      quickSetupKeepSignedIn: true,
      keepSignedIn: true,
      quickSetupError: "",
      quickSetupTargetName: "",
      quickSetup: null,
      hasSavedPassword: false,
      remoteAdapters: [],
      fileAdapters: []
    };
    function getSettings() {
      const base = api && api.settings || {};
      return runtimeState.pendingSettingsPatch ? { ...base, ...runtimeState.pendingSettingsPatch } : base;
    }
    function clearPendingPreviewCache() {
      runtimeState.pendingPreviewCache = null;
    }
    async function refreshCurrentGraphName() {
      if (api && api.App && typeof api.App.getCurrentGraph === "function") {
        try {
          const g = await api.App.getCurrentGraph();
          runtimeState.currentGraphName = g && g.name ? String(g.name) : "";
        } catch (_) {
          runtimeState.currentGraphName = "";
        }
      }
      return runtimeState.currentGraphName;
    }
    function getRemoteAdapterById(id) {
      const target = String(id || "").trim();
      if (!target || !registry || typeof registry.getRemoteAdapters !== "function") return null;
      return registry.getRemoteAdapters().find((a) => a && a.id === target) || null;
    }
    function getPreferredRemoteAdapter2() {
      const remotes = registry && typeof registry.getRemoteAdapters === "function" ? registry.getRemoteAdapters() : [];
      return getRemoteAdapterById(uiState.quickSetupAdapterId) || remotes.find((a) => a && a.id === "grimmory") || remotes.find((a) => a && a.quickSetup) || remotes[0] || null;
    }
    let panelController = null;
    let importPipeline = null;
    let remoteSync = null;
    async function notify(message, type, opts = {}) {
      const fromPanel = Boolean(opts && opts.fromPanel);
      const forceToast = Boolean(opts && opts.forceToast);
      if (panelController && panelController.isPanelOpen() && fromPanel && !forceToast) {
        panelController.announceStatus(message);
        return;
      }
      if (api && api.UI && typeof api.UI.showMsg === "function") {
        await api.UI.showMsg(message, type || "info");
      }
    }
    function cancelActiveSync() {
      if (runtimeState.activeAbortController) {
        uiState.statusText = "Cancelling\u2026";
        uiState.statusLevel = "info";
        if (panelController) panelController.renderPanel();
        try {
          runtimeState.activeAbortController.abort();
        } catch (_) {
        }
      }
    }
    const stateStore = createStateStore({
      uiState,
      getCurrentGraphName: () => runtimeState.currentGraphName,
      onRender: () => {
        if (panelController) panelController.renderPanel();
      }
    });
    const scheduler = createScheduler({
      api,
      getSettings,
      runAutoSync: () => remoteSync.runRemoteSync({ silent: true })
    });
    panelController = createPanelController({
      api,
      registry,
      ui,
      uiState,
      runtimeState,
      stateStore,
      auth,
      getSettings,
      clearPendingPreviewCache,
      cancelActiveSync,
      getImportPipeline: () => importPipeline,
      getRemoteSync: () => remoteSync,
      getRemoteAdapterById,
      getPreferredRemoteAdapter: getPreferredRemoteAdapter2
    });
    importPipeline = createImportPipeline({
      api,
      registry,
      engine,
      uiState,
      runtimeState,
      stateStore,
      getSettings,
      notify,
      clearPendingPreviewCache,
      getPanelController: () => panelController
    });
    remoteSync = createRemoteSyncController({
      api,
      registry,
      engine,
      fetchFn,
      uiState,
      runtimeState,
      stateStore,
      scheduler,
      auth,
      getSettings,
      notify,
      clearPendingPreviewCache,
      getPanelController: () => panelController,
      getImportPipeline: () => importPipeline,
      getPreferredRemoteAdapter: getPreferredRemoteAdapter2
    });
    async function copyStarterQueries() {
      try {
        const clip = typeof navigator !== "undefined" && navigator && navigator.clipboard ? navigator.clipboard : null;
        if (clip && typeof clip.writeText === "function") {
          await clip.writeText(STARTER_QUERIES);
          await notify(
            "Reading Sync: Copied starter Logseq queries to your clipboard.",
            "success",
            { forceToast: true }
          );
          return { ok: true, copied: true, text: STARTER_QUERIES };
        }
      } catch (err) {
        safeLogWarn("[Reading Sync] Could not copy starter queries:", err);
      }
      await notify(
        "Reading Sync: Clipboard unavailable in this window. Copy the starter queries from README.md.",
        "info",
        { forceToast: true }
      );
      return { ok: false, copied: false, text: STARTER_QUERIES };
    }
    function notifyAdaptersSettingsChanged() {
      const adapters2 = registry && typeof registry.listAdapters === "function" ? registry.listAdapters() : [];
      for (const adapter15 of adapters2) {
        if (adapter15 && typeof adapter15.onSettingsChanged === "function") {
          try {
            adapter15.onSettingsChanged();
          } catch (err) {
            safeLogWarn(`[Reading Sync] onSettingsChanged failed for ${adapter15.id}:`, err);
          }
        }
      }
    }
    function trackDisposer(maybeUnsub) {
      if (typeof maybeUnsub === "function") {
        disposers.push(maybeUnsub);
      }
    }
    function registerModelAndUI() {
      if (!api) return;
      if (typeof api.provideStyle === "function" && ui) {
        const hostStyles = typeof ui.getHostStyles === "function" ? ui.getHostStyles() : ui.getStyles();
        api.provideStyle(hostStyles);
      }
      if (typeof api.setMainUIInlineStyle === "function") {
        api.setMainUIInlineStyle({
          position: "fixed",
          top: "0",
          left: "0",
          width: "100vw",
          height: "100vh",
          zIndex: "9999",
          background: "transparent"
        });
      }
      if (typeof api.provideModel === "function") {
        api.provideModel({
          togglePanel() {
            panelController.togglePanel();
          },
          closePanel() {
            panelController.closePanel();
          },
          syncRemoteNow() {
            remoteSync.runRemoteSync({ silent: false, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
          },
          previewSync() {
            remoteSync.runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
          },
          testConnection() {
            remoteSync.testRemoteConnection({ forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
          },
          openFilePicker(adapterId) {
            const safeId = typeof adapterId === "string" && adapterId.trim() ? adapterId.trim() : "auto";
            panelController.triggerFilePicker(safeId);
          },
          openSettings() {
            panelController.closePanel();
            if (typeof api.showSettingsUI === "function") {
              api.showSettingsUI();
            }
          }
        });
      }
      if (api.App && typeof api.App.registerUIItem === "function") {
        api.App.registerUIItem("toolbar", {
          key: "logseq-reading-sync-toolbar",
          template: `
          <a class="lrs-toolbar-btn" data-on-click="togglePanel" title="Reading Sync" role="button" tabindex="0" aria-label="Open Reading Sync">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path>
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>
              <path d="M9.5 10.5a3 3 0 0 1 5.2-1"></path>
              <path d="M14.5 13.5a3 3 0 0 1-5.2 1"></path>
            </svg>
          </a>
        `
        });
      }
      if (api.App && typeof api.App.registerCommandPalette === "function") {
        trackDisposer(
          api.App.registerCommandPalette(
            { key: "reading-sync-run", label: "Reading Sync: Sync Highlights Now" },
            () => {
              remoteSync.runRemoteSync({ silent: false, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
            }
          )
        );
        trackDisposer(
          api.App.registerCommandPalette(
            { key: "reading-sync-preview", label: "Reading Sync: Preview Changes" },
            () => {
              panelController.openPanel();
              remoteSync.runRemoteSync({ silent: false, dryRun: true, forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
            }
          )
        );
        trackDisposer(
          api.App.registerCommandPalette(
            { key: "reading-sync-current-book", label: "Reading Sync: Sync Current Book" },
            () => {
              remoteSync.syncCurrentBook({ forceToast: true }).catch((e) => safeLogError("[Reading Sync]", e));
            }
          )
        );
        trackDisposer(
          api.App.registerCommandPalette(
            { key: "reading-sync-starter-queries", label: "Reading Sync: Copy Starter Queries" },
            () => {
              copyStarterQueries().catch((e) => safeLogError("[Reading Sync]", e));
            }
          )
        );
        trackDisposer(
          api.App.registerCommandPalette(
            { key: "reading-sync-panel", label: "Reading Sync: Open Sync Panel" },
            () => {
              panelController.openPanel();
            }
          )
        );
        const fileAdapters = getOrderedFileAdapters2(registry);
        for (const adapter15 of fileAdapters) {
          trackDisposer(
            api.App.registerCommandPalette(
              {
                key: `reading-sync-import-${adapter15.id}`,
                label: `Reading Sync: Import ${adapter15.name}`
              },
              () => {
                panelController.openPanel();
                panelController.triggerFilePicker(adapter15.id);
              }
            )
          );
        }
      }
      if (api.App && typeof api.App.onThemeModeChanged === "function") {
        trackDisposer(
          api.App.onThemeModeChanged((ev) => {
            if (ev && ev.mode) panelController.applyTheme(ev.mode);
          })
        );
      }
      if (typeof api.on === "function") {
        const onVis = (ev) => {
          panelController.setPanelOpen(Boolean(ev && ev.visible));
        };
        api.on("ui:visible:changed", onVis);
        disposers.push(() => {
          if (typeof api.off === "function") {
            api.off("ui:visible:changed", onVis);
          }
        });
      }
      if (api.App && typeof api.App.onCurrentGraphChanged === "function") {
        trackDisposer(
          api.App.onCurrentGraphChanged(() => {
            runtimeState.graphEpoch++;
            if (runtimeState.activeAbortController) {
              try {
                runtimeState.activeAbortController.abort();
              } catch (_) {
              }
            }
            runtimeState.pendingSettingsPatch = null;
            runtimeState.pendingFilePayloads = null;
            clearPendingPreviewCache();
            runtimeState.selectedBookIds = /* @__PURE__ */ new Set();
            scheduler.resetBackoff();
            stateStore.resetForGraphSwitch();
            refreshCurrentGraphName().then((name) => {
              stateStore.loadPersistedState(name);
              panelController.renderPanel();
            }).catch(() => panelController.renderPanel());
          })
        );
      }
      panelController.renderPanel();
      panelController.syncThemeFromHost();
    }
    function start() {
      let lastShowAdvanced = Boolean(getSettings().showAdvancedSettings);
      if (api && typeof api.useSettingsSchema === "function") {
        api.useSettingsSchema(buildSettingsSchema(registry, { showAdvanced: lastShowAdvanced }));
      }
      refreshCurrentGraphName().then((name) => {
        stateStore.loadPersistedState(name);
        panelController.renderPanel();
      }).catch(() => {
        stateStore.loadPersistedState("");
      });
      registerModelAndUI();
      scheduler.configureSchedule();
      if (remoteSync.needsLegacyGrimmoryMigration()) {
        remoteSync.maybeMigrateLegacyGrimmoryPassword().then((res) => {
          if (res && res.migrated) panelController.renderPanel();
        }).catch(() => {
        });
      }
      if (api && typeof api.onSettingsChanged === "function") {
        trackDisposer(
          api.onSettingsChanged((nextSettings) => {
            runtimeState.pendingSettingsPatch = null;
            clearPendingPreviewCache();
            const current = nextSettings && typeof nextSettings === "object" ? nextSettings : getSettings();
            const nextShowAdvanced = Boolean(current && current.showAdvancedSettings);
            if (nextShowAdvanced !== lastShowAdvanced) {
              lastShowAdvanced = nextShowAdvanced;
              if (typeof api.useSettingsSchema === "function") {
                api.useSettingsSchema(
                  buildSettingsSchema(registry, { showAdvanced: nextShowAdvanced })
                );
              }
            }
            const isSelfUpdate = Date.now() < runtimeState.selfSettingsUpdateUntil;
            if (isSelfUpdate) {
              runtimeState.selfSettingsUpdateUntil = 0;
            }
            const shouldNotifyAdapters = !isSelfUpdate;
            scheduler.scheduleDebouncedSettingsSync(() => {
              if (shouldNotifyAdapters) {
                notifyAdaptersSettingsChanged();
              }
              scheduler.configureSchedule();
              panelController.renderPanel();
            }, SETTINGS_DEBOUNCE_MS);
          })
        );
      }
      scheduler.scheduleStartupSyncIfEnabled();
      if (api && typeof api.beforeunload === "function") {
        api.beforeunload(async () => {
          runtimeState.pendingSettingsPatch = null;
          runtimeState.pendingFilePayloads = null;
          clearPendingPreviewCache();
          scheduler.clearTimers();
          if (runtimeState.activeAbortController) {
            try {
              runtimeState.activeAbortController.abort();
            } catch (_) {
            }
            runtimeState.activeAbortController = null;
          }
          while (disposers.length > 0) {
            const dispose = disposers.pop();
            try {
              dispose();
            } catch (_) {
            }
          }
          panelController.unbindKeyDown();
          notifyAdaptersSettingsChanged();
          auth.clearAllMemory();
          panelController.closePanel();
        });
      }
    }
    return {
      start,
      openPanel: panelController.openPanel,
      closePanel: panelController.closePanel,
      togglePanel: panelController.togglePanel,
      setActiveTab: panelController.setActiveTab,
      cancelActiveSync,
      testRemoteConnection: remoteSync.testRemoteConnection,
      runRemoteSync: remoteSync.runRemoteSync,
      syncCurrentBook: remoteSync.syncCurrentBook,
      confirmPendingPreview: remoteSync.confirmPendingPreview,
      autoDetectAndImportFiles: importPipeline.autoDetectAndImportFiles,
      importFilesWithAdapter: importPipeline.importFilesWithAdapter,
      importFileWithAdapter: importPipeline.importFileWithAdapter,
      handleFolderOrDropImport: importPipeline.handleFolderOrDropImport,
      ignoreBook: stateStore.ignoreBook,
      clearIgnoredBooks: stateStore.clearIgnoredBooks,
      resetTombstones: stateStore.resetTombstones,
      copyStarterQueries,
      getSettings,
      saveQuickSetup: remoteSync.saveQuickSetup,
      signOutAdapter: remoteSync.signOutAdapter,
      toggleServerEnabled: remoteSync.toggleServerEnabled,
      toggleAdapterAutoSync: remoteSync.toggleAdapterAutoSync,
      maybeMigrateLegacyGrimmoryPassword: remoteSync.maybeMigrateLegacyGrimmoryPassword,
      navigateToBookPage: panelController.navigateToBookPage,
      checkTargetGraphGuard: scheduler.checkTargetGraphGuard,
      configureSchedule: scheduler.configureSchedule,
      clearTimers: scheduler.clearTimers,
      formatStats
    };
  }

  // src/entry.js
  if (typeof logseq !== "undefined" && typeof logseq.ready === "function") {
    logseq.ready(() => {
      const runtime = createRuntime({
        logseq,
        registry: registry_default,
        engine: sync_engine_default,
        ui: ui_default,
        authStore: auth_store_default
      });
      runtime.start();
    }).catch((err) => console.error("[Reading Sync]", redactError(err)));
  }
})();
