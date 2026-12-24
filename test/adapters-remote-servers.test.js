"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const registry = require("../src/adapters/registry");
const readwise = require("../src/adapters/readwise");
const kavita = require("../src/adapters/kavita");
const wallabag = require("../src/adapters/wallabag");
const karakeep = require("../src/adapters/karakeep");
const webdav = require("../src/adapters/webdav");

const ALL_NEW_ADAPTERS = [readwise, kavita, wallabag, karakeep, webdav];
const ADAPTER_FILES = [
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

// ---------------------------------------------------------------------------
// Common Registration, Schema & Safety Tests
// ---------------------------------------------------------------------------

test("all 5 remote server adapters register cleanly with valid contract metadata", () => {
  const expectedIds = ["readwise", "kavita", "wallabag", "karakeep", "webdav"];
  for (const id of expectedIds) {
    const found = registry.getAdapter(id);
    assert.ok(found, `Expected adapter ${id} to be registered`);
    assert.equal(found.kind, "remote");
    assert.equal(typeof found.name, "string");
    assert.equal(typeof found.authType, "string");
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

  assert.equal(readwise.authType, "api-token");
  assert.equal(kavita.authType, "api-token");
  assert.equal(wallabag.authType, "oauth-password");
  assert.equal(karakeep.authType, "api-token");
  assert.equal(webdav.authType, "webdav");
  assert.equal(webdav.quickSetup.defaultKeepSignedIn, false);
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

test("all 5 remote adapter source files respect static safety invariants", () => {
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
  }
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

  await assert.rejects(
    () =>
      readwise.signIn({
        credentials: { apiToken: "bad-token" },
        fetchFn: async (url) => makeResponse(401, { detail: "Invalid token" }, { url })
      }),
    (err) => err && err.isAuthError === true
  );
});

test("readwise fetch handles pagination, category filter, updatedAfter cursor, and 429 retry", async () => {
  const calls = [];
  let page1Attempts = 0;

  const fetchFn = async (url, opts) => {
    calls.push({ url, redirect: opts.redirect, auth: opts.headers.Authorization });
    if (url.includes("pageCursor=page2")) {
      return makeResponse(
        200,
        {
          nextPageCursor: null,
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
            asin: "B00555X8OA",
            source_url: "https://readwise.io/bookreview/10",
            category: "books",
            book_tags: [{ name: "psych" }],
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
  assert.equal(env.payloads.length, 1);
  assert.equal(env.payloads[0].book.title, "Thinking Fast");
  assert.equal(env.payloads[0].entries[0].syncId, "readwise:hl:101");
  assert.equal(env.payloads[0].entries[0].note, "Key concept");
  assert.equal(env.payloads[0].entries[0].locator, "Page 42");
  assert.equal(env.nextCursor, "2025-02-03T10:00:00.000Z");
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
      assert.ok(url.includes("apiKey=kav-secret"));
      assert.ok(url.includes("pluginName=logseq-reading-sync"));
      return makeResponse(200, { token: `jwt-${authCalls}`, username: "reader" }, { url });
    }
    if (url.endsWith("/api/Annotation/all-filtered")) {
      allFilteredCalls++;
      assert.equal(opts.method, "POST");
      assert.equal(opts.headers["Content-Type"], "application/json");
      assert.equal(opts.body, "{}");
      if (allFilteredCalls === 1) {
        return makeResponse(401, { error: "expired" }, { url });
      }
      assert.equal(opts.headers.Authorization, "Bearer jwt-2");
      return makeResponse(404, { error: "not found" }, { url });
    }
    if (url.endsWith("/api/Annotation/all")) {
      allFallbackCalls++;
      assert.equal(opts.headers.Authorization, "Bearer jwt-2");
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
  assert.equal(signInRes.session.accessToken, "jwt-1");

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
  assert.equal(updatedSessions[0].accessToken, "jwt-2");
  assert.equal(env.payloads.length, 1);
  assert.equal(env.payloads[0].book.title, "Dune");
  assert.equal(env.payloads[0].book.externalUrl, "https://kavita.example.com/library/1/series/5");
  assert.equal(env.payloads[0].entries.length, 1);
  assert.equal(env.payloads[0].entries[0].syncId, "kavita:ann:77");
  assert.equal(env.payloads[0].entries[0].locator, "Chapter 1, p. 12");
  assert.equal(env.payloads[0].entries[0].color, "2");
});

test("kavita omits externalUrl when libraryId is missing instead of emitting /library/0/", async () => {
  const fetchFn = async (url, opts) => {
    if (url.endsWith("/api/Annotation/all-filtered")) {
      assert.equal(opts.method, "POST");
      assert.equal(opts.headers["Content-Type"], "application/json");
      assert.equal(opts.body, "{}");
      return makeResponse(
        200,
        [
          {
            id: 91,
            seriesId: 12,
            seriesName: "No Library ID Series",
            selectedText: "Quote without libraryId",
            createdUtc: "2025-03-05T10:00:00Z"
          }
        ],
        { url }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const payloads = await kavita.fetch({
    settings: { kavitaEnabled: true, kavitaUrl: "https://kavita.example.com" },
    session: { baseUrl: "https://kavita.example.com", apiKey: "kav-key", accessToken: "jwt-ok" },
    fetchFn
  });

  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.externalUrl, "");
});

test("kavita blocks insecure http unless allowInsecureHttp is true", async () => {
  assert.ok(kavita.getSecurityWarnings({ kavitaEnabled: true, kavitaUrl: "http://kavita.example.com" }));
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

test("wallabag signIn discards password immediately and never stores it in session", async () => {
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
      assert.ok(opts.body.includes("password=super-secret-password"));
      return makeResponse(
        200,
        { access_token: "acc-1", refresh_token: "ref-1", expires_in: 3600 },
        { url }
      );
    }
  });
  assert.equal(res.ok, true);
  assert.equal("password" in res.session, false);
  assert.equal(res.session.accessToken, "acc-1");
  assert.equal(res.session.refreshToken, "ref-1");
});

test("wallabag single-flight refresh mutex refreshes only once for concurrent 401s and updates session", async () => {
  let refreshCount = 0;
  const updatedSessions = [];
  const seenSince = [];

  const fetchFn = async (url, opts) => {
    if (url.endsWith("/oauth/v2/token")) {
      refreshCount++;
      assert.ok(opts.body.includes("grant_type=refresh_token"));
      assert.ok(opts.body.includes("refresh_token=ref-old"));
      await new Promise((r) => setTimeout(r, 25));
      return makeResponse(
        200,
        { access_token: "acc-new", refresh_token: "ref-new", expires_in: 3600 },
        { url }
      );
    }
    if (url.includes("/api/entries.json")) {
      seenSince.push(url);
      if (opts.headers.Authorization === "Bearer acc-old") {
        return makeResponse(401, { error: "expired" }, { url });
      }
      assert.equal(opts.headers.Authorization, "Bearer acc-new");
      if (url.includes("page=2")) {
        return makeResponse(200, { page: 2, pages: 2, total: 2, _embedded: { items: [] } }, { url });
      }
      return makeResponse(
        200,
        {
          page: 1,
          pages: 1,
          total: 2,
          _embedded: {
            items: [
              {
                id: 500,
                title: "No Annotations Article",
                url: "https://example.com/none",
                annotations: []
              },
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

  const [env1, env2] = await Promise.all([
    wallabag.fetch(ctxBase),
    wallabag.fetch(ctxBase)
  ]);

  assert.equal(refreshCount, 1, "Concurrent 401s must trigger only a single refresh call");
  assert.equal(updatedSessions.length, 1);
  assert.equal(updatedSessions[0].accessToken, "acc-new");
  assert.equal(updatedSessions[0].refreshToken, "ref-new");
  const expectedSinceSec = Math.floor(Date.parse("2025-03-31T00:00:00.000Z") / 1000);
  assert.ok(seenSince.every((u) => u.includes(`since=${expectedSinceSec}`)));
  assert.equal(env1.payloads.length, 1);
  assert.equal(env2.payloads.length, 1);
  assert.equal(env1.payloads[0].entries[0].syncId, "wallabag:ann:9001");
});

test("wallabag throws SESSION_EXPIRED on refresh 400 invalid_grant", async () => {
  const session = {
    baseUrl: "https://wallabag.example.com",
    clientId: "cid",
    clientSecret: "csec",
    username: "alice",
    accessToken: "acc-stale",
    refreshToken: "ref-revoked",
    expires: Date.now() - 1000
  };
  await assert.rejects(
    () =>
      wallabag.fetch({
        settings: { wallabagEnabled: true, wallabagUrl: "https://wallabag.example.com" },
        session,
        fetchFn: async (url) => {
          if (url.endsWith("/oauth/v2/token")) {
            return makeResponse(400, { error: "invalid_grant" }, { url });
          }
          return makeResponse(401, {}, { url });
        }
      }),
    (err) => err && err.code === "SESSION_EXPIRED"
  );
});

// ---------------------------------------------------------------------------
// Karakeep Adapter Tests
// ---------------------------------------------------------------------------

test("karakeep paginates highlights and hydrates unique bookmarks with concurrency <= 4", async () => {
  let inFlightBookmarks = 0;
  let maxInFlightBookmarks = 0;
  const bookmarkCalls = [];

  const page1Highlights = [];
  for (let i = 1; i <= 6; i++) {
    page1Highlights.push({
      id: `h${i}`,
      bookmarkId: `bm-${i}`,
      text: `Highlight ${i}`,
      note: `Note ${i}`,
      color: "yellow",
      createdAt: `2025-05-0${i}T10:00:00Z`
    });
  }
  const page2Highlights = [];
  for (let i = 7; i <= 10; i++) {
    page2Highlights.push({
      id: `h${i}`,
      bookmarkId: `bm-${i}`,
      text: `Highlight ${i}`,
      createdAt: "2025-05-10T10:00:00Z"
    });
  }
  // Duplicate bookmark id to confirm deduplication
  page2Highlights.push({
    id: "h11",
    bookmarkId: "bm-1",
    text: "Second highlight on bm-1",
    createdAt: "2025-05-11T10:00:00Z"
  });

  const fetchFn = async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer kk-key");
    assert.equal(opts.redirect, "error");
    if (url.includes("/api/v1/highlights?limit=100&cursor=next-2")) {
      return makeResponse(200, { highlights: page2Highlights, nextCursor: null }, { url });
    }
    if (url.includes("/api/v1/highlights?limit=100")) {
      return makeResponse(200, { highlights: page1Highlights, nextCursor: "next-2" }, { url });
    }
    const m = url.match(/\/api\/v1\/bookmarks\/([^?]+)/);
    if (m) {
      const bmId = decodeURIComponent(m[1]);
      bookmarkCalls.push(bmId);
      inFlightBookmarks++;
      maxInFlightBookmarks = Math.max(maxInFlightBookmarks, inFlightBookmarks);
      await new Promise((r) => setTimeout(r, 15));
      inFlightBookmarks--;
      return makeResponse(
        200,
        {
          id: bmId,
          title: `Title for ${bmId}`,
          content: { url: `https://example.com/${bmId}`, author: "Author A" }
        },
        { url }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const env = await karakeep.fetch({
    settings: { karakeepEnabled: true, karakeepUrl: "https://karakeep.example.com" },
    session: { baseUrl: "https://karakeep.example.com", apiKey: "kk-key" },
    returnEnvelope: true,
    fetchFn
  });

  assert.equal(bookmarkCalls.length, 10, "Should hydrate each unique bookmark once");
  assert.ok(maxInFlightBookmarks <= 4, `Expected concurrency <= 4, got ${maxInFlightBookmarks}`);
  assert.ok(maxInFlightBookmarks >= 2, "Expected bounded parallel bookmark hydration");
  assert.equal(env.payloads.length, 10);
  const bm1 = env.payloads.find((p) => p.book.externalBookId === "karakeep:bm:bm-1");
  assert.equal(bm1.book.title, "Title for bm-1");
  assert.equal(bm1.entries.length, 2);
  assert.equal(bm1.entries[0].syncId, "karakeep:hl:h1");
  assert.equal(env.nextCursor, "2025-05-11T10:00:00.000Z");
});

// ---------------------------------------------------------------------------
// WebDAV Adapter Tests
// ---------------------------------------------------------------------------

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

  // Register readwise-csv BEFORE specific adapter to prove webdav still sorts readwise-csv last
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

    assert.equal(fetchedUrls.length, 2, "Only PROPFIND + My Clippings.txt should be fetched");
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

  // Allowed on localhost
  const localRes = await webdav.testConnection({
    settings: { webdavEnabled: true, webdavUrl: "http://127.0.0.1:8080/dav/" },
    session: { baseUrl: "http://127.0.0.1:8080/dav", username: "u", password: "p" },
    fetchFn: async (url) => makeResponse(207, "<d:multistatus></d:multistatus>", { url })
  });
  assert.equal(localRes.ok, true);

  // Cross-origin response.url blocked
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
