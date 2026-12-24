(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.ReadwiseAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const BASE_URL = "https://readwise.io";
  const MAX_PAGES = 500;
  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;

  const SHORT_DESCRIPTION =
    "Official Readwise API (syncs Kindle, Kobo, Apple Books, Libby & web highlights).";
  const EMPTY_HINT =
    "Add highlights in Readwise (or connect Kindle, Kobo, Apple Books, or Libby in Readwise) and sync again.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";

  const QUICK_SETUP = {
    title: "Connect Readwise",
    defaultKeepSignedIn: true,
    trustNote:
      "Your Readwise access token is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime at readwise.io/access_token.",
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

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(message || "Readwise took too long to respond. Try again in a moment.");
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
      throw new Error(`Readwise ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Readwise redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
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
          throw new Error("Readwise attempted an unexpected redirect.");
        }
        throw new Error("Can't reach Readwise. Check your internet connection.");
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
    if (!res) throw new Error("Readwise returned an empty response.");
    if (typeof res.text === "function") {
      const rawText = await res.text();
      if (!rawText || !String(rawText).trim()) {
        throw new Error("Readwise returned an empty response.");
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error("Readwise sent back a response Reading Sync couldn't read. Check your connection and try again.");
      }
    }
    if (typeof res.json === "function") {
      return res.json();
    }
    throw new Error("Readwise returned an unreadable response.");
  }

  async function requestWithRetry(fetchFn, baseUrl, allowInsecureHttp, path, token, signal, consumeFn) {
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
            Authorization: `Token ${token}`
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
            const err = new Error("Readwise rejected your access token. Check it at readwise.io/access_token.");
            err.isAuthError = true;
            err.code = "SESSION_EXPIRED";
            throw err;
          }
          if (res.status === 204 && typeof consumeFn !== "function") {
            return { needsRetry: false, value: res };
          }
          if (!res.ok) {
            throw new Error(`Readwise request failed (HTTP ${res.status}).`);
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

  function getSessionToken(session) {
    if (!session || typeof session !== "object") return "";
    return model.cleanText(session.apiToken || session.token || "");
  }

  function parseCategoryFilter(raw) {
    if (!raw) return [];
    return String(raw)
      .split(",")
      .map((part) => model.cleanText(part).toLowerCase())
      .filter(Boolean);
  }

  function resolveFetchFn(ctx) {
    const fn = (ctx && ctx.fetchFn) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Readwise adapter.");
    return fn;
  }

  function isConfigured(settings, session) {
    const s = settings || {};
    return Boolean(s.readwiseEnabled !== false && getSessionToken(session));
  }

  function getSecurityWarnings(settings, _session) {
    const s = settings || {};
    if (s.readwiseEnabled === false) return "";
    if (model.isInsecureHttpUrl(BASE_URL)) {
      return "Warning: Readwise URL uses unencrypted http://.";
    }
    return "";
  }

  async function signIn(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const settings = ctx.settings || {};
    const apiToken = model.cleanText(creds.apiToken || creds.token || "");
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

  async function testConnection(ctx = {}) {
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
      insecureHttp: model.isInsecureHttpUrl(BASE_URL)
    };
  }

  function formatReadwiseLocator(h) {
    if (!h || h.location == null || h.location === "") return "";
    const locType = model.cleanText(h.location_type).toLowerCase();
    if (locType === "page") return `Page ${h.location}`;
    if (locType === "order") return `Location ${h.location}`;
    if (locType === "time_offset") return `${h.location}s`;
    return `Location ${h.location}`;
  }

  async function fetchPayloads(ctx = {}) {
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
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);

    const grouped = new Map();
    const seenCursors = new Set();
    let pageCursor = "";
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;

    for (let page = 0; page < MAX_PAGES; page++) {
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
        parseJsonSafe
      );

      const results = data && Array.isArray(data.results) ? data.results : [];
      for (const b of results) {
        if (!b || typeof b !== "object") continue;
        const category = model.cleanText(b.category).toLowerCase();
        if (categoryFilter.length > 0 && !categoryFilter.includes(category)) {
          continue;
        }
        const highlights = Array.isArray(b.highlights) ? b.highlights : [];
        if (highlights.length === 0) continue;

        const bookKey =
          b.user_book_id != null
            ? String(b.user_book_id)
            : b.id != null
              ? String(b.id)
              : model.stableHash(`${b.title || ""}|${b.author || ""}`);

        const book = model.normalizeBook({
          sourceId: "readwise",
          externalBookId: `readwise:book:${bookKey}`,
          title: b.title || "Untitled Readwise Source",
          authors: b.author || "",
          isbn: b.isbn || undefined,
          externalUrl: b.source_url || "",
          hasFullMetadata: true
        });

        for (const h of highlights) {
          if (!h || h.id == null) continue;
          const text = model.cleanText(h.text);
          const note = model.cleanText(h.note);
          if (!text && !note) continue;

          const entry = model.normalizeEntry({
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
          const ts = parseTimestampMs(entry.updatedAt || entry.createdAt);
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

      const nextCursorToken = data && data.nextPageCursor != null ? String(data.nextPageCursor).trim() : "";
      if (!nextCursorToken || seenCursors.has(nextCursorToken)) {
        break;
      }
      seenCursors.add(nextCursorToken);
      pageCursor = nextCursorToken;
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

  const adapter = {
    id: "readwise",
    name: "Readwise",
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
