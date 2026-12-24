(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.WebdavAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
  const MAX_TOTAL_DOWNLOAD_BYTES = 50 * 1024 * 1024;
  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;

  const SKIP_EXTENSIONS = new Set([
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

  const SHORT_DESCRIPTION =
    "Sync highlight files from the top level of a Nextcloud, Synology, or WebDAV folder (subfolders aren't scanned).";
  const EMPTY_HINT =
    "Upload a supported highlight export (e.g., My Clippings.txt, KOReader JSON, Kobo, or Readwise CSV) into your WebDAV folder, then sync again.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";

  const QUICK_SETUP = {
    title: "Connect WebDAV Folder",
    defaultKeepSignedIn: false,
    trustNote:
      "Use a dedicated read-only App Password if you choose to stay signed in. Saved only on this computer (outside your synced Logseq graph).",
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
        helpText: "Dedicated App Password recommended"
      }
    ]
  };

  const PROPFIND_BODY =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:">' +
    "<d:prop>" +
    "<d:resourcetype/>" +
    "<d:getcontentlength/>" +
    "<d:getlastmodified/>" +
    "</d:prop>" +
    "</d:propfind>";

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(
      message || "WebDAV server took too long to respond. Check your network connection."
    );
    err.name = "TimeoutError";
    err.isTimeout = true;
    return err;
  }

  function isAbortError(err) {
    return Boolean(err && err.name === "AbortError");
  }

  function isRedirectError(err) {
    if (!err) return false;
    const msg = String(err.message || "");
    const causeMsg = err.cause ? String(err.cause.message || err.cause) : "";
    return /redirect/i.test(`${msg} ${causeMsg}`);
  }

  function assertSecureTransport(baseUrl, allowInsecureHttp) {
    if (model.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR);
    }
  }

  function verifySameOrigin(res, baseUrl, label) {
    if (!res || typeof res.url !== "string" || !res.url.trim()) return;
    let expectedOrigin;
    let actualOrigin;
    try {
      expectedOrigin = new URL(baseUrl).origin;
      actualOrigin = new URL(res.url).origin;
    } catch (_) {
      throw new Error(`WebDAV ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `WebDAV redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
      );
    }
  }

  function parseRetryAfterMs(res, fallbackMs) {
    let raw = "";
    if (res && res.headers) {
      if (typeof res.headers.get === "function") {
        raw = res.headers.get("retry-after") || res.headers.get("Retry-After") || "";
      } else if (typeof res.headers === "object") {
        for (const key of Object.keys(res.headers)) {
          if (key.toLowerCase() === "retry-after") {
            raw = res.headers[key];
            break;
          }
        }
      }
    }
    const text = String(raw || "").trim();
    const clampedFallback = Math.min(Math.max(0, Number(fallbackMs) || 0), MAX_RETRY_DELAY_MS);
    if (!text) return clampedFallback;
    if (/^\d+(\.\d+)?$/.test(text)) {
      return Math.min(Math.max(0, Math.round(Number(text) * 1000)), MAX_RETRY_DELAY_MS);
    }
    const parsedDate = Date.parse(text);
    if (Number.isFinite(parsedDate)) {
      return Math.min(Math.max(0, parsedDate - Date.now()), MAX_RETRY_DELAY_MS);
    }
    return clampedFallback;
  }

  function abortableSleep(ms, signal) {
    if (signal && signal.aborted) {
      return Promise.reject(createAbortError("Sync cancelled."));
    }
    const delay = Math.max(0, Math.min(Number(ms) || 0, MAX_RETRY_DELAY_MS));
    if (delay === 0) return Promise.resolve();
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
      }, delay);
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

  async function safeFetch(fetchFn, url, options, externalSignal, consumeFn) {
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
      }, DEFAULT_TIMEOUT_MS);
    }

    const fetchOptions = { ...(options || {}) };
    if (controller) {
      fetchOptions.signal = controller.signal;
    } else if (externalSignal) {
      fetchOptions.signal = externalSignal;
    }

    const mapAbortOrTimeout = (err) => {
      if (externallyAborted || (externalSignal && externalSignal.aborted)) {
        return createAbortError("Sync cancelled.");
      }
      if (timedOut) {
        return createTimeoutError();
      }
      if (isAbortError(err)) {
        return createAbortError(err.message || "Request aborted.");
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
          throw new Error("WebDAV server attempted an unexpected redirect. Check your folder URL.");
        }
        throw new Error("Can't reach your WebDAV server. Check the folder URL and network connection.");
      }
      if (typeof consumeFn !== "function") return res;
      try {
        return await consumeFn(res, controller ? controller.signal : externalSignal);
      } catch (err) {
        const mapped = mapAbortOrTimeout(err);
        if (mapped) throw mapped;
        throw err;
      }
    } finally {
      if (timerId != null) clearTimeout(timerId);
      if (externalSignal && typeof externalSignal.removeEventListener === "function") {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  async function requestWithRetry(fetchFn, baseUrl, allowInsecureHttp, targetUrl, options, signal, consumeFn) {
    assertSecureTransport(baseUrl, allowInsecureHttp);
    let transientAttempt = 0;
    while (true) {
      const outcome = await safeFetch(
        fetchFn,
        targetUrl,
        {
          ...options,
          redirect: "error"
        },
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES) {
            const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt);
            return { needsRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 401 || res.status === 403) {
            const err = new Error("WebDAV rejected your username or password.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (!res.ok && res.status !== 207) {
            throw new Error(`WebDAV request failed (HTTP ${res.status}).`);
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
    return String(str == null ? "" : str)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (full, entity) => {
        if (entity === "amp") return "&";
        if (entity === "lt") return "<";
        if (entity === "gt") return ">";
        if (entity === "quot") return '"';
        if (entity === "apos") return "'";
        if (entity.startsWith("#x")) {
          const code = parseInt(entity.slice(2), 16);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        }
        if (entity.startsWith("#")) {
          const code = parseInt(entity.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        }
        return full;
      });
  }

  function stripHostileDeclarations(xmlText) {
    let text = String(xmlText == null ? "" : xmlText);
    // Remove XML processing instructions and comments first
    text = text.replace(/<\?[\s\S]*?\?>/g, "");
    text = text.replace(/<!--[\s\S]*?-->/g, "");
    // Safely remove <!DOCTYPE ... [...]> and <!DOCTYPE ...> declarations without expanding entities
    text = text.replace(/<!DOCTYPE\b[^[>]*(?:\[[\s\S]*?\])?\s*>/gi, "");
    // Remove any stray <!ENTITY ...> declarations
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
    const items = [];
    const responseRe =
      /<(?:[A-Za-z0-9_.-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?response>/gi;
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
    if (!registry || typeof registry.getFileAdapters !== "function") return [];
    const list = registry.getFileAdapters().slice();
    list.sort((a, b) => {
      if (a.id === "readwise-csv" && b.id !== "readwise-csv") return 1;
      if (b.id === "readwise-csv" && a.id !== "readwise-csv") return -1;
      return 0;
    });
    return list;
  }

  function parseTimestampMs(value) {
    if (value == null) return NaN;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1000;
      return NaN;
    }
    const text = String(value).trim();
    if (!text) return NaN;
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function getBaseUrl(settings, session) {
    const raw = (session && session.baseUrl) || (settings && settings.webdavUrl) || "";
    try {
      return model.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }

  function resolveFetchFn(ctx) {
    const fn = (ctx && ctx.fetchFn) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for WebDAV adapter.");
    return fn;
  }

  function isConfigured(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl(s, session);
    const hasCreds = Boolean(
      session && model.cleanText(session.username || "") && session.password != null && String(session.password) !== ""
    );
    return Boolean(s.webdavEnabled !== false && baseUrl && hasCreds);
  }

  function getSecurityWarnings(settings, session) {
    const s = settings || {};
    if (s.webdavEnabled === false) return "";
    const url = (session && session.baseUrl) || s.webdavUrl || "";
    if (model.isInsecureHttpUrl(url)) {
      return "Warning: Your WebDAV folder URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }

  async function listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, signal) {
    const folderUrl = `${baseUrl}/`;
    const xmlText = await requestWithRetry(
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
      async (res) => (typeof res.text === "function" ? res.text() : "")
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

  async function signIn(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(creds.url || creds.baseUrl || settings.webdavUrl || "");
    const username = model.cleanText(creds.username || "");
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

  async function testConnection(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.webdavUrl || "");
    const username = model.cleanText(session.username || "");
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
      insecureHttp: model.isInsecureHttpUrl(baseUrl)
    };
  }

  async function fetchPayloads(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.webdavUrl || "");
    const username = model.cleanText(session.username || "");
    const password = session.password != null ? String(session.password) : "";
    if (!baseUrl || !username || !password) {
      throw new Error("Sign in with your WebDAV folder URL, username, and password first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);

    const authHeader = encodeBasicAuth(username, password);
    const entries = await listFolder(fetchFn, baseUrl, allowInsecureHttp, authHeader, ctx.signal);
    const candidates = selectCandidateFiles(entries, baseUrl, sinceMs, applySince);
    const fileAdapters = getOrderedFileAdapters();

    const payloads = [];
    let totalDownloadedBytes = 0;
    let maxModifiedMs = NaN;

    for (const file of candidates) {
      if (Number.isFinite(file.contentLength) && totalDownloadedBytes + file.contentLength > MAX_TOTAL_DOWNLOAD_BYTES) {
        if (ctx.logger && typeof ctx.logger.warn === "function") {
          ctx.logger.warn(`WebDAV total download cap reached; skipping ${file.fileName}`);
        }
        break;
      }

      const fileText = await requestWithRetry(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        file.url,
        {
          method: "GET",
          headers: { Authorization: authHeader }
        },
        ctx.signal,
        async (res) => (typeof res.text === "function" ? res.text() : "")
      );

      const bytes = byteLengthUtf8(fileText);
      if (bytes > MAX_SINGLE_FILE_BYTES) {
        if (ctx.logger && typeof ctx.logger.warn === "function") {
          ctx.logger.warn(`WebDAV file exceeds 25 MB limit; skipping ${file.fileName}`);
        }
        continue;
      }
      if (totalDownloadedBytes + bytes > MAX_TOTAL_DOWNLOAD_BYTES) {
        if (ctx.logger && typeof ctx.logger.warn === "function") {
          ctx.logger.warn(`WebDAV total download cap reached; stopping at ${file.fileName}`);
        }
        break;
      }
      totalDownloadedBytes += bytes;

      if (Number.isFinite(file.lastModifiedMs) && (!Number.isFinite(maxModifiedMs) || file.lastModifiedMs > maxModifiedMs)) {
        maxModifiedMs = file.lastModifiedMs;
      }

      const matched = fileAdapters.find(
        (adapter) => typeof adapter.canHandleFile === "function" && adapter.canHandleFile(file.fileName, fileText)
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
      const nextCursor = Number.isFinite(maxModifiedMs)
        ? new Date(maxModifiedMs).toISOString()
        : applySince
          ? new Date(sinceMs).toISOString()
          : new Date().toISOString();
      return { payloads, nextCursor };
    }
    return payloads;
  }

  function getSettingsSchema() {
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

  const adapter = {
    id: "webdav",
    name: "WebDAV Folder",
    kind: "remote",
    authType: "webdav",
    shortDescription: SHORT_DESCRIPTION,
    emptyHint: EMPTY_HINT,
    quickSetup: QUICK_SETUP,
    isConfigured,
    getSettingsSchema,
    getSecurityWarnings,
    signIn,
    testConnection,
    fetch: fetchPayloads
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
