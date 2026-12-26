import test from "node:test";
import assert from "node:assert/strict";
import registry from "../src/adapters/registry.js";
import kobo from "../src/adapters/kobo.js";
import readest from "../src/adapters/readest.js";
import moonreader from "../src/adapters/moonreader.js";
import readwiseCsv from "../src/adapters/readwise-csv.js";

// ---------------------------------------------------------------------------
// Registration & metadata contract
// ---------------------------------------------------------------------------

test("all four adapters register cleanly with valid contract metadata", () => {
  const expectedMeta = {
    kobo: { apiVersionTested: ".annot / JSON / CSV / TXT", stability: "beta" },
    readest: { apiVersionTested: "JSON / Markdown export", stability: "stable" },
    moonreader: { apiVersionTested: ".mrexpt / TXT", stability: "stable" },
    "readwise-csv": { apiVersionTested: "Readwise CSV / generic CSV", stability: "stable" }
  };
  for (const [id, adapter] of [
    ["kobo", kobo],
    ["readest", readest],
    ["moonreader", moonreader],
    ["readwise-csv", readwiseCsv]
  ]) {
    assert.equal(adapter.id, id);
    assert.equal(adapter.kind, "file");
    assert.equal(adapter.multipleFiles, true);
    assert.equal(typeof adapter.shortDescription, "string");
    assert.equal(typeof adapter.exportGuide, "string");
    assert.equal(typeof adapter.fileAccept, "string");
    assert.equal(adapter.apiVersionTested, expectedMeta[id].apiVersionTested);
    assert.equal(adapter.stability, expectedMeta[id].stability);
    assert.equal(adapter.lastVerified, "2026-12-26");
    assert.equal(adapter.isConfigured({}), true);
    assert.equal(registry.getAdapter(id), adapter);
    assert.equal(typeof adapter.canHandleFile, "function");
    assert.equal(typeof adapter.fetch, "function");
  }
});

// ---------------------------------------------------------------------------
// Kobo adapter tests
// ---------------------------------------------------------------------------

test("kobo parses .annot XML with entities, ignores hostile DOCTYPE/XXE, respects bookmarks toggle", async () => {
  const annotXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE annotationSet [
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
  <!ENTITY custom "EXPANDED">
]>
<annotationSet xmlns="http://ns.adobe.com/digitaleditions/annotations" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <publication>
    <dc:title>War &amp; Peace &quot;Annotated&quot;</dc:title>
    <dc:creator>Leo Tolstoy</dc:creator>
    <dc:identifier>urn:isbn:978-0-14-044793-4</dc:identifier>
    <dc:publisher>Penguin Classics</dc:publisher>
    <dc:date>1869-01-01</dc:date>
  </publication>
  <annotation color="yellow">
    <dc:date>2025-01-15T10:20:30Z</dc:date>
    <target>
      <fragment start="OEBPS/chapter_01.xhtml#point(/1/2)" progress="0.25">
        <text>All happy families are alike &amp; &lt;each&gt; unhappy family is &quot;unique&quot; &amp;xxe; &amp;custom;.</text>
      </fragment>
    </target>
    <content>
      <text>Iconic opening line &amp;lt;literal&amp;gt;.</text>
    </content>
  </annotation>
  <annotation>
    <dc:date>2025-01-16T08:00:00Z</dc:date>
    <target>
      <fragment start="OEBPS/chapter_02.xhtml#point(/1/1)" progress="0.40" />
    </target>
    <content type="bookmark" />
  </annotation>
</annotationSet>`;

  assert.equal(kobo.canHandleFile("war-and-peace.annot", annotXml), true);
  assert.equal(kobo.canHandleFile("annotations.xml", annotXml), true);

  const withoutBookmarks = await kobo.fetch({
    fileName: "war-and-peace.annot",
    fileText: annotXml,
    settings: { koboIncludeBookmarks: false }
  });
  assert.equal(withoutBookmarks.length, 1);
  const { book, entries } = withoutBookmarks[0];
  assert.equal(book.sourceId, "kobo");
  assert.equal(book.title, 'War & Peace "Annotated"');
  assert.deepEqual(book.authors, ["Leo Tolstoy"]);
  assert.equal(book.isbn, "9780140447934");
  assert.equal(book.publisher, "Penguin Classics");
  assert.equal(book.year, "1869");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entryType, "HIGHLIGHT");
  assert.equal(
    entries[0].text,
    'All happy families are alike & <each> unhappy family is "unique" &xxe; &custom;.'
  );
  assert.equal(entries[0].note, "Iconic opening line &lt;literal&gt;.");
  assert.equal(entries[0].color, "yellow");
  assert.equal(entries[0].locator, "chapter 01 (25%)");
  assert.equal(entries[0].createdAt, "2025-01-15T10:20:30Z");
  assert.match(entries[0].syncId, /^kobo:HIGHLIGHT:/);

  // Double-encoded entities must not expand twice; hostile entity &xxe; / &custom; must never expand
  assert.equal(entries[0].text.includes("root:"), false);
  assert.equal(entries[0].text.includes("EXPANDED"), false);

  // Re-run with bookmarks enabled
  const withBookmarks = await kobo.fetch({
    fileName: "war-and-peace.annot",
    fileText: annotXml,
    settings: { koboIncludeBookmarks: true }
  });
  assert.equal(withBookmarks[0].entries.length, 2);
  assert.equal(withBookmarks[0].entries[1].entryType, "BOOKMARK");
  assert.equal(withBookmarks[0].entries[1].locator, "chapter 02 (40%)");

  // Deterministic syncId
  const secondRun = await kobo.fetch({
    fileName: "war-and-peace.annot",
    fileText: annotXml
  });
  assert.equal(secondRun[0].entries[0].syncId, entries[0].syncId);
});

test("kobo parses Kobo/Calibre JSON (array of books and flat annotations)", async () => {
  const jsonBooks = JSON.stringify([
    {
      title: "The Left Hand of Darkness",
      author: "Ursula K. Le Guin",
      volumeId: "kobo-vol-1",
      annotations: [
        {
          text: "Light is the left hand of darkness.",
          note: "Core theme",
          chapter: "Chapter 16",
          chapterProgress: 0.72,
          color: "blue",
          dateCreated: "2025-02-01T12:00:00Z"
        },
        {
          type: "bookmark",
          chapter: "Chapter 17",
          chapterProgress: 0.8,
          dateCreated: "2025-02-02T12:00:00Z"
        }
      ]
    }
  ]);

  assert.equal(kobo.canHandleFile("kobo-export.json", jsonBooks), true);
  assert.equal(kobo.canHandleFile("export.json", jsonBooks), true);

  const payloads = await kobo.fetch({
    fileName: "kobo-export.json",
    fileText: jsonBooks,
    settings: { koboIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "The Left Hand of Darkness");
  assert.equal(payloads[0].entries.length, 1);
  assert.equal(payloads[0].entries[0].text, "Light is the left hand of darkness.");
  assert.equal(payloads[0].entries[0].note, "Core theme");
  assert.equal(payloads[0].entries[0].locator, "Chapter 16 (72%)");
  assert.equal(payloads[0].entries[0].color, "blue");
  assert.match(payloads[0].entries[0].syncId, /^kobo:HIGHLIGHT:/);
});

test("kobo parses CSV and plain-text exports", async () => {
  const csv = [
    "Title,Author,Annotation,Note,Chapter,Progress,Date,Type",
    '"Dune","Frank Herbert","Fear is the mind-killer.","Classic quote","Chapter 1","12%","2025-03-01T09:00:00Z","highlight"',
    '"Dune","Frank Herbert","","","Chapter 2","25%","2025-03-02T09:00:00Z","bookmark"'
  ].join("\r\n");

  assert.equal(kobo.canHandleFile("calibre-kobo.csv", csv), true);
  assert.equal(kobo.canHandleFile("notes.csv", csv), true);

  const csvPayloads = await kobo.fetch({ fileName: "notes.csv", fileText: csv });
  assert.equal(csvPayloads.length, 1);
  assert.equal(csvPayloads[0].book.title, "Dune");
  assert.equal(csvPayloads[0].entries.length, 1);
  assert.equal(csvPayloads[0].entries[0].text, "Fear is the mind-killer.");
  assert.equal(csvPayloads[0].entries[0].note, "Classic quote");
  assert.equal(csvPayloads[0].entries[0].locator, "Chapter 1 (12%)");

  const txt = [
    "Meditations",
    "Marcus Aurelius",
    "",
    "Chapter: Book II",
    "Date: 2025-03-05T07:30:00Z",
    "Progress: 18%",
    "Waste no more time arguing about what a good man should be. Be one.",
    "Note: Daily reminder.",
    "---",
    "You have power over your mind - not outside events. — Remember this"
  ].join("\n");

  assert.equal(kobo.canHandleFile("kobo-meditations.txt", txt), true);
  const txtPayloads = await kobo.fetch({ fileName: "kobo-meditations.txt", fileText: txt });
  assert.equal(txtPayloads.length, 1);
  assert.equal(txtPayloads[0].book.title, "Meditations");
  assert.deepEqual(txtPayloads[0].book.authors, ["Marcus Aurelius"]);
  assert.equal(txtPayloads[0].entries.length, 2);
  assert.equal(txtPayloads[0].entries[0].note, "Daily reminder.");
  assert.equal(txtPayloads[0].entries[0].locator, "Book II (18%)");
  assert.equal(txtPayloads[0].entries[0].createdAt, "2025-03-05T07:30:00Z");
  assert.equal(txtPayloads[0].entries[1].note, "Remember this");
});

// ---------------------------------------------------------------------------
// Readest adapter tests
// ---------------------------------------------------------------------------

test("readest parses JSON and dedupes commentless excerpts where note === text", async () => {
  const readestJson = JSON.stringify({
    title: "Thinking, Fast and Slow",
    author: "Daniel Kahneman",
    bookHash: "abc123def456",
    booknotes: [
      {
        id: "n1",
        type: "annotation",
        text: "Nothing in life is as important as you think it is while you are thinking about it.",
        note: "Nothing in life is as important as you think it is while you are thinking about it.",
        chapter: "Chapter 37",
        cfi: "epubcfi(/6/80!/4/2/1:0)",
        page: 402,
        progress: 0.88,
        color: "yellow",
        style: "highlight",
        createdAt: "2025-04-01T10:00:00Z"
      },
      {
        id: "n2",
        type: "annotation",
        text: "A reliable way to make people believe in falsehoods is frequent repetition.",
        note: "Illusory truth effect.",
        chapter: "Chapter 5",
        cfi: "epubcfi(/6/14!/4/2/1:0)",
        color: "green",
        style: "highlight",
        createdAt: "2025-04-02T10:00:00Z"
      },
      {
        id: "b1",
        type: "bookmark",
        cfi: "epubcfi(/6/20!/4/2/1:0)",
        page: 120,
        createdAt: "2025-04-03T10:00:00Z"
      }
    ]
  });

  assert.equal(readest.canHandleFile("thinking.json", readestJson), true);
  assert.equal(readest.canHandleFile("unrelated.json", JSON.stringify({ name: "app", version: "1.0.0" })), false);

  const payloads = await readest.fetch({
    fileName: "thinking.json",
    fileText: readestJson,
    settings: { readestIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.sourceId, "readest");
  assert.equal(payloads[0].book.title, "Thinking, Fast and Slow");
  assert.equal(payloads[0].entries.length, 2);
  // Commentless excerpt deduped: note cleared!
  assert.equal(payloads[0].entries[0].note, "");
  assert.equal(payloads[0].entries[0].locator, "Chapter 37 · p. 402 · 88%");
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.match(payloads[0].entries[0].syncId, /^readest:HIGHLIGHT:/);
  // Genuine note preserved
  assert.equal(payloads[0].entries[1].note, "Illusory truth effect.");
  assert.equal(payloads[0].entries[1].color, "green");

  // Bookmarks toggle
  const withBookmarks = await readest.fetch({
    fileName: "thinking.json",
    fileText: readestJson,
    settings: { readestIncludeBookmarks: true }
  });
  assert.equal(withBookmarks[0].entries.length, 3);
  assert.equal(withBookmarks[0].entries[2].entryType, "BOOKMARK");
});

test("readest parses Markdown with # Title, ## Chapter, > quote, and adjacent note", async () => {
  const md = [
    "# Atomic Habits",
    "**Author:** James Clear",
    "ISBN: 9780735211292",
    "",
    "## Chapter 1: The Surprising Power",
    "",
    "> You do not rise to the level of your goals. You fall to the level of your systems.",
    "",
    "Note: Build repeatable processes rather than chasing one-off outcomes.",
    "*Color: yellow*",
    "",
    "---",
    "",
    "## Chapter 2: Identity",
    "",
    "> Every action you take is a vote for the type of person you wish to become.",
    "Small habits accumulate identity evidence."
  ].join("\n");

  assert.equal(readest.canHandleFile("atomic-habits.md", md), true);
  assert.equal(readest.canHandleFile("notes.md", "# Todo\n- buy milk\n- walk dog"), false);

  const payloads = await readest.fetch({ fileName: "atomic-habits.md", fileText: md });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Atomic Habits");
  assert.deepEqual(payloads[0].book.authors, ["James Clear"]);
  assert.equal(payloads[0].book.isbn, "9780735211292");
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].locator, "Chapter 1: The Surprising Power");
  assert.equal(payloads[0].entries[0].note, "Build repeatable processes rather than chasing one-off outcomes.");
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.equal(payloads[0].entries[1].locator, "Chapter 2: Identity");
  assert.equal(payloads[0].entries[1].note, "Small habits accumulate identity evidence.");
});

// ---------------------------------------------------------------------------
// Moon+ Reader adapter tests
// ---------------------------------------------------------------------------

test("moonreader maps signed 32-bit ARGB color ints to readable names", () => {
  assert.equal(moonreader.argbIntToColorName(-256), "yellow"); // 0xFFFFFF00
  assert.equal(moonreader.argbIntToColorName(-65281), "pink"); // 0xFFFF00FF
  assert.equal(moonreader.argbIntToColorName(-16776961), "blue"); // 0xFF0000FF
  assert.equal(moonreader.argbIntToColorName(-13388315), "blue"); // 0xFF33B5E5
  assert.equal(moonreader.argbIntToColorName(-16711936), "green"); // 0xFF00FF00
  assert.equal(moonreader.argbIntToColorName(-6543440), "purple"); // 0xFF9C27B0
  assert.equal(moonreader.argbIntToColorName(0), "");
});

test("moonreader parses .mrexpt #-delimited records with timestamps, notes, highlights, and bookmarks", async () => {
  const mrexpt = [
    "5",
    "#",
    "1",
    "Sapiens",
    "/sdcard/Books/Sapiens.epub",
    "sapiens.epub",
    "3",
    "0",
    "1420",
    "48",
    "-256",
    "1700000000000",
    "Key thesis on shared myths<BR>Second line of note",
    "Large numbers of strangers can cooperate successfully.",
    "0",
    "0",
    "#",
    "2",
    "Sapiens",
    "/sdcard/Books/Sapiens.epub",
    "sapiens.epub",
    "5",
    "0",
    "2800",
    "25",
    "-16711936",
    "1700003600000",
    "",
    "History began when humans invented gods.",
    "0",
    "0",
    "#",
    "3",
    "Sapiens",
    "/sdcard/Books/Sapiens.epub",
    "sapiens.epub",
    "7",
    "0",
    "4100",
    "0",
    "0",
    "1700007200000",
    "",
    "",
    "0",
    "0"
  ].join("\n");

  assert.equal(moonreader.canHandleFile("sapiens.mrexpt", mrexpt), true);
  assert.equal(moonreader.canHandleFile("backup.dat", mrexpt), true);

  const payloads = await moonreader.fetch({
    fileName: "sapiens.mrexpt",
    fileText: mrexpt,
    settings: { moonreaderIncludeBookmarks: false }
  });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.sourceId, "moonreader");
  assert.equal(payloads[0].book.title, "Sapiens");
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.equal(payloads[0].entries[0].note, "Key thesis on shared myths\nSecond line of note");
  assert.equal(payloads[0].entries[0].text, "Large numbers of strangers can cooperate successfully.");
  assert.equal(payloads[0].entries[0].createdAt, new Date(1700000000000).toISOString());
  assert.equal(payloads[0].entries[0].locator, "Chapter 3 · pos. 1420");
  assert.match(payloads[0].entries[0].syncId, /^moonreader:HIGHLIGHT:/);

  assert.equal(payloads[0].entries[1].color, "green");
  assert.equal(payloads[0].entries[1].note, "");

  const withBookmarks = await moonreader.fetch({
    fileName: "sapiens.mrexpt",
    fileText: mrexpt,
    settings: { moonreaderIncludeBookmarks: true }
  });
  assert.equal(withBookmarks[0].entries.length, 3);
  assert.equal(withBookmarks[0].entries[2].entryType, "BOOKMARK");
});

test("moonreader handles simplified .mrexpt layout with inline chapter name and no leading ID", async () => {
  const mrexpt = [
    "#",
    "Project Hail Mary",
    "/sdcard/Books/phm.epub",
    "phm.epub",
    "Chapter 4: Grace",
    "4",
    "912",
    "30",
    "-65281",
    "1710000000000",
    "Funny line",
    "Amaze! Amaze! Amaze!"
  ].join("\n");

  const payloads = await moonreader.fetch({ fileName: "phm.mrexpt", fileText: mrexpt });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.title, "Project Hail Mary");
  assert.equal(payloads[0].entries[0].color, "pink");
  assert.equal(payloads[0].entries[0].locator, "Chapter 4: Grace · pos. 912");
  assert.equal(payloads[0].entries[0].note, "Funny line");
  assert.equal(payloads[0].entries[0].text, "Amaze! Amaze! Amaze!");
});

// ---------------------------------------------------------------------------
// Readwise / Universal CSV adapter tests
// ---------------------------------------------------------------------------

test("readwise-csv parses standard Readwise CSV with BOM, CRLF, mid-field quotes, and embedded commas/newlines", async () => {
  const csv =
    "\uFEFF" +
    [
      "Highlight,Book Title,Book Author,Amazon Book ID,Note,Color,Tags,Location Type,Location,Highlighted at,Document tags",
      '"Line one,\nline ""two""",Deep Work,Cal Newport,B00X47ZVXM,Focus note,yellow,productivity,page,42,2025-05-01T14:00:00Z,nonfiction',
      'He said "stay focused" every day.,Deep Work,Cal Newport,B00X47ZVXM,,blue,,location,1050,2025-05-02T14:00:00Z,'
    ].join("\r\n");

  assert.equal(readwiseCsv.canHandleFile("readwise-data.csv", csv), true);

  const payloads = await readwiseCsv.fetch({ fileName: "readwise-data.csv", fileText: csv });
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].book.sourceId, "readwise-csv");
  assert.equal(payloads[0].book.title, "Deep Work");
  assert.deepEqual(payloads[0].book.authors, ["Cal Newport"]);
  assert.equal(payloads[0].entries.length, 2);
  assert.equal(payloads[0].entries[0].text, 'Line one,\nline "two"');
  assert.equal(payloads[0].entries[0].note, "Focus note");
  assert.equal(payloads[0].entries[0].color, "yellow");
  assert.equal(payloads[0].entries[0].locator, "p. 42");
  assert.match(payloads[0].entries[0].syncId, /^readwise-csv:HIGHLIGHT:/);
  // Mid-field unquoted double-quotes preserved literally
  assert.equal(payloads[0].entries[1].text, 'He said "stay focused" every day.');
  assert.equal(payloads[0].entries[1].locator, "loc. 1050");
});

test("readwise-csv parses generic headers and keeps same-title books by different authors distinct", async () => {
  const csv = [
    "Book,Author,Quote,Comment,Chapter,Page,Colour,Date",
    "Reflections,Author A,First quote.,Note A,Intro,10,pink,2025-06-01",
    "Reflections,Author B,Second quote.,Note B,Ch 1,22,purple,2025-06-02"
  ].join("\n");

  assert.equal(readwiseCsv.canHandleFile("apple-books.csv", csv), true);

  const payloads = await readwiseCsv.fetch({ fileName: "apple-books.csv", fileText: csv });
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].book.title, "Reflections");
  assert.deepEqual(payloads[0].book.authors, ["Author A"]);
  assert.equal(payloads[0].entries[0].locator, "Intro (p. 10)");
  assert.equal(payloads[0].entries[0].color, "pink");

  assert.equal(payloads[1].book.title, "Reflections");
  assert.deepEqual(payloads[1].book.authors, ["Author B"]);
  assert.equal(payloads[1].entries[0].locator, "Ch 1 (p. 22)");
  assert.equal(payloads[1].entries[0].color, "purple");
  assert.notEqual(payloads[0].book.externalBookId, payloads[1].book.externalBookId);
});

// ---------------------------------------------------------------------------
// Auto-detection safety: unrelated, HTML, empty, and >4 KB sniffing
// ---------------------------------------------------------------------------

test("canHandleFile rejects empty and unrelated HTML files across all four adapters", () => {
  const html = "<!DOCTYPE html><html><body><h1>My Highlights</h1><blockquote>Hi</blockquote></body></html>";
  const cases = [
    ["empty.txt", ""],
    ["empty.csv", "   \n  "],
    ["page.html", html],
    ["page.htm", html],
    ["book.annot", html],
    ["book.mrexpt", html],
    ["book.json", html],
    ["book.md", html],
    ["book.csv", html]
  ];

  for (const [name, content] of cases) {
    assert.equal(kobo.canHandleFile(name, content), false, `kobo should reject ${name}`);
    assert.equal(readest.canHandleFile(name, content), false, `readest should reject ${name}`);
    assert.equal(moonreader.canHandleFile(name, content), false, `moonreader should reject ${name}`);
    assert.equal(readwiseCsv.canHandleFile(name, content), false, `readwise-csv should reject ${name}`);
  }
});

test("canHandleFile works on large files (>4 KB) by sniffing first 4 KB", () => {
  const pad = "x".repeat(5000);
  const bigReadestJson = `{"title":"Huge Book","bookHash":"h1","booknotes":[{"text":"${pad}"}]}`;
  assert.equal(readest.canHandleFile("huge.json", bigReadestJson), true);

  const bigKoboJson = `{"title":"Huge Kobo","volumeId":"v1","annotations":[{"text":"${pad}"}]}`;
  assert.equal(kobo.canHandleFile("huge.json", bigKoboJson), true);

  const bigReadwiseCsv = `Highlight,Book Title,Book Author\n"${pad}",Huge Book,Some Author`;
  assert.equal(readwiseCsv.canHandleFile("huge.csv", bigReadwiseCsv), true);
  // Non-.csv extension rejected by readwise-csv
  assert.equal(readwiseCsv.canHandleFile("huge.txt", bigReadwiseCsv), false);
});

// ---------------------------------------------------------------------------
// Wave 3 Review Gate: Cross-adapter collision matrix & friendly errors
// ---------------------------------------------------------------------------

test("kobo never hijacks Readest JSON (including >4 KB truncated, { books }, and kobo-named Readest files)", () => {
  const pad = "x".repeat(5000);
  const readestWithCfi = JSON.stringify({
    title: "Thinking, Fast and Slow",
    annotations: [
      {
        text: "A reliable way to make people believe in falsehoods is frequent repetition.",
        cfi: "epubcfi(/6/14!/4/2/1:0)",
        style: "highlight",
        createdAt: "2025-04-02T10:00:00Z"
      }
    ]
  });
  const readestBooknotes = JSON.stringify({
    title: "Thinking, Fast and Slow",
    bookHash: "abc123",
    booknotes: [{ text: "Quote", cfi: "epubcfi(/6/14!/4/2/1:0)" }]
  });
  const readestWrappedBooks = JSON.stringify({
    books: [
      {
        title: "Wrapped Readest",
        annotations: [{ text: "Quote", cfi: "epubcfi(/6/14!/4/2/1:0)", createdAt: "2025-04-02T10:00:00Z" }]
      }
    ]
  });
  const readestTruncatedBookHash = `{"title":"Huge","bookHash":"h1","annotations":[{"text":"${pad}","cfi":"epubcfi(/6/2)"}]}`;
  const readestTruncatedCfiOnly = `{"title":"Huge","annotations":[{"cfi":"epubcfi(/6/2)","text":"${pad}"}]}`;
  const libbyJson = JSON.stringify({
    readingJourney: { title: { text: "Dune", titleId: "42" }, highlights: [] }
  });
  const overdriveJson = JSON.stringify({ overdrive: true, title: "Dune", annotations: [{ text: "Quote" }] });
  const genericJson = JSON.stringify({ title: "Generic", annotations: [{ text: "Just text", note: "Just note" }] });

  for (const [name, content] of [
    ["export.json", readestWithCfi],
    ["kobo-readest.json", readestWithCfi],
    ["readest-export.json", genericJson],
    ["kobo-export.json", readestBooknotes],
    ["wrapped.json", readestWrappedBooks],
    ["huge-hash.json", readestTruncatedBookHash],
    ["huge-cfi.json", readestTruncatedCfiOnly],
    ["kobo-libby.json", libbyJson],
    ["overdrive.json", overdriveJson],
    ["generic.json", genericJson]
  ]) {
    assert.equal(kobo.canHandleFile(name, content), false, `kobo should NOT claim ${name}`);
  }

  assert.equal(readest.canHandleFile("export.json", readestWithCfi), true);
  assert.equal(readest.canHandleFile("wrapped.json", readestWrappedBooks), true);
  assert.equal(readest.canHandleFile("huge-hash.json", readestTruncatedBookHash), true);
  assert.equal(readest.canHandleFile("huge-cfi.json", readestTruncatedCfiOnly), true);
});

test("kobo never hijacks Libby CSV, Readwise CSV, or Kindle CSV", () => {
  const libbyCsv = [
    "Title,Author,Chapter,Quote,Note,Percent,Date",
    '"Dune","Frank Herbert","Ch 1","Fear is the mind-killer.","Note",12%,"2025-01-01"'
  ].join("\n");
  const readwiseCsvSample = [
    "Highlight,Book Title,Book Author,Chapter,Highlighted at",
    '"Fear is the mind-killer.","Dune","Frank Herbert","Ch 1","2025-01-01T10:00:00Z"'
  ].join("\n");
  const readwiseTagsCsv = [
    "Title,Author,Highlight,Chapter,Progress,Tags",
    '"Dune","Frank Herbert","Fear","Ch 1","12%","scifi"'
  ].join("\n");
  const kindleRowsCsv = [
    "Annotation Type,Location,Starred?,Annotation",
    '"Highlight (Yellow)","Location 100","","Fear is the mind-killer."'
  ].join("\n");
  const kindlePageCsv = [
    "Annotation Type,Page,Annotation",
    '"Highlight (Blue)","Page 42","Focus without distraction."'
  ].join("\n");
  const genericCsv = [
    "Title,Author,Chapter,Annotation,Date",
    '"Dune","Frank Herbert","Ch 1","Fear is the mind-killer.","2025-01-01"'
  ].join("\n");

  for (const [name, content] of [
    ["libby.csv", libbyCsv],
    ["kobo-libby.csv", libbyCsv],
    ["readwise.csv", readwiseCsvSample],
    ["kobo-readwise.csv", readwiseCsvSample],
    ["readwise-tags.csv", readwiseTagsCsv],
    ["kindle.csv", kindleRowsCsv],
    ["kindle-page.csv", kindlePageCsv],
    ["generic.csv", genericCsv]
  ]) {
    assert.equal(kobo.canHandleFile(name, content), false, `kobo should NOT claim ${name}`);
  }

  // Genuinely Kobo-specific CSV headers are still accepted
  const koboSpecificCases = [
    "Title,Annotation,Chapter Progress\nDune,Fear,0.12",
    "Title,Annotation,Volume ID\nDune,Fear,vol-1",
    "Title,Annotation,Date Created\nDune,Fear,2025-01-01T00:00:00Z",
    "Title,Chapter,Progress,Annotation\nDune,Ch 1,12%,Fear"
  ];
  for (const csv of koboSpecificCases) {
    assert.equal(kobo.canHandleFile("notes.csv", csv), true, `kobo should claim: ${csv.split("\n")[0]}`);
  }
});

test("{ books: [...] } wrapper works for kobo and readest canHandleFile", () => {
  const koboWrapped = JSON.stringify({
    books: [
      {
        title: "The Left Hand of Darkness",
        author: "Ursula K. Le Guin",
        volumeId: "kobo-vol-99",
        annotations: [
          { text: "Light is the left hand of darkness.", chapterProgress: 0.72, dateCreated: "2025-02-01T12:00:00Z" }
        ]
      }
    ]
  });
  assert.equal(kobo.canHandleFile("export.json", koboWrapped), true);
  assert.equal(readest.canHandleFile("export.json", koboWrapped), false);

  const readestWrapped = JSON.stringify({
    books: [
      {
        title: "Thinking, Fast and Slow",
        booknotes: [{ text: "Quote", cfi: "epubcfi(/6/14!/4/2/1:0)" }]
      }
    ]
  });
  assert.equal(readest.canHandleFile("export.json", readestWrapped), true);
  assert.equal(kobo.canHandleFile("export.json", readestWrapped), false);
});

test("kobo and readest emit friendly plain-English JSON errors", () => {
  assert.throws(
    () => kobo.parseJson("{broken json", "kobo.json"),
    /We couldn't read this file\. Try exporting it again from Kobo\./
  );
  assert.throws(
    () => kobo.parseJson('"just a string"', "kobo.json"),
    /This file doesn't look like a Kobo highlights export\./
  );
  assert.throws(
    () => readest.parseJson("{broken json", "readest.json"),
    /We couldn't read this file\. Try exporting it again from Readest\./
  );
});
