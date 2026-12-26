import model from "../model.js";
import registry from "./registry.js";
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  RETRYABLE_STATUSES,
  parseRetryAfterMs,
  abortableSleep,
  verifySameOrigin,
  parseJsonSafe,
  formatHttpStatusError,
  safeFetch
} from "./http.js";

const PAGE_SIZE = 50;
const MAX_PAGES = 500;
const MAX_TRANSIENT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 250;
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

function describeShape(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") {
    const keys = Object.keys(value).slice(0, 6);
    return `object{${keys.join(", ")}}`;
  }
  return typeof value;
}

function createSessionExpiredError(message) {
  const err = new Error(message || "Wallabag session expired. Please sign in again.");
  err.isAuthError = true;
  err.code = "SESSION_EXPIRED";
  return err;
}

function assertSecureTransport(baseUrl, allowInsecureHttp) {
  if (model.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
    throw new Error(INSECURE_HTTP_ERROR);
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
        throw new Error(formatHttpStatusError("Wallabag", res.status, "sign-in"));
      }
      const data = await parseWallabagJson(res, reqSignal);
      if (!data || typeof data !== "object" || !data.access_token) {
        throw new Error(
          `Wallabag sign-in response did not include an access token (unexpected shape on /oauth/v2/token: ${describeShape(data)}).`
        );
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
          throw new Error(formatHttpStatusError("Wallabag", res.status, "request"));
        }
        return { value: await parseWallabagJson(res, reqSignal) };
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
  if (data && typeof data === "object") {
    if (data._embedded && Array.isArray(data._embedded.items)) {
      return data._embedded.items;
    }
    if (Array.isArray(data.items)) return data.items;
  }
  throw new Error(
    `Wallabag API response drift on /api/entries.json: expected an array or object with _embedded.items/items array, got ${describeShape(data)}.`
  );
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
  const warnings = [];
  let maxTimestampMs = NaN;
  let sawAnyEntry = false;
  let completedNormally = false;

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
    if (items.length === 0) {
      completedNormally = true;
      break;
    }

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
      if (page >= data.pages) {
        completedNormally = true;
        break;
      }
    } else if (items.length < PAGE_SIZE) {
      completedNormally = true;
      break;
    }
  }

  if (!completedNormally) {
    const msg = `Wallabag reached the maximum page limit (${MAX_PAGES}); older annotations may be missing.`;
    warnings.push(msg);
    if (ctx.logger && typeof ctx.logger.warn === "function") {
      ctx.logger.warn(msg);
    }
  }

  const payloads = Array.from(grouped.values()).filter((p) => p.entries.length > 0);
  if (returnEnvelope) {
    const nextCursor = Number.isFinite(maxTimestampMs)
      ? new Date(maxTimestampMs).toISOString()
      : sawAnyEntry || !applySince
        ? new Date().toISOString()
        : new Date(sinceMs).toISOString();
    return { payloads, nextCursor, warnings };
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
  apiVersionTested: "v2",
  stability: "stable",
  lastVerified: "2026-12-26",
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


export { adapter };
export default adapter;
