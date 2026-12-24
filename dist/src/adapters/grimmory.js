(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.GrimmoryAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const BATCH_SIZE = 100;
  const EXPORT_CAP = 50000;
  const PAGE_SIZE = 500;
  const BOOKS_PAGE_SIZE = 100;
  const MAX_PAGES = 500;
  const MAX_CONCURRENT_NOTES = 4;
  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;
  const TOKEN_EXPIRY_SKEW_MS = 30 * 1000;
  const NON_GRIMMORY_ERROR =
    "That address responded, but it doesn't look like a Grimmory server. Check the server URL.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";
  const EMPTY_HINT =
    "In Readest, turn on Reading Sync (Settings → Integrations → Reading Sync → Grimmory) and push a highlight or note first. OPDS alone only downloads books.";
  const SHORT_DESCRIPTION =
    "Self-hosted ebook server (also supports Booklore & Readest Reading Sync).";
  const QUICK_SETUP = {
    title: "Grimmory Quick Sign-In",
    urlPlaceholder: "https://books.example.com",
    usernamePlaceholder: "Your web login (not OPDS)",
    passwordPlaceholder: "Enter password",
    note: "Saved unencrypted on this computer in Logseq's plugin settings."
  };

  function getSecurityWarnings(settings) {
    const s = settings || {};
    if (s.grimmoryEnabled === false) return "";
    if (model.isInsecureHttpUrl(s.grimmoryUrl)) {
      return "Warning: Your Grimmory server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }

  const tokenCache = new Map();

  function getCacheKey(baseUrl, username, password) {
    return `${baseUrl}\u0000${username}\u0000${model.stableHash(password)}`;
  }

  function clearTokenCache() {
    tokenCache.clear();
  }

  function onSettingsChanged() {
    clearTokenCache();
  }

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(
      message ||
        "Grimmory server took too long to respond. Check your internet, home network, or VPN/Tailscale connection."
    );
    err.name = "TimeoutError";
    err.isTimeout = true;
    return err;
  }

  function formatHttpStatusError(status, action) {
    if (status === 404) {
      return "Grimmory server couldn't find what we asked for (HTTP 404). Check your server address in Settings.";
    }
    if (status === 429) {
      return "Your Grimmory server is asking us to slow down (too many requests). Try again in a moment.";
    }
    if (status === 500 || status === 502 || status === 503 || status === 504) {
      return `Your Grimmory server is temporarily having trouble (HTTP ${status}). Try again in a moment.`;
    }
    return `Grimmory ${action || "request"} failed (HTTP ${status}).`;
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

  function parseShelfFilter(raw) {
    if (raw == null) return [];
    return String(raw)
      .split(",")
      .map((part) => model.cleanText(part).toLowerCase())
      .filter(Boolean);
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
        const cleaned = model.cleanText(candidate).toLowerCase();
        if (cleaned) labels.push(cleaned);
        return;
      }
      const cleaned = model.cleanText(val).toLowerCase();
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

  // Strict match when grimmoryShelfFilter is configured: a book must expose at least one
  // shelf/tag/collection/category label matching (exact or substring, case-insensitive) a filter token.
  function bookMatchesShelfFilter(bookObj, shelfFilter) {
    if (!Array.isArray(shelfFilter) || shelfFilter.length === 0) return true;
    const labels = extractBookLabels(bookObj);
    if (labels.length === 0) return false;
    return shelfFilter.some((token) =>
      labels.some((label) => label === token || label.includes(token))
    );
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

  function getEntryTimestampMs(entry) {
    if (!entry) return NaN;
    const updated = parseTimestampMs(entry.updatedAt);
    if (Number.isFinite(updated)) return updated;
    return parseTimestampMs(entry.createdAt);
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

  function isAbortError(err) {
    return Boolean(err && err.name === "AbortError");
  }

  function isTimeoutOrInternalAbort(err, externalSignal) {
    if (externalSignal && externalSignal.aborted) return false;
    return Boolean(err && (err.isTimeout || err.name === "TimeoutError" || isAbortError(err)));
  }

  function assertSecureTransport(cfg) {
    if (cfg && model.isInsecureHttpUrl(cfg.baseUrl) && cfg.allowInsecureHttp !== true) {
      throw new Error(INSECURE_HTTP_ERROR);
    }
  }

  function isRedirectError(err) {
    if (!err) return false;
    const msg = String(err.message || "");
    const causeMsg = err.cause ? String(err.cause.message || err.cause) : "";
    return /redirect/i.test(`${msg} ${causeMsg}`);
  }

  function getConfig(settings) {
    const s = settings || {};
    const baseUrl = model.normalizeBaseUrl(s.grimmoryUrl || "");
    const username = model.cleanText(s.grimmoryUsername || "");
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

  function isConfigured(settings) {
    try {
      const cfg = getConfig(settings);
      return Boolean(cfg.enabled && cfg.baseUrl && cfg.username && cfg.password);
    } catch (_) {
      return false;
    }
  }

  function computeExpiresAt(tokenData) {
    const expires = tokenData != null ? Number(tokenData.expires) : NaN;
    if (Number.isFinite(expires) && expires > 0) {
      // Grimmory may return either epoch seconds/ms or TTL seconds
      if (expires > 1e12) return expires;
      if (expires > 1e9) return expires * 1000;
      return Date.now() + expires * 1000;
    }
    return Date.now() + 10 * 60 * 1000;
  }

  function verifySameOrigin(res, baseUrl, label) {
    if (!res || typeof res.url !== "string" || !res.url.trim()) return;
    let expectedOrigin;
    let actualOrigin;
    try {
      expectedOrigin = new URL(baseUrl).origin;
      actualOrigin = new URL(res.url).origin;
    } catch (_) {
      throw new Error(`Grimmory ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Grimmory redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
      );
    }
  }

  async function parseJsonSafe(res, signal) {
    if (signal && signal.aborted) {
      throw createAbortError("Request aborted.");
    }
    if (!res) {
      throw new Error(NON_GRIMMORY_ERROR);
    }
    if (typeof res.text === "function") {
      let rawText;
      try {
        rawText = await res.text();
      } catch (err) {
        if (isAbortError(err) || (signal && signal.aborted)) {
          throw isAbortError(err) ? err : createAbortError("Request aborted.");
        }
        throw new Error(NON_GRIMMORY_ERROR);
      }
      if (!rawText || !String(rawText).trim()) {
        throw new Error(NON_GRIMMORY_ERROR);
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error(NON_GRIMMORY_ERROR);
      }
    }
    if (typeof res.json === "function") {
      try {
        return await res.json();
      } catch (err) {
        if (isAbortError(err) || (signal && signal.aborted)) {
          throw isAbortError(err) ? err : createAbortError("Request aborted.");
        }
        throw new Error(NON_GRIMMORY_ERROR);
      }
    }
    throw new Error(NON_GRIMMORY_ERROR);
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
          throw new Error("Grimmory server attempted an unexpected redirect. Check your server URL.");
        }
        throw new Error(
          "Can't reach your Grimmory server. Check the server address and your internet, home network, or VPN/Tailscale connection."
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

  async function login(fetchFn, cfg, signal) {
    assertSecureTransport(cfg);
    const data = await safeFetch(
      fetchFn,
      `${cfg.baseUrl}/api/v1/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: cfg.username, password: cfg.password }),
        redirect: "error"
      },
      signal,
      async (res, reqSignal) => {
        verifySameOrigin(res, cfg.baseUrl, "sign-in");
        if (res.status === 401 || res.status === 403) {
          throw new Error("Sign-in failed. Use your Grimmory web login (not your OPDS username/password).");
        }
        if (!res.ok) {
          throw new Error(formatHttpStatusError(res.status, "sign-in"));
        }
        return parseJsonSafe(res, reqSignal);
      }
    );
    if (!data || !data.accessToken) {
      throw new Error(NON_GRIMMORY_ERROR);
    }
    const session = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || "",
      expiresAt: computeExpiresAt(data)
    };
    tokenCache.set(getCacheKey(cfg.baseUrl, cfg.username, cfg.password), session);
    return session;
  }

  async function refreshToken(fetchFn, cfg, currentRefreshToken, signal) {
    assertSecureTransport(cfg);
    if (!currentRefreshToken) return null;
    const data = await safeFetch(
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
        if (!res.ok) {
          return null;
        }
        try {
          return await parseJsonSafe(res, reqSignal);
        } catch (err) {
          if (isAbortError(err) || (reqSignal && reqSignal.aborted)) {
            throw err;
          }
          return null;
        }
      }
    );
    if (!data || !data.accessToken) return null;
    const session = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || currentRefreshToken,
      expiresAt: computeExpiresAt(data)
    };
    tokenCache.set(getCacheKey(cfg.baseUrl, cfg.username, cfg.password), session);
    return session;
  }

  async function ensureSession(fetchFn, cfg, forceRefresh = false, signal) {
    const key = getCacheKey(cfg.baseUrl, cfg.username, cfg.password);
    const cached = tokenCache.get(key);
    if (!forceRefresh && cached && cached.accessToken && cached.expiresAt - TOKEN_EXPIRY_SKEW_MS > Date.now()) {
      return cached;
    }
    try {
      if (cached && cached.refreshToken) {
        const refreshed = await refreshToken(fetchFn, cfg, cached.refreshToken, signal);
        if (refreshed) return refreshed;
      }
      return await login(fetchFn, cfg, signal);
    } catch (err) {
      if (err && typeof err === "object") {
        err.isAuthError = true;
      }
      throw err;
    }
  }

  async function authFetch(fetchFn, cfg, path, options = {}, signal, consumeFn) {
    let session = await ensureSession(fetchFn, cfg, false, signal);
    const buildHeaders = (tok) => ({
      Accept: "application/json",
      ...(options.headers || {}),
      Authorization: `Bearer ${tok}`
    });

    const runAttempt = (tok, transientAttempt) =>
      safeFetch(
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
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES) {
            const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt);
            return {
              needsTransientRetry: true,
              retryDelayMs: parseRetryAfterMs(res, backoffMs)
            };
          }
          if (!res.ok) {
            throw new Error(formatHttpStatusError(res.status, "request"));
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
        session = await ensureSession(fetchFn, cfg, true, signal);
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

  async function fetchBookMetadataMap(fetchFn, cfg, bookIds, logger, signal) {
    const map = new Map();
    const uniqueIds = Array.from(
      new Set(
        bookIds
          .map((id) => (id == null ? "" : String(id).trim()))
          .filter((id) => id.length > 0)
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
          parseJsonSafe
        );
        if (Array.isArray(books)) {
          for (const b of books) {
            if (b && b.id != null) {
              map.set(String(b.id), b);
            }
          }
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        if (logger && typeof logger.warn === "function") {
          logger.warn("Grimmory batch metadata fetch failed; falling back to entry bookTitle", err);
        }
      }
    }
    return map;
  }

  async function fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal) {
    const all = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/notebook?page=${page}&size=${PAGE_SIZE}&${typesQs}&sort=asc`,
        { method: "GET" },
        signal,
        parseJsonSafe
      );
      const items = Array.isArray(data)
        ? data
        : data && typeof data === "object"
          ? Array.isArray(data.content)
            ? data.content
            : Array.isArray(data.items)
              ? data.items
              : Array.isArray(data.entries)
                ? data.entries
                : null
          : null;
      if (!items) {
        throw new Error(NON_GRIMMORY_ERROR);
      }
      if (items.length === 0) break;
      for (const item of items) {
        all.push(item);
      }
      const isPageObject = !Array.isArray(data) && Boolean(data) && typeof data === "object";
      if (isPageObject && typeof data.last === "boolean") {
        if (data.last) break;
        if (
          typeof data.totalPages === "number" &&
          Number.isFinite(data.totalPages) &&
          page + 1 >= data.totalPages
        ) {
          break;
        }
      } else if (isPageObject && typeof data.totalPages === "number" && Number.isFinite(data.totalPages)) {
        if (page + 1 >= data.totalPages) break;
      } else if (items.length < PAGE_SIZE) {
        break;
      }
      if (page === MAX_PAGES - 1 && logger && typeof logger.warn === "function") {
        logger.warn(
          `Grimmory notebook pagination reached MAX_PAGES (${MAX_PAGES}); results may be incomplete.`
        );
      }
    }
    return all;
  }

  async function fetchNotebookEntries(fetchFn, cfg, typesQs, logger, signal) {
    let exported;
    try {
      exported = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/notebook/export?${typesQs}&sort=asc`,
        { method: "GET" },
        signal,
        parseJsonSafe
      );
    } catch (err) {
      if (isTimeoutOrInternalAbort(err, signal) && !(err && err.isAuthError)) {
        if (logger && typeof logger.warn === "function") {
          logger.warn(
            "Grimmory /api/v1/notebook/export timed out; falling back to paginated /api/v1/notebook",
            err
          );
        }
        return fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal);
      }
      throw err;
    }

    const entries = Array.isArray(exported)
      ? exported
      : exported && Array.isArray(exported.content)
        ? exported.content
        : null;
    if (!entries) {
      throw new Error(NON_GRIMMORY_ERROR);
    }
    if (entries.length >= EXPORT_CAP) {
      return fetchPaginatedNotebookEntries(fetchFn, cfg, typesQs, logger, signal);
    }
    return entries;
  }

  async function fetchAllBooksForNotes(fetchFn, cfg, metaMap, logger, signal) {
    const extraIds = [];
    const seenIds = new Set();
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await authFetch(
          fetchFn,
          cfg,
          `/api/v1/books?page=${page}&size=${BOOKS_PAGE_SIZE}`,
          { method: "GET" },
          signal,
          parseJsonSafe
        );
        const isPageObject = !Array.isArray(data) && Boolean(data) && typeof data === "object";
        const list = Array.isArray(data)
          ? data
          : isPageObject && Array.isArray(data.content)
            ? data.content
            : [];
        if (list.length === 0) break;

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

        // Plain-array response means server ignored pagination; do not loop.
        if (!isPageObject) break;
        if (data.last === true) break;
        if (
          typeof data.totalPages === "number" &&
          Number.isFinite(data.totalPages) &&
          page + 1 >= data.totalPages
        ) {
          break;
        }
        if (addedNew === 0) break;
        if (typeof data.last !== "boolean" && typeof data.totalPages !== "number" && list.length < BOOKS_PAGE_SIZE) {
          break;
        }
        if (page === MAX_PAGES - 1 && logger && typeof logger.warn === "function") {
          logger.warn(
            `Grimmory books pagination reached MAX_PAGES (${MAX_PAGES}); book notes may be incomplete.`
          );
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (logger && typeof logger.warn === "function") {
        logger.warn("Grimmory books list fetch failed while loading book notes", err);
      }
    }
    return extraIds;
  }

  function buildBookRecord(cfg, bookKey, metaMap, fallbackTitle) {
    const bookObj = metaMap.has(bookKey) ? metaMap.get(bookKey) || {} : {};
    const hasFullMetadata = Boolean(
      bookObj && bookObj.metadata && typeof bookObj.metadata === "object" && !Array.isArray(bookObj.metadata)
    );
    const meta = hasFullMetadata ? bookObj.metadata : {};
    const title = model.cleanText(meta.title || bookObj.title || fallbackTitle) || `Book ${bookKey}`;
    const preferredUrl = cfg.baseUrl
      ? `${cfg.baseUrl}/book/${encodeURIComponent(bookKey)}`
      : model.sanitizeExternalUrl(meta.externalUrl);

    return model.normalizeBook({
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

  async function fetchBookNotesForBook(fetchFn, cfg, bookKey, logger, signal) {
    try {
      const data = await authFetch(
        fetchFn,
        cfg,
        `/api/v1/book-notes/book/${encodeURIComponent(bookKey)}`,
        { method: "GET" },
        signal,
        parseJsonSafe
      );
      return Array.isArray(data) ? data : data && Array.isArray(data.content) ? data.content : [];
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (logger && typeof logger.warn === "function") {
        logger.warn(`Grimmory book notes fetch failed for book ${bookKey}`, err);
      }
      return [];
    }
  }

  async function fetchPayloads(ctx = {}) {
    const fetchFn = ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fetchFn) {
      throw new Error("No fetch implementation available for Grimmory adapter.");
    }
    const cfg = getConfig(ctx.settings);
    if (!cfg.baseUrl || !cfg.username || !cfg.password) {
      throw new Error("Grimmory server URL, username, and password are required.");
    }
    assertSecureTransport(cfg);

    const signal = ctx.signal;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySinceFilter = !fullResync && Number.isFinite(sinceMs);

    const types = ["HIGHLIGHT", "NOTE"];
    if (cfg.includeBookmarks) {
      types.push("BOOKMARK");
    }
    const typesQs = types.map((t) => `types=${encodeURIComponent(t)}`).join("&");
    const rawEntries = await fetchNotebookEntries(fetchFn, cfg, typesQs, ctx.logger, signal);

    if ((!Array.isArray(rawEntries) || rawEntries.length === 0) && !cfg.includeBookNotes) {
      if (returnEnvelope) {
        const nextCursor = applySinceFilter
          ? new Date(sinceMs).toISOString()
          : new Date().toISOString();
        return { payloads: [], nextCursor };
      }
      return [];
    }

    const bookIds = rawEntries.map((e) => e && e.bookId).filter((id) => id != null);
    const metaMap = await fetchBookMetadataMap(fetchFn, cfg, bookIds, ctx.logger, signal);

    const grouped = new Map();
    const seenBookKeys = new Set();
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;

    const recordTimestamp = (entry) => {
      const ts = getEntryTimestampMs(entry);
      if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
        maxTimestampMs = ts;
      }
    };

    // Entries with no timestamp are kept during incremental filtering to avoid silent data loss.
    const matchesSince = (entry) => {
      if (!applySinceFilter) return true;
      const ts = getEntryTimestampMs(entry);
      return Number.isFinite(ts) ? ts >= sinceMs : true;
    };

    const matchesShelf = (bookKey) =>
      cfg.shelfFilter.length === 0 || bookMatchesShelfFilter(metaMap.get(bookKey), cfg.shelfFilter);

    for (const raw of rawEntries) {
      if (!raw || raw.id == null || raw.bookId == null) continue;
      const entryType = model.cleanText(raw.type).toUpperCase() || "HIGHLIGHT";
      const bookKey = String(raw.bookId);
      seenBookKeys.add(bookKey);

      // Readest pushes commentless excerpts as NOTE with identical note and text
      const cleanedText = model.cleanText(raw.text);
      let cleanedNote = model.cleanText(raw.note);
      if (entryType === "NOTE" && cleanedNote && cleanedText && cleanedNote === cleanedText) {
        cleanedNote = "";
      }

      const normalizedEntry = model.normalizeEntry({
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
      const extraBookIds = await fetchAllBooksForNotes(fetchFn, cfg, metaMap, ctx.logger, signal);
      for (const id of extraBookIds) {
        seenBookKeys.add(id);
      }

      const targetBookKeys = Array.from(seenBookKeys).filter((bookKey) => matchesShelf(bookKey));
      const notesResults = await mapWithConcurrency(
        targetBookKeys,
        MAX_CONCURRENT_NOTES,
        async (bookKey) => ({
          bookKey,
          notes: await fetchBookNotesForBook(fetchFn, cfg, bookKey, ctx.logger, signal)
        }),
        signal
      );

      for (const { bookKey, notes } of notesResults) {
        for (const note of notes) {
          if (!note || note.id == null) continue;
          const noteContent = note.content || note.note || "";
          const normalizedNote = model.normalizeEntry({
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
      const nextCursor = Number.isFinite(maxTimestampMs)
        ? new Date(maxTimestampMs).toISOString()
        : sawAnyEntry || !applySinceFilter
          ? new Date().toISOString()
          : new Date(sinceMs).toISOString();
      return { payloads, nextCursor };
    }
    return payloads;
  }

  async function testConnection(ctx = {}) {
    clearTokenCache();
    const fetchFn = ctx.fetchFn || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fetchFn) {
      throw new Error("No fetch implementation available for Grimmory adapter.");
    }
    const cfg = getConfig(ctx.settings);
    if (!cfg.baseUrl || !cfg.username || !cfg.password) {
      throw new Error("Grimmory server URL, username, and password are required.");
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
      parseJsonSafe
    );
    const entryCount = Array.isArray(countData)
      ? countData.length
      : countData && typeof countData.totalElements === "number"
        ? countData.totalElements
        : countData && Array.isArray(countData.content)
          ? countData.content.length
          : 0;

    const booksData = await authFetch(
      fetchFn,
      cfg,
      "/api/v1/notebook/books",
      { method: "GET" },
      signal,
      parseJsonSafe
    );
    const bookCount = Array.isArray(booksData)
      ? booksData.length
      : booksData && typeof booksData.totalElements === "number"
        ? booksData.totalElements
        : booksData && Array.isArray(booksData.content)
          ? booksData.content.length
          : 0;

    return {
      ok: true,
      bookCount,
      entryCount,
      insecureHttp: model.isInsecureHttpUrl(cfg.baseUrl)
    };
  }

  function getSettingsSchema() {
    return [
      {
        key: "grimmoryHeading",
        type: "heading",
        title: "Grimmory Server",
        default: null,
        description: "Connect to your self-hosted Grimmory server (e.g., https://books.example.com)."
      },
      {
        key: "grimmoryEnabled",
        type: "boolean",
        default: true,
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
        key: "grimmoryPassword",
        type: "string",
        default: "",
        title: "Grimmory password",
        description:
          "Tip: instead of typing it here, use 'Set Up Grimmory' (or 'Update Login') in the Reading Sync toolbar panel so your password stays hidden while you type. Saved unencrypted on this computer in Logseq's plugin settings."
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
        description:
          "Only sync books belonging to these Grimmory shelves or tags (comma-separated). Leave blank to sync all books."
      }
    ];
  }

  const adapter = {
    id: "grimmory",
    name: "Grimmory",
    kind: "remote",
    shortDescription: SHORT_DESCRIPTION,
    quickSetup: QUICK_SETUP,
    emptyHint: EMPTY_HINT,
    isConfigured,
    getSecurityWarnings,
    fetch: fetchPayloads,
    testConnection,
    getSettingsSchema,
    onSettingsChanged,
    clearTokenCache
  };

  if (registry && typeof registry.registerAdapter === "function") {
    registry.registerAdapter(adapter);
  }

  return adapter;
});
