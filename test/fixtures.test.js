import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import formatter from "../src/formatter.js";
import registry from "../src/adapters/registry.js";
import kindle from "../src/adapters/kindle.js";
import koreader from "../src/adapters/koreader.js";
import kobo from "../src/adapters/kobo.js";
import readest from "../src/adapters/readest.js";
import moonreader from "../src/adapters/moonreader.js";
import libby from "../src/adapters/libby.js";
import genericJson from "../src/adapters/generic-json.js";
import readwiseCsv from "../src/adapters/readwise-csv.js";
import readwise from "../src/adapters/readwise.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "fixtures");

// Import order mirrors src/entry.js (readwise-csv strictly last)
const ALL_FILE_ADAPTERS = [
  kindle,
  koreader,
  kobo,
  readest,
  moonreader,
  libby,
  genericJson,
  readwiseCsv
];

const ADAPTER_BY_ID = new Map(ALL_FILE_ADAPTERS.map((a) => [a.id, a]));

const FILE_FIXTURES = [
  { relPath: "kindle/my-clippings.txt", adapterId: "kindle", fileName: "My Clippings.txt" },
  { relPath: "kindle/notebook.html", adapterId: "kindle", fileName: "notebook.html" },
  { relPath: "kindle/export.csv", adapterId: "kindle", fileName: "export.csv" },
  { relPath: "koreader/export.json", adapterId: "koreader", fileName: "export.json" },
  { relPath: "koreader/meditations.sdr.lua", adapterId: "koreader", fileName: "meditations.sdr.lua" },
  { relPath: "kobo/sample.annot", adapterId: "kobo", fileName: "sample.annot" },
  { relPath: "kobo/calibre.json", adapterId: "kobo", fileName: "calibre.json" },
  { relPath: "readest/export.json", adapterId: "readest", fileName: "export.json" },
  { relPath: "readest/export.md", adapterId: "readest", fileName: "export.md" },
  { relPath: "moonreader/sample.mrexpt", adapterId: "moonreader", fileName: "sample.mrexpt" },
  { relPath: "libby/reading-journey.json", adapterId: "libby", fileName: "reading-journey.json" },
  { relPath: "libby/reading-journey.csv", adapterId: "libby", fileName: "reading-journey.csv" },
  { relPath: "readwise-csv/export.csv", adapterId: "readwise-csv", fileName: "export.csv" },
  { relPath: "generic-json/reading-sync-v1.json", adapterId: "generic-json", fileName: "reading-sync-v1.json" },
  { relPath: "generic-json/w3c-annotations.jsonld", adapterId: "generic-json", fileName: "w3c-annotations.jsonld" }
];

function readFixture(relPath) {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath), "utf8");
}

function assertNormalizedPayloads(payloads, contextLabel) {
  assert.ok(Array.isArray(payloads), `${contextLabel}: payloads must be an array`);
  assert.ok(payloads.length > 0, `${contextLabel}: expected at least one book payload`);

  const validTypes = new Set(["HIGHLIGHT", "NOTE", "BOOKMARK"]);
  for (const payload of payloads) {
    assert.ok(payload && typeof payload === "object", `${contextLabel}: payload must be object`);
    const { book, entries } = payload;
    assert.ok(book && typeof book === "object", `${contextLabel}: book must be object`);
    assert.equal(typeof book.sourceId, "string");
    assert.ok(book.sourceId.length > 0, `${contextLabel}: book.sourceId required`);
    assert.equal(typeof book.externalBookId, "string");
    assert.ok(book.externalBookId.length > 0, `${contextLabel}: book.externalBookId required`);
    assert.equal(typeof book.title, "string");
    assert.ok(book.title.length > 0, `${contextLabel}: book.title required`);
    assert.equal(/[\x00-\x1f\x7f]/.test(book.title), false, `${contextLabel}: control char in title`);
    assert.ok(Array.isArray(book.authors), `${contextLabel}: book.authors must be array`);

    assert.ok(Array.isArray(entries) && entries.length > 0, `${contextLabel}: entries required`);
    const seenSyncIds = new Set();
    for (const entry of entries) {
      assert.equal(typeof entry.syncId, "string");
      assert.ok(entry.syncId.length > 0, `${contextLabel}: entry.syncId required`);
      assert.equal(seenSyncIds.has(entry.syncId), false, `${contextLabel}: duplicate syncId ${entry.syncId}`);
      seenSyncIds.add(entry.syncId);

      assert.equal(typeof entry.sourceId, "string");
      assert.ok(entry.sourceId.length > 0, `${contextLabel}: entry.sourceId required`);
      assert.ok(validTypes.has(entry.entryType), `${contextLabel}: unexpected entryType ${entry.entryType}`);
      assert.equal(typeof entry.contentHash, "string");
      assert.ok(entry.contentHash.length > 0, `${contextLabel}: entry.contentHash required`);

      // Format check for both supported quote styles
      for (const quoteStyle of ["blockquote", "quote-tag"]) {
        const formatted = formatter.formatEntryBlocks(entry, {
          quoteStyle,
          sourceTitle: book.title
        });
        assert.equal(typeof formatted.parentText, "string");
        assert.ok(formatted.parentText.length > 0, `${contextLabel}: empty formatted parentText (${quoteStyle})`);
        if (formatted.childText != null) {
          assert.equal(typeof formatted.childText, "string");
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// File adapter metadata & secret-free schema invariant
// ---------------------------------------------------------------------------

test("all 8 file adapters expose complete v0.3.0 metadata and zero secret settings", () => {
  const expected = {
    kindle: { apiVersionTested: "My Clippings / Notebook HTML / CSV", stability: "stable" },
    koreader: { apiVersionTested: "JSON Export / Lua sdr", stability: "stable" },
    kobo: { apiVersionTested: ".annot / JSON / CSV / TXT", stability: "beta" },
    readest: { apiVersionTested: "JSON / Markdown export", stability: "stable" },
    moonreader: { apiVersionTested: ".mrexpt / TXT", stability: "stable" },
    libby: { apiVersionTested: "Reading Journey JSON / CSV", stability: "beta" },
    "generic-json": { apiVersionTested: "ReadingSync v1 / W3C Web Annotation JSON-LD", stability: "stable" },
    "readwise-csv": { apiVersionTested: "Readwise CSV / generic CSV", stability: "stable" }
  };

  for (const adapter of ALL_FILE_ADAPTERS) {
    assert.equal(registry.getAdapter(adapter.id), adapter);
    assert.equal(adapter.kind, "file");
    assert.equal(adapter.apiVersionTested, expected[adapter.id].apiVersionTested);
    assert.equal(adapter.stability, expected[adapter.id].stability);
    assert.equal(adapter.lastVerified, "2026-12-26");
    assert.equal(adapter.isConfigured({}), true);

    const schema = adapter.getSettingsSchema();
    for (const field of schema) {
      assert.doesNotMatch(
        `${field.key} ${field.title || ""}`,
        /password|secret|apikey|api_key|token/i,
        `${adapter.id} schema must not contain secret fields`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// Real-world fixture auto-detect routing, parsing, normalization & formatting
// ---------------------------------------------------------------------------

for (const fx of FILE_FIXTURES) {
  test(`fixture ${fx.relPath} routes exclusively to ${fx.adapterId} and normalizes cleanly`, async () => {
    const fileText = readFixture(fx.relPath);
    const claimedBy = ALL_FILE_ADAPTERS.filter((a) => a.canHandleFile(fx.fileName, fileText)).map(
      (a) => a.id
    );

    assert.equal(
      claimedBy.includes(fx.adapterId),
      true,
      `Expected ${fx.adapterId} to claim ${fx.relPath} (claimed by: ${claimedBy.join(", ") || "none"})`
    );

    // Note: readwise-csv is intentionally registered last as a universal CSV fallback,
    // so only non-readwise-csv fixtures may optionally also match readwise-csv if it has generic CSV columns.
    // Every other adapter must NOT hijack another adapter's fixture.
    const hijackers = claimedBy.filter((id) => id !== fx.adapterId && id !== "readwise-csv");
    assert.deepEqual(
      hijackers,
      [],
      `Unexpected adapter(s) hijacked ${fx.relPath}: ${hijackers.join(", ")}`
    );

    // First auto-detect match in registry order must be the intended adapter
    assert.equal(
      claimedBy[0],
      fx.adapterId,
      `First-match auto-detect for ${fx.relPath} picked ${claimedBy[0]} instead of ${fx.adapterId}`
    );

    const target = ADAPTER_BY_ID.get(fx.adapterId);
    const payloads = await target.fetch({ fileName: fx.fileName, fileText, settings: {} });
    assertNormalizedPayloads(payloads, fx.relPath);

    // Deterministic syncIds on re-parse
    const payloadsSecond = await target.fetch({ fileName: fx.fileName, fileText, settings: {} });
    const ids1 = payloads.flatMap((p) => p.entries.map((e) => e.syncId));
    const ids2 = payloadsSecond.flatMap((p) => p.entries.map((e) => e.syncId));
    assert.deepEqual(ids2, ids1, `${fx.relPath}: syncIds must be deterministic`);
  });
}

// ---------------------------------------------------------------------------
// Fixture-specific semantic assertions
// ---------------------------------------------------------------------------

test("fixture kindle/my-clippings.txt includes BOM+CRLF, multi-line highlight, paired note, bookmark toggle, and skips clipping limit notice", async () => {
  const raw = readFixture("kindle/my-clippings.txt");
  assert.equal(raw.startsWith("\uFEFF"), true);
  assert.equal(raw.includes("\r\n"), true);

  const withoutBm = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: raw,
    settings: { kindleIncludeBookmarks: false }
  });
  assert.equal(withoutBm.length, 1);
  assert.equal(withoutBm[0].book.title, "Atomic Habits");
  assert.equal(withoutBm[0].entries.length, 1);
  assert.equal(
    withoutBm[0].entries[0].text,
    "You do not rise to the level of your goals.\nYou fall to the level of your systems."
  );
  assert.equal(withoutBm[0].entries[0].note, "Focus on refining the daily system.");

  const withBm = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: raw,
    settings: { kindleIncludeBookmarks: true }
  });
  assert.equal(withBm[0].entries.length, 2);
  assert.equal(withBm[0].entries[1].entryType, "BOOKMARK");
});

test("fixture readest/export.json strips commentless excerpt where note === text", async () => {
  const raw = readFixture("readest/export.json");
  const payloads = await readest.fetch({ fileName: "export.json", fileText: raw });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries[0].note, "");
  assert.equal(payloads[0].entries[1].note, "Illusory truth effect.");
});

test("fixture readwise-csv/export.csv preserves BOM+CRLF quoted commas and embedded newlines", async () => {
  const raw = readFixture("readwise-csv/export.csv");
  assert.equal(raw.startsWith("\uFEFF"), true);
  assert.equal(raw.includes("\r\n"), true);

  const payloads = await readwiseCsv.fetch({ fileName: "export.csv", fileText: raw });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(
    payloads[0].entries[0].text,
    'Simplicity is about subtracting the obvious,\nand adding the "meaningful".'
  );
  assert.equal(payloads[0].entries[1].text, "Reduce, organize, and time-save.");
});

test("generic-json handles all Normalized Reading Sync v1 shapes and W3C Web Annotation shapes", async () => {
  // 1. { schemaVersion: 1, payloads }
  const v1Raw = readFixture("generic-json/reading-sync-v1.json");
  const v1Payloads = await genericJson.fetch({
    fileName: "reading-sync-v1.json",
    fileText: v1Raw,
    settings: { genericJsonIncludeBookmarks: false }
  });
  assert.equal(v1Payloads.length, 1);
  assert.equal(v1Payloads[0].book.sourceId, "custom-reader");
  assert.equal(v1Payloads[0].entries.length, 2);
  assert.equal(v1Payloads[0].entries[0].syncId, "custom-reader:HIGHLIGHT:ddia-1");

  const v1WithBm = await genericJson.fetch({
    fileName: "reading-sync-v1.json",
    fileText: v1Raw,
    settings: { genericJsonIncludeBookmarks: true }
  });
  assert.equal(v1WithBm[0].entries.length, 3);
  assert.equal(v1WithBm[0].entries[2].entryType, "BOOKMARK");

  // 2. { payloads } (no schemaVersion)
  const noVerJson = JSON.stringify({ payloads: JSON.parse(v1Raw).payloads });
  assert.equal(genericJson.canHandleFile("drop.json", noVerJson), true);
  assert.equal((await genericJson.fetch({ fileName: "drop.json", fileText: noVerJson })).length, 1);

  // 3. { book, entries } single payload
  const singlePayload = JSON.stringify({
    book: { title: "Single Drop Book", authors: ["Jane Doe"] },
    entries: [{ entryType: "HIGHLIGHT", text: "Single quote.", chapter: "Ch 1", locator: "p. 5" }]
  });
  assert.equal(genericJson.canHandleFile("single.json", singlePayload), true);
  // Ensure KOReader does NOT hijack { book, entries } even when entry has `chapter`
  assert.equal(koreader.canHandleFile("single.json", singlePayload), false);
  const singleResult = await genericJson.fetch({ fileName: "single.json", fileText: singlePayload });
  assert.equal(singleResult.length, 1);
  assert.equal(singleResult[0].book.title, "Single Drop Book");
  assert.match(singleResult[0].entries[0].syncId, /^generic-json:HIGHLIGHT:/);

  // 4. W3C Web Annotation AnnotationPage (fixture)
  const w3cRaw = readFixture("generic-json/w3c-annotations.jsonld");
  const w3cPayloads = await genericJson.fetch({
    fileName: "w3c-annotations.jsonld",
    fileText: w3cRaw,
    settings: { genericJsonIncludeBookmarks: false }
  });
  assert.equal(w3cPayloads.length, 1);
  assert.equal(w3cPayloads[0].book.title, "The Design of Everyday Things");
  assert.deepEqual(w3cPayloads[0].book.authors, ["Don Norman"]);
  assert.equal(w3cPayloads[0].entries.length, 2);
  // Quote extracted from refinedBy TextQuoteSelector; tagging body skipped
  assert.match(w3cPayloads[0].entries[0].text, /^Good design is actually a lot harder/);
  assert.equal(
    w3cPayloads[0].entries[0].note,
    "Good error messages tell you what happened and how to recover."
  );
  assert.equal(
    w3cPayloads[0].entries[0].locator,
    "Chapter 1: The Psychopathology of Everyday Things · p. 14"
  );
  assert.equal(w3cPayloads[0].entries[0].createdAt, "2026-02-01T12:00:00Z");
  assert.equal(w3cPayloads[0].entries[0].updatedAt, "2026-02-01T12:15:00Z");
  // bodyValue note extracted
  assert.equal(
    w3cPayloads[0].entries[1].note,
    "Apply signifiers and affordances directly to the import drop zone."
  );

  // 5. W3C Web Annotation single Annotation & AnnotationCollection
  const singleAnn = JSON.stringify({
    "@context": "http://www.w3.org/ns/anno.jsonld",
    id: "https://books.example.com/anno/single-1",
    type: "Annotation",
    created: "2026-03-01T00:00:00Z",
    body: "Thoughtful note.",
    target: {
      source: "https://books.example.com/books/my-essay",
      selector: { type: "TextQuoteSelector", exact: "Exact selected sentence." }
    }
  });
  assert.equal(genericJson.canHandleFile("single.jsonld", singleAnn), true);
  const singleAnnRes = await genericJson.fetch({ fileName: "single.jsonld", fileText: singleAnn });
  assert.equal(singleAnnRes.length, 1);
  assert.equal(singleAnnRes[0].book.title, "my essay");
  assert.equal(singleAnnRes[0].entries[0].text, "Exact selected sentence.");
  assert.equal(singleAnnRes[0].entries[0].note, "Thoughtful note.");

  const collectionAnn = JSON.stringify({
    "@context": "http://www.w3.org/ns/anno.jsonld",
    type: "AnnotationCollection",
    label: "Collected Essays",
    first: {
      type: "AnnotationPage",
      items: [JSON.parse(singleAnn)]
    }
  });
  assert.equal(genericJson.canHandleFile("collection.jsonld", collectionAnn), true);
  const collRes = await genericJson.fetch({ fileName: "collection.jsonld", fileText: collectionAnn });
  assert.equal(collRes.length, 1);
  assert.equal(collRes[0].entries[0].text, "Exact selected sentence.");
});

test("generic-json rejects unsupported schema versions and never hijacks other adapter JSON exports", () => {
  const foreignFixtures = [
    ["koreader/export.json", "export.json"],
    ["kobo/calibre.json", "calibre.json"],
    ["readest/export.json", "export.json"],
    ["libby/reading-journey.json", "reading-journey.json"],
    ["grimmory/notebook-export.json", "notebook-export.json"]
  ];
  for (const [relPath, fileName] of foreignFixtures) {
    assert.equal(
      genericJson.canHandleFile(fileName, readFixture(relPath)),
      false,
      `generic-json must not hijack ${relPath}`
    );
  }

  assert.throws(
    () => genericJson.parseJson(JSON.stringify({ schemaVersion: 99, payloads: [] }), "future.json"),
    /unsupported schema version 99/i
  );
});

test("fixture grimmory/notebook-export.json is valid sanitized JSON and ignored by file adapters", () => {
  const raw = readFixture("grimmory/notebook-export.json");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.server, "https://books.example.com");
  assert.ok(Array.isArray(parsed.content) && parsed.content.length >= 2);
  assert.equal(parsed.content[0].bookTitle, "A Philosophy of Software Design");

  for (const adapter of ALL_FILE_ADAPTERS) {
    assert.equal(
      adapter.canHandleFile("notebook-export.json", raw),
      false,
      `${adapter.id} must not falsely claim grimmory/notebook-export.json`
    );
  }
});

// ---------------------------------------------------------------------------
// Parser fuzz / resilience suite across ALL 8 file adapters
// ---------------------------------------------------------------------------

test("parser fuzz/resilience suite: zero unexpected crashes across all file adapters", async () => {
  const fuzzInputs = [
    { label: "empty", fileText: "" },
    { label: "whitespace", fileText: "   \t\r\n  " },
    { label: "bom-only", fileText: "\uFEFF" },
    { label: "binary-garbage", fileText: "\x00\x01\x02\xff\xfe\x80\x99PNG\r\n\x1a\n\x00\x00\x00\rIHDR" },
    { label: "truncated-json", fileText: '{"title":"Cut Off","entries":[{"text":"hel' },
    { label: "truncated-json-array", fileText: '[{"highlights":[]}, null, "oops", 42' },
    { label: "null-in-books-array", fileText: '{"books":[null,"bad",{"highlights":[]}]}' },
    { label: "truncated-xml", fileText: '<?xml version="1.0"?><annotationSet><publication><dc:title>Cut' },
    { label: "truncated-lua", fileText: 'return { ["doc_props"] = { ["title"] = "Cut Off"' },
    { label: "truncated-csv", fileText: 'Title,Author,Highlight\n"Unclosed quote,Jane,"Still open' },
    { label: "deep-lua", fileText: "return " + "{".repeat(100) + "}".repeat(100) },
    { label: "deep-json", fileText: '{"a":'.repeat(200) + "1" + "}".repeat(200) },
    { label: "control-chars", fileText: "\x00\x07\x08\x0b\x0c\x1b\x1f\x7fTitle\x00Body\x01" },
    { label: "proto-pollution-json", fileText: '{"__proto__":{"polluted":true},"schemaVersion":1,"payloads":[]}' },
    { label: "proto-pollution-lua", fileText: 'return { ["__proto__"] = { polluted = true }, ["doc_props"] = { title = "X" } }' },
    { label: "primitive-json-null", fileText: "null" },
    { label: "primitive-json-string", fileText: '"just a string"' }
  ];

  const extensions = {
    kindle: ["clippings.txt", "notebook.html", "export.csv"],
    koreader: ["export.json", "metadata.epub.lua"],
    kobo: ["sample.annot", "calibre.json", "kobo.csv", "kobo.txt"],
    readest: ["export.json", "export.md"],
    moonreader: ["sample.mrexpt", "moon.txt"],
    libby: ["journey.json", "journey.csv"],
    "generic-json": ["reading-sync.json", "annotations.jsonld"],
    "readwise-csv": ["export.csv"]
  };

  for (const adapter of ALL_FILE_ADAPTERS) {
    for (const fileName of extensions[adapter.id]) {
      for (const fuzz of fuzzInputs) {
        const ctxLabel = `${adapter.id}(${fileName})[${fuzz.label}]`;

        // canHandleFile must NEVER throw and must return boolean
        const handled = adapter.canHandleFile(fileName, fuzz.fileText);
        assert.equal(typeof handled, "boolean", `${ctxLabel}: canHandleFile must return boolean`);

        // fetch must either resolve to an Array or throw a friendly Error
        try {
          const result = await adapter.fetch({ fileName, fileText: fuzz.fileText, settings: {} });
          assert.ok(Array.isArray(result), `${ctxLabel}: fetch must return array`);
        } catch (err) {
          assert.ok(err instanceof Error, `${ctxLabel}: thrown value must be Error`);
          assert.equal(
            err instanceof TypeError || err instanceof ReferenceError || err instanceof SyntaxError,
            false,
            `${ctxLabel}: unexpected crash error ${err.name}: ${err.message}`
          );
          assert.ok(err.message.trim().length > 0, `${ctxLabel}: error message must be non-empty`);
        }
      }
    }
  }

  // Ensure prototype was never polluted by any fuzz input
  assert.equal(({}).polluted, undefined);
});

test("generic-json matches docs/architecture.md schemas: book.url, target.meta, and top-level W3C Annotation array", async () => {
  const genericJson = (await import("../src/adapters/generic-json.js")).default;

  // 1. Normalized JSON v1 with book.url alias
  const v1Text = JSON.stringify({
    schemaVersion: 1,
    payloads: [
      {
        book: {
          sourceId: "custom-fetcher",
          externalBookId: "isbn:9780140449334",
          title: "Meditations",
          authors: ["Marcus Aurelius"],
          year: "180",
          isbn: "9780140449334",
          url: "https://books.example.com/books/meditations"
        },
        entries: [
          {
            sourceId: "custom-fetcher",
            syncId: "custom-fetcher:HIGHLIGHT:ch4-001",
            entryType: "HIGHLIGHT",
            text: "You have power over your mind - not outside events.",
            note: "Focus on what I can control."
          }
        ]
      }
    ]
  });
  assert.equal(genericJson.canHandleFile("doc-v1.json", v1Text), true);
  const v1Res = await genericJson.fetch({ fileName: "doc-v1.json", fileText: v1Text, settings: {} });
  assert.equal(v1Res.length, 1);
  assert.equal(v1Res[0].book.externalUrl, "https://books.example.com/books/meditations");

  // 2. Top-level W3C Annotation array with target.meta
  const w3cArrayText = JSON.stringify([
    {
      "@context": "http://www.w3.org/ns/anno.jsonld",
      type: "Annotation",
      id: "https://books.example.com/annotations/123",
      motivation: "highlighting",
      created: "2026-12-20T10:15:00Z",
      body: [{ type: "TextualBody", value: "Focus on what I can control.", purpose: "commenting" }],
      target: {
        source: "https://books.example.com/books/meditations",
        meta: { title: "Meditations", authors: ["Marcus Aurelius"] },
        selector: [{ type: "TextQuoteSelector", exact: "You have power over your mind." }]
      }
    }
  ]);
  assert.equal(genericJson.canHandleFile("annotations.jsonld", w3cArrayText), true);
  const w3cRes = await genericJson.fetch({ fileName: "annotations.jsonld", fileText: w3cArrayText, settings: {} });
  assert.equal(w3cRes.length, 1);
  assert.equal(w3cRes[0].book.title, "Meditations");
  assert.deepEqual(w3cRes[0].book.authors, ["Marcus Aurelius"]);
  assert.equal(w3cRes[0].entries[0].text, "You have power over your mind.");
  assert.equal(w3cRes[0].entries[0].note, "Focus on what I can control.");
});

test("recorded Readwise API v2 fixtures (auth-204 + paginated export-v2) authenticate and normalize cleanly", async () => {
  const authFixture = JSON.parse(readFixture("readwise/auth-204.json"));
  const exportFixture = JSON.parse(readFixture("readwise/export-v2.json"));
  assert.equal(authFixture.status, 204);
  assert.equal(Array.isArray(exportFixture.pages), true);
  assert.equal(exportFixture.pages.length, 2);

  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    assert.equal(init.headers && init.headers.Authorization, "Token rw-recorded-token");
    if (parsed.pathname === authFixture.endpoint) {
      return new Response(null, {
        status: authFixture.status,
        statusText: authFixture.statusText
      });
    }
    if (parsed.pathname === exportFixture.endpoint) {
      const pageCursor = parsed.searchParams.get("pageCursor");
      const page = pageCursor
        ? exportFixture.pages[1]
        : exportFixture.pages[0];
      return new Response(JSON.stringify(page), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const signInRes = await readwise.signIn({
    credentials: { apiToken: "rw-recorded-token" },
    settings: {},
    fetchFn: mockFetch
  });
  assert.equal(signInRes.ok, true);
  assert.equal(signInRes.session.apiToken, "rw-recorded-token");

  const envelope = await readwise.fetch({
    settings: { readwiseEnabled: true, readwiseIncludeCategories: "all" },
    session: signInRes.session,
    fetchFn: mockFetch
  });
  const payloads = Array.isArray(envelope) ? envelope : envelope.payloads;
  assert.equal(payloads.length, 4);
  assertNormalizedPayloads(payloads, "readwise/export-v2.json");

  const titles = payloads.map((p) => p.book.title);
  assert.deepEqual(titles, [
    "Thinking in Systems",
    "Parse, Don't Validate",
    "How Complex Systems Fail",
    "Local-First Software in Practice"
  ]);
  assert.equal(payloads[0].book.isbn, "9781603580557");
  // Time-offset podcast snip formats cleanly as seconds locator
  assert.equal(payloads[3].entries[0].locator, "785s");
});
