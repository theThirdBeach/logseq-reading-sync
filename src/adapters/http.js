// @ts-check

/**
 * Shared HTTP utilities for remote reading-source adapters.
 * Enforces timeouts, abort propagation, same-origin checks, streaming byte caps,
 * CORS failure hints, and secret redaction for logs.
 */

export const DEFAULT_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 20000;
export const DEFAULT_MAX_RETRY_DELAY_MS = 5000;
export const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

const utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;

/**
 * @param {string} text
 * @returns {number}
 */
function utf8ByteLength(text) {
  if (utf8Encoder) {
    return utf8Encoder.encode(text).byteLength;
  }
  return text.length * 3;
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
export function isAbortError(err) {
  return Boolean(err && typeof err === "object" && /** @type {{ name?: unknown }} */ (err).name === "AbortError");
}

/**
 * @param {string} [message]
 * @returns {Error}
 */
export function createAbortError(message) {
  const err = new Error(message || "Request aborted.");
  err.name = "AbortError";
  return err;
}

/**
 * @param {string} [message]
 * @returns {Error & { isTimeout: boolean }}
 */
export function createTimeoutError(message) {
  const err = /** @type {Error & { isTimeout: boolean }} */ (
    new Error(
      message ||
        "The server took too long to respond. Check your internet, home network, or VPN/Tailscale connection."
    )
  );
  err.name = "TimeoutError";
  err.isTimeout = true;
  return err;
}

/**
 * @param {import("../types.js").HttpResponseLike | null | undefined} res
 * @param {number} [fallbackMs]
 * @param {number} [maxDelayMs]
 * @returns {number}
 */
export function parseRetryAfterMs(res, fallbackMs = 0, maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS) {
  let raw = "";
  const cap = Number.isFinite(Number(maxDelayMs)) && Number(maxDelayMs) >= 0
    ? Number(maxDelayMs)
    : DEFAULT_MAX_RETRY_DELAY_MS;
  if (res && res.headers) {
    if (typeof /** @type {Headers} */ (res.headers).get === "function") {
      const h = /** @type {Headers} */ (res.headers);
      raw = h.get("retry-after") || h.get("Retry-After") || "";
    } else if (typeof res.headers === "object") {
      const obj = /** @type {Record<string, unknown>} */ (res.headers);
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
    return Math.min(Math.max(0, Math.round(Number(text) * 1000)), cap);
  }
  const parsedDate = Date.parse(text);
  if (Number.isFinite(parsedDate)) {
    return Math.min(Math.max(0, parsedDate - Date.now()), cap);
  }
  return clampedFallback;
}

/**
 * @param {number} ms
 * @param {AbortSignal | null | undefined} [signal]
 * @param {number} [maxDelayMs]
 * @returns {Promise<void>}
 */
export function abortableSleep(ms, signal, maxDelayMs = DEFAULT_MAX_RETRY_DELAY_MS) {
  if (signal && signal.aborted) {
    return Promise.reject(createAbortError("Sync cancelled."));
  }
  const cap = Number.isFinite(Number(maxDelayMs)) && Number(maxDelayMs) >= 0
    ? Number(maxDelayMs)
    : DEFAULT_MAX_RETRY_DELAY_MS;
  const delay = Math.max(0, Math.min(Number(ms) || 0, cap));
  if (delay === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    /** @type {ReturnType<typeof setTimeout> | null} */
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

/**
 * @template T
 * @template R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @param {AbortSignal | null | undefined} [signal]
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, limit, worker, signal) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const concurrency = Math.max(1, Math.min(limit, list.length));
  /** @type {R[]} */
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

/**
 * @param {import("../types.js").HttpResponseLike | null | undefined} res
 * @param {string} baseUrl
 * @param {string} [label]
 * @returns {void}
 */
export function verifySameOrigin(res, baseUrl, label = "request") {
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

/**
 * @param {number} maxBytes
 * @returns {Error & { code: string }}
 */
function createResponseTooLargeError(maxBytes) {
  const limitMb = (maxBytes / (1024 * 1024)).toFixed(maxBytes % (1024 * 1024) === 0 ? 0 : 1);
  const err = /** @type {Error & { code: string }} */ (
    new Error(`Server response exceeded the ${limitMb} MB safety limit.`)
  );
  err.code = "RESPONSE_TOO_LARGE";
  return err;
}

/**
 * Reads a response body as UTF-8 text while enforcing a maximum byte cap.
 * Uses streaming reader cancellation when `res.body.getReader()` is available,
 * and falls back safely to `res.text()` for mocks without readable streams.
 *
 * @param {import("../types.js").HttpResponseLike | null | undefined} res
 * @param {number} [maxBytes]
 * @param {AbortSignal | null | undefined} [signal]
 * @returns {Promise<string>}
 */
export async function readResponseTextWithLimit(
  res,
  maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
  signal
) {
  if (signal && signal.aborted) {
    throw createAbortError("Request aborted.");
  }
  if (!res) {
    return "";
  }
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
    ? Number(maxBytes)
    : DEFAULT_MAX_RESPONSE_BYTES;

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
            // Ignore cancel errors while aborting.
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
              // Ignore cancel errors when enforcing byte cap.
            }
            throw createResponseTooLargeError(limit);
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      return chunks.join("");
    } catch (err) {
      if (isAbortError(err) || (err && /** @type {{ code?: unknown }} */ (err).code === "RESPONSE_TOO_LARGE")) {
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

/**
 * Parses a JSON response safely while enforcing a byte cap.
 *
 * @param {import("../types.js").HttpResponseLike | null | undefined} res
 * @param {AbortSignal | null | undefined} [signal]
 * @param {import("../types.js").ParseJsonSafeOptions} [opts]
 * @returns {Promise<any>}
 */
export async function parseJsonSafe(res, signal, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const nonServerError =
    options.nonServerError ||
    "The server returned an unexpected response (not valid JSON). Check your server address.";
  const maxBytes = options.maxBytes != null ? options.maxBytes : DEFAULT_MAX_RESPONSE_BYTES;

  if (signal && signal.aborted) {
    throw createAbortError("Request aborted.");
  }
  if (!res) {
    throw new Error(nonServerError);
  }
  if ((res.body && typeof res.body.getReader === "function") || typeof res.text === "function") {
    let rawText;
    try {
      rawText = await readResponseTextWithLimit(res, maxBytes, signal);
    } catch (err) {
      if (err && /** @type {{ code?: unknown }} */ (err).code === "RESPONSE_TOO_LARGE") {
        throw err;
      }
      if (isAbortError(err) || (signal && signal.aborted)) {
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
      if (isAbortError(err) || (signal && signal.aborted)) {
        throw isAbortError(err) ? err : createAbortError("Request aborted.");
      }
      throw new Error(nonServerError);
    }
  }
  throw new Error(nonServerError);
}

/**
 * Formats a user-friendly HTTP status error message.
 *
 * @param {string} serverName
 * @param {number} status
 * @param {string} [action]
 * @returns {string}
 */
export function formatHttpStatusError(serverName, status, action) {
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

/**
 * Detects likely browser CORS / network-layer fetch rejections and returns
 * a helpful message pointing to docs/sources.md CORS headers.
 * Returns "" if the error does not look like a CORS failure.
 *
 * @param {unknown} err
 * @param {string} url
 * @returns {string}
 */
export function detectCorsError(err, url) {
  if (!err || typeof err !== "object") return "";
  const e = /** @type {{ name?: unknown, message?: unknown }} */ (err);
  const msg = String(e.message || "");
  const isExplicitCors = /\bcors\b|access-control-allow-origin|cross-origin/i.test(msg);
  const isBrowser =
    typeof window !== "undefined" &&
    typeof document !== "undefined";
  const isFetchTypeError =
    e.name === "TypeError" &&
    /failed to fetch|load failed|networkerror|network request failed/i.test(msg);

  if (!isExplicitCors && !(isBrowser && isFetchTypeError)) {
    return "";
  }

  let origin = "";
  try {
    origin = new URL(url).origin;
  } catch (_) {
    origin = String(url || "the server");
  }

  return (
    `Could not connect to ${origin} — the request may have been blocked by CORS or network rules. ` +
    `Check that your server allows cross-origin requests (CORS headers); see docs/sources.md for setup details.`
  );
}

/**
 * @param {unknown} err
 * @returns {boolean}
 */
function isRedirectError(err) {
  if (!err || typeof err !== "object") return false;
  const e = /** @type {{ message?: unknown, cause?: unknown }} */ (err);
  const msg = String(e.message || "");
  const causeMsg =
    e.cause && typeof e.cause === "object"
      ? String(/** @type {{ message?: unknown }} */ (e.cause).message || e.cause)
      : e.cause
        ? String(e.cause)
        : "";
  return /redirect/i.test(`${msg} ${causeMsg}`);
}

/**
 * Performs a fetch with timeout, external abort propagation, redirect:"error" default,
 * optional CORS error detection, and optional response consumer callback.
 *
 * @template T
 * @param {typeof fetch} fetchFn
 * @param {string} url
 * @param {RequestInit | null | undefined} options
 * @param {AbortSignal | null | undefined} [externalSignal]
 * @param {((res: Response, reqSignal: AbortSignal | null | undefined) => Promise<T> | T) | null} [consumeFn]
 * @param {import("../types.js").HttpSafeFetchOptions} [opts]
 * @returns {Promise<T | Response>}
 */
export async function safeFetch(fetchFn, url, options, externalSignal, consumeFn, opts) {
  const cfg = opts && typeof opts === "object" ? opts : {};
  const timeoutMs =
    cfg.timeoutMs != null && Number.isFinite(Number(cfg.timeoutMs))
      ? Number(cfg.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const serverName = cfg.serverName || "server";

  if (externalSignal && externalSignal.aborted) {
    throw createAbortError("Sync cancelled.");
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  let externallyAborted = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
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

  const fetchOptions = /** @type {RequestInit} */ ({ ...(options || {}) });
  if (fetchOptions.redirect === undefined) {
    fetchOptions.redirect = "error";
  }
  if (controller) {
    fetchOptions.signal = controller.signal;
  } else if (externalSignal) {
    fetchOptions.signal = externalSignal;
  }

  /** @param {unknown} err */
  const mapAbortOrTimeout = (err) => {
    if (externallyAborted || (externalSignal && externalSignal.aborted)) {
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
    /** @type {Response} */
    let res;
    try {
      res = await fetchFn(url, fetchOptions);
    } catch (err) {
      const mapped = mapAbortOrTimeout(err);
      if (mapped) throw mapped;
      if (isRedirectError(err)) {
        throw new Error(
          cfg.redirectError ||
            `${serverName} attempted an unexpected redirect. Check your server URL.`
        );
      }
      if (cfg.detectCors !== false) {
        const corsMsg = detectCorsError(err, url);
        if (corsMsg) throw new Error(corsMsg);
      }
      throw new Error(
        cfg.unreachableError ||
          `Can't reach ${serverName}. Check the server address and your internet, home network, or VPN/Tailscale connection.`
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

/**
 * Scrubs bearer/basic tokens, authorization headers, and secret key/value pairs
 * from an error or message so it is safe to log to console.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function redactError(err) {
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

  return raw
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+:[^/\s@]+@/g, "$1[REDACTED]@")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(/\b(Authorization\s*:\s*)[^\r\n,;]+/gi, "$1[REDACTED]")
    .replace(
      /\b(password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)\s*([=:])\s*(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      "$1$2[REDACTED]"
    )
    .replace(
      /([?&](?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret)=)[^&#\s]+/gi,
      "$1[REDACTED]"
    );
}

export default {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  RETRYABLE_STATUSES,
  isAbortError,
  createAbortError,
  createTimeoutError,
  parseRetryAfterMs,
  abortableSleep,
  mapWithConcurrency,
  verifySameOrigin,
  readResponseTextWithLimit,
  parseJsonSafe,
  formatHttpStatusError,
  detectCorsError,
  safeFetch,
  redactError
};
