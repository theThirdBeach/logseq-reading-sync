import test from "node:test";
import assert from "node:assert/strict";
import model from "../src/model.js";
import grimmory from "../src/adapters/grimmory.js";
import libby from "../src/adapters/libby.js";
import registry from "../src/adapters/registry.js";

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

const BASE_GRIMMORY_SETTINGS = {
  grimmoryEnabled: true,
  grimmoryUrl: "https://books.example.com",
  grimmoryUsername: "reader",
  grimmoryPassword: "secret",
  grimmoryIncludeBookmarks: false,
  grimmoryIncludeBookNotes: false
};

// ---------------------------------------------------------------------------
// model.js tests
// ---------------------------------------------------------------------------

test("model.extractYear handles ancient dates, ISO dates, and numeric years", () => {
  assert.equal(model.extractYear("0180-01-01"), "180");
  assert.equal(model.extractYear("2014-05-01"), "2014");
  assert.equal(model.extractYear(180), "180");
  assert.equal(model.extractYear("0045 CE"), "45");
  assert.equal(model.extractYear(""), "");
  assert.equal(model.extractYear(null), "");
});

test("model.normalizeBaseUrl prepends https, strips slash/query/hash, rejects embedded creds", () => {
  assert.equal(model.normalizeBaseUrl("books.example.com/"), "https://books.example.com");
  assert.equal(
    model.normalizeBaseUrl("https://books.example.com/sub/?foo=bar#baz"),
    "https://books.example.com/sub"
  );
  assert.equal(model.normalizeBaseUrl("http://localhost:8080/"), "http://localhost:8080");
  assert.equal(model.normalizeBaseUrl(""), "");

  assert.throws(
    () => model.normalizeBaseUrl("https://user:pass@books.example.com"),
    /embedded username or password/i
  );
  assert.throws(
    () => model.normalizeBaseUrl("ftp://books.example.com"),
    /http:\/\/ or https:\/\//i
  );
});

test("model.isInsecureHttpUrl flags non-loopback http only", () => {
  assert.equal(model.isInsecureHttpUrl("http://books.example.com"), true);
  assert.equal(model.isInsecureHttpUrl("http://192.168.1.25:6060"), true);
  assert.equal(model.isInsecureHttpUrl("http://localhost:6060"), false);
  assert.equal(model.isInsecureHttpUrl("http://127.0.0.1:6060"), false);
  assert.equal(model.isInsecureHttpUrl("http://[::1]:6060"), false);
  assert.equal(model.isInsecureHttpUrl("https://books.example.com"), false);
  assert.equal(model.isInsecureHttpUrl("books.example.com"), false);
});

test("model.sanitizeExternalUrl rejects javascript, data, file, control chars, and embedded credentials and returns parsed.href", () => {
  assert.equal(model.sanitizeExternalUrl("https://books.example.com/book/1"), "https://books.example.com/book/1");
  assert.equal(model.sanitizeExternalUrl("https://books.example.com"), "https://books.example.com/");
  assert.equal(model.sanitizeExternalUrl("http://localhost:6060/book/1"), "http://localhost:6060/book/1");
  assert.equal(model.sanitizeExternalUrl("javascript:alert(1)"), "");
  assert.equal(model.sanitizeExternalUrl("data:text/html,<script>alert(1)</script>"), "");
  assert.equal(model.sanitizeExternalUrl("file:///etc/passwd"), "");
  assert.equal(model.sanitizeExternalUrl("not a url"), "");
  assert.equal(model.sanitizeExternalUrl("https://books.example.com/a\nb"), "");
  assert.equal(model.sanitizeExternalUrl("https://books.example.com/a\rb"), "");
  assert.equal(model.sanitizeExternalUrl("https://books.example.com/a\tb"), "");
  assert.equal(model.sanitizeExternalUrl("https://books.example.com/\n"), "");
  assert.equal(model.sanitizeExternalUrl("https://user:pass@books.example.com/book/1"), "");
  assert.equal(model.sanitizeExternalUrl("https://user@books.example.com/book/1"), "");
});

test("model.sanitizeSingleLine, sanitizeLinkTarget, and normalization preserve entry newlines", () => {
  assert.equal(model.sanitizeSingleLine("Hello\r\nWorld\tFoo"), "Hello World Foo");
  assert.equal(model.sanitizeLinkTarget("  [[Book\nTitle]] [[Extra]] "), "Book Title Extra");

  const book = model.normalizeBook({
    sourceId: "libby",
    title: "Line1\nLine2",
    subtitle: "Sub\tTitle",
    authors: ["Jane\r\nDoe"],
    publisher: "Press\nInc.",
    isbn: "978\t0000000001"
  });
  assert.equal(book.title, "Line1 Line2");
  assert.equal(book.subtitle, "Sub Title");
  assert.deepEqual(book.authors, ["Jane Doe"]);
  assert.equal(book.publisher, "Press Inc.");
  assert.equal(book.isbn, "978 0000000001");

  const entry = model.normalizeEntry({
    sourceId: "libby",
    syncId: "libby:HIGHLIGHT:\nabc\t1",
    entryType: "HIGHLIGHT",
    text: "Line one\nLine two",
    note: "Note one\nNote two",
    locator: "Ch 1\n(12%)"
  });
  assert.equal(entry.syncId, "libby:HIGHLIGHT: abc 1");
  assert.equal(entry.locator, "Ch 1 (12%)");
  assert.equal(entry.text, "Line one\nLine two");
  assert.equal(entry.note, "Note one\nNote two");
});

test("model.buildDefaultCitation avoids double punctuation", () => {
  assert.equal(
    model.buildDefaultCitation({
      authors: ["J. R. R. Tolkien."],
      title: "What Is Life?",
      publisher: "Allen & Unwin."
    }),
    "J. R. R. Tolkien. What Is Life? Allen & Unwin."
  );
  assert.equal(
    model.buildDefaultCitation({
      authors: ["Erwin Schrödinger"],
      title: "What Is Life?",
      year: "",
      publisher: ""
    }),
    "Erwin Schrödinger. What Is Life?"
  );
  assert.equal(
    model.buildDefaultCitation({
      authors: ["Author!"],
      title: "Wait...",
      subtitle: "More",
      year: "2020",
      publisher: "Press!"
    }),
    "Author! Wait... More (2020). Press!"
  );
});

test("model.normalizeBook skips stub citation when hasFullMetadata is false or only title exists", () => {
  const titleOnly = model.normalizeBook({
    sourceId: "grimmory",
    title: "Meditations"
  });
  assert.equal(titleOnly.citation, "");

  const incomplete = model.normalizeBook({
    sourceId: "grimmory",
    title: "Meditations",
    authors: ["Marcus Aurelius"],
    year: "180",
    hasFullMetadata: false
  });
  assert.equal(incomplete.hasFullMetadata, false);
  assert.equal(incomplete.citation, "");

  const complete = model.normalizeBook({
    sourceId: "grimmory",
    title: "Meditations",
    authors: ["Marcus Aurelius"],
    publishedDate: "0180-01-01",
    publisher: "Standard Ebooks",
    hasFullMetadata: true
  });
  assert.equal(complete.year, "180");
  assert.equal(complete.citation, "Marcus Aurelius. Meditations (180). Standard Ebooks.");
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

test("grimmory and libby register in ReadingSyncRegistry", () => {
  assert.ok(registry.getAdapter("grimmory"));
  assert.ok(registry.getAdapter("libby"));
  assert.equal(registry.getRemoteAdapters().some((a) => a.id === "grimmory"), true);
  assert.equal(registry.getFileAdapters().some((a) => a.id === "libby"), true);
});

// ---------------------------------------------------------------------------
// GrimmoryAdapter tests
// ---------------------------------------------------------------------------

test("Grimmory avoids ID collision across types, dedups commentless Readest excerpts, and hydrates metadata", async () => {
  grimmory.clearTokenCache();
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok-1", refreshToken: "ref-1", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        {
          id: 42,
          type: "HIGHLIGHT",
          bookId: 7,
          bookTitle: "Meditations",
          text: "You have power over your mind.",
          note: "Stoic principle",
          chapterTitle: "Book IV"
        },
        {
          id: 42,
          type: "NOTE",
          bookId: 7,
          bookTitle: "Meditations",
          text: "The obstacle is the way.",
          note: "Reframe adversity",
          chapterTitle: "Book V"
        },
        {
          id: 99,
          type: "NOTE",
          bookId: 7,
          bookTitle: "Meditations",
          text: "Commentless Readest excerpt.",
          note: "Commentless Readest excerpt.",
          chapterTitle: "Book VI"
        }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [
        {
          id: 7,
          metadata: {
            title: "Meditations",
            authors: ["Marcus Aurelius"],
            publishedDate: "0180-01-01",
            publisher: "Standard Ebooks",
            isbn13: "9780000000001"
          }
        }
      ]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryUrl: "https://books.example.com/" },
    fetchFn
  });

  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Meditations");
  assert.deepEqual(payloads[0].book.authors, ["Marcus Aurelius"]);
  assert.equal(payloads[0].book.year, "180");
  assert.equal(payloads[0].book.hasFullMetadata, true);
  assert.equal(payloads[0].book.externalUrl, "https://books.example.com/book/7");
  assert.equal(payloads[0].entries.length, 3);
  assert.equal(payloads[0].entries[0].syncId, "grimmory:HIGHLIGHT:42");
  assert.equal(payloads[0].entries[1].syncId, "grimmory:NOTE:42");
  assert.equal(payloads[0].entries[2].syncId, "grimmory:NOTE:99");
  assert.equal(payloads[0].entries[2].text, "Commentless Readest excerpt.");
  assert.equal(payloads[0].entries[2].note, "");

  const exportCall = calls.find((c) => c.url.includes("/api/v1/notebook/export"));
  assert.ok(exportCall.url.includes("types=HIGHLIGHT"));
  assert.ok(exportCall.url.includes("types=NOTE"));
  assert.equal(exportCall.url.includes("types=BOOKMARK"), false);
});

test("Grimmory refreshes token and retries once on 401", async () => {
  grimmory.clearTokenCache();
  let exportAttempts = 0;
  let refreshed = false;

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "old-tok", refreshToken: "ref-1", expires: 3600 });
    }
    if (url.endsWith("/api/v1/auth/refresh")) {
      refreshed = true;
      return makeResponse(200, { accessToken: "new-tok", refreshToken: "ref-2", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      exportAttempts++;
      if (exportAttempts === 1) return makeResponse(401, {});
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 9, bookTitle: "Test", text: "Hello", chapterTitle: "Ch 1" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 9, metadata: { title: "Test", authors: ["Author A"] } }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.equal(refreshed, true);
  assert.equal(exportAttempts, 2);
  assert.equal(payloads[0].entries[0].syncId, "grimmory:HIGHLIGHT:1");
});

test("Grimmory invalidates cached token on password change and clearTokenCache", async () => {
  grimmory.clearTokenCache();
  let loginCount = 0;

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      loginCount++;
      return makeResponse(200, { accessToken: `tok-${loginCount}`, refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, []);
    }
    return makeResponse(404, {});
  };

  await grimmory.fetch({ settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryPassword: "pw-1" }, fetchFn });
  assert.equal(loginCount, 1);

  // Same credentials reuse cached token
  await grimmory.fetch({ settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryPassword: "pw-1" }, fetchFn });
  assert.equal(loginCount, 1);

  // Different password produces a different hashed cache key and re-authenticates
  await grimmory.fetch({ settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryPassword: "pw-2" }, fetchFn });
  assert.equal(loginCount, 2);

  // clearTokenCache forces re-auth even for same password
  grimmory.clearTokenCache();
  await grimmory.fetch({ settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryPassword: "pw-2" }, fetchFn });
  assert.equal(loginCount, 3);
});

test("Grimmory lightweight testConnection uses paginated size=1 and /notebook/books respecting includeBookmarks", async () => {
  grimmory.clearTokenCache();
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok-test", refreshToken: "ref-test", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook?page=0&size=1")) {
      return makeResponse(200, { content: [{ id: 1 }], totalElements: 42 });
    }
    if (url.endsWith("/api/v1/notebook/books")) {
      return makeResponse(200, [{ id: 5 }, { id: 8 }, { id: 12 }]);
    }
    return makeResponse(404, {});
  };

  const infoNoBookmarks = await grimmory.testConnection({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookmarks: false },
    fetchFn
  });
  assert.deepEqual(infoNoBookmarks, { ok: true, bookCount: 3, entryCount: 42, insecureHttp: false });
  assert.equal(urls.some((u) => u.includes("/api/v1/notebook/export")), false);
  const countUrl1 = urls.find((u) => u.includes("/api/v1/notebook?page=0&size=1"));
  assert.equal(countUrl1.includes("types=BOOKMARK"), false);

  urls.length = 0;
  await grimmory.testConnection({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookmarks: true },
    fetchFn
  });
  const countUrl2 = urls.find((u) => u.includes("/api/v1/notebook?page=0&size=1"));
  assert.equal(countUrl2.includes("types=BOOKMARK"), true);
});

test("Grimmory aborts on request timeout and on external AbortSignal", async (t) => {
  grimmory.clearTokenCache();
  t.mock.timers.enable({ apis: ["setTimeout"] });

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

  // Timeout abort
  const timeoutPromise = grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: hangingFetch });
  t.mock.timers.tick(20001);
  await assert.rejects(timeoutPromise, /took too long to respond/i);

  // External signal abort
  const externalController = new AbortController();
  const abortPromise = grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn: hangingFetch,
    signal: externalController.signal
  });
  externalController.abort();
  await assert.rejects(abortPromise, (err) => {
    assert.equal(err.name, "AbortError");
    return true;
  });
});

test("Grimmory HTTP 200 HTML response produces friendly non-JSON error", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async () => makeResponse(200, "<!DOCTYPE html><html><body>Login Page</body></html>");

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn }),
    /doesn't look like a Grimmory server/i
  );
});

test("Grimmory 401 error mentions web login (not OPDS)", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(401, { error: "Unauthorized" });
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn }),
    /web login \(not your OPDS/i
  );
});

test("Grimmory falls back to paginated /api/v1/notebook when /export returns >= 50,000 entries", async () => {
  grimmory.clearTokenCache();
  const bigExport = Array.from({ length: 50000 }, (_, i) => ({
    id: i + 1,
    type: "HIGHLIGHT",
    bookId: 1,
    text: `Highlight ${i}`
  }));

  const paginatedUrls = [];
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, bigExport);
    }
    if (url.includes("/api/v1/notebook?page=")) {
      paginatedUrls.push(url);
      if (url.includes("page=0")) {
        return makeResponse(200, {
          content: [{ id: 101, type: "HIGHLIGHT", bookId: 1, text: "Page 0 entry" }],
          last: false
        });
      }
      if (url.includes("page=1")) {
        return makeResponse(200, {
          content: [{ id: 102, type: "NOTE", bookId: 1, note: "Page 1 note", text: "" }],
          last: true
        });
      }
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 1, metadata: { title: "Huge Book" } }]);
    }
    return makeResponse(404, {});
  };

  // page=0 returned last: false with 1 item (< PAGE_SIZE 500), so pagination must continue to page=1 and merge.
  const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.equal(paginatedUrls.length, 2);
  assert.ok(paginatedUrls[0].includes("/api/v1/notebook?page=0&size=500"));
  assert.ok(paginatedUrls[1].includes("/api/v1/notebook?page=1&size=500"));
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].syncId, "grimmory:HIGHLIGHT:101");
  assert.equal(payloads[0].entries[1].syncId, "grimmory:NOTE:102");
});

test("Grimmory optional grimmoryIncludeBookNotes fetches /api/v1/book-notes/book/{id}", async () => {
  grimmory.clearTokenCache();
  const noteCalls = [];
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 7, bookTitle: "Meditations", text: "Quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 7, metadata: { title: "Meditations", authors: ["Marcus Aurelius"] } }]);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [
        { id: 7, metadata: { title: "Meditations", authors: ["Marcus Aurelius"] } },
        { id: 8, metadata: { title: "Enchiridion", authors: ["Epictetus"] } }
      ]);
    }
    if (url.includes("/api/v1/book-notes/book/")) {
      noteCalls.push(url);
      if (url.endsWith("/book/7")) {
        return makeResponse(200, [{ id: 50, title: "Summary", content: "Core stoic ideas." }]);
      }
      if (url.endsWith("/book/8")) {
        return makeResponse(200, [{ id: 51, title: "Thoughts", note: "Short handbook." }]);
      }
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookNotes: true },
    fetchFn
  });

  assert.equal(noteCalls.length, 2);
  assert.equal(payloads.length, 2);

  const med = payloads.find((p) => p.book.title === "Meditations");
  const enc = payloads.find((p) => p.book.title === "Enchiridion");
  assert.ok(med);
  assert.ok(enc);
  assert.equal(med.entries.some((e) => e.syncId === "grimmory:BOOK_NOTE:50" && e.note === "Core stoic ideas."), true);
  assert.equal(enc.entries.some((e) => e.syncId === "grimmory:BOOK_NOTE:51" && e.note === "Short handbook."), true);
});

test("Grimmory rejects cross-origin redirect on login", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(
        200,
        { accessToken: "evil", refreshToken: "", expires: 3600 },
        { url: "https://evil.example.org/api/v1/auth/login" }
      );
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn }),
    /redirected sign-in to a different server/i
  );
});

test("Grimmory failed batch metadata sets hasFullMetadata false and leaves citation blank", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 42, bookTitle: "Fallback Title", text: "Quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(500, { error: "Internal Server Error" });
    }
    return makeResponse(404, {});
  };

  const warnings = [];
  const payloads = await grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn,
    logger: { warn: (...args) => warnings.push(args.join(" ")) }
  });

  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Fallback Title");
  assert.equal(payloads[0].book.hasFullMetadata, false);
  assert.equal(payloads[0].book.citation, "");
  assert.ok(warnings.length >= 1);
});

test("Grimmory passes redirect: error on login, refresh, and authFetch and surfaces friendly redirect error", async () => {
  grimmory.clearTokenCache();
  const seen = [];
  let exportAttempt = 0;

  const fetchFn = async (url, opts) => {
    seen.push({ url, redirect: opts && opts.redirect });
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok-1", refreshToken: "ref-1", expires: 3600 });
    }
    if (url.endsWith("/api/v1/auth/refresh")) {
      return makeResponse(200, { accessToken: "tok-2", refreshToken: "ref-2", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      exportAttempt++;
      if (exportAttempt === 1) return makeResponse(401, {});
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 1, bookTitle: "Book", text: "Quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 1, metadata: { title: "Book" } }]);
    }
    return makeResponse(404, {});
  };

  await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.ok(seen.length >= 4);
  for (const call of seen) {
    assert.equal(call.redirect, "error", `Expected redirect: "error" for ${call.url}`);
  }

  grimmory.clearTokenCache();
  const redirectThrowingFetch = async () => {
    throw new TypeError("Failed to fetch: redirect mode is set to error");
  };
  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: redirectThrowingFetch }),
    /unexpected redirect\. Check your server URL\./i
  );

  grimmory.clearTokenCache();
  const crossOriginAuthFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok-1", refreshToken: "", expires: 3600 });
    }
    return makeResponse(200, [], { url: "https://evil.example.org/api/v1/notebook/export" });
  };
  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: crossOriginAuthFetch }),
    /redirected .* to a different server/i
  );
});

test("Grimmory parseJsonSafe rethrows AbortError and keeps timeout active during body reading", async (t) => {
  grimmory.clearTokenCache();

  const abortingBodyFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return {
        ok: true,
        status: 200,
        url: "",
        async text() {
          const err = new Error("Body read aborted");
          err.name = "AbortError";
          throw err;
        }
      };
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: abortingBodyFetch }),
    (err) => {
      assert.equal(err.name, "AbortError");
      return true;
    }
  );

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hangingBodyFetch = async (url, opts) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return {
        ok: true,
        status: 200,
        url: "",
        async text() {
          return new Promise((_resolve, reject) => {
            if (opts && opts.signal) {
              opts.signal.addEventListener("abort", () => {
                const err = new Error("Body aborted by timeout");
                err.name = "AbortError";
                reject(err);
              });
            }
          });
        }
      };
    }
    return makeResponse(404, {});
  };

  const timeoutPromise = grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: hangingBodyFetch });
  t.mock.timers.tick(20001);
  await assert.rejects(timeoutPromise, /took too long to respond/i);
});

test("Grimmory grimmoryIncludeBookNotes falls back to top-level title for summary DTOs without metadata", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, []);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [{ id: 12, title: "Summary DTO Title" }]);
    }
    if (url.endsWith("/api/v1/book-notes/book/12")) {
      return makeResponse(200, [{ id: 77, title: "Overview", content: "Note on summary book." }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookNotes: true },
    fetchFn
  });

  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Summary DTO Title");
  assert.equal(payloads[0].book.hasFullMetadata, false);
  assert.equal(payloads[0].book.citation, "");
  assert.equal(payloads[0].book.externalUrl, "https://books.example.com/book/12");
  assert.equal(payloads[0].entries[0].syncId, "grimmory:BOOK_NOTE:77");
});

// ---------------------------------------------------------------------------
// LibbyAdapter tests
// ---------------------------------------------------------------------------

test("Libby parses version 1 nested readingJourney object and sorts by percent", async () => {
  const sample = JSON.stringify({
    version: 1,
    readingJourney: {
      title: {
        text: "Atomic Habits",
        titleId: "1234567",
        author: "James Clear",
        publisher: "Avery",
        isbn: "9780735211292",
        publishDate: "2018-10-16"
      },
      highlights: [
        { chapter: "Ch 5", percent: 0.45, quote: "Later highlight", timestamp: 1700000200000 },
        { chapter: "Ch 1", percent: 0.12, quote: "Earlier highlight", timestamp: 1700000100000 }
      ]
    }
  });

  const payloads = await libby.fetch({ fileName: "journey.json", fileText: sample });
  assert.equal(payloads.length, 1);
  const { book, entries } = payloads[0];
  assert.equal(book.externalBookId, "libby:book:1234567");
  assert.equal(book.title, "Atomic Habits");
  assert.deepEqual(book.authors, ["James Clear"]);
  assert.equal(book.publisher, "Avery");
  assert.equal(book.isbn, "9780735211292");
  assert.equal(book.year, "2018");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].text, "Earlier highlight");
  assert.equal(entries[0].locator, "Ch 1 (12%)");
  assert.equal(entries[0].chapter, "Ch 1");
  assert.equal(entries[1].text, "Later highlight");
  assert.equal(entries[1].locator, "Ch 5 (45%)");
  assert.equal(entries[1].chapter, "Ch 5");
});

test("Libby adding or editing a note on an existing highlight preserves the exact same syncId", async () => {
  const makeExport = (note) =>
    JSON.stringify({
      version: 1,
      readingJourney: {
        title: { text: "Meditations", titleId: "med-1", author: "Marcus Aurelius" },
        highlights: [
          {
            chapter: "Book IV",
            percent: 0.25,
            timestamp: 1700000000000,
            quote: "You have power over your mind.",
            ...(note !== undefined ? { note } : {})
          }
        ]
      }
    });

  const p0 = await libby.fetch({ fileName: "m.json", fileText: makeExport(undefined) });
  const p1 = await libby.fetch({ fileName: "m.json", fileText: makeExport("First thought") });
  const p2 = await libby.fetch({ fileName: "m.json", fileText: makeExport("Updated thought") });

  assert.equal(p0[0].entries[0].syncId, p1[0].entries[0].syncId);
  assert.equal(p1[0].entries[0].syncId, p2[0].entries[0].syncId);
  assert.notEqual(p1[0].entries[0].contentHash, p2[0].entries[0].contentHash);
});

test("Libby strips UTF-8 BOM in both JSON and CSV", async () => {
  const bomJson =
    "\uFEFF" +
    JSON.stringify({
      title: { text: "BOM JSON Book" },
      highlights: [{ chapter: "Ch 1", quote: "Hello BOM JSON." }]
    });
  const pJson = await libby.fetch({ fileName: "bom.json", fileText: bomJson });
  assert.equal(pJson.length, 1);
  assert.equal(pJson[0].book.title, "BOM JSON Book");

  const bomCsv = "\uFEFFTitle,Author,Chapter,Quote,Note\n\"BOM CSV Book\",\"Author\",\"Ch 1\",\"Quote text\",\"Note\"";
  const pCsv = await libby.fetch({ fileName: "bom.csv", fileText: bomCsv });
  assert.equal(pCsv.length, 1);
  assert.equal(pCsv[0].book.title, "BOM CSV Book");
});

test("Libby malformed .json returns a friendly JSON error", async () => {
  await assert.rejects(
    libby.fetch({ fileName: "broken.json", fileText: "not valid json at all" }),
    (err) => {
      assert.equal(
        err.message,
        "We couldn't read this file. Make sure it's the JSON or CSV Reading Data file exported from Libby."
      );
      return true;
    }
  );
});

test("Libby normalizes epoch-ms timestamp to ISO-8601", async () => {
  const tsMs = Date.UTC(2025, 0, 15, 12, 30, 0);
  const expectedIso = new Date(tsMs).toISOString();
  const sample = JSON.stringify({
    title: { text: "Time Book" },
    highlights: [{ chapter: "Ch 1", timestamp: tsMs, quote: "Epoch test" }]
  });

  const payloads = await libby.fetch({ fileName: "time.json", fileText: sample });
  assert.equal(payloads[0].entries[0].createdAt, expectedIso);
  assert.equal(payloads[0].entries[0].updatedAt, expectedIso);
});

test("Libby parses quoted CSV with embedded commas and newlines", async () => {
  const csv = [
    "Title,Author,Chapter,Quote,Note",
    '"Meditations","Marcus Aurelius","Book II","Line one, with comma\nLine two","My ""quoted"" note"'
  ].join("\n");

  const payloads = await libby.fetch({ fileName: "libby.csv", fileText: csv });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Meditations");
  assert.equal(payloads[0].entries[0].text, "Line one, with comma\nLine two");
  assert.equal(payloads[0].entries[0].note, 'My "quoted" note');
});

test("Libby flat-array JSON deduplicates entries and preserves metadata", async () => {
  const arr = JSON.stringify([
    {
      title: "Deep Work",
      titleId: "dw-99",
      author: "Cal Newport",
      publisher: "Grand Central",
      isbn: "9781455586691",
      year: "2016",
      chapter: "Rule #1",
      percent: 0.3,
      quote: "Focus is a superpower."
    },
    {
      title: "Deep Work",
      titleId: "dw-99",
      author: "Cal Newport",
      chapter: "Rule #1",
      percent: 0.3,
      quote: "Focus is a superpower."
    },
    {
      title: "Deep Work",
      titleId: "dw-99",
      chapter: "Rule #1",
      percent: 0.1,
      quote: "Early insight."
    }
  ]);

  const payloads = await libby.fetch({ fileName: "flat.json", fileText: arr });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.externalBookId, "libby:book:dw-99");
  assert.equal(payloads[0].book.title, "Deep Work");
  assert.deepEqual(payloads[0].book.authors, ["Cal Newport"]);
  assert.equal(payloads[0].book.publisher, "Grand Central");
  assert.equal(payloads[0].book.year, "2016");
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].text, "Early insight.");
  assert.equal(payloads[0].entries[1].text, "Focus is a superpower.");
});

test("Libby empty top-level arrays fall through to readingJourney arrays", async () => {
  const sample = JSON.stringify({
    version: 1,
    highlights: [],
    notes: [],
    bookmarks: [],
    entries: [],
    readingJourney: {
      title: { text: "Fallback Book", titleId: "fb-1" },
      highlights: [{ chapter: "Ch 2", percent: 0.2, quote: "Nested highlight" }],
      notes: [{ chapter: "Ch 3", percent: 0.3, note: "Nested note" }],
      bookmarks: [{ chapter: "Ch 4", percent: 0.4 }],
      entries: [{ chapter: "Ch 5", percent: 0.5, quote: "Nested entry" }]
    }
  });

  const payloadsDefault = await libby.fetch({ fileName: "empty-top.json", fileText: sample });
  assert.equal(payloadsDefault.length, 1);
  assert.equal(payloadsDefault[0].entries.length, 3);
  assert.equal(payloadsDefault[0].entries.some((e) => e.entryType === "BOOKMARK"), false);

  const payloads = await libby.fetch({
    fileName: "empty-top.json",
    fileText: sample,
    settings: { libbyIncludeBookmarks: true }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Fallback Book");
  assert.equal(payloads[0].entries.length, 4);
  assert.equal(payloads[0].entries[0].chapter, "Ch 2");
  assert.equal(payloads[0].entries[0].locator, "Ch 2 (20%)");
  assert.equal(payloads[0].entries[0].text, "Nested highlight");
  assert.equal(payloads[0].entries[1].note, "Nested note");
  assert.equal(payloads[0].entries[2].entryType, "BOOKMARK");
  assert.equal(payloads[0].entries[3].text, "Nested entry");
});

test("Libby parses top-level array of version 1 readingJourney wrappers", async () => {
  const sample = JSON.stringify([
    {
      version: 1,
      readingJourney: {
        title: { text: "First Book", titleId: "b-1", author: "Author One" },
        highlights: [{ chapter: "Intro", percent: 0.1, quote: "Quote one" }]
      }
    },
    {
      version: 1,
      readingJourney: {
        title: { text: "Second Book", titleId: "b-2", author: "Author Two" },
        highlights: [{ chapter: "Ch 1", percent: 0.5, quote: "Quote two" }]
      }
    }
  ]);

  const payloads = await libby.fetch({ fileName: "multi.json", fileText: sample });
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].book.externalBookId, "libby:book:b-1");
  assert.equal(payloads[0].book.title, "First Book");
  assert.equal(payloads[0].entries[0].chapter, "Intro");
  assert.equal(payloads[0].entries[0].locator, "Intro (10%)");
  assert.equal(payloads[1].book.externalBookId, "libby:book:b-2");
  assert.equal(payloads[1].book.title, "Second Book");
  assert.equal(payloads[1].entries[0].chapter, "Ch 1");
  assert.equal(payloads[1].entries[0].locator, "Ch 1 (50%)");
});

// ---------------------------------------------------------------------------
// Wave 1 regression tests: Libby & Grimmory
// ---------------------------------------------------------------------------

test("Libby CSV handles mid-field unquoted quotes cleanly and rejects unclosed trailing quote", async () => {
  const csv = [
    "Title,Author,Chapter,Quote,Note",
    'Tall Tales,Author One,Ch 1,He was 6" tall,First note',
    "Tall Tales,Author One,Ch 2,Second row quote,Second note"
  ].join("\n");

  const payloads = await libby.fetch({ fileName: "tall.csv", fileText: csv });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].text, 'He was 6" tall');
  assert.equal(payloads[0].entries[1].text, "Second row quote");

  const truncatedCsv = [
    "Title,Author,Chapter,Quote,Note",
    '"Tall Tales","Author One","Ch 1","Unclosed quote'
  ].join("\n");

  await assert.rejects(
    libby.fetch({ fileName: "truncated.csv", fileText: truncatedCsv }),
    (err) => {
      assert.equal(
        err.message,
        "This spreadsheet (CSV) file looks cut off or incomplete. Try exporting it from Libby again."
      );
      return true;
    }
  );
});

test("Libby buildLibbySyncId matches across epoch-ms and ISO timestamps", async () => {
  const tsMs = Date.UTC(2024, 5, 1, 8, 15, 30);
  const tsIso = new Date(tsMs).toISOString();

  const fromEpoch = JSON.stringify({
    version: 1,
    readingJourney: {
      title: { text: "Sync Match", titleId: "sm-1" },
      highlights: [{ chapter: "Ch 1", quote: "Consistent ID", timestamp: tsMs }]
    }
  });
  const fromIso = JSON.stringify({
    version: 1,
    readingJourney: {
      title: { text: "Sync Match", titleId: "sm-1" },
      highlights: [{ chapter: "Ch 1", quote: "Consistent ID", timestamp: tsIso }]
    }
  });

  const p1 = await libby.fetch({ fileName: "epoch.json", fileText: fromEpoch });
  const p2 = await libby.fetch({ fileName: "iso.json", fileText: fromIso });
  assert.equal(p1[0].entries[0].syncId, p2[0].entries[0].syncId);
});

test("Libby CSV respects includeBookmarks, deduplicates, and sorts by position", async () => {
  const csv = [
    "Title,Author,Type,Percent,Quote,Note",
    "Order Book,Author,HIGHLIGHT,75%,Later quote,",
    "Order Book,Author,BOOKMARK,50%,,",
    "Order Book,Author,HIGHLIGHT,10%,Earlier quote,",
    "Order Book,Author,HIGHLIGHT,10%,Earlier quote,"
  ].join("\n");

  const withBookmarks = await libby.fetch({
    fileName: "order.csv",
    fileText: csv,
    settings: { libbyIncludeBookmarks: true }
  });
  assert.equal(withBookmarks[0].entries.length, 3);
  assert.equal(withBookmarks[0].entries[0].text, "Earlier quote");
  assert.equal(withBookmarks[0].entries[1].entryType, "BOOKMARK");
  assert.equal(withBookmarks[0].entries[2].text, "Later quote");

  const withoutBookmarks = await libby.fetch({
    fileName: "order.csv",
    fileText: csv,
    settings: { libbyIncludeBookmarks: false }
  });
  assert.equal(withoutBookmarks[0].entries.length, 2);
  assert.equal(withoutBookmarks[0].entries[0].text, "Earlier quote");
  assert.equal(withoutBookmarks[0].entries[1].text, "Later quote");
});

test("Libby infers percent scale accurately for percent: 1", async () => {
  const scale100 = JSON.stringify({
    version: 1,
    readingJourney: {
      title: { text: "Scale 100", titleId: "s-100" },
      highlights: [
        { chapter: "Ch 1", percent: 1, quote: "One percent" },
        { chapter: "Ch 5", percent: 45, quote: "Forty-five percent" }
      ]
    }
  });
  const p100 = await libby.fetch({ fileName: "s100.json", fileText: scale100 });
  assert.equal(p100[0].entries[0].locator, "Ch 1 (1%)");
  assert.equal(p100[0].entries[1].locator, "Ch 5 (45%)");

  const onlyOne = JSON.stringify({
    version: 1,
    readingJourney: {
      title: { text: "Single One", titleId: "s-1" },
      highlights: [{ chapter: "Ch 1", percent: 1, quote: "Likely one percent" }]
    }
  });
  const pOnlyOne = await libby.fetch({ fileName: "s1.json", fileText: onlyOne });
  assert.equal(pOnlyOne[0].entries[0].locator, "Ch 1 (1%)");

  const scaleFraction = JSON.stringify({
    version: 1,
    readingJourney: {
      title: { text: "Scale Fraction", titleId: "s-frac" },
      highlights: [
        { chapter: "Ch 1", percent: 0.25, quote: "Quarter" },
        { chapter: "Ch 9", percent: 1, quote: "End" }
      ]
    }
  });
  const pFrac = await libby.fetch({ fileName: "sfrac.json", fileText: scaleFraction });
  assert.equal(pFrac[0].entries[0].locator, "Ch 1 (25%)");
  assert.equal(pFrac[0].entries[1].locator, "Ch 9 (100%)");
});

test("Grimmory /export unwraps { content: [...] } and throws friendly error on non-array JSON", async () => {
  grimmory.clearTokenCache();
  const contentFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, {
        content: [{ id: 10, type: "HIGHLIGHT", bookId: 3, bookTitle: "Wrapped Book", text: "Hello" }]
      });
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 3, metadata: { title: "Wrapped Book" } }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: contentFetch });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries[0].syncId, "grimmory:HIGHLIGHT:10");

  grimmory.clearTokenCache();
  const badExportFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, { unexpected: true });
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: badExportFetch }),
    /doesn't look like a Grimmory server/i
  );
});

test("Grimmory /export timeout falls back to paginated /api/v1/notebook, but external abort does not", async (t) => {
  grimmory.clearTokenCache();
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const calls = [];
  let markExportStarted;
  const exportStarted = new Promise((resolve) => {
    markExportStarted = resolve;
  });

  const slowExportFetch = async (url, opts) => {
    calls.push(url);
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      markExportStarted();
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    }
    if (url.includes("/api/v1/notebook?page=0")) {
      return makeResponse(200, {
        content: [{ id: 55, type: "HIGHLIGHT", bookId: 2, bookTitle: "Fallback Book", text: "Paged quote" }],
        last: true
      });
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 2, metadata: { title: "Fallback Book" } }]);
    }
    return makeResponse(404, {});
  };

  const fetchPromise = grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: slowExportFetch });
  await exportStarted;
  t.mock.timers.tick(20001);

  const payloads = await fetchPromise;
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries[0].syncId, "grimmory:HIGHLIGHT:55");
  assert.equal(calls.some((u) => u.includes("/api/v1/notebook?page=0")), true);

  // External abort must NOT fall back
  grimmory.clearTokenCache();
  const abortCalls = [];
  const externalController = new AbortController();
  let markAbortExportStarted;
  const abortExportStarted = new Promise((resolve) => {
    markAbortExportStarted = resolve;
  });
  const abortFetch = async (url, opts) => {
    abortCalls.push(url);
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      markAbortExportStarted();
      return new Promise((_resolve, reject) => {
        if (opts && opts.signal) {
          opts.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
      });
    }
    return makeResponse(404, {});
  };

  const abortPromise = grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn: abortFetch,
    signal: externalController.signal
  });
  await abortExportStarted;
  externalController.abort();
  await assert.rejects(abortPromise, (err) => err.name === "AbortError");
  assert.equal(abortCalls.some((u) => u.includes("/api/v1/notebook?page=0")), false);
});

test("Grimmory blocks non-loopback http:// unless allowInsecureHttp is true, while allowing loopback", async () => {
  grimmory.clearTokenCache();
  let fetchCalled = 0;
  const fetchFn = async (url) => {
    fetchCalled++;
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, []);
    }
    if (url.includes("/api/v1/notebook?page=0&size=1")) {
      return makeResponse(200, { content: [], totalElements: 0 });
    }
    if (url.endsWith("/api/v1/notebook/books")) {
      return makeResponse(200, []);
    }
    return makeResponse(404, {});
  };

  const remoteHttpSettings = {
    ...BASE_GRIMMORY_SETTINGS,
    grimmoryUrl: "http://books.example.com"
  };

  await assert.rejects(
    grimmory.fetch({ settings: remoteHttpSettings, fetchFn }),
    /Insecure http:\/\/ connection blocked/i
  );
  await assert.rejects(
    grimmory.testConnection({ settings: remoteHttpSettings, fetchFn }),
    /Insecure http:\/\/ connection blocked/i
  );
  assert.equal(fetchCalled, 0);

  // Explicit opt-in allows non-loopback http://
  const optInSettings = { ...remoteHttpSettings, allowInsecureHttp: true };
  await grimmory.fetch({ settings: optInSettings, fetchFn });
  const testRes = await grimmory.testConnection({ settings: optInSettings, fetchFn });
  assert.equal(testRes.insecureHttp, true);
  assert.ok(fetchCalled > 0);

  // Loopback http:// works without allowInsecureHttp
  for (const loopbackUrl of ["http://localhost:6060", "http://127.0.0.1:6060"]) {
    grimmory.clearTokenCache();
    const res = await grimmory.testConnection({
      settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryUrl: loopbackUrl },
      fetchFn
    });
    assert.equal(res.ok, true);
    assert.equal(res.insecureHttp, false);
  }
});

// ---------------------------------------------------------------------------
// Wave 1 review-gate P1 tests
// ---------------------------------------------------------------------------

test("Libby CSV keeps same-title books by different authors distinct and merges blank author when unambiguous", async () => {
  const csv = [
    "Title,Author,Chapter,Quote,Note",
    'From Here to Eternity,James Jones,Ch 1,Army novel highlight,',
    'From Here to Eternity,Caitlin Doughty,Ch 2,Funeral customs highlight,',
    'Lone Book,Author Solo,Ch 1,Named row quote,',
    'Lone Book,,Ch 2,Blank author quote,'
  ].join("\n");

  const payloads = await libby.fetch({ fileName: "same-title.csv", fileText: csv });
  assert.equal(payloads.length, 3);

  const jones = payloads.find((p) => p.book.authors.includes("James Jones"));
  const doughty = payloads.find((p) => p.book.authors.includes("Caitlin Doughty"));
  const solo = payloads.find((p) => p.book.authors.includes("Author Solo"));
  assert.ok(jones);
  assert.ok(doughty);
  assert.ok(solo);
  assert.notEqual(jones.book.externalBookId, doughty.book.externalBookId);
  assert.equal(jones.entries.length, 1);
  assert.equal(jones.entries[0].text, "Army novel highlight");
  assert.equal(doughty.entries.length, 1);
  assert.equal(doughty.entries[0].text, "Funeral customs highlight");
  assert.equal(solo.entries.length, 2);
});

test("Libby CSV keeps blank-author row separate when same title has multiple distinct authors", async () => {
  const csv = [
    "Title,Author,Chapter,Quote,Note",
    "From Here to Eternity,James Jones,Ch 1,Army novel highlight,",
    "From Here to Eternity,Caitlin Doughty,Ch 2,Funeral customs highlight,",
    "From Here to Eternity,,Ch 3,Ambiguous blank author quote,"
  ].join("\n");

  const payloads = await libby.fetch({ fileName: "ambiguous.csv", fileText: csv });
  assert.equal(payloads.length, 3);
  const blank = payloads.find((p) => p.book.authors.length === 0);
  assert.ok(blank);
  assert.equal(blank.entries.length, 1);
  assert.equal(blank.entries[0].text, "Ambiguous blank author quote");
});

test("Libby flat-array JSON without titleId keeps same-title books by different authors distinct", async () => {
  const arr = JSON.stringify([
    {
      title: "From Here to Eternity",
      author: "James Jones",
      chapter: "Ch 1",
      quote: "Army novel highlight"
    },
    {
      title: "From Here to Eternity",
      author: "Caitlin Doughty",
      chapter: "Ch 2",
      quote: "Funeral customs highlight"
    },
    {
      title: "Solo Title",
      chapter: "Ch 1",
      quote: "Blank author first"
    },
    {
      title: "Solo Title",
      author: "Single Author",
      chapter: "Ch 2",
      quote: "Named author second"
    }
  ]);

  const payloads = await libby.fetch({ fileName: "flat-same-title.json", fileText: arr });
  assert.equal(payloads.length, 3);

  const jones = payloads.find((p) => p.book.authors.includes("James Jones"));
  const doughty = payloads.find((p) => p.book.authors.includes("Caitlin Doughty"));
  const solo = payloads.find((p) => p.book.authors.includes("Single Author"));
  assert.ok(jones);
  assert.ok(doughty);
  assert.ok(solo);
  assert.notEqual(jones.book.externalBookId, doughty.book.externalBookId);
  assert.equal(jones.entries.length, 1);
  assert.equal(doughty.entries.length, 1);
  assert.equal(solo.entries.length, 2);
});

test("Libby exportGuide and unsupported JSON structure error use plain-English copy", async () => {
  assert.match(libby.exportGuide, /JSON \(or CSV\)/);
  await assert.rejects(
    libby.fetch({ fileName: "scalar.json", fileText: "123" }),
    (err) => {
      assert.equal(
        err.message,
        "This file doesn't look like a Libby Reading Journey export. Try exporting it again from Shelf → Book → Reading Journey → Actions → Export Reading Data."
      );
      return true;
    }
  );
});

test("Grimmory fetchPaginatedNotebookEntries throws NON_GRIMMORY_ERROR on unexpected JSON object and accepts items/entries", async () => {
  grimmory.clearTokenCache();
  const bigExport = Array.from({ length: 50000 }, (_, i) => ({
    id: i + 1,
    type: "HIGHLIGHT",
    bookId: 1,
    text: `Highlight ${i}`
  }));

  const badPageFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, bigExport);
    }
    if (url.includes("/api/v1/notebook?page=")) {
      return makeResponse(200, { unexpected: true });
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: badPageFetch }),
    /doesn't look like a Grimmory server/i
  );

  for (const field of ["items", "entries"]) {
    grimmory.clearTokenCache();
    const altPageFetch = async (url) => {
      if (url.endsWith("/api/v1/auth/login")) {
        return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
      }
      if (url.includes("/api/v1/notebook/export")) {
        return makeResponse(200, bigExport);
      }
      if (url.includes("/api/v1/notebook?page=0")) {
        return makeResponse(200, {
          [field]: [{ id: 201, type: "HIGHLIGHT", bookId: 1, text: `From ${field}` }],
          last: true
        });
      }
      if (url.includes("/api/v1/books/batch")) {
        return makeResponse(200, [{ id: 1, metadata: { title: "Alt Book" } }]);
      }
      return makeResponse(404, {});
    };

    const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: altPageFetch });
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].entries[0].text, `From ${field}`);
  }
});

test("Grimmory translates HTTP 404/503 without leaking API paths and uses plain-English network and HTTP guidance", async () => {
  grimmory.clearTokenCache();
  const notFoundFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    return makeResponse(404, { error: "Not found" });
  };
  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: notFoundFetch }),
    (err) => {
      assert.doesNotMatch(err.message, /\/api\/v1\//);
      assert.match(err.message, /check your server address/i);
      return true;
    }
  );

  grimmory.clearTokenCache();
  const serverErrFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    return makeResponse(503, { error: "Unavailable" });
  };
  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: serverErrFetch }),
    (err) => {
      assert.doesNotMatch(err.message, /\/api\/v1\//);
      assert.match(err.message, /temporarily having trouble/i);
      return true;
    }
  );

  grimmory.clearTokenCache();
  const offlineFetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(
    grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn: offlineFetch }),
    /internet, home network, or VPN\/Tailscale connection/i
  );

  grimmory.clearTokenCache();
  await assert.rejects(
    grimmory.fetch({
      settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryUrl: "http://books.example.com" },
      fetchFn: offlineFetch
    }),
    /enable 'Allow insecure HTTP connections' under Automatic Sync & Safety in Settings/i
  );
});

// ---------------------------------------------------------------------------
// Wave 2 contract & adapter tests
// ---------------------------------------------------------------------------

test("Grimmory exposes shortDescription, authType, declarative quickSetup, getSecurityWarnings, and password-free schema", () => {
  assert.equal(typeof grimmory.shortDescription, "string");
  assert.match(grimmory.shortDescription, /Booklore/i);
  assert.equal(grimmory.authType, "login-refresh");
  assert.ok(grimmory.quickSetup);
  assert.equal(grimmory.quickSetup.urlPlaceholder, "https://books.example.com");
  assert.equal(grimmory.quickSetup.usernamePlaceholder, "Your web login (not OPDS)");
  assert.equal(grimmory.quickSetup.defaultKeepSignedIn, true);
  assert.match(grimmory.quickSetup.trustNote, /password is never saved/i);
  assert.ok(Array.isArray(grimmory.quickSetup.fields));
  assert.deepEqual(
    grimmory.quickSetup.fields.map((f) => f.id),
    ["url", "username", "password"]
  );
  const pwField = grimmory.quickSetup.fields.find((f) => f.id === "password");
  assert.equal(pwField.type, "password");
  assert.equal(pwField.secret, true);
  assert.equal(pwField.required, true);

  assert.match(
    grimmory.getSecurityWarnings({ grimmoryEnabled: true, grimmoryUrl: "http://books.example.com" }),
    /unencrypted http:\/\//i
  );
  assert.match(
    grimmory.getSecurityWarnings({ grimmoryUrl: "http://books.example.com" }),
    /unencrypted http:\/\//i
  );
  assert.equal(
    grimmory.getSecurityWarnings({ grimmoryEnabled: false, grimmoryUrl: "http://books.example.com" }),
    ""
  );
  assert.equal(grimmory.getSecurityWarnings({ grimmoryUrl: "https://books.example.com" }), "");
  assert.equal(grimmory.getSecurityWarnings({ grimmoryUrl: "http://localhost:6060" }), "");

  const schema = grimmory.getSettingsSchema();
  const byKey = new Map(schema.map((s) => [s.key, s]));
  assert.equal(byKey.has("grimmoryPassword"), false);
  for (const entry of schema) {
    assert.doesNotMatch(String(entry.key || ""), /password/i);
  }
  assert.doesNotMatch(byKey.get("grimmoryUrl").description, /without trailing slash/i);
  assert.match(byKey.get("grimmoryUrl").description, /web address of your Grimmory library/i);
  assert.match(byKey.get("grimmoryUrl").description, /Library Server/i);
  assert.match(byKey.get("grimmoryUsername").description, /OPDS e-reader download login/i);
  assert.match(byKey.get("grimmoryUsername").description, /Library Server/i);
  assert.equal(byKey.get("grimmoryIncludeBookmarks").default, false);
});

test("Libby exposes shortDescription, defaults libbyIncludeBookmarks to false, and detects Libby files via canHandleFile", () => {
  assert.equal(typeof libby.shortDescription, "string");
  assert.match(libby.shortDescription, /library/i);

  const schema = libby.getSettingsSchema();
  const byKey = new Map(schema.map((s) => [s.key, s]));
  assert.equal(byKey.get("libbyIncludeBookmarks").default, false);

  assert.equal(
    libby.canHandleFile(
      "journey.json",
      JSON.stringify({ readingJourney: { title: { text: "Book", titleId: "1" }, highlights: [] } })
    ),
    true
  );
  assert.equal(
    libby.canHandleFile(
      "flat.json",
      JSON.stringify([{ title: "Book", titleId: "123", chapter: "Ch 1", quote: "Hi" }])
    ),
    true
  );
  assert.equal(
    libby.canHandleFile("export.csv", "Title,Author,Chapter,Quote,Note\nBook,Author,Ch 1,Hi,Note"),
    true
  );
  assert.equal(libby.canHandleFile("random.json", JSON.stringify({ hello: "world" })), false);
  assert.equal(libby.canHandleFile("random.csv", "foo,bar,baz\n1,2,3"), false);
  assert.equal(libby.canHandleFile("export.html", "<html><body>Libby</body></html>"), false);
  assert.equal(libby.canHandleFile("empty.json", "   "), false);
});

test("Libby uses plain-English errors for empty CSV, missing columns, and HTML exports", async () => {
  await assert.rejects(
    libby.fetch({ fileName: "empty.csv", fileText: "Title,Author,Quote,Note\n" }),
    (err) => {
      assert.equal(
        err.message,
        "This Libby spreadsheet file looks empty — there are no highlights or notes inside."
      );
      return true;
    }
  );
  await assert.rejects(
    libby.fetch({ fileName: "wrong.csv", fileText: "Title,Author,Rating\nDune,Herbert,5" }),
    (err) => {
      assert.equal(
        err.message,
        "We couldn't find highlight or note columns in this spreadsheet. Make sure you exported Reading Data from Libby."
      );
      return true;
    }
  );
  await assert.rejects(
    libby.fetch({ fileName: "export.html", fileText: "<html><body>Reading Journey</body></html>" }),
    (err) => {
      assert.equal(
        err.message,
        "Web page (HTML) exports from Libby aren't supported. Please choose JSON or CSV when exporting."
      );
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// Grimmory scalability & incremental cursor tests
// ---------------------------------------------------------------------------

test("Grimmory fetchBookMetadataMap chunks at BATCH_SIZE 100 and includes non-numeric string book IDs", async () => {
  grimmory.clearTokenCache();
  const batchUrls = [];
  const rawEntries = [];
  for (let i = 1; i <= 105; i++) {
    rawEntries.push({
      id: i,
      type: "HIGHLIGHT",
      bookId: `book-${i}`,
      bookTitle: `Title ${i}`,
      text: `Quote ${i}`
    });
  }
  rawEntries.push({
    id: 999,
    type: "HIGHLIGHT",
    bookId: "uuid-abc-123",
    bookTitle: "UUID Book",
    text: "Non-numeric quote"
  });

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, rawEntries);
    }
    if (url.includes("/api/v1/books/batch?ids=")) {
      batchUrls.push(url);
      const ids = url.split("ids=")[1].split(",").map(decodeURIComponent);
      return makeResponse(
        200,
        ids.map((id) => ({ id, metadata: { title: `Hydrated ${id}`, authors: ["Author"] } }))
      );
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.equal(batchUrls.length, 2);
  const firstBatchIds = batchUrls[0].split("ids=")[1].split(",").map(decodeURIComponent);
  const secondBatchIds = batchUrls[1].split("ids=")[1].split(",").map(decodeURIComponent);
  assert.equal(firstBatchIds.length, 100);
  assert.equal(secondBatchIds.length, 6);
  assert.equal(secondBatchIds.includes("uuid-abc-123"), true);

  const uuidPayload = payloads.find((p) => p.book.externalBookId === "grimmory:book:uuid-abc-123");
  assert.ok(uuidPayload);
  assert.equal(uuidPayload.book.title, "Hydrated uuid-abc-123");
  assert.equal(uuidPayload.book.hasFullMetadata, true);
});

test("Grimmory authFetch retries 429 honoring Retry-After and 503 transient errors, and respects AbortSignal during backoff", async (t) => {
  grimmory.clearTokenCache();
  let exportAttempts = 0;

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      exportAttempts++;
      if (exportAttempts === 1) {
        return makeResponse(429, { error: "Too Many Requests" }, { headers: { "Retry-After": "0" } });
      }
      if (exportAttempts === 2) {
        return makeResponse(503, { error: "Unavailable" }, { headers: { "Retry-After": "0" } });
      }
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 7, bookTitle: "Resilient Book", text: "Recovered quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 7, metadata: { title: "Resilient Book" } }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.equal(exportAttempts, 3);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries[0].text, "Recovered quote");

  // Retry-After honoring and AbortSignal cancellation during backoff wait
  grimmory.clearTokenCache();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let abortWaitAttempts = 0;
  const abortController = new AbortController();
  const slowRetryFetch = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      abortWaitAttempts++;
      // Retry-After: 10s (clamped to 5000ms internally)
      return makeResponse(429, { error: "Rate limited" }, { headers: { "Retry-After": "10" } });
    }
    return makeResponse(404, {});
  };

  const retryPromise = grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn: slowRetryFetch,
    signal: abortController.signal
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(abortWaitAttempts, 1);
  abortController.abort();
  await assert.rejects(retryPromise, (err) => {
    assert.equal(err.name, "AbortError");
    return true;
  });
  assert.equal(abortWaitAttempts, 1);
});

test("Grimmory grimmoryIncludeBookNotes paginates /api/v1/books and caps book-notes concurrency at 4", async () => {
  grimmory.clearTokenCache();
  const bookPages = [];
  let inFlightNotes = 0;
  let maxInFlightNotes = 0;
  const noteBookIds = [];

  const page0Books = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    metadata: { title: `Book ${i + 1}` }
  }));
  const page1Books = Array.from({ length: 5 }, (_, i) => ({
    id: i + 6,
    metadata: { title: `Book ${i + 6}` }
  }));

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, []);
    }
    if (url.includes("/api/v1/books?page=")) {
      bookPages.push(url);
      if (url.includes("page=0&size=100")) {
        return makeResponse(200, { content: page0Books, totalPages: 2, last: false });
      }
      if (url.includes("page=1&size=100")) {
        return makeResponse(200, { content: page1Books, totalPages: 2, last: true });
      }
    }
    if (url.includes("/api/v1/book-notes/book/")) {
      const id = url.split("/book-notes/book/")[1];
      noteBookIds.push(id);
      inFlightNotes++;
      if (inFlightNotes > maxInFlightNotes) maxInFlightNotes = inFlightNotes;
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlightNotes--;
      return makeResponse(200, [{ id: Number(id) * 10, title: "Note", content: `Body ${id}` }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookNotes: true },
    fetchFn
  });

  assert.equal(bookPages.length, 2);
  assert.ok(bookPages[0].includes("/api/v1/books?page=0&size=100"));
  assert.ok(bookPages[1].includes("/api/v1/books?page=1&size=100"));
  assert.equal(noteBookIds.length, 10);
  assert.ok(maxInFlightNotes >= 2 && maxInFlightNotes <= 4, `Expected concurrency 2..4, got ${maxInFlightNotes}`);
  assert.equal(payloads.length, 10);
});

test("Grimmory grimmoryShelfFilter keeps only books matching configured shelves or tags (case-insensitive)", async () => {
  grimmory.clearTokenCache();
  const schema = grimmory.getSettingsSchema();
  const shelfSetting = schema.find((s) => s.key === "grimmoryShelfFilter");
  assert.ok(shelfSetting);
  assert.equal(shelfSetting.type, "string");
  assert.equal(shelfSetting.default, "");

  const noteRequests = [];
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 10, bookTitle: "Keep Shelf", text: "Shelf quote" },
        { id: 2, type: "HIGHLIGHT", bookId: 20, bookTitle: "Keep Tag", text: "Tag quote" },
        { id: 3, type: "HIGHLIGHT", bookId: 30, bookTitle: "Drop Book", text: "Other quote" },
        { id: 4, type: "HIGHLIGHT", bookId: 40, bookTitle: "No Meta Book", text: "Missing meta quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [
        { id: 10, shelves: [{ name: "Core Favorites" }], metadata: { title: "Keep Shelf" } },
        { id: 20, metadata: { title: "Keep Tag", tags: ["Philosophy"] } },
        { id: 30, shelves: [{ name: "Fiction" }], metadata: { title: "Drop Book" } },
        { id: 40, metadata: { title: "No Meta Book" } }
      ]);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [
        { id: 10, shelves: [{ name: "Core Favorites" }], metadata: { title: "Keep Shelf" } },
        { id: 20, metadata: { title: "Keep Tag", tags: ["Philosophy"] } },
        { id: 30, shelves: [{ name: "Fiction" }], metadata: { title: "Drop Book" } }
      ]);
    }
    if (url.includes("/api/v1/book-notes/book/")) {
      noteRequests.push(url);
      return makeResponse(200, []);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings: {
      ...BASE_GRIMMORY_SETTINGS,
      grimmoryIncludeBookNotes: true,
      grimmoryShelfFilter: " favorites , philosophy "
    },
    fetchFn
  });

  assert.deepEqual(
    payloads.map((p) => p.book.title),
    ["Keep Shelf", "Keep Tag"]
  );
  assert.deepEqual(
    noteRequests.map((u) => u.split("/book-notes/book/")[1]).sort(),
    ["10", "20"]
  );
});

test("Grimmory incremental cursor returns envelope when returnEnvelope is true and stays array-compatible otherwise", async () => {
  grimmory.clearTokenCache();
  const entries = [
    {
      id: 1,
      type: "HIGHLIGHT",
      bookId: 7,
      bookTitle: "Old Book",
      text: "Old highlight",
      updatedAt: "2026-01-01T10:00:00.000Z"
    },
    {
      id: 2,
      type: "HIGHLIGHT",
      bookId: 8,
      bookTitle: "New Book",
      text: "New highlight",
      createdAt: "2026-02-15T12:30:00.000Z"
    },
    {
      id: 3,
      type: "NOTE",
      bookId: 8,
      bookTitle: "New Book",
      text: "",
      note: "Updated note",
      updatedAt: "2026-03-01T08:45:00.000Z"
    }
  ];

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, entries);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [
        { id: 7, metadata: { title: "Old Book" } },
        { id: 8, metadata: { title: "New Book" } }
      ]);
    }
    return makeResponse(404, {});
  };

  // Backwards-compatible plain array return when returnEnvelope is omitted
  const plainArray = await grimmory.fetch({ settings: BASE_GRIMMORY_SETTINGS, fetchFn });
  assert.equal(Array.isArray(plainArray), true);
  assert.equal(plainArray.length, 2);

  // Incremental envelope filters out older entries and reports latest timestamp as nextCursor
  const envelope = await grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn,
    returnEnvelope: true,
    since: "2026-02-01T00:00:00.000Z"
  });
  assert.equal(Array.isArray(envelope), false);
  assert.equal(envelope.nextCursor, "2026-03-01T08:45:00.000Z");
  assert.equal(envelope.payloads.length, 1);
  assert.equal(envelope.payloads[0].book.title, "New Book");
  assert.equal(envelope.payloads[0].entries.length, 2);

  // fullResync: true ignores since filtering while still returning envelope
  const fullEnvelope = await grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    fetchFn,
    returnEnvelope: true,
    since: "2026-02-01T00:00:00.000Z",
    fullResync: true
  });
  assert.equal(fullEnvelope.nextCursor, "2026-03-01T08:45:00.000Z");
  assert.equal(fullEnvelope.payloads.length, 2);
});

// ---------------------------------------------------------------------------
// Grimmory v0.3 auth contract & single-flight refresh mutex tests
// ---------------------------------------------------------------------------

test("Grimmory signIn returns session without password, normalizes URL, and enforces allowInsecureHttp", async () => {
  grimmory.clearTokenCache();
  let capturedUrl = "";
  let capturedBody = null;
  const fetchFn = async (url, opts) => {
    capturedUrl = url;
    capturedBody = JSON.parse(opts.body);
    return makeResponse(200, {
      accessToken: "acc-1",
      refreshToken: "ref-1",
      expires: 3600
    });
  };

  // Insecure HTTP blocked when allowInsecureHttp is not enabled
  const blocked = await grimmory.signIn({
    url: "http://books.example.com/",
    username: "reader",
    password: "secret",
    settings: { allowInsecureHttp: false },
    fetchFn
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Insecure http:\/\/ connection blocked/i);

  // Successful sign-in returns session without password
  const res = await grimmory.signIn({
    url: "books.example.com/",
    username: "  reader  ",
    password: "secret",
    settings: {},
    fetchFn
  });
  assert.equal(res.ok, true);
  assert.equal(capturedUrl, "https://books.example.com/api/v1/auth/login");
  assert.deepEqual(capturedBody, { username: "reader", password: "secret" });
  assert.equal("password" in res.session, false);
  assert.equal(res.session.baseUrl, "https://books.example.com");
  assert.equal(res.session.username, "reader");
  assert.equal(res.session.accessToken, "acc-1");
  assert.equal(res.session.refreshToken, "ref-1");
  assert.ok(res.session.expires > Date.now());
  assert.equal(res.info.baseUrl, "https://books.example.com");

  // Missing credentials return ok: false
  const missing = await grimmory.signIn({ url: "https://books.example.com", username: "reader", password: "", fetchFn });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /required/i);
});

test("Grimmory isConfigured accepts optional session object", () => {
  const settings = { grimmoryEnabled: true, grimmoryUrl: "https://books.example.com", grimmoryUsername: "reader" };
  assert.equal(grimmory.isConfigured(settings), false);
  assert.equal(grimmory.isConfigured(settings, { refreshToken: "ref-1" }), true);
  assert.equal(grimmory.isConfigured(settings, { accessToken: "acc-1" }), true);
  assert.equal(grimmory.isConfigured({ ...settings, grimmoryEnabled: false }, { refreshToken: "ref-1" }), false);
  assert.equal(grimmory.isConfigured({ ...settings, grimmoryUrl: "" }, { refreshToken: "ref-1" }), false);
  assert.equal(grimmory.isConfigured({ ...settings, grimmoryPassword: "legacy-pw" }), true);
});

test("Grimmory concurrent 401s across parallel book-notes share ONE refresh call and persist rotated token immediately", async () => {
  grimmory.clearTokenCache();
  let refreshCalls = 0;
  const persistedUpdates = [];
  const noteAuthHeaders = [];

  const session = {
    baseUrl: "https://books.example.com",
    username: "reader",
    accessToken: "stale-tok",
    refreshToken: "ref-1",
    expires: Date.now() + 3600 * 1000
  };

  const settings = {
    grimmoryEnabled: true,
    grimmoryUrl: "https://books.example.com",
    grimmoryUsername: "reader",
    grimmoryIncludeBookmarks: false,
    grimmoryIncludeBookNotes: true
  };

  const fetchFn = async (url, opts) => {
    const auth = (opts && opts.headers && opts.headers.Authorization) || "";
    if (url.endsWith("/api/v1/auth/refresh")) {
      refreshCalls++;
      const body = JSON.parse(opts.body);
      assert.equal(body.refreshToken, "ref-1");
      await new Promise((resolve) => setTimeout(resolve, 25));
      return makeResponse(200, {
        accessToken: "fresh-tok",
        refreshToken: "ref-2",
        expires: 3600
      });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, []);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [
        { id: 1, metadata: { title: "Book 1" } },
        { id: 2, metadata: { title: "Book 2" } },
        { id: 3, metadata: { title: "Book 3" } },
        { id: 4, metadata: { title: "Book 4" } }
      ]);
    }
    if (url.includes("/api/v1/book-notes/book/")) {
      noteAuthHeaders.push({ url, auth });
      if (auth === "Bearer stale-tok") {
        // Delay slightly so all 4 parallel requests are in flight with stale-tok together
        await new Promise((resolve) => setTimeout(resolve, 10));
        return makeResponse(401, { error: "Token expired" });
      }
      assert.equal(auth, "Bearer fresh-tok");
      const id = url.split("/book-notes/book/")[1];
      return makeResponse(200, [{ id: Number(id), title: "Note", content: `Body ${id}` }]);
    }
    return makeResponse(404, {});
  };

  const payloads = await grimmory.fetch({
    settings,
    session,
    onSessionUpdated: (next) => {
      persistedUpdates.push(next);
    },
    fetchFn
  });

  assert.equal(refreshCalls, 1, "Expected single-flight mutex to issue only ONE /api/v1/auth/refresh call");
  assert.equal(persistedUpdates.length, 1);
  assert.equal(persistedUpdates[0].accessToken, "fresh-tok");
  assert.equal(persistedUpdates[0].refreshToken, "ref-2");
  assert.equal("password" in persistedUpdates[0], false);
  assert.equal(payloads.length, 4);
  assert.equal(noteAuthHeaders.filter((c) => c.auth === "Bearer stale-tok").length, 4);
  assert.equal(noteAuthHeaders.filter((c) => c.auth === "Bearer fresh-tok").length, 4);
});

test("Grimmory throws SESSION_EXPIRED when refresh returns 401/403 and no legacy password is present", async () => {
  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/refresh")) {
      return makeResponse(401, { error: "Refresh token revoked" });
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({
      settings: {
        grimmoryEnabled: true,
        grimmoryUrl: "https://books.example.com",
        grimmoryUsername: "reader"
      },
      session: {
        baseUrl: "https://books.example.com",
        username: "reader",
        accessToken: "expired-tok",
        refreshToken: "revoked-ref",
        expires: Date.now() - 1000
      },
      fetchFn
    }),
    (err) => {
      assert.equal(err.code, "SESSION_EXPIRED");
      assert.match(err.message, /session expired/i);
      return true;
    }
  );
});

test("Grimmory testConnection does not destroy persisted refreshToken and persists rotated tokens", async () => {
  grimmory.clearTokenCache();
  let refreshCalls = 0;
  let storedSession = {
    baseUrl: "https://books.example.com",
    username: "reader",
    accessToken: "expired-tok",
    refreshToken: "ref-keep",
    expires: Date.now() - 5000
  };
  const settings = {
    grimmoryEnabled: true,
    grimmoryUrl: "https://books.example.com",
    grimmoryUsername: "reader"
  };

  const fetchFn = async (url, opts) => {
    if (url.endsWith("/api/v1/auth/refresh")) {
      refreshCalls++;
      const body = JSON.parse(opts.body);
      assert.equal(body.refreshToken, "ref-keep");
      return makeResponse(200, {
        accessToken: "fresh-test-tok",
        refreshToken: "ref-keep-2",
        expires: 3600
      });
    }
    assert.equal(opts.headers.Authorization, "Bearer fresh-test-tok");
    if (url.includes("/api/v1/notebook?page=0&size=1")) {
      return makeResponse(200, { content: [{ id: 1 }], totalElements: 10 });
    }
    if (url.endsWith("/api/v1/notebook/books")) {
      return makeResponse(200, [{ id: 1 }, { id: 2 }]);
    }
    return makeResponse(404, {});
  };

  const info = await grimmory.testConnection({
    settings,
    session: storedSession,
    onSessionUpdated: (next) => {
      storedSession = next;
    },
    fetchFn
  });

  assert.deepEqual(info, { ok: true, bookCount: 2, entryCount: 10, insecureHttp: false });
  assert.equal(refreshCalls, 1);
  assert.equal(storedSession.accessToken, "fresh-test-tok");
  assert.equal(storedSession.refreshToken, "ref-keep-2");

  // Second testConnection reuses refreshed session without wiping or re-refreshing
  const info2 = await grimmory.testConnection({
    settings,
    session: storedSession,
    onSessionUpdated: (next) => {
      storedSession = next;
    },
    fetchFn
  });
  assert.deepEqual(info2, { ok: true, bookCount: 2, entryCount: 10, insecureHttp: false });
  assert.equal(refreshCalls, 1);
  assert.equal(storedSession.refreshToken, "ref-keep-2");
});

test("Grimmory mid-sync 401 on /api/v1/book-notes/book/:id with failed refresh throws SESSION_EXPIRED", async () => {
  grimmory.clearTokenCache();
  let refreshCalled = false;
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/refresh")) {
      refreshCalled = true;
      return makeResponse(401, { error: "Refresh token revoked" });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 42, bookTitle: "Test Book", text: "Quote" }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 42, metadata: { title: "Test Book" } }]);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [{ id: 42, metadata: { title: "Test Book" } }]);
    }
    if (url.includes("/api/v1/book-notes/book/42")) {
      return makeResponse(401, { error: "Access token expired mid-sync" });
    }
    return makeResponse(404, {});
  };

  await assert.rejects(
    grimmory.fetch({
      settings: {
        grimmoryEnabled: true,
        grimmoryUrl: "https://books.example.com",
        grimmoryUsername: "reader",
        grimmoryIncludeBookNotes: true
      },
      session: {
        baseUrl: "https://books.example.com",
        username: "reader",
        accessToken: "mid-sync-stale-tok",
        refreshToken: "mid-sync-revoked-ref",
        expires: Date.now() + 3600 * 1000
      },
      fetchFn
    }),
    (err) => {
      assert.equal(err.code, "SESSION_EXPIRED");
      assert.equal(err.isAuthError, true);
      return true;
    }
  );
  assert.equal(refreshCalled, true);
});

test("Grimmory exposes adapter metadata, defaults grimmoryEnabled to false, and filters soft-deleted entries", async () => {
  assert.equal(grimmory.apiVersionTested, "v1");
  assert.equal(grimmory.stability, "beta");
  assert.equal(grimmory.lastVerified, "2026-12-26");

  const schema = grimmory.getSettingsSchema();
  const enabledItem = schema.find((item) => item.key === "grimmoryEnabled");
  assert.ok(enabledItem);
  assert.equal(enabledItem.default, false);

  grimmory.clearTokenCache();
  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, [
        { id: 1, type: "HIGHLIGHT", bookId: 10, bookTitle: "Keep Book", text: "Visible highlight" },
        { id: 2, type: "HIGHLIGHT", bookId: 10, bookTitle: "Keep Book", text: "Soft deleted flag", deleted: true },
        {
          id: 3,
          type: "NOTE",
          bookId: 10,
          bookTitle: "Keep Book",
          text: "Soft deleted timestamp",
          note: "Deleted note",
          deletedAt: "2026-01-01T00:00:00Z"
        }
      ]);
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 10, metadata: { title: "Keep Book" } }]);
    }
    if (url.includes("/api/v1/books?page=0&size=100")) {
      return makeResponse(200, [{ id: 10, metadata: { title: "Keep Book" } }]);
    }
    if (url.endsWith("/api/v1/book-notes/book/10")) {
      return makeResponse(200, [
        { id: 100, title: "Live", content: "Active book note" },
        { id: 101, title: "Gone", content: "Deleted flag note", deleted: true },
        { id: 102, title: "GoneAt", content: "DeletedAt note", deletedAt: "2026-01-02T00:00:00Z" }
      ]);
    }
    return makeResponse(404, {});
  };

  const env = await grimmory.fetch({
    settings: { ...BASE_GRIMMORY_SETTINGS, grimmoryIncludeBookNotes: true },
    returnEnvelope: true,
    fetchFn
  });

  assert.equal(env.payloads.length, 1);
  const syncIds = env.payloads[0].entries.map((e) => e.syncId);
  assert.deepEqual(syncIds, ["grimmory:HIGHLIGHT:1", "grimmory:BOOK_NOTE:100"]);
  assert.deepEqual(env.warnings, []);
});

test("Grimmory warns and includes warnings array in envelope on MAX_PAGES truncation", async () => {
  grimmory.clearTokenCache();
  const bigExport = Array.from({ length: 50000 }, (_, i) => ({
    id: i + 1,
    type: "HIGHLIGHT",
    bookId: 1,
    text: `H${i}`
  }));
  const warnLogs = [];
  let pageCalls = 0;

  const fetchFn = async (url) => {
    if (url.endsWith("/api/v1/auth/login")) {
      return makeResponse(200, { accessToken: "tok", refreshToken: "", expires: 3600 });
    }
    if (url.includes("/api/v1/notebook/export")) {
      return makeResponse(200, bigExport);
    }
    if (url.includes("/api/v1/notebook?page=")) {
      pageCalls++;
      return makeResponse(200, {
        content: [{ id: pageCalls, type: "HIGHLIGHT", bookId: 1, text: `Page ${pageCalls}` }],
        last: false
      });
    }
    if (url.includes("/api/v1/books/batch")) {
      return makeResponse(200, [{ id: 1, metadata: { title: "Huge Book" } }]);
    }
    return makeResponse(404, {});
  };

  const env = await grimmory.fetch({
    settings: BASE_GRIMMORY_SETTINGS,
    returnEnvelope: true,
    logger: { warn: (...args) => warnLogs.push(args.join(" ")) },
    fetchFn
  });

  assert.equal(pageCalls, 500);
  assert.ok(Array.isArray(env.warnings) && env.warnings.length >= 1);
  assert.match(env.warnings[0], /maximum page limit/i);
  assert.ok(warnLogs.some((m) => /maximum page limit/i.test(m)));
});
