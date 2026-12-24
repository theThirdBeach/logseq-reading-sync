(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const model = require("../model");
    const registry = require("./registry");
    module.exports = factory(model, registry);
  } else {
    root.WallabagAdapter = factory(root.ReadingSyncModel, root.ReadingSyncRegistry);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (model, registry) {
  "use strict";

  const PAGE_SIZE = 50;
  const MAX_PAGES = 500;
  const MAX_TRANSIENT_RETRIES = 2;
  const BASE_RETRY_DELAY_MS = 250;
  const MAX_RETRY_DELAY_MS = 5000;
  const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
  const DEFAULT_TIMEOUT_MS = 20000;
  const TOKEN_EXPIRY_SKEW_MS = 30 * 1000;

  const SHORT_DESCRIPTION =
    "Self-hosted or hosted Wallabag read-it-later server annotations.";
  const EMPTY_HINT =
    "Highlight a passage in an article saved in Wallabag first, then sync again.";
  const INSECURE_HTTP_ERROR =
    "Insecure http:// connection blocked. Use https:// for your server URL, or enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings if you're on a trusted local network.";

  const QUICK_SETUP = {
    title: "Connect Wallabag",
    defaultKeepSignedIn: true,
    trustNote:
      "Your Wallabag password is never saved. Only your app client ID, client secret, and a revocable sign-in token are stored locally on this computer (outside your synced Logseq graph).",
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
        placeholder: "From Wallabag → Developer → Create a new client",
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

  const refreshInFlight = new Map();

  function createAbortError(message) {
    const err = new Error(message || "Request aborted.");
    err.name = "AbortError";
    return err;
  }

  function createTimeoutError(message) {
    const err = new Error(
      message || "Wallabag server took too long to respond. Check your network connection."
    );
    err.name = "TimeoutError";
    err.isTimeout = true;
    return err;
  }

  function createSessionExpiredError(message) {
    const err = new Error(message || "Wallabag session expired. Please sign in again.");
    err.isAuthError = true;
    err.code = "SESSION_EXPIRED";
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
      throw new Error(`Wallabag ${label} returned an invalid response URL.`);
    }
    if (actualOrigin !== expectedOrigin) {
      throw new Error(
        `Wallabag redirected ${label} to a different server (${actualOrigin}). Refusing to continue for your security.`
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
          throw new Error("Wallabag server attempted an unexpected redirect. Check your server URL.");
        }
        throw new Error("Can't reach your Wallabag server. Check the server address and network connection.");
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
    if (!res) throw new Error("Wallabag returned an empty response.");
    if (typeof res.text === "function") {
      const rawText = await res.text();
      if (!rawText || !String(rawText).trim()) {
        throw new Error("Wallabag returned an empty response.");
      }
      try {
        return JSON.parse(rawText);
      } catch (_) {
        throw new Error("Wallabag sent back a response Reading Sync couldn't read. Check your server address and try again.");
      }
    }
    if (typeof res.json === "function") {
      return res.json();
    }
    throw new Error("Wallabag returned an unreadable response.");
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

  function computeExpiresAtMs(expiresIn) {
    const sec = Number(expiresIn);
    if (Number.isFinite(sec) && sec > 0) {
      if (sec > 1e12) return sec;
      if (sec > 1e9) return sec * 1000;
      return Date.now() + sec * 1000;
    }
    return Date.now() + 3600 * 1000;
  }

  function encodeFormBody(pairs) {
    return pairs
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v == null ? "" : String(v))}`)
      .join("&");
  }

  function getBaseUrl(settings, session) {
    const raw = (session && session.baseUrl) || (settings && settings.wallabagUrl) || "";
    try {
      return model.normalizeBaseUrl(raw);
    } catch (_) {
      return "";
    }
  }

  function resolveFetchFn(ctx) {
    const fn = (ctx && ctx.fetchFn) || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!fn) throw new Error("No fetch implementation available for Wallabag adapter.");
    return fn;
  }

  function isConfigured(settings, session) {
    const s = settings || {};
    const baseUrl = getBaseUrl(s, session);
    const hasToken = Boolean(
      session && (model.cleanText(session.accessToken || "") || model.cleanText(session.refreshToken || ""))
    );
    return Boolean(s.wallabagEnabled !== false && baseUrl && hasToken);
  }

  function getSecurityWarnings(settings, session) {
    const s = settings || {};
    if (s.wallabagEnabled === false) return "";
    const url = (session && session.baseUrl) || s.wallabagUrl || "";
    if (model.isInsecureHttpUrl(url)) {
      return "Warning: Your Wallabag server URL uses unencrypted http://. Use https:// unless on localhost.";
    }
    return "";
  }

  async function requestOAuthToken(fetchFn, baseUrl, allowInsecureHttp, formPairs, isRefresh, signal) {
    assertSecureTransport(baseUrl, allowInsecureHttp);
    return safeFetch(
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
            errBody = await parseJsonSafe(res, reqSignal);
          } catch (_) {
            errBody = null;
          }
          const oauthError = errBody && String(errBody.error || "").toLowerCase();
          if (isRefresh && (res.status === 401 || oauthError === "invalid_grant" || res.status === 400)) {
            throw createSessionExpiredError("Your Wallabag sign-in expired or was revoked. Please sign in again.");
          }
          const err = new Error(
            (errBody && (errBody.error_description || errBody.error)) ||
              "Wallabag sign-in failed. Check your URL, client credentials, username, and password."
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
          throw new Error(`Wallabag sign-in request failed (HTTP ${res.status}).`);
        }
        const data = await parseJsonSafe(res, reqSignal);
        if (!data || !data.access_token) {
          throw new Error("Wallabag sign-in response did not include an access token.");
        }
        return data;
      }
    );
  }

  async function refreshSessionSingleFlight(fetchFn, baseUrl, allowInsecureHttp, sessionState, failedAccessToken, onSessionUpdated, signal) {
    const cur = sessionState.current;
    if (!cur.refreshToken || !cur.clientId || !cur.clientSecret) {
      throw createSessionExpiredError("Wallabag session expired. Please sign in again.");
    }
    if (cur.accessToken && failedAccessToken && cur.accessToken !== failedAccessToken) {
      return cur;
    }
    const key = `${baseUrl}\u0000${cur.clientId}\u0000${cur.username || ""}`;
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
        const nextSession = {
          baseUrl,
          clientId: cur.clientId,
          clientSecret: cur.clientSecret,
          username: cur.username || "",
          accessToken: data.access_token,
          refreshToken: data.refresh_token || cur.refreshToken,
          expires: computeExpiresAtMs(data.expires_in)
        };
        sessionState.current = nextSession;
        if (typeof onSessionUpdated === "function") {
          await onSessionUpdated(nextSession);
        }
        return nextSession;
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

  async function authGet(fetchFn, baseUrl, allowInsecureHttp, sessionState, path, onSessionUpdated, signal) {
    assertSecureTransport(baseUrl, allowInsecureHttp);
    const cur = sessionState.current;
    const expired = cur.expires && Number(cur.expires) - TOKEN_EXPIRY_SKEW_MS <= Date.now();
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
      const outcome = await safeFetch(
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
          if (RETRYABLE_STATUSES.has(res.status) && transientAttempt < MAX_TRANSIENT_RETRIES) {
            const backoffMs = BASE_RETRY_DELAY_MS * Math.pow(2, transientAttempt);
            return { needsTransientRetry: true, delayMs: parseRetryAfterMs(res, backoffMs) };
          }
          if (res.status === 403) {
            const err = new Error("Wallabag denied access (HTTP 403).");
            err.isAuthError = true;
            throw err;
          }
          if (!res.ok) {
            throw new Error(`Wallabag request failed (HTTP ${res.status}).`);
          }
          return { value: await parseJsonSafe(res, reqSignal) };
        }
      );

      if (outcome.needsAuthRetry) {
        if (authRefreshed) {
          throw createSessionExpiredError("Wallabag session expired. Please sign in again.");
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

  async function signIn(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const creds = ctx.credentials || ctx.fields || ctx.input || ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(creds.url || creds.baseUrl || settings.wallabagUrl || "");
    const clientId = model.cleanText(creds.clientId || "");
    const clientSecret = creds.clientSecret != null ? String(creds.clientSecret) : "";
    const username = model.cleanText(creds.username || "");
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
      // Discard raw password immediately after exchanging for OAuth tokens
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

  async function testConnection(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.wallabagUrl || "");
    if (!baseUrl || (!session.accessToken && !session.refreshToken)) {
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
    const data = await authGet(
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
      insecureHttp: model.isInsecureHttpUrl(baseUrl)
    };
  }

  function extractItems(data) {
    if (Array.isArray(data)) return data;
    if (data && data._embedded && Array.isArray(data._embedded.items)) {
      return data._embedded.items;
    }
    if (data && Array.isArray(data.items)) return data.items;
    return [];
  }

  async function fetchPayloads(ctx = {}) {
    const fetchFn = resolveFetchFn(ctx);
    const settings = ctx.settings || {};
    const session = ctx.session || {};
    const baseUrl = model.normalizeBaseUrl(session.baseUrl || settings.wallabagUrl || "");
    if (!baseUrl || (!session.accessToken && !session.refreshToken)) {
      throw new Error("Sign in to Wallabag first.");
    }
    const allowInsecureHttp = settings.allowInsecureHttp === true;
    const returnEnvelope = ctx.returnEnvelope === true;
    const fullResync = ctx.fullResync === true;
    const rawSince = ctx.since != null && String(ctx.since).trim() ? ctx.since : ctx.cursor;
    const sinceMs = !fullResync ? parseTimestampMs(rawSince) : NaN;
    const applySince = !fullResync && Number.isFinite(sinceMs);
    const sinceSec = applySince ? Math.floor(sinceMs / 1000) : 0;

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

    const grouped = new Map();
    let maxTimestampMs = NaN;
    let sawAnyEntry = false;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const qs = applySince
        ? `perPage=${PAGE_SIZE}&page=${page}&since=${sinceSec}`
        : `perPage=${PAGE_SIZE}&page=${page}`;
      const data = await authGet(
        fetchFn,
        baseUrl,
        allowInsecureHttp,
        sessionState,
        `/api/entries.json?${qs}`,
        ctx.onSessionUpdated,
        ctx.signal
      );

      const items = extractItems(data);
      if (items.length === 0) break;

      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const annotations = Array.isArray(item.annotations) ? item.annotations : [];
        if (annotations.length === 0) continue;

        const bookKey = item.id != null ? String(item.id) : model.stableHash(item.url || item.title || "");
        const book = model.normalizeBook({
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
          const quote = model.cleanText(a.quote);
          const note = model.cleanText(a.text);
          if (!quote && !note) continue;

          const entry = model.normalizeEntry({
            sourceId: "wallabag",
            syncId: `wallabag:ann:${a.id}`,
            entryType: quote ? "HIGHLIGHT" : "NOTE",
            text: a.quote,
            note: a.text,
            createdAt: a.created_at,
            updatedAt: a.updated_at || a.created_at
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

      if (data && typeof data.pages === "number" && Number.isFinite(data.pages)) {
        if (page >= data.pages) break;
      } else if (items.length < PAGE_SIZE) {
        break;
      }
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

  const adapter = {
    id: "wallabag",
    name: "Wallabag",
    kind: "remote",
    authType: "oauth-password",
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
