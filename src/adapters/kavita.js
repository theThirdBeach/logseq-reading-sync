(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.KavitaAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;
  const PLUGIN_NAME = "logseq-reading-sync";

  const SHORT_DESCRIPTION =
    "Self-hosted Kavita digital library server using a revocable API key.";
  const EMPTY_HINT =
    "Create a highlight or annotation inside Kavita's reader first, then sync again.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";

  const QUICK_SETUP = {
    title: "Connect Kavita",
    defaultKeepSignedIn: true,
    trustNote:
      "Your Kavita API key is stored only on this computer (outside your synced Logseq graph). You can revoke it anytime in Kavita → Account → API Key.",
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
        helpText: "Find or generate one in Kavita → Account → API Key."
      }
    ]
  };

  const authInFlight = new Map();

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(
      message || "Kavita server took too long to respond. Check your network connection."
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
      throw new Error(`Kavita ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Kavita redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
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
          throw new Error("Kavita server attempted an unexpected redirect. Check your server URL.");
        }
        throw new Error("Can't reach your Kavita server. Check the server address and network connection.");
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
    if (!res) throw new Error("Kavita returned an empty response.");
    if (typeof res.text === "function") {
      const rawText = await res.text();
      if (!rawText || !String(rawText).trim()) {
        throw new Error("Kavita returned an empty response.");
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error("Kavita sent back a response Reading Sync couldn't read.");
      }
    }
    if (typeof res.json === "function") {
      return res.json();
    }
    throw new Error("Kavita sent back a response Reading Sync couldn't read.");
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
    const raw = (session && session.baseUrl) || (settings && settings.kavitaUrl) || "";
    try {
      return model.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }

  function getSessionApiKey(session) {
    if (!session || typeof session !== "object") return "";
    return model.cleanText(session.apiKey || "");
  }

  function resolveFetchFn(ctx) {
    const fn = (ctx && ctx.fetchFn) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Kavita adapter.");
    return fn;
  }

  function isConfigured(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl(s, session);
    const hasCred = Boolean(
      session && (model.cleanText(session.apiKey || "") || model.cleanText(session.accessToken || session.token || ""))
    );
    return Boolean(s.kavitaEnabled !== false && baseUrl && hasCred);
  }

  function getSecurityWarnings(settings, session) {
    const s = settings || {};
    if (s.kavitaEnabled === false) return "";
    const url = (session && session.baseUrl) || s.kavitaUrl || "";
    if (model.isInsecureHttpUrl(url)) {
      return "Warning: Your Kavita server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }

  async function authenticate(fetchFn, baseUrl, allowInsecureHttp, apiKey, signal) {
    assertSecureTransport(baseUrl, allowInsecureHttp);
    if (!apiKey) {
      const err = new Error("Kavita API key is required.");
      err.isAuthError = true;
      err.code = "SESSION_EXPIRED";
      throw err;
    }
    const qs = `apiKey=${encodeURIComponent(apiKey)}&pluginName=${encodeURIComponent(PLUGIN_NAME)}`;
    const data = await safeFetch(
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
          const err = new Error("Kavita rejected your API key. Check it under Account → API Key.");
          err.isAuthError = true;
          err.code = "SESSION_EXPIRED";
          throw err;
        }
        if (!res.ok) {
          throw new Error(`Kavita authentication failed (HTTP ${res.status}).`);
        }
        return parseJsonSafe(res, reqSignal);
      }
    );
    const token = data && model.cleanText(data.token || data.accessToken || "");
    if (!token) {
      throw new Error("Kavita authentication did not return a token.");
    }
    return {
      accessToken: token,
      username: (data && model.cleanText(data.username || "")) || ""
    };
  }

  async function reauthenticateSingleFlight(fetchFn, baseUrl, allowInsecureHttp, sessionState, failedToken, onSessionUpdated, signal) {
    const apiKey = getSessionApiKey(sessionState.current);
    const key = `${baseUrl}\u0000${model.stableHash(apiKey)}`;
    if (
      sessionState.current.accessToken &&
      failedToken &&
      sessionState.current.accessToken !== failedToken
    ) {
      return sessionState.current;
    }
    let pending = authInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        const result = await authenticate(fetchFn, baseUrl, allowInsecureHttp, apiKey, signal);
        const nextSession = {
          ...sessionState.current,
          baseUrl,
          apiKey,
          accessToken: result.accessToken,
          updatedAt: new Date().toISOString()
        };
        sessionState.current = nextSession;
        if (typeof onSessionUpdated === "function") {
          await onSessionUpdated(nextSession);
        }
        return nextSession;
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
    assertSecureTransport(baseUrl, allowInsecureHttp);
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
      const outcome = await safeFetch(
        fetchFn,
        `${baseUrl}${path}`,
        reqOptions,
        signal,
        async (res, reqSignal) => {
          verifySameOrigin(res, baseUrl, "request");
          if (res.status === 401) {
            return { needsAuthRetry: true };
          }
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES) {
            const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt);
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
            throw new Error(`Kavita request failed (HTTP ${res.status}).`);
          }
          return { value: await parseJsonSafe(res, reqSignal) };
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
        const err = new Error(`Kavita endpoint not found (HTTP ${outcome.notFoundStatus}).`);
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
    let data;
    try {
      data = await authPost(
        { fetchFn, baseUrl, allowInsecureHttp },
        sessionState,
        "/api/Annotation/all-filtered",
        {},
        { onSessionUpdated, signal }
      );
    } catch (err) {
      if (err && (err.status === 404 || err.status === 405)) {
        data = await authGet(
          fetchFn,
          baseUrl,
          allowInsecureHttp,
          sessionState,
          "/api/Annotation/all",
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
    return [];
  }

  function formatLocator(a) {
    const chapter = model.sanitizeSingleLine(a && a.chapterTitle);
    const pageNum = a && a.pageNumber != null && a.pageNumber !== "" ? String(a.pageNumber).trim() : "";
    if (chapter && pageNum) return `${chapter}, p. ${pageNum}`;
    if (pageNum) return `p. ${pageNum}`;
    return chapter;
  }

  async function signIn(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const rawUrl = creds.url || creds.baseUrl || settings.kavitaUrl || "";
    const baseUrl = model.normalizeBaseUrl(rawUrl);
    if (!baseUrl) {
      throw new Error("Kavita server URL is required.");
    }
    const apiKey = model.cleanText(creds.apiKey || "");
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

  async function testConnection(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.kavitaUrl || "");
    if (!baseUrl || (!getSessionApiKey(session) && !session.accessToken)) {
      throw new Error("Sign in with your Kavita server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const sessionState = {
      current: {
        ...session,
        baseUrl,
        accessToken: model.cleanText(session.accessToken || session.token || "")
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
    const bookKeys = new Set();
    for (const a of annotations) {
      if (!a || typeof a !== "object") continue;
      const key =
        a.seriesId != null
          ? `s:${a.seriesId}`
          : a.volumeId != null
            ? `v:${a.volumeId}`
            : a.chapterId != null
              ? `c:${a.chapterId}`
              : a.seriesName || a.bookTitle || "";
      if (key) bookKeys.add(String(key));
    }
    return {
      ok: true,
      bookCount: bookKeys.size,
      entryCount: annotations.length,
      insecureHttp: model.isInsecureHttpUrl(baseUrl)
    };
  }

  async function fetchPayloads(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.kavitaUrl || "");
    if (!baseUrl || (!getSessionApiKey(session) && !session.accessToken)) {
      throw new Error("Sign in with your Kavita server URL and API key first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const includeBookmarks = Boolean(settings.kavitaIncludeBookmarks);
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);

    const sessionState = {
      current: {
        ...session,
        baseUrl,
        accessToken: model.cleanText(session.accessToken || session.token || "")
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

    const grouped = new Map();
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;

    for (const a of annotations) {
      if (!a || a.id == null) continue;
      const text = model.cleanText(a.selectedText);
      const note = model.cleanText(a.comment);
      const entryType = text ? "HIGHLIGHT" : note ? "NOTE" : "BOOKMARK";
      if (entryType === "BOOKMARK" && !includeBookmarks) continue;

      const entry = model.normalizeEntry({
        sourceId: "kavita",
        syncId: `kavita:ann:${a.id}`,
        entryType,
        text: a.selectedText,
        note: a.comment,
        locator: formatLocator(a),
        color: a.colorSlot != null ? String(a.colorSlot) : (a.color || ""),
        createdAt: a.createdUtc || a.createdAt,
        updatedAt: a.lastModifiedUtc || a.updatedAt || a.createdUtc
      });

      sawAnyEntry = true;
      const ts = parseTimestampMs(entry.updatedAt || entry.createdAt);
      if (Number.isFinite(ts) && (!Number.isFinite(maxTimestampMs) || ts > maxTimestampMs)) {
        maxTimestampMs = ts;
      }
      if (applySince && Number.isFinite(ts) && ts < sinceMs) {
        continue;
      }

      const bookTitle = model.cleanText(
        a.seriesName || a.bookTitle || a.volumeTitle || a.chapterTitle || "Kavita Book"
      );
      const bookKey =
        a.seriesId != null
          ? `series:${a.seriesId}`
          : a.volumeId != null
            ? `volume:${a.volumeId}`
            : a.chapterId != null
              ? `chapter:${a.chapterId}`
              : `title:${model.stableHash(bookTitle.toLowerCase())}`;

      if (!grouped.has(bookKey)) {
        grouped.set(bookKey, {
          book: model.normalizeBook({
            sourceId: "kavita",
            externalBookId: `kavita:${bookKey}`,
            title: bookTitle,
            authors: a.authors || a.author || "",
            externalUrl:
              a.seriesId != null && a.libraryId != null
                ? `${baseUrl}/library/${a.libraryId}/series/${a.seriesId}`
                : "",
            hasFullMetadata: true
          }),
          entries: []
        });
      }
      grouped.get(bookKey).entries.push(entry);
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

  const adapter = {
    id: "kavita",
    name: "Kavita",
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
