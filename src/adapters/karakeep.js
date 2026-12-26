import model from "../model.js";
import registry from "./registry.js";
import {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  RETRYABLE_STATUSES,
  isAbortError,
  parseRetryAfterMs,
  abortableSleep,
  mapWithConcurrency,
  verifySameOrigin,
  parseJsonSafe,
  formatHttpStatusError,
  safeFetch,
  redactError
} from "./http.js";

const PAGE_SIZE = 100;
const MAX_PAGES = 500;
const MAX_CONCURRENT_BOOKMARKS = 4;
const MAX_TRANSIENT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 250;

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

function describeShape(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") {
    const keys = Object.keys(value).slice(0, 6);
    return `object{${keys.join(", ")}}`;
  }
  return typeof value;
}

function assertSecureTransport(baseUrl, allowInsecureHttp) {
  if (model.isInsecureHttpUrl(baseUrl) && allowInsecureHttp !== true) {
    throw new Error(INSECURE_HTTP_ERROR);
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
    `Karakeep API response drift on /api/v1/highlights: expected an array or object with a "highlights" array, got ${describeShape(data)}.`
  );
}

async function authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, signal) {
  assertSecureTransport(baseUrl, allowInsecureHttp);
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
  const list = extractHighlightsList(data);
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
  const warnings = [];
  let pageCursor = "";
  let maxTimestampMs = NaN;
  let sawAnyEntry = false;
  let truncated = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const path = pageCursor
      ? `/api/v1/highlights?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(pageCursor)}`
      : `/api/v1/highlights?limit=${PAGE_SIZE}`;
    const data = await authGet(fetchFn, baseUrl, allowInsecureHttp, apiKey, path, ctx.signal);
    const batch = extractHighlightsList(data);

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

    const nextCursorToken =
      data && !Array.isArray(data) && data.nextCursor != null ? String(data.nextCursor).trim() : "";
    if (!nextCursorToken || seenCursors.has(nextCursorToken)) {
      break;
    }
    if (page === MAX_PAGES - 1) {
      truncated = true;
      break;
    }
    seenCursors.add(nextCursorToken);
    pageCursor = nextCursorToken;
  }

  if (truncated) {
    const msg = `Karakeep reached the maximum page limit (${MAX_PAGES}); older highlights may be missing.`;
    warnings.push(msg);
    if (ctx.logger && typeof ctx.logger.warn === "function") {
      ctx.logger.warn(msg);
    }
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
          ctx.logger.warn(`Karakeep bookmark fetch failed for ${bmId}`, redactError(err));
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
    return { payloads, nextCursor, warnings };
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
  apiVersionTested: "v1",
  stability: "beta",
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
