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

const BASE_URL = "https://readwise.io";
const MAX_PAGES = 500;
const MAX_TRANSIENT_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 250;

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
  assertSecureTransport(baseUrl, allowInsecureHttp);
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
  const warnings = [];
  let pageCursor = "";
  let maxTimestampMs = NaN;
  let sawAnyEntry = false;
  let truncated = false;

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
      parseReadwiseJson
    );

    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.results)) {
      throw new Error(
        `Readwise API response drift on /api/v2/export/: expected an object with a "results" array, got ${describeShape(data)}.`
      );
    }

    const results = data.results;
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

    const nextCursorToken = data.nextPageCursor != null ? String(data.nextPageCursor).trim() : "";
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
    const msg = `Readwise reached the maximum page limit (${MAX_PAGES}); older highlights may be missing.`;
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
