import test from "node:test";
import assert from "node:assert/strict";
import model from "../src/model.js";
import libby from "../src/adapters/libby.js";
import kindle from "../src/adapters/kindle.js";
import koreader from "../src/adapters/koreader.js";
import registry from "../src/adapters/registry.js";

// ---------------------------------------------------------------------------
// Registry & metadata
// ---------------------------------------------------------------------------

test("kindle and koreader register in ReadingSyncRegistry with expected contract", () => {
  const k = registry.getAdapter("kindle");
  const kr = registry.getAdapter("koreader");
  assert.ok(k);
  assert.ok(kr);
  assert.equal(k.kind, "file");
  assert.equal(kr.kind, "file");
  assert.equal(k.fileAccept, ".txt,.html,.htm,.csv");
  assert.equal(kr.fileAccept, ".json,.lua");
  assert.equal(k.multipleFiles, true);
  assert.equal(kr.multipleFiles, true);
  assert.equal(k.isConfigured({}), true);
  assert.equal(kr.isConfigured({}), true);
  assert.equal(k.apiVersionTested, "My Clippings / Notebook HTML / CSV");
  assert.equal(k.stability, "stable");
  assert.equal(k.lastVerified, "2026-12-26");
  assert.equal(kr.apiVersionTested, "JSON Export / Lua sdr");
  assert.equal(kr.stability, "stable");
  assert.equal(kr.lastVerified, "2026-12-26");

  const kSchema = new Map(k.getSettingsSchema().map((s) => [s.key, s]));
  assert.equal(kSchema.get("kindleIncludeBookmarks").default, false);
  const krSchema = new Map(kr.getSettingsSchema().map((s) => [s.key, s]));
  assert.equal(krSchema.get("koreaderIncludeBookmarks").default, false);
});

// ---------------------------------------------------------------------------
// model.js Wave 3 helpers
// ---------------------------------------------------------------------------

test("model.normalizeTimestamp parses SQL/Lua and Kindle clipping dates", () => {
  assert.equal(model.normalizeTimestamp("2024-01-15 08:30:00"), "2024-01-15T08:30:00.000Z");
  assert.equal(model.normalizeTimestamp("2024-01-15 20:45:12.5"), "2024-01-15T20:45:12.500Z");
  assert.equal(model.normalizeTimestamp("2024-02-31 12:00:00"), "2024-02-31 12:00:00");

  assert.equal(
    model.normalizeTimestamp("Monday, January 15, 2024 8:30:00 PM"),
    "2024-01-15T20:30:00.000Z"
  );
  assert.equal(
    model.normalizeTimestamp("Added on Monday, January 15, 2024 8:30:00 PM"),
    "2024-01-15T20:30:00.000Z"
  );
  assert.equal(
    model.normalizeTimestamp("Added on Tuesday, January 16, 2024 12:05:00 AM"),
    "2024-01-16T00:05:00.000Z"
  );
  assert.equal(
    model.normalizeTimestamp("Added on Tuesday, 16 January 2024 14:20:00"),
    "2024-01-16T14:20:00.000Z"
  );
  assert.equal(model.normalizeTimestamp("Chapter 1"), "Chapter 1");
});

test("model.normalizeIsbn13 converts ISBN-10 (including X check digit) and normalizes ISBN-13", () => {
  assert.equal(model.normalizeIsbn13("978-0-14-044933-4"), "9780140449334");
  assert.equal(model.normalizeIsbn13("ISBN-13: 978 0 7352 1129 2"), "9780735211292");
  // Valid ISBN-10 with numeric check digit -> ISBN-13
  assert.equal(model.normalizeIsbn13("0-306-40615-2"), "9780306406157");
  // Valid ISBN-10 with X check digit -> ISBN-13 (080442957X -> 9780804429573)
  assert.equal(model.normalizeIsbn13("080442957X"), "9780804429573");
  assert.equal(model.normalizeIsbn13("isbn:0-8044-2957-x"), "9780804429573");
  // Fallback / empty
  assert.equal(model.normalizeIsbn13(""), "");
  assert.equal(model.normalizeIsbn13(null), "");
  assert.equal(model.normalizeIsbn13("abc-123"), "ABC123");
});

test("model.normalizeEntry preserves sanitized optional chapter", () => {
  const entry = model.normalizeEntry({
    sourceId: "koreader",
    entryType: "HIGHLIGHT",
    text: "Passage",
    chapter: "  Chapter 1:\nThe Beginning\t "
  });
  assert.equal(entry.chapter, "Chapter 1: The Beginning");

  const withoutChapter = model.normalizeEntry({
    sourceId: "koreader",
    entryType: "HIGHLIGHT",
    text: "Passage"
  });
  assert.equal("chapter" in withoutChapter, false);
});

test("model.normalizeBook keeps array ['Last, First'] and single 'Last, First' intact", () => {
  const fromArray = model.normalizeBook({
    sourceId: "kindle",
    title: "Atomic Habits",
    authors: ["Clear, James"]
  });
  assert.deepEqual(fromArray.authors, ["Clear, James"]);

  const fromSingleString = model.normalizeBook({
    sourceId: "kindle",
    title: "Atomic Habits",
    authors: "Clear, James"
  });
  assert.deepEqual(fromSingleString.authors, ["Clear, James"]);

  const fromSemicolon = model.normalizeBook({
    sourceId: "kindle",
    title: "Collaboration",
    authors: "Clear, James; Newport, Cal"
  });
  assert.deepEqual(fromSemicolon.authors, ["Clear, James", "Newport, Cal"]);

  const fromTwoNames = model.normalizeBook({
    sourceId: "libby",
    title: "Two Authors",
    authors: "James Clear, Cal Newport"
  });
  assert.deepEqual(fromTwoNames.authors, ["James Clear", "Cal Newport"]);
});

// ---------------------------------------------------------------------------
// libby.canHandleFile tightened sniffing
// ---------------------------------------------------------------------------

test("libby.canHandleFile rejects Readwise CSV, Kindle CSV, generic CSV, and KOReader JSON", () => {
  // Readwise CSV
  assert.equal(
    libby.canHandleFile(
      "readwise.csv",
      "Highlight,Book Title,Book Author,Amazon Book ID,Note,Color,Tags,Location Type,Location,Highlighted at\n\"Quote\",\"Dune\",\"Frank Herbert\",,\"\",yellow,,page,12,2024-01-01"
    ),
    false
  );
  assert.equal(
    libby.canHandleFile(
      "readwise-simple.csv",
      "Highlight,Title,Author,URL,Note,Location,Date\n\"Quote\",\"Dune\",\"Frank Herbert\",,,12,2024-01-01"
    ),
    false
  );
  // Kindle CSV
  assert.equal(
    libby.canHandleFile(
      "kindle.csv",
      '"Your Kindle Notes For:"\n"Dune"\n"by Frank Herbert"\n\n"Annotation Type","Location","Starred?","Annotation"\n"Highlight (Yellow)","Location 100","","Fear is the mind-killer."'
    ),
    false
  );
  assert.equal(
    libby.canHandleFile(
      "kindle-rows.csv",
      "Annotation Type,Location,Starred?,Annotation\nHighlight (Yellow),Location 100,,Quote"
    ),
    false
  );
  // Generic CSV
  assert.equal(libby.canHandleFile("generic.csv", "title,text\nDune,Fear is the mind-killer"), false);
  assert.equal(
    libby.canHandleFile("generic2.csv", "Title,Author,Highlight,Note\nDune,Frank Herbert,Quote,Note"),
    false
  );
  // KOReader JSON
  assert.equal(
    libby.canHandleFile(
      "koreader.json",
      JSON.stringify({
        title: "Dune",
        author: "Frank Herbert",
        entries: [{ text: "Fear is the mind-killer.", page: 12, chapter: "Ch 1", time: 1700000000 }]
      })
    ),
    false
  );
  assert.equal(
    libby.canHandleFile(
      "koreader-docs.json",
      JSON.stringify({
        documents: [{ title: "Dune", entries: [{ text: "Fear", pageno: 12, chapter: "Ch 1" }] }]
      })
    ),
    false
  );
  // Generic JSON with highlights using `text`
  assert.equal(
    libby.canHandleFile(
      "generic.json",
      JSON.stringify({ highlights: [{ text: "Hello", note: "World", chapter: "Ch 1" }] })
    ),
    false
  );
});

test("libby.canHandleFile accepts Libby exports and only sniffs first 4 KB", () => {
  assert.equal(
    libby.canHandleFile(
      "journey.json",
      JSON.stringify({ readingJourney: { title: { text: "Dune", titleId: "42" }, highlights: [] } })
    ),
    true
  );
  assert.equal(
    libby.canHandleFile("overdrive.json", JSON.stringify({ overdrive: true, title: "Dune", highlights: [] })),
    true
  );
  assert.equal(
    libby.canHandleFile(
      "libby-meta.csv",
      "Title,Creator,Chapter,Quote,Publisher,Cover\nDune,Frank Herbert,Ch 1,Fear,Ace,https://books.example.com/c.jpg"
    ),
    true
  );
  assert.equal(
    libby.canHandleFile(
      "libby-titleid.csv",
      "titleId,title,text\n12345,Dune,Fear is the mind-killer"
    ),
    true
  );
  // Signal buried past 4096 bytes must NOT be sniffed
  const padded = "a,b,c\n" + "x".repeat(5000) + "\nreadingJourney,titleId,quote\n";
  assert.equal(libby.canHandleFile("huge.csv", padded), false);
});

// ---------------------------------------------------------------------------
// KindleAdapter tests
// ---------------------------------------------------------------------------

test("Kindle My Clippings.txt handles BOM, CRLF, partial highlight dedup, note pairing, bookmark toggle, and non-English headers", async () => {
  const clippings = [
    "\uFEFFAtomic Habits (Clear, James)",
    "- Your Highlight on page 12 | Location 145-150 | Added on Monday, January 15, 2024 8:30:00 PM",
    "",
    "You do not rise to the level of",
    "==========",
    "Atomic Habits (Clear, James)",
    "- Your Highlight on page 12 | Location 145-155 | Added on Monday, January 15, 2024 8:31:00 PM",
    "",
    "You do not rise to the level of your goals.",
    "==========",
    "Atomic Habits (Clear, James)",
    "- Your Note on page 12 | Location 155 | Added on Monday, January 15, 2024 8:32:00 PM",
    "",
    "Remember systems beat goals.",
    "==========",
    "Atomic Habits (Clear, James)",
    "- Your Bookmark on page 20 | Location 240 | Added on Monday, January 15, 2024 8:35:00 PM",
    "",
    "",
    "==========",
    "Atomic Habits (Clear, James)",
    "- Your Note on page 50 | Location 600 | Added on Monday, January 15, 2024 9:00:00 PM",
    "",
    "Standalone note with no nearby highlight.",
    "==========",
    "Don Quijote (Cervantes, Miguel de)",
    "- Tu subrayado en la página 3 | Posición 40-45 | Añadido el lunes, 15 de enero de 2024 20:00:00",
    "",
    "En un lugar de la Mancha.",
    "==========",
    "Faust (Goethe, Johann Wolfgang von)",
    "- Ihre Markierung auf Seite 7 | Position 80-85 | Hinzugefügt am Montag, 15. Januar 2024 21:00:00",
    "",
    "Zwei Seelen wohnen, ach! in meiner Brust.",
    "==========",
    "Le Petit Prince (Saint-Exupéry, Antoine de)",
    "- Votre surlignement sur la page 9 | Emplacement 100-105 | Ajouté le lundi 15 janvier 2024 22:00:00",
    "",
    "On ne voit bien qu'avec le cœur.",
    "=========="
  ].join("\r\n");

  assert.equal(kindle.canHandleFile("My Clippings.txt", clippings), true);

  const payloads = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: clippings,
    settings: { kindleIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 4);

  const atomic = payloads.find((p) => p.book.title === "Atomic Habits");
  assert.ok(atomic);
  assert.deepEqual(atomic.book.authors, ["Clear, James"]);
  // Partial highlight deduped, note paired, bookmark skipped, standalone note preserved
  assert.equal(atomic.entries.length, 2);
  assert.equal(atomic.entries[0].entryType, "HIGHLIGHT");
  assert.equal(atomic.entries[0].text, "You do not rise to the level of your goals.");
  assert.equal(atomic.entries[0].note, "Remember systems beat goals.");
  assert.equal(atomic.entries[0].createdAt, "2024-01-15T20:31:00.000Z");
  assert.match(atomic.entries[0].syncId, /^kindle:HIGHLIGHT:/);
  assert.equal(atomic.entries[1].entryType, "NOTE");
  assert.equal(atomic.entries[1].note, "Standalone note with no nearby highlight.");

  // Re-import with bookmarks enabled -> includes bookmark and keeps highlight syncId identical
  const withBookmarks = await kindle.fetch({
    fileName: "My Clippings.txt",
    fileText: clippings,
    settings: { kindleIncludeBookmarks: true }
  });
  const atomicBm = withBookmarks.find((p) => p.book.title === "Atomic Habits");
  assert.equal(atomicBm.entries.length, 3);
  assert.equal(atomicBm.entries[0].syncId, atomic.entries[0].syncId);
  assert.equal(atomicBm.entries[1].entryType, "BOOKMARK");

  // Non-English clippings parsed
  assert.equal(payloads.find((p) => p.book.title === "Don Quijote").entries[0].text, "En un lugar de la Mancha.");
  assert.equal(payloads.find((p) => p.book.title === "Faust").entries[0].text, "Zwei Seelen wohnen, ach! in meiner Brust.");
  assert.equal(payloads.find((p) => p.book.title === "Le Petit Prince").entries[0].text, "On ne voit bien qu'avec le cœur.");
});

test("Kindle Notebook HTML parses sections, colors, notes, and strips scripts safely", async () => {
  const html = `<!DOCTYPE html>
<html>
<head><title>Notebook</title><script>alert("xss")</script></head>
<body>
  <div class="bookTitle">Deep Work &amp; Focus</div>
  <div class="authors">Newport, Cal</div>
  <h2 class="sectionHeading">Rule #1</h2>
  <h3 class="noteHeading">
    Highlight (<span class="highlight_yellow">yellow</span>) - Page 42 · Location 510
  </h3>
  <div class="noteText">
    Focus without distraction is a superpower.
  </div>
  <h3 class="noteHeading">
    Note - Page 42 · Location 510
  </h3>
  <div class="noteText">
    Apply to morning coding block.
  </div>
  <h3 class="noteHeading">
    Highlight (<span class="highlight_blue">blue</span>) - Location 612
  </h3>
  <div class="noteText">
    Clarity about what matters provides clarity about what does not.
  </div>
  <h3 class="noteHeading">
    Bookmark - Page 88 · Location 900
  </h3>
</body>
</html>`;

  assert.equal(kindle.canHandleFile("deep-work.html", html), true);

  const payloads = await kindle.fetch({
    fileName: "deep-work.html",
    fileText: html,
    settings: { kindleIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Deep Work & Focus");
  assert.deepEqual(payloads[0].book.authors, ["Newport, Cal"]);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].chapter, "Rule #1");
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.equal(payloads[0].entries[0].text, "Focus without distraction is a superpower.");
  assert.equal(payloads[0].entries[0].note, "Apply to morning coding block.");
  assert.equal(payloads[0].entries[1].color, "blue");
  assert.doesNotMatch(JSON.stringify(payloads), /alert\("xss"\)/);

  const withBm = await kindle.fetch({
    fileName: "deep-work.html",
    fileText: html,
    settings: { kindleIncludeBookmarks: true }
  });
  assert.equal(withBm[0].entries.length, 3);
  assert.equal(withBm[0].entries[2].entryType, "BOOKMARK");
});

test("Kindle CSV parses Amazon 'Your Kindle Notes For:' export with note pairing and colors", async () => {
  const csv = [
    '"Your Kindle Notes For:"',
    '"The Pragmatic Programmer"',
    '"by Hunt, Andrew; Thomas, David"',
    '"----------------------------------------------"',
    '"Annotation Type","Location","Starred?","Annotation"',
    '"Highlight (Yellow)","Location 210","","Care about your craft."',
    '"Note","Location 210","","Revisit quarterly."',
    '"Bookmark","Location 300","",""',
    '"Highlight (Pink)","Location 450","","Don\'t live with broken windows."'
  ].join("\n");

  assert.equal(kindle.canHandleFile("notes.csv", csv), true);

  const payloads = await kindle.fetch({
    fileName: "notes.csv",
    fileText: csv,
    settings: { kindleIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "The Pragmatic Programmer");
  assert.deepEqual(payloads[0].book.authors, ["Hunt, Andrew", "Thomas, David"]);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.equal(payloads[0].entries[0].text, "Care about your craft.");
  assert.equal(payloads[0].entries[0].note, "Revisit quarterly.");
  assert.equal(payloads[0].entries[1].color, "pink");
  assert.match(payloads[0].entries[1].syncId, /^kindle:HIGHLIGHT:/);
});

// ---------------------------------------------------------------------------
// KOReaderAdapter tests
// ---------------------------------------------------------------------------

test("KOReader JSON parses single-book and multi-book documents exports and respects bookmarks toggle", async () => {
  const singleJson = JSON.stringify({
    title: "Meditations",
    author: "Aurelius, Marcus",
    isbn: "0-14-044933-7",
    md5sum: "abc123",
    entries: [
      {
        chapter: "Book IV",
        page: 45,
        color: "yellow",
        text: "You have power over your mind.",
        note: "Stoic core.",
        time: 1705350600
      },
      {
        chapter: "Book V",
        page: 60,
        type: "bookmark",
        time: 1705350700
      }
    ]
  });

  assert.equal(koreader.canHandleFile("meditations.json", singleJson), true);
  assert.equal(libby.canHandleFile("meditations.json", singleJson), false);

  const p1 = await koreader.fetch({ fileName: "meditations.json", fileText: singleJson });
  assert.equal(p1.length, 1);
  assert.equal(p1[0].book.externalBookId, "koreader:book:abc123");
  assert.deepEqual(p1[0].book.authors, ["Aurelius, Marcus"]);
  assert.equal(p1[0].book.isbn, "9780140449334");
  assert.equal(p1[0].entries.length, 1);
  assert.equal(p1[0].entries[0].chapter, "Book IV");
  assert.equal(p1[0].entries[0].color, "yellow");
  assert.match(p1[0].entries[0].syncId, /^koreader:HIGHLIGHT:/);

  const p1Bm = await koreader.fetch({
    fileName: "meditations.json",
    fileText: singleJson,
    settings: { koreaderIncludeBookmarks: true }
  });
  assert.equal(p1Bm[0].entries.length, 2);
  assert.equal(p1Bm[0].entries[1].entryType, "BOOKMARK");

  const multiJson = JSON.stringify({
    documents: [
      {
        title: "Book A",
        entries: [{ text: "Quote A", page: 10, chapter: "Ch 1", time: 1705350600 }]
      },
      {
        title: "Book B",
        entries: [{ text: "Quote B", page: 20, chapter: "Ch 2", time: 1705350700 }]
      }
    ]
  });
  assert.equal(koreader.canHandleFile("all.json", multiJson), true);
  const pMulti = await koreader.fetch({ fileName: "all.json", fileText: multiJson });
  assert.equal(pMulti.length, 2);
  assert.equal(pMulti[0].book.title, "Book A");
  assert.equal(pMulti[1].book.title, "Book B");
});

test("KOReader .lua sidecar parser handles comments, long brackets, escapes, doc_props, annotations, and bookmarks", async () => {
  const lua = `-- we can read Lua syntax safely without eval
--[[
  Block comment mentioning return {}
]]
return {
    ["doc_path"] = "/mnt/books/Dune.epub",
    ["partial_md5_checksum"] = "deadbeef01",
    ["doc_props"] = {
        ["title"] = "Dune",
        ["authors"] = "Herbert, Frank\\nHerbert, Brian",
        ["identifiers"] = "isbn:0441172717\\nuri:urn:uuid:1234",
    },
    ["percent_finished"] = 0.42,
    ["annotations"] = {
        [1] = {
            ["chapter"] = "Book One: Dune",
            ["color"] = "yellow",
            ["datetime"] = "2024-01-15 14:30:22",
            ["drawer"] = "lighten",
            ["pageno"] = 12,
            ["pos0"] = "/body/DocFragment[4]/body/p[2]/text().0",
            ["text"] = [=[
I must not fear.
Fear is the mind-killer.]=],
            ["note"] = "Litany\\nagainst \\"fear\\"\\t\\u{2014} classic.",
        },
        [2] = {
            ["chapter"] = "Book One: Dune",
            ["datetime"] = "2024-01-15 15:00:00",
            ["pageno"] = 25,
            ["text"] = [[Single-line long bracket]],
        },
    },
    ["bookmarks"] = {
        [1] = {
            ["chapter"] = "Book Two",
            ["datetime"] = "2024-01-16 09:00:00",
            ["page"] = 120,
            ["notes"] = "Check back here",
        },
    },
}
`;

  assert.equal(koreader.canHandleFile("metadata.epub.lua", lua), true);
  assert.equal(libby.canHandleFile("metadata.epub.lua", lua), false);

  const payloads = await koreader.fetch({
    fileName: "metadata.epub.lua",
    fileText: lua,
    settings: { koreaderIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  const { book, entries } = payloads[0];
  assert.equal(book.title, "Dune");
  assert.equal(book.externalBookId, "koreader:book:deadbeef01");
  assert.deepEqual(book.authors, ["Herbert, Frank", "Herbert, Brian"]);
  assert.equal(book.isbn, "9780441172719");

  assert.equal(entries.length, 2);
  assert.equal(entries[0].chapter, "Book One: Dune");
  assert.equal(entries[0].color, "yellow");
  assert.equal(entries[0].text, "I must not fear.\nFear is the mind-killer.");
  assert.equal(entries[0].note, 'Litany\nagainst "fear"\t— classic.');
  assert.equal(entries[0].createdAt, "2024-01-15T14:30:22.000Z");
  assert.match(entries[0].syncId, /^koreader:HIGHLIGHT:/);
  assert.equal(entries[1].text, "Single-line long bracket");

  const withBm = await koreader.fetch({
    fileName: "metadata.epub.lua",
    fileText: lua,
    settings: { koreaderIncludeBookmarks: true }
  });
  assert.equal(withBm[0].entries.length, 3);
  assert.equal(withBm[0].entries[2].entryType, "BOOKMARK");
  assert.equal(withBm[0].entries[2].chapter, "Book Two");
});

test("KOReader .lua parser enforces nesting depth limit and rejects executable Lua without eval", () => {
  // Deeply nested hostile table > MAX_LUA_DEPTH (40)
  const deepLua = "return " + "{".repeat(60) + "}".repeat(60);
  assert.throws(
    () => koreader.parseLua(deepLua, "metadata.epub.lua"),
    /too complex to read safely/i
  );

  // Executable Lua call rejected safely
  const hostileLua = 'return os.execute("echo pwned")';
  assert.throws(
    () => koreader.parseLua(hostileLua, "metadata.epub.lua"),
    /couldn't be read/i
  );

  // Prototype pollution key ignored
  const protoObj = koreader.parseLuaTable('return { ["__proto__"] = { polluted = true }, ["title"] = "Safe" }');
  assert.equal(protoObj.title, "Safe");
  assert.equal(({}).polluted, undefined);
});

// ---------------------------------------------------------------------------
// Wave 3 Review Gate: { books }, flat arrays, Kindle page CSV, copy polish
// ---------------------------------------------------------------------------

test("KOReader canHandleFile accepts { books: [...] } and flat entry arrays", () => {
  const wrappedBooks = JSON.stringify({
    books: [
      {
        title: "Meditations",
        entries: [{ text: "You have power over your mind.", pageno: 45, chapter: "Book IV" }]
      }
    ]
  });
  assert.equal(koreader.canHandleFile("export.json", wrappedBooks), true);
  assert.equal(libby.canHandleFile("export.json", wrappedBooks), false);

  const flatByPageno = JSON.stringify([
    { title: "Dune", text: "Fear is the mind-killer.", pageno: 12 }
  ]);
  const flatByPos0 = JSON.stringify([
    { book: "Dune", note: "Remember this.", pos0: "/body/DocFragment[4]/p[2]" }
  ]);
  const flatByDrawer = JSON.stringify([
    { title: "Dune", text: "Litany", drawer: "lighten" }
  ]);
  assert.equal(koreader.canHandleFile("flat1.json", flatByPageno), true);
  assert.equal(koreader.canHandleFile("flat2.json", flatByPos0), true);
  assert.equal(koreader.canHandleFile("flat3.json", flatByDrawer), true);

  // Plain unrelated array without KOReader locator keys must stay rejected
  const unrelatedFlat = JSON.stringify([{ title: "Note", text: "Hello" }]);
  assert.equal(koreader.canHandleFile("unrelated.json", unrelatedFlat), false);
});

test("Kindle CSV canHandleFile accepts Annotation Type + Page + Annotation", () => {
  const csv = [
    "Annotation Type,Page,Annotation",
    '"Highlight (Yellow)","Page 42","Focus without distraction is a superpower."'
  ].join("\n");
  assert.equal(kindle.canHandleFile("kindle-pages.csv", csv), true);
});

test("KOReader copy uses plain-English novice-friendly descriptions and guides", () => {
  assert.equal(koreader.shortDescription, "Highlights and notes exported from KOReader.");
  assert.equal(
    koreader.exportGuide,
    "In KOReader, choose Tools → Export Highlights (save as JSON), or pick the metadata.epub.lua file inside the book's .sdr folder."
  );
});
