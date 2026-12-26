import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import registry from "../src/adapters/registry.js";
import grimmory from "../src/adapters/grimmory.js";
import readwise from "../src/adapters/readwise.js";
import kavita from "../src/adapters/kavita.js";
import wallabag from "../src/adapters/wallabag.js";
import karakeep from "../src/adapters/karakeep.js";
import webdav from "../src/adapters/webdav.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALL_NEW_ADAPTERS = [readwise, kavita, wallabag, karakeep, webdav];
const ALL_REMOTE_ADAPTERS = [grimmory, readwise, kavita, wallabag, karakeep, webdav];
const ADAPTER_FILES = [
  "grimmory.js",
  "readwise.js",
  "kavita.js",
  "wallabag.js",
  "karakeep.js",
  "webdav.js"
];

function makeResponse(status, body, opts = {}) {
  const rawText =
    typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    url: opts.url || "",
    headers: opts.headers || {},
    async text() {
      return rawText;
    },
    async json() {
      return typeof body === "string" ? JSON.parse(body) : body;
    }
  };
}

function makeOversizeStreamingResponse(status = 200, url = "", chunkBytes = 6 * 1024 * 1024, chunkCount = 5) {
  let sent = 0;
  let cancelled = false;
  const chunk = new Uint8Array(chunkBytes);
  chunk.fill(65); // 'A'
  return {
    get cancelled() {
      return cancelled;
    },
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {},
    body: {
      getReader() {
        return {
          async read() {
            if (sent >= chunkCount) {
              return { done: true, value: undefined };
            }
            sent++;
            return { done: false, value: chunk };
          },
          async cancel() {
            cancelled = true;
          }
        };
      }
    }
  };
}

function makeRemoteFetchCtx(adapterId) {
  if (adapterId === "grimmory") {
    grimmory.clearTokenCache();
    return {
      settings: {
        grimmoryEnabled: true,
        grimmoryUrl: "https://books.example.com",
        grimmoryUsername: "reader"
      },
      session: {
        baseUrl: "https://books.example.com",
        username: "reader",
        accessToken: "acc-test",
        refreshToken: "ref-test",
        expires: Date.now() + 3600 * 1000
      }
    };
  }
  if (adapterId === "readwise") {
    return {
      settings: { readwiseEnabled: true },
      session: { apiToken: "rw-test-tok" }
    };
  }
  if (adapterId === "kavita") {
    return {
      settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" },
      session: {
        baseUrl: "https://kavita.example.com",
        apiKey: "kav-key",
        accessToken: "kav-jwt"
      }
    };
  }
  if (adapterId === "wallabag") {
    return {
      settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
      session: {
        baseUrl: "https://wallabag.example.com",
        clientId: "cid",
        clientSecret: "csec",
        username: "alice",
        accessToken: "wb-acc",
        refreshToken: "wb-ref",
        expires: Date.now() + 3600 * 1000
      }
    };
  }
  if (adapterId === "karakeep") {
    return {
      settings: { karakeepEnabled: true, karakeepUrl: "https://karakeep.example.com" },
      session: { baseUrl: "https://karakeep.example.com", apiKey: "kk-key" }
    };
  }
  if (adapterId === "webdav") {
    return {
      settings: { webdavEnabled: true, webdavUrl: "https://cloud.example.com/dav/" },
      session: {
        baseUrl: "https://cloud.example.com/dav",
        username: "reader",
        password: "app-password"
      }
    };
  }
  throw new Error(`Unknown adapter: ${adapterId}`);
}

const EXPECTED_METADATA = {
  grimmory: { apiVersionTested: "v1", stability: "beta", lastVerified: "2026-12-26" },
  readwise: { apiVersionTested: "v2", stability: "stable", lastVerified: "2026-12-26" },
  kavita: { apiVersionTested: "v0.8+/Annotation", stability: "beta", lastVerified: "2026-12-26" },
  wallabag: { apiVersionTested: "v2", stability: "stable", lastVerified: "2026-12-26" },
  karakeep: { apiVersionTested: "v1", stability: "beta", lastVerified: "2026-12-26" },
  webdav: { apiVersionTested: "RFC 4918", stability: "beta", lastVerified: "2026-12-26" }
};

async function flushTimersForRetries(t, promise, stepMs = 5000) {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  for (let i = 0; i < 12 && !settled; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!settled) {
      t.mock.timers.tick(stepMs);
    }
  }
  return promise;
}

// ---------------------------------------------------------------------------
// Common Registration, Metadata, Schema & Safety Tests
// ---------------------------------------------------------------------------

test("all 6 remote server adapters register cleanly with valid contract and verification metadata", () => {
  for (const [id, meta] of Object.entries(EXPECTED_METADATA)) {
    const found = registry.getAdapter(id);
    assert.ok(found, `Expected adapter ${id} to be registered`);
    assert.equal(found.kind, "remote");
    assert.equal(typeof found.name, "string");
    assert.equal(typeof found.authType, "string");
    assert.equal(found.apiVersionTested, meta.apiVersionTested, `${id} apiVersionTested mismatch`);
    assert.equal(found.stability, meta.stability, `${id} stability mismatch`);
    assert.equal(found.lastVerified, meta.lastVerified, `${id} lastVerified mismatch`);
    assert.equal(typeof found.shortDescription, "string");
    assert.equal(typeof found.emptyHint, "string");
    assert.equal(typeof found.isConfigured, "function");
    assert.equal(typeof found.getSettingsSchema, "function");
    assert.equal(typeof found.getSecurityWarnings, "function");
    assert.equal(typeof found.signIn, "function");
    assert.equal(typeof found.testConnection, "function");
    assert.equal(typeof found.fetch, "function");
    assert.ok(found.quickSetup && Array.isArray(found.quickSetup.fields));
    assert.ok(found.quickSetup.fields.length >= 1);
  }

  assert.equal(grimmory.authType, "login-refresh");
  assert.equal(readwise.authType, "api-token");
  assert.equal(kavita.authType, "api-token");
  assert.equal(wallabag.authType, "oauth-password");
  assert.equal(karakeep.authType, "api-token");
  assert.equal(webdav.authType, "webdav");
  assert.equal(webdav.quickSetup.defaultKeepSignedIn, false);
  assert.match(webdav.quickSetup.trustNote, /localStorage/i);
  assert.match(webdav.quickSetup.trustNote, /session-only/i);
  assert.match(webdav.quickSetup.trustNote, /read-only App Password/i);
});

test("none of the 5 remote adapters expose password, token, apiKey, or secret fields in getSettingsSchema()", () => {
  const forbiddenRe = /(password|token|apikey|api_key|secret)/i;
  for (const adapter of ALL_NEW_ADAPTERS) {
    const schema = adapter.getSettingsSchema();
    assert.ok(Array.isArray(schema) && schema.length > 0);
    for (const item of schema) {
      assert.equal(
        forbiddenRe.test(item.key || ""),
        false,
        `${adapter.id} schema key '${item.key}' must not hold secrets`
      );
      assert.equal(
        item.type === "password",
        false,
        `${adapter.id} schema key '${item.key}' must not be type password`
      );
    }
  }
});

test("all 6 remote adapter source files respect static safety invariants and import shared http.js", () => {
  const bannedApi = ["remove" + "Page", "remove" + "Block"].join("|");
  const bannedApiRe = new RegExp(`\\b(?:${bannedApi})\\b`);
  for (const file of ADAPTER_FILES) {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "adapters", file), "utf8");
    assert.equal(/\beval\s*\(/.test(src), false, `${file} must not call eval`);
    assert.equal(/\bnew\s+Function\b/.test(src), false, `${file} must not use new Function`);
    assert.equal(/\bDOMParser\b/.test(src), false, `${file} must not use DOMParser`);
    assert.equal(bannedApiRe.test(src), false, `${file} must not mention Logseq removal APIs`);
    assert.equal(/redirect:\s*["']error["']/.test(src), true, `${file} must set redirect: "error"`);
    assert.equal(/verifySameOrigin/.test(src), true, `${file} must verify same origin`);
    assert.equal(/from\s+["']\.\/http\.js["']/.test(src), true, `${file} must import ./http.js`);
  }
});

// ---------------------------------------------------------------------------
// Table-Driven HTTP Error, Drift, Streaming Cap & Pagination Suite (All 6)
// ---------------------------------------------------------------------------

test("table-driven HTTP 401/403/404 handling across all 6 remote adapters", async () => {
  for (const adapter of ALL_REMOTE_ADAPTERS) {
    // 401 -> refresh/reauth fails -> SESSION_EXPIRED (or auth rejection)
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => makeResponse(401, { error: "unauthorized" }, { url })
        }),
      (err) => {
        assert.ok(err && (err.code === "SESSION_EXPIRED" || err.isAuthError === true), `${adapter.id} 401 error`);
        return true;
      },
      `${adapter.id} must reject HTTP 401`
    );

    // 403 -> rejected with auth/permission error
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => makeResponse(403, { error: "forbidden" }, { url })
        }),
      /rejected|denied/i,
      `${adapter.id} must reject HTTP 403`
    );

    // 404 -> friendly not-found error naming server address check
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => makeResponse(404, { error: "not found" }, { url })
        }),
      /HTTP 404/i,
      `${adapter.id} must reject HTTP 404`
    );
  }
});

test("table-driven HTTP 429 (Retry-After) and 500/502/503/504 retries & failure across all 6 remote adapters", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  for (const adapter of ALL_REMOTE_ADAPTERS) {
    // 429 with Retry-After retries 2 times (3 total calls) then fails
    let calls429 = 0;
    const p429 = adapter.fetch({
      ...makeRemoteFetchCtx(adapter.id),
      fetchFn: async (url) => {
        calls429++;
        return makeResponse(429, { error: "rate limited" }, { url, headers: { "Retry-After": "1" } });
      }
    });
    await assert.rejects(
      () => flushTimersForRetries(t, p429),
      /slow down|too many requests/i,
      `${adapter.id} 429 message`
    );
    assert.equal(calls429, 3, `${adapter.id} must retry 429 twice (3 total calls)`);

    // 500 fails immediately (1 call, not retryable)
    let calls500 = 0;
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => {
            calls500++;
            return makeResponse(500, { error: "server error" }, { url });
          }
        }),
      /temporarily having trouble.*HTTP 500/i,
      `${adapter.id} 500 message`
    );
    assert.equal(calls500, 1, `${adapter.id} must not retry HTTP 500`);

    // 502, 503, 504 retry twice (3 total calls) then fail
    for (const status of [502, 503, 504]) {
      let calls = 0;
      const p = adapter.fetch({
        ...makeRemoteFetchCtx(adapter.id),
        fetchFn: async (url) => {
          calls++;
          return makeResponse(status, { error: "transient" }, { url });
        }
      });
      await assert.rejects(
        () => flushTimersForRetries(t, p),
        new RegExp(`temporarily having trouble.*HTTP ${status}`, "i"),
        `${adapter.id} ${status} message`
      );
      assert.equal(calls, 3, `${adapter.id} must retry HTTP ${status} twice (3 total calls)`);
    }
  }
});

test("table-driven timeout, abort, CORS guidance, malformed JSON, and drift errors across all 6 remote adapters", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const driftCases = [
    { adapter: grimmory, body: { weird: true }, pattern: /Grimmory.*\/api\/v1\/notebook\/export/i },
    { adapter: readwise, body: { wrong: [] }, pattern: /Readwise.*\/api\/v2\/export\//i },
    { adapter: kavita, body: { wrong: true }, pattern: /Kavita.*\/api\/Annotation\/all-filtered/i },
    { adapter: wallabag, body: { wrong: true }, pattern: /Wallabag.*\/api\/entries\.json/i },
    { adapter: karakeep, body: { wrong: true }, pattern: /Karakeep.*\/api\/v1\/highlights/i },
    { adapter: webdav, body: "<html><body>Not WebDAV</body></html>", pattern: /WebDAV.*PROPFIND.*multistatus/i }
  ];

  for (const { adapter, body, pattern } of driftCases) {
    // Timeout
    const hangingFetch = async (_url, opts) =>
      new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    const timeoutPromise = adapter.fetch({ ...makeRemoteFetchCtx(adapter.id), fetchFn: hangingFetch });
    await assert.rejects(
      () => flushTimersForRetries(t, timeoutPromise, 20001),
      /took too long to respond/i,
      `${adapter.id} timeout`
    );

    // External AbortSignal
    const controller = new AbortController();
    const abortPromise = adapter.fetch({
      ...makeRemoteFetchCtx(adapter.id),
      fetchFn: hangingFetch,
      signal: controller.signal
    });
    controller.abort();
    await assert.rejects(abortPromise, (err) => err && err.name === "AbortError", `${adapter.id} abort`);

    // CORS error guidance
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async () => {
            throw new TypeError("Failed to fetch blocked by CORS policy");
          }
        }),
      /CORS.*docs\/sources\.md/i,
      `${adapter.id} CORS guidance`
    );

    // Malformed JSON / non-XML
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) =>
            makeResponse(adapter.id === "webdav" ? 207 : 200, "<html>broken response</html>", { url })
        }),
      adapter.id === "webdav" ? /PROPFIND.*multistatus/i : /couldn't read|doesn't look like/i,
      `${adapter.id} malformed response`
    );

    // Unexpected response shape drift diagnostic
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => makeResponse(adapter.id === "webdav" ? 207 : 200, body, { url })
        }),
      pattern,
      `${adapter.id} drift diagnostic`
    );
  }
});

test("table-driven streaming oversize body rejection (>25 MB without Content-Length) across all 6 remote adapters", async () => {
  for (const adapter of ALL_REMOTE_ADAPTERS) {
    let streamRes = null;
    await assert.rejects(
      () =>
        adapter.fetch({
          ...makeRemoteFetchCtx(adapter.id),
          fetchFn: async (url) => {
            streamRes = makeOversizeStreamingResponse(adapter.id === "webdav" ? 207 : 200, url);
            return streamRes;
          }
        }),
      (err) => err && err.code === "RESPONSE_TOO_LARGE",
      `${adapter.id} must reject oversize streaming body`
    );
    assert.equal(streamRes && streamRes.cancelled, true, `${adapter.id} must cancel reader on oversize body`);
  }

  // WebDAV must ALSO enforce streaming byte limit on downloaded files (even when PROPFIND lies about size)
  let fileStreamRes = null;
  const propfindXml = `<D:multistatus xmlns:D="DAV:">
    <D:response>
      <D:href>/dav/lying.txt</D:href>
      <D:propstat><D:prop>
        <D:getcontentlength>10</D:getcontentlength>
        <D:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</D:getlastmodified>
      </D:prop></D:propstat>
    </D:response>
  </D:multistatus>`;

  await assert.rejects(
    () =>
      webdav.fetch({
        ...makeRemoteFetchCtx("webdav"),
        fetchFn: async (url, opts) => {
          if (opts.method === "PROPFIND") {
            return makeResponse(207, propfindXml, { url });
          }
          fileStreamRes = makeOversizeStreamingResponse(200, url);
          return fileStreamRes;
        }
      }),
    (err) => err && err.code === "RESPONSE_TOO_LARGE",
    "webdav must reject oversize streaming file even when Content-Length lies"
  );
  assert.equal(fileStreamRes && fileStreamRes.cancelled, true);
});

test("MAX_PAGES truncation produces warnings in envelope and logs for Readwise, Wallabag, and Karakeep", async () => {
  // Readwise
  const rwWarnings = [];
  const rwEnv = await readwise.fetch({
    ...makeRemoteFetchCtx("readwise"),
    returnEnvelope: true,
    logger: { warn: (m) => rwWarnings.push(m) },
    fetchFn: async (url) => {
      const m = url.match(/pageCursor=p(\d+)/);
      const next = m ? Number(m[1]) + 1 : 2;
      return makeResponse(200, { results: [], nextPageCursor: `p${next}` }, { url });
    }
  });
  assert.equal(rwEnv.warnings.length, 1);
  assert.match(rwEnv.warnings[0], /maximum page limit/i);
  assert.equal(rwWarnings.length, 1);

  // Wallabag
  const wbWarnings = [];
  const wbEnv = await wallabag.fetch({
    ...makeRemoteFetchCtx("wallabag"),
    returnEnvelope: true,
    logger: { warn: (m) => wbWarnings.push(m) },
    fetchFn: async (url) =>
      makeResponse(
        200,
        {
          pages: 9999,
          _embedded: { items: [{ id: 1, title: "A", annotations: [] }] }
        },
        { url }
      )
  });
  assert.equal(wbEnv.warnings.length, 1);
  assert.match(wbEnv.warnings[0], /maximum page limit/i);
  assert.equal(wbWarnings.length, 1);

  // Karakeep
  const kkWarnings = [];
  const kkEnv = await karakeep.fetch({
    ...makeRemoteFetchCtx("karakeep"),
    returnEnvelope: true,
    logger: { warn: (m) => kkWarnings.push(m) },
    fetchFn: async (url) => {
      const m = url.match(/cursor=c(\d+)/);
      const next = m ? Number(m[1]) + 1 : 2;
      return makeResponse(200, { highlights: [], nextCursor: `c${next}` }, { url });
    }
  });
  assert.equal(kkEnv.warnings.length, 1);
  assert.match(kkEnv.warnings[0], /maximum page limit/i);
  assert.equal(kkWarnings.length, 1);
});

// ---------------------------------------------------------------------------
// Readwise Adapter Tests
// ---------------------------------------------------------------------------

test("readwise signIn verifies 204 auth endpoint and rejects 401", async () => {
  let seenAuth = "";
  let seenRedirect = "";
  const okRes = await readwise.signIn({
    credentials: { apiToken: "rw-test-token" },
    fetchFn: async (url, opts) => {
      assert.equal(url, "https://readwise.io/api/v2/auth/");
      seenAuth = opts.headers.Authorization;
      seenRedirect = opts.redirect;
      return makeResponse(204, "", { url });
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.session.apiToken, "rw-test-token");
  assert.equal(seenAuth, "Token rw-test-token");
  assert.equal(seenRedirect, "error");
  assert.equal(readwise.isConfigured({ readwiseEnabled: true }, okRes.session), true);
  assert.equal(readwise.isConfigured({ readwiseEnabled: true }, {}), false);
  assert.equal(readwise.getSecurityWarnings({ readwiseEnabled: true }), "");
  assert.equal(readwise.getSecurityWarnings({ readwiseEnabled: false }), "");

  await assert.rejects(() => readwise.signIn({ credentials: {} }), /required/i);
  await assert.rejects(() => readwise.testConnection({ session: {} }), /sign in/i);
  await assert.rejects(() => readwise.fetch({ session: {} }), /sign in/i);

  const tc = await readwise.testConnection({
    session: { apiToken: "rw-test-token" },
    fetchFn: async (url) => makeResponse(204, "", { url })
  });
  assert.equal(tc.ok, true);

  await assert.rejects(
    () =>
      readwise.signIn({
        credentials: { apiToken: "bad-token" },
        fetchFn: async (url) => makeResponse(401, { detail: "Invalid token" }, { url })
      }),
    (err) => err && err.isAuthError === true
  );
});

test("readwise fetch handles pagination, category filter, updatedAfter cursor, locator formats, and 429 retry", async () => {
  const calls = [];
  let page1Attempts = 0;

  const fetchFn = async (url, opts) => {
    calls.push({ url, redirect: opts.redirect, auth: opts.headers.Authorization });
    if (url.includes("pageCursor=page2")) {
      return makeResponse(
        200,
        {
          nextPageCursor: "page2", // duplicate cursor terminates loop
          results: [
            {
              user_book_id: 20,
              title: "Web Article",
              author: "Jane Doe",
              source_url: "https://example.com/article",
              category: "articles",
              highlights: [
                {
                  id: 202,
                  text: "Article highlight",
                  note: "",
                  color: "blue",
                  location: 1,
                  highlighted_at: "2025-02-02T12:00:00Z",
                  updated: "2025-02-02T12:00:00Z"
                }
              ]
            },
            {
              title: "No ID Book",
              category: "books",
              highlights: []
            },
            {
              title: "Note Only Book",
              category: "books",
              highlights: [
                { id: 301, text: "", note: "Standalone note", location: 90, location_type: "time_offset" },
                { id: 302, text: "Ordered", note: "", location: 5, location_type: "order" },
                { id: 303, text: "Unknown loc", note: "", location: 8, location_type: "other" },
                { id: 304, text: "Old hl", note: "", highlighted_at: "2020-01-01T00:00:00Z" },
                { id: 305, text: "", note: "" }
              ]
            }
          ]
        },
        { url }
      );
    }

    page1Attempts++;
    if (page1Attempts === 1) {
      return makeResponse(429, { detail: "throttled" }, { url, headers: { "Retry-After": "0" } });
    }
    return makeResponse(
      200,
      {
        nextPageCursor: "page2",
        results: [
          {
            user_book_id: 10,
            title: "Thinking Fast",
            author: "Daniel Kahneman",
            source_url: "https://readwise.io/bookreview/10",
            category: "books",
            highlights: [
              {
                id: 101,
                text: "System 1 operates automatically.",
                note: "Key concept",
                color: "yellow",
                location: 42,
                location_type: "page",
                highlighted_at: "2025-02-01T10:00:00Z",
                updated: "2025-02-03T10:00:00Z"
              }
            ]
          }
        ]
      },
      { url }
    );
  };

  const env = await readwise.fetch({
    settings: { readwiseEnabled: true, readwiseCategoryFilter: "books" },
    session: { apiToken: "rw-tok" },
    cursor: "2025-02-01T00:00:00.000Z",
    returnEnvelope: true,
    fetchFn
  });

  assert.equal(page1Attempts, 2);
  assert.ok(calls[0].url.includes("updatedAfter=2025-02-01T00%3A00%3A00.000Z"));
  assert.ok(calls.some((c) => c.url.includes("pageCursor=page2")));
  assert.equal(env.payloads.length, 2);
  assert.equal(env.payloads[0].book.title, "Thinking Fast");
  assert.equal(env.payloads[0].entries[0].locator, "Page 42");
  assert.equal(env.payloads[1].entries[0].entryType, "NOTE");
  assert.equal(env.payloads[1].entries[0].locator, "90s");
  assert.equal(env.payloads[1].entries[1].locator, "Location 5");
  assert.equal(env.payloads[1].entries[2].locator, "Location 8");
  assert.equal(env.nextCursor, "2025-02-03T10:00:00.000Z");

  // Array-compatible return when returnEnvelope is omitted + fullResync
  const arr = await readwise.fetch({
    settings: { readwiseEnabled: true },
    session: { apiToken: "rw-tok" },
    fullResync: true,
    fetchFn: async (url) => makeResponse(200, { results: [], nextPageCursor: null }, { url })
  });
  assert.deepEqual(arr, []);
});

// ---------------------------------------------------------------------------
// Kavita Adapter Tests
// ---------------------------------------------------------------------------

test("kavita authenticates, re-auths on 401, calls onSessionUpdated, and falls back to /all", async () => {
  const updatedSessions = [];
  let authCalls = 0;
  let allFilteredCalls = 0;
  let allFallbackCalls = 0;

  const fetchFn = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    if (url.includes("/api/Plugin/authenticate")) {
      authCalls++;
      return makeResponse(200, { token: `jwt-${authCalls}`, username: "reader" }, { url });
    }
    if (url.endsWith("/api/Annotation/all-filtered")) {
      allFilteredCalls++;
      if (allFilteredCalls === 1) {
        return makeResponse(401, { error: "expired" }, { url });
      }
      return makeResponse(404, { error: "not found" }, { url });
    }
    if (url.endsWith("/api/Annotation/all")) {
      allFallbackCalls++;
      return makeResponse(
        200,
        [
          {
            id: 77,
            seriesId: 5,
            seriesName: "Dune",
            libraryId: 1,
            selectedText: "Fear is the mind-killer.",
            comment: "Classic line",
            pageNumber: 12,
            chapterTitle: "Chapter 1",
            colorSlot: 2,
            createdUtc: "2025-03-01T10:00:00Z",
            lastModifiedUtc: "2025-03-02T10:00:00Z"
          },
          {
            id: 78,
            seriesId: 5,
            seriesName: "Dune",
            selectedText: "",
            comment: "",
            pageNumber: 15,
            createdUtc: "2025-03-02T11:00:00Z"
          }
        ],
        { url }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const signInRes = await kavita.signIn({
    credentials: { url: "https://kavita.example.com", apiKey: "kav-secret" },
    fetchFn
  });
  assert.equal(signInRes.ok, true);
  assert.equal(kavita.isConfigured({ kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" }, signInRes.session), true);
  assert.equal(kavita.isConfigured({ kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" }, {}), false);

  const env = await kavita.fetch({
    settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com", kavitaIncludeBookmarks: false },
    session: signInRes.session,
    returnEnvelope: true,
    onSessionUpdated: async (next) => updatedSessions.push(next),
    fetchFn
  });

  assert.equal(authCalls, 2);
  assert.equal(allFilteredCalls, 2);
  assert.equal(allFallbackCalls, 1);
  assert.equal(updatedSessions.length, 1);
  assert.equal(env.payloads[0].book.externalUrl, "https://kavita.example.com/library/1/series/5");
  assert.equal(env.payloads[0].entries.length, 1);
  assert.equal(env.payloads[0].entries[0].locator, "Chapter 1, p. 12");

  // testConnection + bookmarks + alternate envelope keys + auth drift
  const tc = await kavita.testConnection({
    settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" },
    session: { baseUrl: "https://kavita.example.com", apiKey: "k", accessToken: "t" },
    fetchFn: async (url) =>
      makeResponse(
        200,
        {
          annotations: [
            { id: 1, volumeId: 2, bookTitle: "Vol Book", selectedText: "", comment: "Note", pageNumber: 3 },
            { id: 2, chapterId: 3, chapterTitle: "Only Ch", selectedText: "", comment: "" },
            { id: 3, seriesName: "Title Hash Book", selectedText: "Q", createdUtc: "2020-01-01T00:00:00Z" }
          ]
        },
        { url }
      )
  });
  assert.equal(tc.ok, true);
  assert.equal(tc.entryCount, 3);
  assert.equal(tc.bookCount, 3);

  const withBookmarks = await kavita.fetch({
    settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com", kavitaIncludeBookmarks: true },
    session: { baseUrl: "https://kavita.example.com", apiKey: "k", accessToken: "t" },
    cursor: "2025-01-01T00:00:00Z",
    fetchFn: async (url) =>
      makeResponse(
        200,
        {
          items: [
            { id: 1, volumeId: 2, bookTitle: "Vol Book", selectedText: "", comment: "Note", pageNumber: 3 },
            { id: 2, chapterId: 3, chapterTitle: "Only Ch", selectedText: "", comment: "" },
            { id: 3, seriesName: "Old", selectedText: "Old", createdUtc: "2020-01-01T00:00:00Z" }
          ]
        },
        { url }
      )
  });
  assert.equal(withBookmarks.length, 2);

  await assert.rejects(() => kavita.signIn({ credentials: { url: "", apiKey: "k" } }), /URL is required/i);
  await assert.rejects(() => kavita.signIn({ credentials: { url: "https://k.example.com", apiKey: "" } }), /API key is required/i);
  await assert.rejects(() => kavita.testConnection({ session: {} }), /sign in/i);
  await assert.rejects(() => kavita.fetch({ session: {} }), /sign in/i);
  await assert.rejects(
    () =>
      kavita.signIn({
        credentials: { url: "https://kavita.example.com", apiKey: "k" },
        fetchFn: async (url) => makeResponse(200, { wrong: true }, { url })
      }),
    /did not return a token/i
  );
  await assert.rejects(
    () =>
      kavita.signIn({
        credentials: { url: "https://kavita.example.com", apiKey: "k" },
        fetchFn: async (url) => makeResponse(401, {}, { url })
      }),
    /rejected your API key/i
  );
});

test("kavita omits externalUrl when libraryId is missing and blocks insecure http", async () => {
  const payloads = await kavita.fetch({
    settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" },
    session: { baseUrl: "https://kavita.example.com", apiKey: "kav-key", accessToken: "jwt-ok" },
    fetchFn: async (url) =>
      makeResponse(
        200,
        {
          data: [
            {
              id: 91,
              seriesId: 12,
              seriesName: "No Library ID Series",
              selectedText: "Quote without libraryId",
              createdUtc: "2025-03-05T10:00:00Z"
            }
          ]
        },
        { url }
      )
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.externalUrl, "");

  assert.ok(kavita.getSecurityWarnings({ kavitaEnabled: true, kavitaUrl: "http://kavita.example.com" }));
  assert.equal(kavita.getSecurityWarnings({ kavitaEnabled: false, kavitaUrl: "http://kavita.example.com" }), "");
  await assert.rejects(
    () =>
      kavita.signIn({
        settings: { allowInsecureHttp: false },
        credentials: { url: "http://kavita.example.com", apiKey: "abc" },
        fetchFn: async () => {
          throw new Error("Should not fetch over insecure HTTP");
        }
      }),
    /Insecure http:\/\//i
  );
});

// ---------------------------------------------------------------------------
// Wallabag Adapter Tests
// ---------------------------------------------------------------------------

test("wallabag signIn discards password immediately and validates inputs and helpers", async () => {
  const res = await wallabag.signIn({
    credentials: {
      url: "https://wallabag.example.com",
      clientId: "cid",
      clientSecret: "csec",
      username: "alice",
      password: "super-secret-password"
    },
    fetchFn: async (url, opts) => {
      assert.equal(url, "https://wallabag.example.com/oauth/v2/token");
      assert.equal(opts.redirect, "error");
      assert.ok(opts.body.includes("grant_type=password"));
      return makeResponse(200, { access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600 }, { url });
    }
  });
  assert.equal(res.ok, true);
  assert.equal("password" in res.session, false);
  assert.equal(wallabag.isConfigured({ wallabagEnabled: true }, res.session), true);
  assert.equal(wallabag.isConfigured({ wallabagEnabled: false }, res.session), false);
  assert.ok(wallabag.getSecurityWarnings({ wallabagEnabled: true, wallabagUrl: "http://wallabag.example.com" }));
  assert.equal(wallabag.getSecurityWarnings({ wallabagEnabled: false, wallabagUrl: "http://wallabag.example.com" }), "");

  await assert.rejects(() => wallabag.signIn({ credentials: { url: "https://wb.example.com" } }), /required/i);
  await assert.rejects(() => wallabag.testConnection({ session: {} }), /sign in/i);
  await assert.rejects(() => wallabag.fetch({ session: {} }), /sign in/i);
  await assert.rejects(
    () =>
      wallabag.signIn({
        credentials: {
          url: "https://wallabag.example.com",
          clientId: "cid",
          clientSecret: "csec",
          username: "alice",
          password: "pw"
        },
        fetchFn: async (url) => makeResponse(200, { wrong: true }, { url })
      }),
    /did not include an access token/i
  );

  const tc = await wallabag.testConnection({
    session: res.session,
    fetchFn: async (url) => makeResponse(200, { total: 42 }, { url })
  });
  assert.equal(tc.ok, true);
  assert.equal(tc.entryCount, 42);
});

test("wallabag single-flight refresh mutex refreshes only once for concurrent 401s and updates session", async () => {
  let refreshCount = 0;
  const updatedSessions = [];
  const seenSince = [];

  const fetchFn = async (url, opts) => {
    if (url.endsWith("/oauth/v2/token")) {
      refreshCount++;
      await new Promise((r) => setTimeout(r, 25));
      return makeResponse(200, { access_token: "acc-new", refresh_token: "ref-new", expires_in: 3600 }, { url });
    }
    if (url.includes("/api/entries.json")) {
      seenSince.push(url);
      if (opts.headers.Authorization === "Bearer acc-old") {
        return makeResponse(401, { error: "expired" }, { url });
      }
      return makeResponse(
        200,
        {
          page: 1,
          pages: 1,
          total: 2,
          _embedded: {
            items: [
              { id: 500, title: "No Annotations Article", url: "https://example.com/none", annotations: [] },
              {
                id: 501,
                title: "Deep Work Essay",
                url: "https://example.com/deep",
                annotations: [
                  {
                    id: 9001,
                    quote: "Focus without distraction.",
                    text: "Try this daily",
                    created_at: "2025-04-01T10:00:00Z",
                    updated_at: "2025-04-01T12:00:00Z"
                  },
                  {
                    id: 9002,
                    quote: "",
                    text: "Note only",
                    created_at: "2025-04-01T13:00:00Z"
                  },
                  {
                    id: 9003,
                    quote: "Too old",
                    created_at: "2020-01-01T00:00:00Z"
                  }
                ]
              }
            ]
          }
        },
        { url }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const session = {
    baseUrl: "https://wallabag.example.com",
    clientId: "cid",
    clientSecret: "csec",
    username: "alice",
    accessToken: "acc-old",
    refreshToken: "ref-old",
    expires: Date.now() + 600000
  };
  const ctxBase = {
    settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
    session,
    cursor: "2025-03-31T00:00:00.000Z",
    returnEnvelope: true,
    onSessionUpdated: async (next) => updatedSessions.push(next),
    fetchFn
  };

  const [env1, env2] = await Promise.all([wallabag.fetch(ctxBase), wallabag.fetch(ctxBase)]);

  assert.equal(refreshCount, 1);
  assert.equal(updatedSessions.length, 1);
  const expectedSinceSec = Math.floor(Date.parse("2025-03-31T00:00:00.000Z") / 1000);
  assert.ok(seenSince.every((u) => u.includes(`since=${expectedSinceSec}`)));
  assert.equal(env1.payloads.length, 1);
  assert.equal(env2.payloads[0].entries.length, 2);
  assert.equal(env2.payloads[0].entries[1].entryType, "NOTE");

  // Plain-array / items variant without returnEnvelope
  const arr = await wallabag.fetch({
    settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
    session: { ...session, accessToken: "acc-ok" },
    fullResync: true,
    fetchFn: async (url) => makeResponse(200, { items: [{ id: 1, title: "T", annotations: [{ id: 1, quote: "Q" }] }] }, { url })
  });
  assert.equal(arr.length, 1);

  // Plain array root + pre-expired token refresh + double 401 -> SESSION_EXPIRED
  let preRefreshed = false;
  const plainArrEnv = await wallabag.fetch({
    settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
    session: { ...session, accessToken: "", expires: Date.now() - 1000 },
    returnEnvelope: true,
    fetchFn: async (url) => {
      if (url.endsWith("/oauth/v2/token")) {
        preRefreshed = true;
        return makeResponse(200, { access_token: "acc-fresh", refresh_token: "ref-fresh", expires_in: 3600 }, { url });
      }
      return makeResponse(200, [{ id: 2, url: "https://example.com/a", annotations: [{ id: 5, quote: "Hi" }] }], { url });
    }
  });
  assert.equal(preRefreshed, true);
  assert.equal(plainArrEnv.payloads.length, 1);

  // OAuth sign-in 401 with error_description, 403, and 500
  await assert.rejects(
    () =>
      wallabag.signIn({
        credentials: { url: "https://wallabag.example.com", clientId: "c", clientSecret: "s", username: "u", password: "p" },
        fetchFn: async (url) => makeResponse(401, { error_description: "Bad creds" }, { url })
      }),
    /Bad creds/i
  );
  await assert.rejects(
    () =>
      wallabag.signIn({
        credentials: { url: "https://wallabag.example.com", clientId: "c", clientSecret: "s", username: "u", password: "p" },
        fetchFn: async (url) => makeResponse(403, {}, { url })
      }),
    /HTTP 403/i
  );
  await assert.rejects(
    () =>
      wallabag.signIn({
        credentials: { url: "https://wallabag.example.com", clientId: "c", clientSecret: "s", username: "u", password: "p" },
        fetchFn: async (url) => makeResponse(500, {}, { url })
      }),
    /temporarily having trouble/i
  );

  // Double 401 after successful refresh throws SESSION_EXPIRED
  await assert.rejects(
    () =>
      wallabag.fetch({
        settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
        session: { ...session, accessToken: "acc-old", refreshToken: "ref-ok" },
        fetchFn: async (url) => {
          if (url.endsWith("/oauth/v2/token")) {
            return makeResponse(200, { access_token: "acc-2", refresh_token: "ref-2", expires_in: 3600 }, { url });
          }
          return makeResponse(401, {}, { url });
        }
      }),
    (err) => err && err.code === "SESSION_EXPIRED"
  );
});

test("wallabag throws SESSION_EXPIRED on refresh 400 invalid_grant or missing refresh credentials", async () => {
  await assert.rejects(
    () =>
      wallabag.fetch({
        settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
        session: {
          baseUrl: "https://wallabag.example.com",
          clientId: "cid",
          clientSecret: "csec",
          username: "alice",
          accessToken: "acc-stale",
          refreshToken: "ref-revoked",
          expires: Date.now() - 1000
        },
        fetchFn: async (url) =>
          url.endsWith("/oauth/v2/token")
            ? makeResponse(400, { error: "invalid_grant" }, { url })
            : makeResponse(401, {}, { url })
      }),
    (err) => err && err.code === "SESSION_EXPIRED"
  );

  await assert.rejects(
    () =>
      wallabag.fetch({
        settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
        session: { baseUrl: "https://wallabag.example.com", accessToken: "acc", expires: Date.now() - 1000 },
        fetchFn: async () => makeResponse(401, {})
      }),
    (err) => err && err.code === "SESSION_EXPIRED"
  );
});

// ---------------------------------------------------------------------------
// Karakeep Adapter Tests
// ---------------------------------------------------------------------------

test("karakeep signIn, testConnection, helpers, and validation", async () => {
  const res = await karakeep.signIn({
    credentials: { url: "https://karakeep.example.com", apiKey: "kk-key" },
    fetchFn: async (url) => makeResponse(200, { highlights: [] }, { url })
  });
  assert.equal(res.ok, true);
  assert.equal(karakeep.isConfigured({ karakeepEnabled: true }, res.session), true);
  assert.equal(karakeep.isConfigured({ karakeepEnabled: false }, res.session), false);
  assert.ok(karakeep.getSecurityWarnings({ karakeepEnabled: true, karakeepUrl: "http://karakeep.example.com" }));
  assert.equal(karakeep.getSecurityWarnings({ karakeepEnabled: false, karakeepUrl: "http://karakeep.example.com" }), "");

  const tc = await karakeep.testConnection({
    session: res.session,
    fetchFn: async (url) => makeResponse(200, [{ id: "1", text: "hi" }], { url })
  });
  assert.equal(tc.ok, true);
  assert.equal(tc.entryCount, 1);

  await assert.rejects(() => karakeep.signIn({ credentials: {} }), /required/i);
  await assert.rejects(() => karakeep.testConnection({ session: {} }), /sign in/i);
  await assert.rejects(() => karakeep.fetch({ session: {} }), /sign in/i);
});

test("karakeep paginates highlights, handles bookmark errors with redaction, and caps concurrency <= 4", async () => {
  let inFlightBookmarks = 0;
  let maxInFlightBookmarks = 0;
  const bookmarkCalls = [];
  const warnLogs = [];

  const page1Highlights = Array.from({ length: 6 }, (_, idx) => ({
    id: `h${idx + 1}`,
    bookmarkId: `bm-${idx + 1}`,
    text: `Highlight ${idx + 1}`,
    note: `Note ${idx + 1}`,
    color: "yellow",
    createdAt: `2025-05-0${idx + 1}T10:00:00Z`
  }));
  const page2Highlights = [
    ...Array.from({ length: 4 }, (_, idx) => ({
      id: `h${idx + 7}`,
      bookmarkId: `bm-${idx + 7}`,
      text: `Highlight ${idx + 7}`,
      createdAt: "2025-05-10T10:00:00Z"
    })),
    { id: "h11", bookmarkId: "bm-1", text: "Second highlight on bm-1", createdAt: "2025-05-11T10:00:00Z" },
    { id: "h12", text: "", note: "Orphan note", createdAt: "2025-05-12T10:00:00Z" },
    { id: "h13", bookmarkId: "bm-1", text: "Too old", createdAt: "2020-01-01T00:00:00Z" }
  ];

  const fetchFn = async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer kk-key");
    assert.equal(opts.redirect, "error");
    if (url.includes("/api/v1/highlights?limit=100&cursor=next-2")) {
      return makeResponse(200, { highlights: page2Highlights, nextCursor: "next-2" }, { url });
    }
    if (url.includes("/api/v1/highlights?limit=100")) {
      return makeResponse(200, { highlights: page1Highlights, nextCursor: "next-2" }, { url });
    }
    const m = url.match(/\/api\/v1\/bookmarks\/([^?]+)/);
    if (m) {
      const bmId = decodeURIComponent(m[1]);
      bookmarkCalls.push(bmId);
      if (bmId === "bm-10") {
        return makeResponse(404, { error: "not found" }, { url });
      }
      inFlightBookmarks++;
      maxInFlightBookmarks = Math.max(maxInFlightBookmarks, inFlightBookmarks);
      await new Promise((r) => setTimeout(r, 15));
      inFlightBookmarks--;
      return makeResponse(
        200,
        { id: bmId, title: `Title for ${bmId}`, content: { url: `https://example.com/${bmId}`, author: "Author A" } },
        { url }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const env = await karakeep.fetch({
    settings: { karakeepEnabled: true, karakeepUrl: "https://karakeep.example.com" },
    session: { baseUrl: "https://karakeep.example.com", apiKey: "kk-key" },
    cursor: "2025-01-01T00:00:00Z",
    returnEnvelope: true,
    logger: { warn: (...args) => warnLogs.push(args.join(" ")) },
    fetchFn
  });

  assert.equal(bookmarkCalls.length, 10);
  assert.ok(maxInFlightBookmarks <= 4 && maxInFlightBookmarks >= 2);
  assert.equal(env.payloads.length, 11);
  assert.ok(warnLogs.some((m) => /bm-10/.test(m)));
  assert.equal(env.nextCursor, "2025-05-12T10:00:00.000Z");
});

// ---------------------------------------------------------------------------
// WebDAV Adapter Tests
// ---------------------------------------------------------------------------

test("webdav signIn, helpers, entity decoding, and concurrent file downloads (<= 4)", async () => {
  await assert.rejects(() => webdav.signIn({ credentials: {} }), /required/i);
  await assert.rejects(() => webdav.testConnection({ session: {} }), /sign in/i);
  await assert.rejects(() => webdav.fetch({ session: {} }), /sign in/i);
  assert.ok(webdav.getSecurityWarnings({ webdavEnabled: true, webdavUrl: "http://cloud.example.com/dav" }));
  assert.equal(webdav.getSecurityWarnings({ webdavEnabled: false, webdavUrl: "http://cloud.example.com/dav" }), "");

  const savedAdapters = registry.listAdapters();
  const dummyAdapter = {
    id: "dummy-dav-test",
    name: "Dummy DAV",
    kind: "file",
    isConfigured: () => true,
    canHandleFile: (fileName) => fileName.endsWith(".txt"),
    fetch: async ({ fileName }) => [
      {
        book: { sourceId: "dummy-dav-test", externalBookId: `d:${fileName}`, title: fileName, authors: [], externalUrl: "", hasFullMetadata: true },
        entries: [{ syncId: `d:${fileName}`, sourceId: "dummy-dav-test", entryType: "HIGHLIGHT", text: fileName, note: "", locator: "", color: "", createdAt: "", updatedAt: "" }]
      }
    ]
  };
  registry.registerAdapter(dummyAdapter);

  try {
    const items = Array.from({ length: 6 }, (_, i) => `
      <D:response>
        <D:href>/dav/file${i + 1}%20%26%20note.txt</D:href>
        <D:propstat><D:prop>
          <D:getcontentlength>10</D:getcontentlength>
          <D:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</D:getlastmodified>
        </D:prop></D:propstat>
      </D:response>`).join("");
    const propfindXml = `<D:multistatus xmlns:D="DAV:">${items}
      <D:response><D:href><![CDATA[/dav/skip.md]]></D:href></D:response>
      <D:response><D:href>/dav/ent&amp;&#65;&#x42;&lt;&gt;&quot;&apos;.txt</D:href></D:response>
    </D:multistatus>`;

    let inFlight = 0;
    let maxInFlight = 0;
    const fetchFn = async (url, opts) => {
      if (opts.method === "PROPFIND") return makeResponse(207, propfindXml, { url });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return makeResponse(200, "hello", { url });
    };

    const signRes = await webdav.signIn({
      credentials: { url: "https://cloud.example.com/dav", username: "reader", password: "app-password" },
      fetchFn
    });
    assert.equal(signRes.ok, true);
    assert.equal(webdav.isConfigured({ webdavEnabled: true }, signRes.session), true);

    const env = await webdav.fetch({
      settings: { webdavEnabled: true, webdavUrl: "https://cloud.example.com/dav" },
      session: signRes.session,
      returnEnvelope: true,
      fetchFn
    });
    assert.ok(maxInFlight <= 4 && maxInFlight >= 2, `Expected bounded download concurrency <= 4, got ${maxInFlight}`);
    assert.equal(env.payloads.length, 7);
    assert.deepEqual(env.warnings, []);
  } finally {
    registry.clearAdapters();
    for (const a of savedAdapters) registry.registerAdapter(a);
  }
});

test("webdav enforces total download cap warning without trusting oversize files", async () => {
  const propfindXml = `<D:multistatus xmlns:D="DAV:">
    <D:response>
      <D:href>/dav/big1.txt</D:href>
      <D:propstat><D:prop><D:getcontentlength>${24 * 1024 * 1024}</D:getcontentlength></D:prop></D:propstat>
    </D:response>
    <D:response>
      <D:href>/dav/big2.txt</D:href>
      <D:propstat><D:prop><D:getcontentlength>${24 * 1024 * 1024}</D:getcontentlength></D:prop></D:propstat>
    </D:response>
    <D:response>
      <D:href>/dav/big3.txt</D:href>
      <D:propstat><D:prop><D:getcontentlength>${24 * 1024 * 1024}</D:getcontentlength></D:prop></D:propstat>
    </D:response>
  </D:multistatus>`;

  const warnings = [];
  const bigText = "x".repeat(24 * 1024 * 1024);
  const env = await webdav.fetch({
    ...makeRemoteFetchCtx("webdav"),
    returnEnvelope: true,
    logger: { warn: (m) => warnings.push(m) },
    fetchFn: async (url, opts) => {
      if (opts.method === "PROPFIND") return makeResponse(207, propfindXml, { url });
      return makeResponse(200, bigText, { url });
    }
  });
  assert.ok(env.warnings.some((w) => /total download cap/i.test(w)));
  assert.ok(warnings.some((w) => /total download cap/i.test(w)));
});

test("webdav PROPFIND safely parses XML (ignores dirs/epubs/oversize/hostile DOCTYPE), skips older files, and routes to file adapter", async () => {
  const savedAdapters = registry.listAdapters();
  const routedOrder = [];
  const dummySpecific = {
    id: "dummy-clippings",
    name: "Dummy Clippings",
    kind: "file",
    isConfigured: () => true,
    canHandleFile: (fileName, fileText) => {
      routedOrder.push(`dummy:${fileName}`);
      return fileName.endsWith(".txt") && fileText.includes("==========");
    },
    fetch: async ({ fileName, fileText }) => [
      {
        book: {
          sourceId: "dummy-clippings",
          externalBookId: `dummy:${fileName}`,
          title: "Clipped Book",
          authors: ["Ada"],
          externalUrl: "",
          hasFullMetadata: true
        },
        entries: [
          {
            syncId: "dummy:1",
            sourceId: "dummy-clippings",
            entryType: "HIGHLIGHT",
            text: fileText.split("\n")[1] || "text",
            note: "",
            locator: "loc 1",
            color: "",
            createdAt: "2025-06-01T10:00:00Z",
            updatedAt: "2025-06-01T10:00:00Z"
          }
        ]
      }
    ]
  };
  const dummyCsvFallback = {
    id: "readwise-csv",
    name: "Readwise CSV",
    kind: "file",
    isConfigured: () => true,
    canHandleFile: (fileName) => {
      routedOrder.push(`readwise-csv:${fileName}`);
      return fileName.endsWith(".csv");
    },
    fetch: async () => []
  };

  registry.registerAdapter(dummyCsvFallback);
  registry.registerAdapter(dummySpecific);

  try {
    const propfindXml = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE multistatus [
  <!ENTITY xxe "pwned">
  <d:response><d:href>/dav/ReadingExports/injected.txt</d:href></d:response>
]>
<D:multistatus xmlns:D="DAV:" xmlns:lp1="DAV:">
  <D:response>
    <D:href>/dav/ReadingExports/</D:href>
    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/ReadingExports/SubFolder/</D:href>
    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <lp1:href>/dav/ReadingExports/book.epub</lp1:href>
    <lp1:propstat><lp1:prop>
      <lp1:getcontentlength>1000</lp1:getcontentlength>
      <lp1:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</lp1:getlastmodified>
    </lp1:prop></lp1:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/ReadingExports/huge.txt</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>${26 * 1024 * 1024}</D:getcontentlength>
      <D:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</D:getlastmodified>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/ReadingExports/old.txt</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>200</D:getcontentlength>
      <D:getlastmodified>Thu, 01 May 2025 12:00:00 GMT</D:getlastmodified>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>https://evil.example.org/steal.txt</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>100</D:getcontentlength>
      <D:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</D:getlastmodified>
    </D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/ReadingExports/My%20Clippings.txt</D:href>
    <D:propstat><D:prop>
      <D:getcontentlength>128</D:getcontentlength>
      <D:getlastmodified>Sun, 01 Jun 2025 12:00:00 GMT</D:getlastmodified>
    </D:prop></D:propstat>
  </D:response>
</D:multistatus>`;

    const fetchedUrls = [];
    const fetchFn = async (url, opts) => {
      fetchedUrls.push({ method: opts.method, url });
      assert.ok(opts.headers.Authorization.startsWith("Basic "));
      assert.equal(opts.redirect, "error");
      if (opts.method === "PROPFIND") {
        assert.equal(opts.headers.Depth, "1");
        return makeResponse(207, propfindXml, { url });
      }
      if (url.endsWith("/dav/ReadingExports/My%20Clippings.txt")) {
        return makeResponse(200, "Clipped Book\nHello WebDAV\n==========", { url });
      }
      throw new Error(`Should not have fetched ${url}`);
    };

    const env = await webdav.fetch({
      settings: {
        webdavEnabled: true,
        webdavUrl: "https://cloud.example.com/dav/ReadingExports/"
      },
      session: {
        baseUrl: "https://cloud.example.com/dav/ReadingExports",
        username: "reader",
        password: "app-password"
      },
      cursor: "2025-05-15T00:00:00.000Z",
      returnEnvelope: true,
      fetchFn
    });

    assert.equal(fetchedUrls.length, 2);
    assert.equal(env.payloads.length, 1);
    assert.equal(env.payloads[0].book.title, "Clipped Book");
    assert.equal(env.payloads[0].entries[0].text, "Hello WebDAV");
    assert.equal(env.nextCursor, "2025-06-01T12:00:00.000Z");
    assert.deepEqual(routedOrder, ["dummy:My Clippings.txt"]);
  } finally {
    registry.clearAdapters();
    for (const a of savedAdapters) {
      registry.registerAdapter(a);
    }
  }
});

test("webdav rejects cross-origin response.url and blocks insecure http without allowInsecureHttp", async () => {
  await assert.rejects(
    () =>
      webdav.fetch({
        settings: { webdavEnabled: true, webdavUrl: "http://cloud.example.com/dav/" },
        session: { baseUrl: "http://cloud.example.com/dav", username: "u", password: "p" },
        fetchFn: async () => {
          throw new Error("Should not fetch over insecure HTTP");
        }
      }),
    /Insecure http:\/\//i
  );

  const localRes = await webdav.testConnection({
    settings: { webdavEnabled: true, webdavUrl: "http://127.0.0.1:8080/dav/" },
    session: { baseUrl: "http://127.0.0.1:8080/dav", username: "u", password: "p" },
    fetchFn: async (url) => makeResponse(207, "<d:multistatus></d:multistatus>", { url })
  });
  assert.equal(localRes.ok, true);

  await assert.rejects(
    () =>
      webdav.fetch({
        settings: { webdavEnabled: true, webdavUrl: "https://cloud.example.com/dav/" },
        session: { baseUrl: "https://cloud.example.com/dav", username: "u", password: "p" },
        fetchFn: async () =>
          makeResponse(207, "<d:multistatus></d:multistatus>", {
            url: "https://attacker.example.net/dav/"
          })
      }),
    /different server/i
  );
});
