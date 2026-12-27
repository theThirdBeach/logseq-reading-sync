import test from "node:test";
import assert from "node:assert/strict";
import formatter from "../src/formatter.js";
import model from "../src/model.js";

test("note-first with note and quote puts locator and note on parent and quote on child", () => {
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:1",
    entryType: "NOTE",
    locator: "Book I",
    note: "Focus on what I control.",
    text: "You have power over your mind - not outside events."
  });

  const result = formatter.formatEntryBlocks(entry, { entryLayout: "note-first" });
  assert.equal(result.parentText, "Book I — Focus on what I control.");
  assert.equal(result.childText, "> You have power over your mind - not outside events.");
  assert.equal(result.parentIsQuote, false);
  assert.equal(result.childIsQuote, true);
  assert.equal(result.locator, "Book I");
});

test("note-first highlight-only with locator puts locator below quote, never prefixing blockquote", () => {
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:2",
    entryType: "HIGHLIGHT",
    locator: "Book I",
    text: "Waste no more time arguing."
  });

  const result = formatter.formatEntryBlocks(entry, { entryLayout: "note-first" });
  assert.equal(result.parentText, "> Waste no more time arguing.\n\n— Book I");
  assert.equal(result.parentText.includes("Book I — >"), false);
  assert.equal(result.childText, null);
  assert.equal(result.parentIsQuote, true);
  assert.equal(result.childIsQuote, false);
  assert.equal(result.locator, "Book I");
});

test("quote-first with locator and multiline quote puts > at column 0 on every line", () => {
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:3",
    entryType: "HIGHLIGHT",
    locator: "Chapter 1",
    text: "Line one\n\nLine three",
    note: "Great insight"
  });

  const result = formatter.formatEntryBlocks(entry, { entryLayout: "quote-first" });
  assert.equal(result.parentText, "> Line one\n>\n> Line three\n\n— Chapter 1");
  const quoteLines = result.parentText.split("\n").slice(0, 3);
  for (const line of quoteLines) {
    assert.ok(line.startsWith(">"), `Expected '>' at column 0 on line: ${JSON.stringify(line)}`);
  }
  assert.equal(result.childText, "Great insight");
  assert.equal(result.parentIsQuote, true);
  assert.equal(result.childIsQuote, false);
  assert.equal(result.locator, "Chapter 1");
});

test("flat layout with note and quote puts note on line 1 and > at column 0 on line 2", () => {
  const entry = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:4",
    entryType: "NOTE",
    locator: "Book V",
    note: "Reminder",
    text: "Do not act unwillingly.\nStay steady."
  });

  const result = formatter.formatEntryBlocks(entry, { entryLayout: "flat" });
  assert.equal(result.parentText, "Book V — Reminder\n> Do not act unwillingly.\n> Stay steady.");
  const lines = result.parentText.split("\n");
  assert.equal(lines[0], "Book V — Reminder");
  assert.ok(lines[1].startsWith("> "));
  assert.ok(lines[2].startsWith("> "));
  assert.equal(result.childText, null);
  assert.equal(result.parentIsQuote, false);
  assert.equal(result.childIsQuote, false);
  assert.equal(result.locator, "Book V");
});

test("quoteStyle quote-tag omits > prefix, sets parentIsQuote/childIsQuote, and returns locator", () => {
  const noteWithQuote = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:5",
    entryType: "NOTE",
    locator: "Book III",
    note: "My commentary",
    text: "Begin each day by telling yourself."
  });

  const resNoteFirst = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "note-first",
    quoteStyle: "quote-tag"
  });
  assert.equal(resNoteFirst.parentText, "Book III — My commentary");
  assert.equal(resNoteFirst.childText, "Begin each day by telling yourself.");
  assert.equal(resNoteFirst.childText.startsWith(">"), false);
  assert.equal(resNoteFirst.parentIsQuote, false);
  assert.equal(resNoteFirst.childIsQuote, true);
  assert.equal(resNoteFirst.locator, "Book III");

  const highlightOnly = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:6",
    entryType: "HIGHLIGHT",
    locator: "Book VI",
    text: "The best revenge is to be unlike him."
  });

  const resStandalone = formatter.formatEntryBlocks(highlightOnly, {
    entryLayout: "note-first",
    quoteStyle: "quote-tag"
  });
  assert.equal(resStandalone.parentText, "The best revenge is to be unlike him.");
  assert.equal(resStandalone.parentText.includes("> "), false);
  assert.equal(resStandalone.parentText.includes("— Book VI"), false);
  assert.equal(resStandalone.childText, null);
  assert.equal(resStandalone.parentIsQuote, true);
  assert.equal(resStandalone.childIsQuote, false);
  assert.equal(resStandalone.locator, "Book VI");

  const resQuoteFirst = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "quote-first",
    quoteStyle: "quote-tag"
  });
  assert.equal(resQuoteFirst.parentText, "Begin each day by telling yourself.");
  assert.equal(resQuoteFirst.childText, "My commentary");
  assert.equal(resQuoteFirst.parentIsQuote, true);
  assert.equal(resQuoteFirst.childIsQuote, false);
  assert.equal(resQuoteFirst.locator, "Book III");

  const resFlat = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "flat",
    quoteStyle: "quote-tag"
  });
  assert.equal(
    resFlat.parentText,
    "Book III — My commentary\nBegin each day by telling yourself."
  );
  assert.equal(resFlat.childText, null);
  assert.equal(resFlat.parentIsQuote, false);
  assert.equal(resFlat.childIsQuote, false);
  assert.equal(resFlat.locator, "Book III");
});

test("suppressLocator omits locator prefix and standalone attribution while preserving returned locator", () => {
  const noteWithQuote = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:7",
    entryType: "NOTE",
    locator: "Chapter 4",
    note: "Key takeaway",
    text: "Simplicity is hard."
  });

  const resNoteFirst = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "note-first",
    suppressLocator: true
  });
  assert.equal(resNoteFirst.parentText, "Key takeaway");
  assert.equal(resNoteFirst.childText, "> Simplicity is hard.");
  assert.equal(resNoteFirst.locator, "Chapter 4");

  const resFlat = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "flat",
    suppressLocator: true
  });
  assert.equal(resFlat.parentText, "Key takeaway\n> Simplicity is hard.");
  assert.equal(resFlat.locator, "Chapter 4");

  const highlightOnly = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:8",
    entryType: "HIGHLIGHT",
    locator: "Chapter 4",
    text: "Simplicity is hard."
  });

  const resHighlight = formatter.formatEntryBlocks(highlightOnly, {
    entryLayout: "note-first",
    suppressLocator: true
  });
  assert.equal(resHighlight.parentText, "> Simplicity is hard.");
  assert.equal(resHighlight.locator, "Chapter 4");

  const bookmark = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:BOOKMARK:9",
    entryType: "BOOKMARK",
    locator: "Chapter 4",
    text: "Stopped here"
  });

  const resBookmark = formatter.formatEntryBlocks(bookmark, { suppressLocator: true });
  assert.equal(resBookmark.parentText, "Bookmark — Stopped here");
  assert.equal(resBookmark.locator, "Chapter 4");
});

test("normalizeBlockTextForCompare strips Logseq system inline properties and reading-sync-* properties", () => {
  const raw = [
    "My note   \r",
    "id:: 674f9a1b-1234-4567-890a-bcdef0123456",
    "collapsed:: true",
    "heading:: 2",
    "logseq.order-list-type:: number",
    "Note:: preserved inside quote   ",
    "Processed?:: false  ",
    "reading-sync-id:: grimmory:NOTE:42",
    "reading-sync-hash:: abc123",
    "reading-sync-rendered-hash:: def456",
    "reading-sync-role:: synced-child",
    "Custom:: keep me   "
  ].join("\n");

  const normalized = formatter.normalizeBlockTextForCompare(raw);
  assert.equal(
    normalized,
    ["My note", "Note:: preserved inside quote", "Processed?:: false", "Custom:: keep me"].join("\n")
  );
  assert.equal(normalized.includes("reading-sync-"), false);
  assert.equal(normalized.includes("id::"), false);
  assert.equal(normalized.includes("collapsed::"), false);
  assert.equal(normalized.includes("heading::"), false);
  assert.equal(normalized.includes("logseq.order-list-type::"), false);
  assert.equal(normalized.includes("Note:: preserved inside quote"), true);
  assert.equal(formatter.normalizeBlockTextForCompare(null), "");
});

test("normalizeHeadingText strips markdown heading markers and normalizes case/whitespace", () => {
  assert.equal(formatter.normalizeHeadingText("# Title"), "title");
  assert.equal(formatter.normalizeHeadingText("## Reference Jots  "), "reference jots");
  assert.equal(formatter.normalizeHeadingText("###### Chapter VI\nExtra line"), "chapter vi");
  assert.equal(formatter.normalizeHeadingText("Synced Highlights"), "synced highlights");
  assert.equal(formatter.normalizeHeadingText(null), "");
});

test("quote-tag with hasLocationProp=false keeps locator visible unless suppressed", () => {
  const highlight = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:loc1",
    entryType: "HIGHLIGHT",
    locator: "Chapter 2, p. 18",
    text: "Keep your eyes on the stars."
  });

  const kept = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "quote-tag",
    hasLocationProp: false
  });
  assert.equal(kept.parentText, "Keep your eyes on the stars.\n— Chapter 2, p. 18");
  assert.equal(kept.parentIsQuote, true);
  assert.equal(kept.locator, "Chapter 2, p. 18");

  const suppressed = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "quote-tag",
    hasLocationProp: false,
    suppressLocator: true
  });
  assert.equal(suppressed.parentText, "Keep your eyes on the stars.");

  const defaultOpt = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "quote-tag"
  });
  assert.equal(defaultOpt.parentText, "Keep your eyes on the stars.");
});

test("includeSourceLink appends sanitized [[sourceTitle]] on blockquote quotes only", () => {
  const highlight = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:HIGHLIGHT:src1",
    entryType: "HIGHLIGHT",
    locator: "Book II",
    text: "Short is life."
  });

  const withLoc = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "blockquote",
    includeSourceLink: true,
    sourceTitle: "Meditations [[Copy]]\nEdition"
  });
  assert.equal(withLoc.parentText, "> Short is life.\n\n— Book II ([[Meditations Copy Edition]])");

  const withoutLoc = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "blockquote",
    suppressLocator: true,
    includeSourceLink: true,
    sourceTitle: "Meditations"
  });
  assert.equal(withoutLoc.parentText, "> Short is life.\n\n— [[Meditations]]");

  const noteWithQuote = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:src2",
    entryType: "NOTE",
    locator: "Book II",
    note: "Good reminder",
    text: "Short is life."
  });
  const noteFirst = formatter.formatEntryBlocks(noteWithQuote, {
    entryLayout: "note-first",
    quoteStyle: "blockquote",
    includeSourceLink: true,
    sourceTitle: "Meditations"
  });
  assert.equal(noteFirst.parentText, "Book II — Good reminder");
  assert.equal(noteFirst.childText, "> Short is life.\n\n— [[Meditations]]");

  const quoteTag = formatter.formatEntryBlocks(highlight, {
    quoteStyle: "quote-tag",
    includeSourceLink: true,
    sourceTitle: "Meditations"
  });
  assert.equal(quoteTag.parentText, "Short is life.");

  const noteOnly = model.normalizeEntry({
    sourceId: "grimmory",
    syncId: "grimmory:NOTE:src3",
    entryType: "NOTE",
    locator: "Book II",
    note: "Just a note"
  });
  const noteOnlyRes = formatter.formatEntryBlocks(noteOnly, {
    quoteStyle: "blockquote",
    includeSourceLink: true,
    sourceTitle: "Meditations"
  });
  assert.equal(noteOnlyRes.parentText, "Book II — Just a note");
});

test("sanitizeImportedText neutralizes Logseq macros, embeds, queries, and block refs", () => {
  const embed = formatter.sanitizeImportedText("{{embed ((674f9a1b-1234-4567-890a-bcdef0123456))}}");
  assert.equal(embed.includes("{{"), false);
  assert.equal(embed.includes("}}"), false);
  assert.equal(embed.includes("(("), false);
  assert.equal(embed.includes("))"), false);
  assert.equal(embed, "{\u200b{embed (\u200b(674f9a1b-1234-4567-890a-bcdef0123456)\u200b)}\u200b}");

  const query = formatter.sanitizeImportedText("{{query (and (todo) [[Work]])}}");
  assert.equal(query.includes("{{"), false);
  assert.equal(query.includes("}}"), false);
  assert.equal(query.includes("[[Work]]"), true);

  const renderer = formatter.sanitizeImportedText("{{renderer :tocgen}}");
  assert.equal(renderer.includes("{{"), false);
  assert.equal(renderer.includes("}}"), false);

  const triple = formatter.sanitizeImportedText("{{{embed ((abc))}}}");
  assert.equal(triple.includes("{{"), false);
  assert.equal(triple.includes("}}"), false);
  assert.equal(triple.includes("(("), false);
  assert.equal(triple.includes("))"), false);

  const blockRef = formatter.sanitizeImportedText("See ((secret-block-uuid)) for details.");
  assert.equal(blockRef.includes("(("), false);
  assert.equal(blockRef.includes("))"), false);
  assert.equal(blockRef, "See (\u200b(secret-block-uuid)\u200b) for details.");

  assert.equal(formatter.sanitizeImportedText(null), "");
  assert.equal(formatter.sanitizeImportedText(undefined), "");
  assert.equal(formatter.sanitizeImportedText(""), "");
});

test("sanitizeImportedText neutralizes unsafe markdown link schemes and preserves http(s) links", () => {
  assert.equal(
    formatter.sanitizeImportedText("[click](javascript:alert(1))"),
    "[click](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[mixed](JaVaScRiPt:alert(1))"),
    "[mixed](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[ws](  java\t\nscript:alert(1))"),
    "[ws](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[ctrl](\u0000javascript:void(0))"),
    "[ctrl](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[data](data:text/html,<script>alert(1)</script>)"),
    "[data](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[vbs](vbscript:msgbox(1))"),
    "[vbs](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[a] [b] [evil](javascript:alert(1)) and [ok](https://books.example.com/a_(b))"),
    "[a] [b] [evil](#blocked-unsafe-link) and [ok](https://books.example.com/a_(b))"
  );
  assert.equal(
    formatter.sanitizeImportedText("Read [docs](http://books.example.com) and [guide](https://books.example.com/x)."),
    "Read [docs](http://books.example.com) and [guide](https://books.example.com/x)."
  );

  // Label containing macro is also sanitized
  const combo = formatter.sanitizeImportedText("[{{embed ((x))}}](javascript:alert(1))");
  assert.equal(combo.includes("javascript:"), false);
  assert.equal(combo.includes("{{"), false);
  assert.equal(combo.includes("(("), false);
});

test("sanitizeImportedText preserves normal reading prose, punctuation, single braces, parens, and wikilinks", () => {
  const prose =
    `“Simplicity is the ultimate sophistication,” she wrote (p. 42) — see [[Design]] and {note: key}.`;
  assert.equal(formatter.sanitizeImportedText(prose), prose);
});

test("formatEntryBlocks sanitizes text, note, and locator across layouts", () => {
  const entry = model.normalizeEntry({
    sourceId: "kindle",
    syncId: "kindle:NOTE:hostile1",
    entryType: "NOTE",
    locator: "{{query [[Secrets]]}} p. 12",
    note: "Check [this](javascript:alert(1)) and ((uuid-1))",
    text: "{{embed ((uuid-2))}}\n[data](data:text/html,hi)"
  });

  const noteFirst = formatter.formatEntryBlocks(entry, { entryLayout: "note-first" });
  assert.equal(noteFirst.parentText.includes("{{"), false);
  assert.equal(noteFirst.parentText.includes("(("), false);
  assert.equal(noteFirst.parentText.includes("javascript:"), false);
  assert.equal(noteFirst.parentText.includes("#blocked-unsafe-link"), true);
  assert.equal(noteFirst.childText.includes("{{"), false);
  assert.equal(noteFirst.childText.includes("(("), false);
  assert.equal(noteFirst.childText.includes("data:"), false);
  assert.equal(noteFirst.childText.includes("#blocked-unsafe-link"), true);
  assert.equal(noteFirst.locator.includes("{{"), false);

  const quoteFirst = formatter.formatEntryBlocks(entry, { entryLayout: "quote-first" });
  assert.equal(quoteFirst.parentText.includes("{{"), false);
  assert.equal(quoteFirst.parentText.includes("data:"), false);
  assert.equal(quoteFirst.childText.includes("javascript:"), false);

  const flat = formatter.formatEntryBlocks(entry, { entryLayout: "flat" });
  assert.equal(flat.parentText.includes("{{"), false);
  assert.equal(flat.parentText.includes("javascript:"), false);
  assert.equal(flat.parentText.includes("data:"), false);
});

test("sanitizeImportedText closes angle-bracket, entity, autolink, ref-link, NBSP, query directive, and http-url-ref bypasses", () => {
  // Angle-bracket wrapped target inside markdown link
  assert.equal(
    formatter.sanitizeImportedText("[x](<javascript:alert(1)>)"),
    "[x](#blocked-unsafe-link)"
  );
  // HTML entity encoded colon
  assert.equal(
    formatter.sanitizeImportedText("[x](javascript&#58;alert(1))"),
    "[x](#blocked-unsafe-link)"
  );
  assert.equal(
    formatter.sanitizeImportedText("[x](javascript&#x3a;alert(1))"),
    "[x](#blocked-unsafe-link)"
  );
  // NBSP leading whitespace
  assert.equal(
    formatter.sanitizeImportedText("[x](\u00a0javascript:alert(1))"),
    "[x](#blocked-unsafe-link)"
  );
  // Standalone autolink
  assert.equal(
    formatter.sanitizeImportedText("Visit <javascript:alert(1)> or <data:text/html,hi>"),
    "Visit #blocked-unsafe-link or #blocked-unsafe-link"
  );
  // Reference-link definition
  assert.equal(
    formatter.sanitizeImportedText("[ref]: javascript:alert(1)"),
    "[ref]: #blocked-unsafe-link"
  );
  // Logseq query directives
  const queryBlocked = formatter.sanitizeImportedText("#+BEGIN_QUERY\n{:title \"x\"}\n#+END_QUERY");
  assert.equal(queryBlocked.includes("#+BEGIN_QUERY"), false);
  assert.equal(queryBlocked.includes("#+END_QUERY"), false);
  // Block ref inside https URL target
  const urlRef = formatter.sanitizeImportedText("[x](https://example.com/((uuid-secret)))");
  assert.equal(urlRef.includes("(("), false);
  assert.equal(urlRef.includes("uuid-secret))"), false);
  // Safe sourceTitle macro/ref neutralization
  const safeBlocks = formatter.formatEntryBlocks(
    model.normalizeEntry({
      sourceId: "kindle",
      syncId: "kindle:H:src1",
      entryType: "HIGHLIGHT",
      text: "Good quote",
      note: "Good note"
    }),
    { entryLayout: "note-first", includeSourceLink: true, sourceTitle: "Book {{embed ((secret))}}" }
  );
  assert.equal(safeBlocks.childText.includes("{{"), false);
  assert.equal(safeBlocks.childText.includes("(("), false);
});
