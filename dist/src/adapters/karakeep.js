(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.KarakeepAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const PAGE_SIZE = 100;
  const MAX_PAGES = 500;
  const MAX_CONCURRENT_BOOKMARKS = 4;
  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;

  const SHORT_DESCRIPTION =
    "Self-hosted Karakeep (formerly Hoarder) bookmarks and highlights.";
  const EMPTY_HINT =
    "Highlight text inside a saved bookmark in Karakeep (formerly Hoarder) first, then sync again.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";

  const QUICK_SETUP = {
    title: "Connect Karakeep / Hoarder",
    defaultKeepSignedIn: true,
    trustNote:
      "Your Karakeep API key is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime in User Settings.",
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

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(
      message || "Karakeep server took too long to respond. Check your network connection."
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
      throw new Error(`Karakeep ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Karakeep redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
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
          throw new Error("Karakeep server attempted an unexpected redirect. Check your server URL.");
        }
        throw new Error("Can't reach your Karakeep server. Check the server address and network connection.");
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

  async function parseJsonSafe(res, signal) {
    if (signal && signal.aborted) throw createAbortError("Request aborted.");
    if (!res) throw new Error("Karakeep returned an empty response.");
    if (typeof res.text === "function") {
      const rawText = await res.text();
      if (!rawText || !String(rawText).trim()) {
        throw new Error("Karakeep returned an empty response.");
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error("Karakeep sent back a response Reading Sync couldn't read. Check your server address and try again.");
      }
    }
    if (typeof res.json === "function") {
      return res.json();
    }
    throw new Error("Karakeep returned an unreadable response.");
  }

  async function authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, signal) {
    assertSecureTransport(baseUrl, allowInsecureHttp);
    let transientAttempt = 0;
    while (true) {
      const outcome = await safeFetch(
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
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES) {
            const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt);
            return { needsRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 401 || res.status === 403) {
            const err = new Error("Karakeep rejected your API key. Check User Settings → API Keys.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (!res.ok) {
            const err = new Error(`Karakeep request failed (HTTP ${res.status}).`);
            err.status = res.status;
            throw err;
          }
          return { value: await parseJsonSafe(res, reqSignal) };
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
    const raw = (session && session.baseUrl) || (settings && settings.karakeepUrl) || "";
    try {
      return model.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }

  function getApiKey(session) {
    if (!session || typeof session !== "object") return "";
    return model.cleanText(session.apiKey || session.token || "");
  }

  function resolveFetchFn(ctx) {
    const fn = (ctx && ctx.fetchFn) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Karakeep adapter.");
    return fn;
  }

  function isConfigured(settings, session) {
    const s = settings || {};
    return Boolean(s.karakeepEnabled !== false && getBaseUrl(s, session) && getApiKey(session));
  }

  function getSecurityWarnings(settings, session) {
    const s = settings || {};
    if (s.karakeepEnabled === false) return "";
    const url = (session && session.baseUrl) || s.karakeepUrl || "";
    if (model.isInsecureHttpUrl(url)) {
      return "Warning: Your Karakeep server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }

  async function signIn(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(creds.url || creds.baseUrl || settings.karakeepUrl || "");
    const apiKey = model.cleanText(creds.apiKey || creds.token || "");
    if (!baseUrl || !apiKey) {
      throw new Error("Karakeep server URL and API key are required.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    await authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, "/api/v1/highlights?limit=1", ctx.signal);
    return {
      ok: true,
      session: { baseUrl, apiKey },
      info: { verified: true }
    };
  }

  async function testConnection(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.karakeepUrl || "");
    const apiKey = getApiKey(session);
    if (!baseUrl || !apiKey) {
      throw new Error("Sign in with your Karakeep server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const data = await authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, "/api/v1/highlights?limit=1", ctx.signal);
    const list = data && Array.isArray(data.highlights) ? data.highlights : Array.isArray(data) ? data : [];
    return {
      ok: true,
      entryCount: list.length,
      insecureHttp: model.isInsecureHttpUrl(baseUrl)
    };
  }

  function extractBookmarkRecord(bm, bookmarkId) {
    const content = bm && bm.content && typeof bm.content === "object" ? bm.content : {};
    const title = model.cleanText(
      (bm && bm.title) || content.title || content.url || (bm && bm.url) || `Bookmark ${bookmarkId}`
    );
    const externalUrl = content.url || (bm && bm.url) || "";
    const authors = content.author || (bm && bm.author) || "";
    return model.normalizeBook({
      sourceId: "karakeep",
      externalBookId: `karakeep:bm:${bookmarkId}`,
      title,
      authors,
      externalUrl,
      hasFullMetadata: true
    });
  }

  async function fetchPayloads(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.karakeepUrl || "");
    const apiKey = getApiKey(session);
    if (!baseUrl || !apiKey) {
      throw new Error("Sign in with your Karakeep server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);

    const highlights = [];
    const seenCursors = new Set();
    let pageCursor = "";
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;

    for (let page = 0; page < MAX_PAGES; page++) {
      const path = pageCursor
        ? `/api/v1/highlights?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(pageCursor)}`
        : `/api/v1/highlights?limit=${PAGE_SIZE}`;
      const data = await authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, ctx.signal);
      const batch =
        data && Array.isArray(data.highlights)
          ? data.highlights
          : Array.isArray(data)
            ? data
            : [];

      for (const h of batch) {
        if (!h || h.id == null) continue;
        const text = model.cleanText(h.text);
        const note = model.cleanText(h.note);
        if (!text && !note) continue;

        const entry = model.normalizeEntry({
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
        const ts = parseTimestampMs(entry.updatedAt || entry.createdAt);
        if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
          maxTimestampMs = ts;
        }
        if (applySince && Number.isFinite(ts) && ts < sinceMs) {
          continue;
        }
        const bookmarkId = h.bookmarkId != null ? String(h.bookmarkId) : "unknown";
        highlights.push({ bookmarkId, entry });
      }

      const nextCursorToken = data && data.nextCursor != null ? String(data.nextCursor).trim() : "";
      if (!nextCursorToken || seenCursors.has(nextCursorToken)) {
        break;
      }
      seenCursors.add(nextCursorToken);
      pageCursor = nextCursorToken;
    }

    const uniqueBookmarkIds = Array.from(
      new Set(highlights.map((h) => h.bookmarkId).filter((id) => id && id !== "unknown"))
    );
    const bookmarkMap = new Map();
    await mapWithConcurrency(
      uniqueBookmarkIds,
      MAX_CONCURRENT_BOOKMARKS,
      async (bmId) => {
        try {
          const bm = await authGet(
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
          if (isAbortError(err) || (err && err.isAuthError)) throw err;
          if (ctx.logger && typeof ctx.logger.warn === "function") {
            ctx.logger.warn(`Karakeep bookmark fetch failed for ${bmId}`, err);
          }
        }
      },
      ctx.signal
    );

    const grouped = new Map();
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
      const nextCursor = Number.isFinite(maxTimestampMs)
        ? new Date(maxTimestampMs).toISOString()
        : sawAnyEntry || !applySince
          ? new Date().toISOString()
          : new Date(sinceMs).toISOString();
      return { payloads, nextCursor };
    }
    return payloads;
  }

  function getSettingsSchema() {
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

  const adapter = {
    id: "karakeep",
    name: "Karakeep / Hoarder",
    kind: "remote",
    authType: "api-token",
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
