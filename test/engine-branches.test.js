import test from "node:test";
import assert from "node:assert/strict";

import model from "../src/model.js";
import formatter from "../src/formatter.js";
import { createGraphWriter } from "../src/graph-writer.js";
import constants, {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  MAX_SAMPLE_NOTES,
  stripLeadingColon,
  toEdnKeyword,
  toCamelCase,
  getEntityId,
  getEntityUuid,
  getEntityIdent,
  getEntityTitle,
  createAbortError,
  isAbortError,
  assertNotAborted,
  delay,
  toIdSet,
  normalizeIsbn,
  sanitizeWikiLinkText,
  sanitizeTemplateValue,
  formatSourceDisplayName,
  getFirstAuthor,
  truncateSampleText,
  pushSampleNote,
  recordCreatedBlock,
  getPluginId,
  safeCheckIsDbGraph,
  recordSyncIdOccurrence,
  flushSamePageDuplicateWarnings,
  isNoisyChapterHeading,
  unwrapOuterParens,
  splitChapterAndSubLocator,
  extractChapterHeading
} from "../src/engine/constants.js";
import {
  wrapReadOnlyNamespace,
  createReadOnlyLogseqProxy
} from "../src/engine/proxy.js";
import {
  normalizeSchemaEntity,
  extractPropString,
  extractKeywordIdent,
  isDbRefProperty,
  isNodeProperty,
  isManyCardinality,
  getPropertyKey,
  matchEntityScore,
  findBestByRank,
  findBestProperty,
  findBestTag,
  findByName,
  buildCandidateKeys,
  hasNonEmptyPropValue,
  readPropValue,
  isTruthyPropValue,
  parseInlineProperties,
  mergeNonEmptyProps,
  getBlockPropsMerged,
  getBlockRawText,
  parseColorTagMap,
  queryAllDbProperties,
  queryPropertyByIdent,
  resolveUpsertedProperty,
  makeTrackingDescriptor,
  getPropertyType,
  parseYearValue,
  makeMetaDescriptor,
  entityHasTag,
  addBlockTagIfMissing,
  setPropertySafe,
  detectTemplateTagCollision,
  ensureMissingColorTags,
  resolveSchema,
  ensureWritableSchema
} from "../src/engine/schema.js";
import {
  getTrackingAttrCandidates,
  buildBlockPullSpec,
  readDescriptorValue,
  isUnresolvedRefObject,
  findEntitiesBySyncIdGraphWide,
  findMarkdownBlockBySyncIdGraphWide,
  addToGlobalSyncIdMap,
  addToMdPageSyncIdMap,
  addToMdBlockSyncIdMap,
  extractMdBlockSyncId,
  prefetchGlobalMdSyncIdMap,
  prefetchGlobalDbSyncIdMap,
  prefetchMarkdownPages,
  loadDbBlockIndexForPage,
  resolveBlockTuple,
  indexBlocksRecursively,
  isMarkdownPreBlock,
  resolveMarkdownPreBlock,
  readPagePropsSafe,
  readBlockPropsSafe
} from "../src/engine/block-index.js";
import {
  renderBookPageTitle,
  buildDisambiguationCandidates,
  isSameBookIdentity,
  planBatchBookTitles,
  extractTagNamesFromMdProp,
  extractAliasList,
  tokenizeAuthorName,
  singleAuthorsMatch,
  splitPageAuthors,
  authorsOverlap,
  resolvePropDisplayString,
  findPageByIsbn,
  findPageByTitleOrAlias,
  inspectCandidatePage,
  ensureNodeEntity,
  ensureAuthorPage,
  ensureBookPage,
  ensureSectionBlock,
  ensureChapterBlock
} from "../src/engine/book-page.js";
import {
  preserveForeignInlineProps,
  buildMdBlockWithForeignAndTracking,
  buildMdBlockTextWithProps,
  formatMdTagToken,
  slugifyMdPropKey,
  appendMdTagIfMissing,
  appendMdQuoteTagProps,
  formatJournalEntryCounts,
  applyQuoteTagMetadata,
  formatEntryForSync,
  findSyncedChild,
  reconcileEntry
} from "../src/engine/reconcile.js";
import {
  syncPayloads,
  previewPayloads,
  filterAndDedupeEntries
} from "../src/sync-engine.js";

// ---------------------------------------------------------------------------
// 1. src/graph-writer.js
// ---------------------------------------------------------------------------

test("graph-writer: read/write primitives with missing and present Editor/DB methods", async () => {
  const emptyWriter = createGraphWriter({}, false);
  assert.equal(emptyWriter.isDbGraph, false);
  assert.equal(await emptyWriter.getPage("x"), null);
  assert.deepEqual(await emptyWriter.getAllPages(), []);
  assert.deepEqual(await emptyWriter.getPageBlocksTree("u"), []);
  assert.equal(await emptyWriter.getPageProperties("u"), null);
  assert.equal(await emptyWriter.getBlock("u"), null);
  assert.equal(await emptyWriter.getBlockProperties("u"), null);
  assert.deepEqual(await emptyWriter.getAllTags(), []);
  assert.deepEqual(await emptyWriter.getAllProperties(), []);
  assert.equal(await emptyWriter.getProperty("k"), null);
  assert.deepEqual(await emptyWriter.query("[:find ?e]"), []);
  assert.equal(await emptyWriter.addTagProperty("t1", ":p"), undefined);
  assert.equal(await emptyWriter.addBlockTag("b1", "t1"), undefined);
  assert.equal(await emptyWriter.upsertBlockProperty("b1", "k", "v"), undefined);
  assert.equal(await emptyWriter.insertBatchBlock("b1", [{ content: "hi" }]), null);

  const calls = [];
  const fullApi = {
    Editor: {
      getPage: async (n) => ({ name: n }),
      getAllPages: async () => null,
      getPageBlocksTree: async () => null,
      getPageProperties: async (u) => ({ u }),
      getBlock: async (u, opts) => ({ u, opts }),
      getBlockProperties: async (u) => ({ p: u }),
      getAllTags: async () => null,
      getAllProperties: async () => null,
      getProperty: async (k) => ({ ident: k }),
      createPage: async (...a) => (calls.push(["createPage", a]), { uuid: "p1" }),
      createJournalPage: async (...a) => (calls.push(["createJournalPage", a]), { uuid: "j1" }),
      createTag: async (...a) => (calls.push(["createTag", a]), { uuid: "t1" }),
      upsertProperty: async (...a) => (calls.push(["upsertProperty", a]), { id: 9 }),
      addTagProperty: async (...a) => (calls.push(["addTagProperty", a]), true),
      addBlockTag: async (...a) => (calls.push(["addBlockTag", a]), true),
      insertBlock: async (...a) => (calls.push(["insertBlock", a]), { uuid: "b1" }),
      appendBlockInPage: async (...a) => (calls.push(["appendBlockInPage", a]), { uuid: "ab" }),
      prependBlockInPage: async (...a) => (calls.push(["prependBlockInPage", a]), { uuid: "pb" }),
      updateBlock: async (...a) => (calls.push(["updateBlock", a]), true),
      upsertBlockProperty: async (...a) => (calls.push(["upsertBlockProperty", a]), true)
    },
    DB: {
      datascriptQuery: async (q, ...args) => [[q, ...args]]
    }
  };

  const dbWriter = createGraphWriter(fullApi, true);
  assert.equal(dbWriter.isDbGraph, true);
  assert.deepEqual(await dbWriter.getPage("Book"), { name: "Book" });
  assert.deepEqual(await dbWriter.getAllPages(), []);
  assert.deepEqual(await dbWriter.getPageBlocksTree("p1"), []);
  assert.deepEqual(await dbWriter.getPageProperties("p1"), { u: "p1" });
  assert.deepEqual(await dbWriter.getBlock("b1", { includeChildren: true }), {
    u: "b1",
    opts: { includeChildren: true }
  });
  assert.deepEqual(await dbWriter.getBlockProperties("b1"), { p: "b1" });
  assert.deepEqual(await dbWriter.getAllTags(), []);
  assert.deepEqual(await dbWriter.getAllProperties(), []);
  assert.deepEqual(await dbWriter.getProperty("author"), { ident: "author" });
  assert.deepEqual(await dbWriter.query("q", 1), [["q", 1]]);

  await dbWriter.createPage("P", { a: 1 }, { redirect: false });
  await dbWriter.createJournalPage("2026-01-01");
  await dbWriter.createTag("Book");
  await dbWriter.upsertProperty("reading-sync-id", { type: "string" });
  await dbWriter.addTagProperty("t1", ":prop");
  await dbWriter.addBlockTag("b1", "t1");
  await dbWriter.insertBlock("b0", "hello", { sibling: false });
  await dbWriter.appendBlockInPage("p1", "no-opts");
  await dbWriter.appendBlockInPage("p1", "with-opts", { page: true });
  await dbWriter.prependBlockInPage("p1", "no-opts");
  await dbWriter.prependBlockInPage("p1", "with-opts", { page: true });
  await dbWriter.updateBlock("b1", "no-opts");
  await dbWriter.updateBlock("b1", "with-opts", { properties: {} });
  await dbWriter.upsertBlockProperty("b1", "k", "v", { entityId: true });

  const appendCalls = calls.filter(([name]) => name === "appendBlockInPage");
  assert.equal(appendCalls[0][1].length, 2);
  assert.equal(appendCalls[1][1].length, 3);
  const prependCalls = calls.filter(([name]) => name === "prependBlockInPage");
  assert.equal(prependCalls[0][1].length, 2);
  assert.equal(prependCalls[1][1].length, 3);
  const updateCalls = calls.filter(([name]) => name === "updateBlock");
  assert.equal(updateCalls[0][1].length, 2);
  assert.equal(updateCalls[1][1].length, 3);
});

test("graph-writer: insertBatchBlock native path and sequential fallback branches", async () => {
  const nativeCalls = [];
  const nativeWriter = createGraphWriter(
    {
      Editor: {
        insertBatchBlock: async (src, batch, opts) => {
          nativeCalls.push({ src, batch, opts });
          return [{ uuid: "native-1" }];
        }
      }
    },
    true
  );
  const nativeRes = await nativeWriter.insertBatchBlock("src-1", [{ content: "A" }], {
    sibling: true
  });
  assert.equal(nativeRes[0].uuid, "native-1");
  assert.equal(nativeCalls.length, 1);

  // Fallback path with nested children, properties, null returns, before=true, sibling=true/false
  let counter = 0;
  const inserted = [];
  const propUpserts = [];
  const fallbackApi = {
    Editor: {
      insertBlock: async (target, content, opts) => {
        inserted.push({ target, content, opts });
        if (content === "RETURN_NULL") return null;
        if (content === "NO_UUID") return { content };
        counter++;
        return { uuid: `blk-${counter}`, content };
      },
      upsertBlockProperty: async (uuid, k, v) => {
        propUpserts.push({ uuid, k, v });
      }
    }
  };
  const fallbackWriter = createGraphWriter(fallbackApi, false);

  assert.deepEqual(await fallbackWriter.insertBatchBlock("src", []), []);
  assert.deepEqual(await fallbackWriter.insertBatchBlock("src", null), []);

  // Single non-array item without opts (sibling: false)
  const singleRes = await fallbackWriter.insertBatchBlock("src", {
    content: "Parent",
    properties: { a: "1" },
    children: [{ content: "RETURN_NULL" }, { content: "Child-1" }]
  });
  assert.equal(singleRes.length, 1);
  assert.equal(singleRes[0].children.length, 1);
  assert.equal(singleRes[0].children[0].content, "Child-1");
  assert.deepEqual(propUpserts, [{ uuid: "blk-1", k: "a", v: "1" }]);

  // sibling: true advances anchorUuid when uuid exists, keeps previous when null/no-uuid
  inserted.length = 0;
  const sibRes = await fallbackWriter.insertBatchBlock(
    "anchor-0",
    [{ content: "S1" }, { content: "NO_UUID" }, { content: "RETURN_NULL" }, { content: "S2" }],
    { sibling: true }
  );
  assert.equal(sibRes.length, 3);
  assert.equal(inserted[0].target, "anchor-0");
  assert.equal(inserted[1].target, "blk-3");
  assert.equal(inserted[2].target, "blk-3");
  assert.equal(inserted[3].target, "blk-3");

  // before: true inserts in reverse order and unshifts results
  inserted.length = 0;
  const beforeRes = await fallbackWriter.insertBatchBlock(
    "top-anchor",
    [{ content: "First" }, { content: "RETURN_NULL" }, { content: "Second" }],
    { before: true }
  );
  assert.deepEqual(
    beforeRes.map((b) => b.content),
    ["First", "Second"]
  );
  assert.deepEqual(
    inserted.map((c) => c.content),
    ["Second", "RETURN_NULL", "First"]
  );

  // Fallback without upsertBlockProperty skips properties cleanly
  const noPropWriter = createGraphWriter(
    {
      Editor: {
        insertBlock: async (_t, content) => ({ uuid: "np-1", content })
      }
    },
    false
  );
  const npRes = await noPropWriter.insertBatchBlock("src", [
    { content: "WithProps", properties: { x: 1 } }
  ]);
  assert.equal(npRes.length, 1);
});

// ---------------------------------------------------------------------------
// 2. src/engine/constants.js
// ---------------------------------------------------------------------------

test("constants: string/entity helpers, abort helpers, ISBN, chapter splitting, and trackers", async () => {
  assert.equal(stripLeadingColon(null), "");
  assert.equal(stripLeadingColon(":::foo/bar"), "foo/bar");
  assert.equal(toEdnKeyword(null), null);
  assert.equal(toEdnKeyword(":::"), null);
  assert.equal(toEdnKeyword("has space"), null);
  assert.equal(toEdnKeyword(":plugin.property/sync-id"), ":plugin.property/sync-id");

  assert.equal(toCamelCase(null), "");
  assert.equal(toCamelCase("  :::  "), "");
  assert.equal(toCamelCase("Author"), "author");
  assert.equal(toCamelCase(":reading-sync_content hash"), "readingSyncContentHash");

  assert.equal(getEntityId(null), undefined);
  assert.equal(getEntityId("x"), undefined);
  assert.equal(getEntityId({ id: 0, "db/id": 9 }), 0);
  assert.equal(getEntityId({ "db/id": 42 }), 42);
  assert.equal(getEntityId({}), undefined);

  assert.equal(getEntityUuid(null), undefined);
  assert.equal(getEntityUuid({ uuid: "u-1" }), "u-1");
  assert.equal(getEntityUuid({ "block/uuid": "u-2" }), "u-2");
  assert.equal(getEntityUuid({}), undefined);

  assert.equal(getEntityIdent(null), "");
  assert.equal(getEntityIdent({ ident: ":user.class/Book" }), "user.class/Book");
  assert.equal(getEntityIdent({ "db/ident": ":db/ident-val" }), "db/ident-val");
  assert.equal(getEntityIdent({}), "");

  assert.equal(getEntityTitle(null), "");
  assert.equal(getEntityTitle({ title: " T1 " }), "T1");
  assert.equal(getEntityTitle({ "block/title": " T2 " }), "T2");
  assert.equal(getEntityTitle({ originalName: " T3 " }), "T3");
  assert.equal(getEntityTitle({ name: " t4 " }), "t4");
  assert.equal(getEntityTitle({}), "");

  const abortErr = createAbortError();
  assert.equal(isAbortError(abortErr), true);
  assert.equal(isAbortError(null), false);
  assert.equal(isAbortError(new Error("other")), false);
  assert.doesNotThrow(() => assertNotAborted(null));
  assert.doesNotThrow(() => assertNotAborted(() => false));
  assert.throws(() => assertNotAborted(() => true), (err) => isAbortError(err));

  await delay(1);

  const existingSet = new Set(["a"]);
  assert.equal(toIdSet(null), null);
  assert.equal(toIdSet("bad"), null);
  assert.equal(toIdSet(existingSet), existingSet);
  assert.deepEqual(Array.from(toIdSet([" x ", null, ""])), ["x"]);

  assert.equal(normalizeIsbn("0-306-40615-2"), "9780306406157");
  assert.equal(normalizeIsbn("custom-id_99!"), "CUSTOMID99");
  assert.equal(normalizeIsbn(null), "");

  assert.equal(sanitizeWikiLinkText(null), "");
  assert.equal(sanitizeWikiLinkText("[[Hello]]\r\n[[World]]\n  Test"), "Hello World Test");
  assert.equal(sanitizeTemplateValue("Part 1/2 [[Title]]"), "Part 1 - 2 Title");

  assert.equal(formatSourceDisplayName(""), "Unknown");
  assert.equal(formatSourceDisplayName("KINDLE"), "Kindle");
  assert.equal(formatSourceDisplayName("pocket"), "Pocket");

  assert.equal(getFirstAuthor(null), "");
  assert.equal(getFirstAuthor({ authors: [] }), "");
  assert.equal(getFirstAuthor({ authors: ["Ursula/Le Guin", "Second"] }), "Ursula - Le Guin");

  assert.equal(truncateSampleText(null), "");
  assert.equal(truncateSampleText("short", 10), "short");
  assert.equal(truncateSampleText("abcdefghij", 6), "abcde…");

  pushSampleNote(null, {});
  pushSampleNote({}, {});
  const sampleStats = { sampleNotes: [] };
  for (let i = 0; i < MAX_SAMPLE_NOTES + 2; i++) {
    pushSampleNote(sampleStats, {
      bookTitle: i === 0 ? "" : `Book ${i}`,
      parentText: `Parent ${i}`,
      childText: i === 1 ? "Child" : ""
    });
  }
  assert.equal(sampleStats.sampleNotes.length, MAX_SAMPLE_NOTES);
  assert.equal(sampleStats.sampleNotes[0].bookTitle, "Untitled");
  assert.equal(sampleStats.sampleNotes[0].childText, null);
  assert.equal(sampleStats.sampleNotes[1].childText, "Child");

  recordCreatedBlock(null, {});
  const noArrStats = {};
  recordCreatedBlock(noArrStats, {});
  assert.equal(noArrStats.createdBlocksTotal, 1);

  const createdStats = { createdBlocks: [] };
  recordCreatedBlock(createdStats, {});
  assert.equal(createdStats.createdBlocks[0].bookTitle, "Untitled");
  assert.equal(createdStats.createdBlocks[0].entryType, "HIGHLIGHT");

  assert.equal(getPluginId(null), constants.DEFAULT_PLUGIN_ID);
  assert.equal(getPluginId({ baseInfo: { id: "   " } }), constants.DEFAULT_PLUGIN_ID);
  assert.equal(getPluginId({ baseInfo: { id: "my-plugin" } }), "my-plugin");

  assert.equal(await safeCheckIsDbGraph(null), false);
  assert.equal(
    await safeCheckIsDbGraph({ App: { checkCurrentIsDbGraph: async () => true } }),
    true
  );
  assert.equal(
    await safeCheckIsDbGraph({
      App: {
        checkCurrentIsDbGraph: async () => {
          throw new Error("fail");
        }
      }
    }),
    false
  );

  const dup = new Map();
  recordSyncIdOccurrence(null, "s", "b");
  recordSyncIdOccurrence(dup, "", "b");
  recordSyncIdOccurrence(dup, "sid-single", "b1");
  recordSyncIdOccurrence(dup, "sid-dup", "b1");
  recordSyncIdOccurrence(dup, "sid-dup", "b2");
  const warnStats = { warnings: [] };
  flushSamePageDuplicateWarnings(null, warnStats);
  flushSamePageDuplicateWarnings(dup, null);
  flushSamePageDuplicateWarnings(dup, warnStats);
  assert.equal(warnStats.warnings.length, 1);
  assert.match(warnStats.warnings[0], /sid-dup/);

  assert.equal(isNoisyChapterHeading(null), true);
  assert.equal(isNoisyChapterHeading("33.5%"), true);
  assert.equal(isNoisyChapterHeading("Loc. 100-110"), true);
  assert.equal(isNoisyChapterHeading("Chapter 4"), false);
  assert.equal(unwrapOuterParens(null), "");
  assert.equal(unwrapOuterParens("(Loc 12)"), "Loc 12");
  assert.equal(unwrapOuterParens("Loc 12"), "Loc 12");

  // splitChapterAndSubLocator branches
  assert.deepEqual(splitChapterAndSubLocator({ entryType: "BOOK_NOTE", locator: "Notebook" }), {
    chapter: "Book Notes",
    subLocator: ""
  });
  assert.deepEqual(splitChapterAndSubLocator({ entryType: "BOOK_NOTE", locator: "p. 9" }), {
    chapter: "Book Notes",
    subLocator: "p. 9"
  });
  assert.deepEqual(splitChapterAndSubLocator("notebook"), {
    chapter: "Book Notes",
    subLocator: ""
  });
  assert.deepEqual(splitChapterAndSubLocator({ chapter: "Page 12", locator: "Page 12" }), {
    chapter: "",
    subLocator: "Page 12"
  });
  assert.deepEqual(
    splitChapterAndSubLocator({
      chapter: "Chapter 3",
      locator: "Chapter 3 · (Loc 120)"
    }),
    { chapter: "Chapter 3", subLocator: "Loc 120" }
  );
  assert.deepEqual(
    splitChapterAndSubLocator({
      chapter: "Chapter 3",
      locator: "Loc 120"
    }),
    { chapter: "Chapter 3", subLocator: "Loc 120" }
  );
  assert.deepEqual(splitChapterAndSubLocator("Ch. 2 - Page 15"), {
    chapter: "Ch. 2",
    subLocator: "Page 15"
  });
  assert.deepEqual(splitChapterAndSubLocator("15% - Page 15"), {
    chapter: "15% - Page 15",
    subLocator: ""
  });
  assert.deepEqual(splitChapterAndSubLocator("42%"), {
    chapter: "",
    subLocator: "42%"
  });
  assert.deepEqual(splitChapterAndSubLocator(""), {
    chapter: "",
    subLocator: ""
  });
  assert.equal(extractChapterHeading("Part I, loc 44"), "Part I");
});

// ---------------------------------------------------------------------------
// 3. src/engine/proxy.js
// ---------------------------------------------------------------------------

test("proxy: createReadOnlyLogseqProxy primitives, caching, blocked writes, and getters", async () => {
  assert.equal(wrapReadOnlyNamespace(null, new Set(), "Editor"), null);
  assert.equal(wrapReadOnlyNamespace(123, new Set(), "Editor"), 123);
  assert.equal(createReadOnlyLogseqProxy(null), null);
  assert.equal(createReadOnlyLogseqProxy("primitive"), "primitive");

  const sym = Symbol("tag");
  const nsNoPrefix = wrapReadOnlyNamespace({ ok: () => "yes", [sym]: "s" }, new Set(["ok"]), "");
  assert.equal(nsNoPrefix.then, undefined);
  assert.equal(nsNoPrefix.ok(), "yes");
  assert.equal(nsNoPrefix[sym], "s");
  assert.throws(() => nsNoPrefix.mutate(), /Blocked write attempt during preview: mutate/);

  const priv = new WeakMap();
  const editorObj = {
    version: 1,
    getPage(name) {
      return `${priv.get(this)}:${name}`;
    },
    createPage() {
      return "should-not-run";
    }
  };
  priv.set(editorObj, "bound-ok");

  const rawApi = {
    [sym]: "root-sym",
    baseInfo: { id: "test-plugin" },
    get settings() {
      return { a: 1 };
    },
    Editor: editorObj,
    App: {
      getCurrentGraph: () => ({ name: "g" }),
      quit: () => {}
    },
    DB: null,
    UI: {
      showMsg: () => "msg"
    },
    updateSettings: () => {}
  };

  const proxy = createReadOnlyLogseqProxy(rawApi);
  assert.equal(proxy.then, undefined);
  assert.equal(proxy[sym], "root-sym");
  assert.equal(proxy.baseInfo.id, "test-plugin");
  assert.deepEqual(proxy.settings, { a: 1 });

  // WeakMap / receiver binding preserved + proxy caching
  const ed1 = proxy.Editor;
  const ed2 = proxy.Editor;
  assert.equal(ed1, ed2);
  assert.equal(ed1.getPage("Book"), "bound-ok:Book");
  assert.throws(
    () => ed1.createPage("Book"),
    /Blocked write attempt during preview: Editor\.createPage/
  );

  // Replacing namespace object refreshes cache; null namespace passes through
  assert.equal(proxy.DB, null);
  rawApi.Editor = { getPage: () => "v2" };
  assert.notEqual(proxy.Editor, ed1);
  assert.equal(proxy.Editor.getPage(), "v2");

  // App allowed vs blocked
  assert.deepEqual(proxy.App.getCurrentGraph(), { name: "g" });
  assert.throws(() => proxy.App.quit(), /Blocked write attempt during preview: App\.quit/);

  // Top-level blocked & unlisted properties (including UI.*)
  assert.throws(
    () => proxy.updateSettings({}),
    /Blocked write attempt during preview: updateSettings/
  );
  assert.throws(() => proxy.UI(), /Blocked write attempt during preview: UI/);

  // Getter error propagation on allowed property
  const throwingApi = createReadOnlyLogseqProxy({
    get settings() {
      throw new Error("getter-boom");
    }
  });
  assert.throws(() => throwingApi.settings, /getter-boom/);
});

// ---------------------------------------------------------------------------
// 4. src/engine/schema.js (including Item 2 createMissingColorTags & Item 3 detectTemplateTagCollision)
// ---------------------------------------------------------------------------

test("schema: property/entity classifiers, ranking, year parsing, and entityHasTag branches", async () => {
  assert.equal(normalizeSchemaEntity(null), null);
  assert.deepEqual(
    normalizeSchemaEntity({
      "db/id": 7,
      "block/uuid": "u7",
      "db/ident": ":user.property/author",
      "block/title": "Author",
      "block/name": "author"
    }),
    {
      "db/id": 7,
      id: 7,
      "block/uuid": "u7",
      uuid: "u7",
      "db/ident": ":user.property/author",
      ident: "user.property/author",
      "block/title": "Author",
      title: "Author",
      "block/name": "author",
      name: "author"
    }
  );
  assert.equal(normalizeSchemaEntity({ ident: ":foo" }).ident, "foo");

  // extractPropString depth > 5, arrays, objects, primitives
  const deep = [[[[[[["too-deep"]]]]]]];
  assert.equal(extractPropString(deep), "");
  assert.equal(extractPropString(null), "");
  assert.equal(extractPropString(42), "42");
  assert.equal(extractPropString(false), "false");
  assert.equal(
    extractPropString([
      " a ",
      "",
      { title: "T" },
      { "block/title": "BT" },
      { content: "C" },
      {},
      Symbol("x")
    ]),
    "a, T, BT, C"
  );

  assert.equal(extractKeywordIdent(null), "");
  assert.equal(extractKeywordIdent(123), "");
  assert.equal(extractKeywordIdent(":DB.Type/Ref"), "db.type/ref");
  assert.equal(extractKeywordIdent({ "db/ident": ":Many" }), "many");
  assert.equal(extractKeywordIdent({ ident: ":Node" }), "node");
  assert.equal(extractKeywordIdent({ title: "Default" }), "default");
  assert.equal(extractKeywordIdent({ "block/title": "Number" }), "number");
  assert.equal(extractKeywordIdent({}), "");

  assert.equal(isDbRefProperty(null), false);
  assert.equal(isDbRefProperty({ "db/valueType": ":db.type/ref" }), true);
  assert.equal(isDbRefProperty({ properties: { "db/valueType": "db.type/ref" } }), true);
  assert.equal(isDbRefProperty({ valueType: ":db.type/ref" }), true);
  assert.equal(isDbRefProperty({ "logseq.property/type": ":default" }), true);
  assert.equal(
    isDbRefProperty({
      properties: { "logseq.property/type": "default", "db/valueType": "db.type/string" }
    }),
    false
  );

  assert.equal(isNodeProperty(null), false);
  assert.equal(isNodeProperty({ "logseq.property/type": ":node" }), true);
  assert.equal(isNodeProperty({ properties: { "logseq.property/type": ":foo/node" } }), true);
  assert.equal(isNodeProperty({ "logseq.property/type": "string" }), false);
  assert.equal(isNodeProperty({ type: "property" }), false);
  assert.equal(isNodeProperty({ type: ":custom/node" }), true);

  assert.equal(isManyCardinality(null), false);
  assert.equal(isManyCardinality({ "db/cardinality": ":db.cardinality/many" }), true);
  assert.equal(isManyCardinality({ properties: { "db/cardinality": "many" } }), true);
  assert.equal(isManyCardinality({ "logseq.property/cardinality": "many" }), true);
  assert.equal(
    isManyCardinality({ properties: { "logseq.property/cardinality": ":foo/many" } }),
    true
  );
  assert.equal(isManyCardinality({ cardinality: "one" }), false);

  assert.equal(getPropertyKey({ ident: ":p1" }, "fb"), "p1");
  assert.equal(getPropertyKey({ name: ":p2" }, "fb"), "p2");
  assert.equal(getPropertyKey({ title: "P3" }, "fb"), "P3");
  assert.equal(getPropertyKey(null, "fb"), "fb");

  // Ranking tiers
  assert.equal(matchEntityScore(null, "book", "tag", null), null);
  assert.equal(findBestByRank(null, "book", "tag", null), null);
  assert.equal(findBestByRank([], "", "tag", null), null);

  const tags = [
    { ident: "other.ns/book", title: "Other" },
    { ident: "logseq.class/book", title: "Book" },
    { ident: "user.class/book", title: "Book" }
  ];
  assert.equal(findBestTag(tags, "Book").ident, "user.class/book");

  const props = [
    { ident: "other/sync-id" },
    { ident: "user.property/sync-id" },
    { ident: "logseq.property/sync-id" },
    { ident: "sync-id" },
    { ident: "plugin.property.my-plug/sync-id" }
  ];
  assert.equal(findBestProperty(props, "sync-id", "my-plug").ident, "plugin.property.my-plug/sync-id");
  assert.equal(findByName(props, "sync-id").ident, "user.property/sync-id");

  assert.ok(buildCandidateKeys("reading-sync-id", "fallback").includes("readingSyncId"));
  assert.equal(hasNonEmptyPropValue(null), false);
  assert.equal(hasNonEmptyPropValue("   "), false);
  assert.equal(hasNonEmptyPropValue([]), false);
  assert.equal(hasNonEmptyPropValue({}), false);
  assert.equal(hasNonEmptyPropValue(0), true);
  assert.equal(readPropValue(null, null, "a"), undefined);
  assert.equal(readPropValue({ a: "  ", A: "ok" }, "A", "a"), "ok");

  assert.equal(isTruthyPropValue(null), false);
  assert.equal(isTruthyPropValue(true), true);
  assert.equal(isTruthyPropValue(0), false);
  assert.equal(isTruthyPropValue(1), true);
  assert.equal(isTruthyPropValue("yes"), true);
  assert.equal(isTruthyPropValue("no"), false);
  assert.equal(isTruthyPropValue("   "), false);
  assert.equal(isTruthyPropValue("maybe"), false);

  assert.deepEqual({ ...parseInlineProperties("") }, {});
  const inline = parseInlineProperties("Author:: Ada\r\nnot-a-prop\nYear:: 1843");
  assert.equal(inline.author, "1843" ? "Ada" : "");
  assert.equal(inline.year, "1843");

  assert.deepEqual({ ...mergeNonEmptyProps(null, { a: "", b: "1" }, { b: "2" }) }, { b: "2" });
  assert.equal(getBlockPropsMerged({ content: "k:: v" }).k, "v");

  assert.equal(getBlockRawText(null, true), "");
  assert.equal(getBlockRawText({ "block/title": "bt" }, true), "bt");
  assert.equal(getBlockRawText({ content: "c" }, true), "c");
  assert.equal(getBlockRawText({ "block/content": "bc" }, true), "bc");
  assert.equal(getBlockRawText({}, true), "");
  assert.equal(getBlockRawText({ title: "t" }, false), "t");
  assert.equal(getBlockRawText({ "block/title": "bt" }, false), "bt");
  assert.equal(getBlockRawText({}, false), "");

  assert.deepEqual({ ...parseColorTagMap(null) }, {});
  assert.deepEqual(
    { ...parseColorTagMap("yellow = #Star, , noeq, =bad, bad=, Green = Action") },
    {
      yellow: "Star",
      green: "Action"
    }
  );

  assert.equal(getPropertyType(null), "");
  assert.equal(getPropertyType({ "logseq.property/type": ":logseq.property/number" }), "number");
  assert.equal(getPropertyType({ type: "class" }), "");
  assert.equal(getPropertyType({ type: ":custom/url" }), "url");

  assert.equal(parseYearValue("2020", null), "2020");
  assert.equal(parseYearValue("2020", { type: "number", entity: {} }), 2020);
  assert.equal(parseYearValue("  ", { entity: { "db/valueType": ":db.type/long" } }), null);
  assert.equal(parseYearValue("199x", { entity: { "db/valueType": ":db.type/number" } }), null);
  assert.equal(makeMetaDescriptor(null, "Author"), null);

  // entityHasTag + addBlockTagIfMissing + setPropertySafe
  const tagEntity = { id: 10, uuid: "tag-u", ident: ":user.class/Book", title: "Book" };
  assert.equal(await entityHasTag({}, null, tagEntity, true), false);
  assert.equal(await entityHasTag({}, { tags: [null, 10] }, tagEntity, true), true);
  assert.equal(await entityHasTag({}, { tags: ["tag-u"] }, tagEntity, true), true);
  assert.equal(await entityHasTag({}, { tags: [":user.class/book"] }, tagEntity, true), true);
  assert.equal(await entityHasTag({}, { "block/tags": [{ title: "Book" }] }, tagEntity, true), true);
  assert.equal(await entityHasTag({}, { id: 1 }, tagEntity, true, true), false);

  const queryApi = {
    DB: {
      datascriptQuery: async (_q, id) => {
        if (id === 99) throw new Error("db err");
        return [[{ "db/id": 10 }]];
      }
    },
    Editor: {
      addBlockTag: async () => true,
      upsertBlockProperty: async () => true
    }
  };
  assert.equal(await entityHasTag(queryApi, { id: 1 }, tagEntity, true), true);
  assert.equal(await entityHasTag(queryApi, { id: 99 }, tagEntity, true), false);

  assert.equal(await addBlockTagIfMissing({}, { uuid: "e1" }, tagEntity, true), false);
  assert.equal(await addBlockTagIfMissing(queryApi, {}, tagEntity, true), false);
  assert.equal(
    await addBlockTagIfMissing(queryApi, { uuid: "e1", tags: [10] }, tagEntity, true),
    false
  );
  assert.equal(await addBlockTagIfMissing(queryApi, { uuid: "e1" }, tagEntity, true), true);

  await setPropertySafe({}, "b1", "k", "v");
  await setPropertySafe(queryApi, "b1", "k", "v");
});

test("schema (Item 3): detectTemplateTagCollision across DB/MD templates and preview warnings", async () => {
  const dbSchema = {
    isDbGraph: true,
    tags: [
      { id: 1, uuid: "t-book", ident: "user.class/Book", title: "Book" },
      { id: 2, uuid: "t-lit", ident: "user.class/Literature", title: "Literature" }
    ]
  };

  assert.equal(detectTemplateTagCollision({ bookPageTitleTemplate: "Book/{{title}}" }, null), null);
  assert.equal(
    detectTemplateTagCollision(
      { bookPageTitleTemplate: "Book/{{title}}" },
      { isDbGraph: false, tags: dbSchema.tags }
    ),
    null
  );

  // Direct collision with configured bookTag "Book"
  assert.deepEqual(
    detectTemplateTagCollision({ bookPageTitleTemplate: "Book/{{title}}" }, dbSchema),
    {
      parentSegment: "Book",
      template: "Book/{{title}}",
      suggestedTemplate: "{{title}} (Book)"
    }
  );

  // Collision with another existing DB tag in schema.tags + custom collisionSuffix
  assert.deepEqual(
    detectTemplateTagCollision(
      { bookPageTitleTemplate: "Literature/{{title}}", collisionSuffix: "Note" },
      dbSchema
    ),
    {
      parentSegment: "Literature",
      template: "Literature/{{title}}",
      suggestedTemplate: "{{title}} (Note)"
    }
  );

  // pageTitleCollisionPolicy === "namespace" collides when bookTag is "Books" or #Books tag exists
  assert.deepEqual(
    detectTemplateTagCollision(
      {
        bookPageTitleTemplate: "{{title}}",
        pageTitleCollisionPolicy: "namespace",
        bookTag: "Books"
      },
      dbSchema
    ),
    {
      parentSegment: "Books",
      template: "{{title}}",
      suggestedTemplate: "{{title}} (Book)"
    }
  );
  // And returns null when policy === "namespace" and "Books" is neither bookTag nor in schema.tags
  assert.equal(
    detectTemplateTagCollision(
      {
        bookPageTitleTemplate: "{{title}}",
        pageTitleCollisionPolicy: "namespace",
        bookTag: "Book"
      },
      dbSchema
    ),
    null
  );

  // Dynamic parent segment or non-tag static prefix -> null
  assert.equal(
    detectTemplateTagCollision({ bookPageTitleTemplate: "{{author}}/{{title}}" }, dbSchema),
    null
  );
  assert.equal(
    detectTemplateTagCollision({ bookPageTitleTemplate: "Reading/{{title}}" }, dbSchema),
    null
  );
  assert.equal(detectTemplateTagCollision({ bookPageTitleTemplate: "{{title}}" }, dbSchema), null);

  // Verify syncPayloads(..., { dryRun: true }) surfaces proactive warning & schemaReport.templateTagCollision
  const mockDbApi = {
    App: { checkCurrentIsDbGraph: async () => true },
    Editor: {
      getAllTags: async () => [{ id: 1, uuid: "t-book", title: "Book" }],
      getAllProperties: async () => [],
      getPage: async () => null
    },
    DB: { datascriptQuery: async () => [] }
  };
  const previewStats = await previewPayloads(
    mockDbApi,
    [
      {
        book: { externalBookId: "b-1", title: "Clean Code", authors: ["Robert Martin"] },
        entries: [{ syncId: "e-1", text: "Keep functions small.", contentHash: "h1" }]
      }
    ],
    { bookPageTitleTemplate: "Book/{{title}}" }
  );
  assert.deepEqual(previewStats.schemaReport.templateTagCollision, {
    parentSegment: "Book",
    template: "Book/{{title}}",
    suggestedTemplate: "{{title}} (Book)"
  });
  assert.ok(
    previewStats.warnings.some((w) => w.includes('Page title template "Book/{{title}}"'))
  );
});

test("schema (Item 2): createMissingColorTags in resolveSchema, ensureWritableSchema, and ensureMissingColorTags", async () => {
  const createdTagCalls = [];
  let allTagsState = [{ id: 1, uuid: "t-book", title: "Book" }];

  const makeApi = (createTagImpl, getAllTagsImpl) => ({
    App: { checkCurrentIsDbGraph: async () => true },
    Editor: {
      getAllTags: getAllTagsImpl || (async () => allTagsState),
      getAllProperties: async () => [],
      upsertProperty: async (name) => ({
        id: 100 + name.length,
        uuid: `u-${name}`,
        ident: `plugin.property.logseq-reading-sync/${name}`,
        title: name
      }),
      createTag:
        createTagImpl ||
        (async (name) => {
          createdTagCalls.push(name);
          if (name === "YellowTag") {
            return { id: 201, uuid: "u-yellow", title: "YellowTag" };
          }
          if (name === "BlueTag") {
            allTagsState.push({ id: 202, uuid: "u-blue", title: "BlueTag" });
            return 202;
          }
          if (name === "GreenTag") {
            return "u-green-str";
          }
          return null;
        }),
      addTagProperty: async () => {
        throw new Error("non-fatal attach rejection");
      }
    },
    DB: {
      datascriptQuery: async () => {
        throw new Error("force Editor fallbacks");
      }
    }
  });

  // 1. createMissingColorTags: false -> does not create tags, willCreateColorTags is []
  const schemaDisabled = await resolveSchema(
    makeApi(),
    {
      colorTagMap: "yellow=YellowTag, blue=BlueTag",
      createMissingColorTags: false
    },
    true,
    { dryRun: false }
  );
  assert.equal(createdTagCalls.length, 0);
  assert.deepEqual(schemaDisabled.missingColorTags, ["YellowTag", "BlueTag"]);
  assert.deepEqual(schemaDisabled.willCreateColorTags, []);

  // 2. createMissingColorTags: true in dryRun -> does not mutate, populates willCreateColorTags
  const schemaDry = await resolveSchema(
    makeApi(),
    {
      colorTagMap: "yellow=YellowTag, blue=BlueTag, dup=yellowtag",
      createMissingColorTags: true
    },
    true,
    { dryRun: true }
  );
  assert.equal(createdTagCalls.length, 0);
  assert.deepEqual(schemaDry.missingColorTags, ["YellowTag", "BlueTag"]);
  assert.deepEqual(schemaDry.willCreateColorTags, ["YellowTag", "BlueTag"]);

  // 3. ensureWritableSchema on prefetched dryRun schema creates tags via object, numeric ID (getAllTags), string UUID, and unresolvable null
  const throwingTagsApi = makeApi(
    async (name) => {
      createdTagCalls.push(name);
      if (name === "ObjHydrate") return { uuid: "u-obj-notitle" };
      if (name === "NumHydrate") return 303;
      if (name === "StrHydrate") return "u-str-304";
      return null;
    },
    async () => {
      throw new Error("getAllTags unavailable");
    }
  );
  schemaDry.missingColorTags = [
    "Book", // already in schema.tags -> skipped without createTag!
    "ObjHydrate",
    "NumHydrate",
    "StrHydrate",
    "NullUnresolved"
  ];
  await ensureWritableSchema(
    throwingTagsApi,
    null,
    schemaDry,
    {
      colorTagMap: "a=ObjHydrate",
      createMissingColorTags: true,
      createMissingMetadataProperties: true,
      processedProperty: "Processed"
    },
    () => false
  );
  assert.deepEqual(createdTagCalls, [
    "ObjHydrate",
    "NumHydrate",
    "StrHydrate",
    "NullUnresolved"
  ]);
  assert.ok(findBestTag(schemaDry.tags, "ObjHydrate"));
  assert.ok(findBestTag(schemaDry.tags, "NumHydrate"));
  assert.ok(findBestTag(schemaDry.tags, "StrHydrate"));
  assert.deepEqual(schemaDry.missingColorTags, ["NullUnresolved"]);

  // 4. Live resolveSchema with createMissingColorTags: true & getAllTags resolution by returned numeric ID
  createdTagCalls.length = 0;
  allTagsState = [{ id: 1, uuid: "t-book", title: "Book" }];
  const liveSchema = await resolveSchema(
    makeApi(),
    {
      colorTagMap: "yellow=YellowTag, blue=BlueTag, green=GreenTag",
      createMissingColorTags: true,
      createMissingMetadataProperties: true,
      processedProperty: "Processed"
    },
    true,
    { dryRun: false }
  );
  assert.deepEqual(createdTagCalls, ["YellowTag", "BlueTag", "GreenTag"]);
  assert.deepEqual(liveSchema.missingColorTags, []);

  // 5. Abort check inside ensureMissingColorTags & guard no-op
  await ensureMissingColorTags({}, null, null, {}, () => false);
  await assert.rejects(
    () =>
      ensureMissingColorTags(
        makeApi(),
        null,
        { isDbGraph: true, tags: [], missingColorTags: ["AbortTag"] },
        { createMissingColorTags: true },
        () => true
      ),
    (err) => isAbortError(err)
  );

  // 6. Markdown resolveSchema with processedProperty + resolveUpsertedProperty fallbacks
  const mdSchema = await resolveSchema({}, { processedProperty: "done" }, false);
  assert.equal(mdSchema.processedProp.name, "done");
  assert.deepEqual(await queryAllDbProperties({}), []);
  assert.equal(await queryPropertyByIdent({}, ":x"), null);
  const fallbackUpsertSchema = { pluginId: "p", properties: [] };
  const resolvedFallbackObj = await resolveUpsertedProperty(
    {
      Editor: {
        getProperty: async () => null,
        getAllProperties: async () => []
      }
    },
    "custom-prop",
    { id: 88, title: "custom-prop" },
    fallbackUpsertSchema,
    "p"
  );
  assert.equal(resolvedFallbackObj.id, 88);
});

// ---------------------------------------------------------------------------
// 5. src/engine/block-index.js
// ---------------------------------------------------------------------------

test("block-index: DB & Markdown global prefetch, page/block props, pre-block, and duplicate tracking", async () => {
  assert.deepEqual(getTrackingAttrCandidates("reading-sync-id", PROP_SYNC_ID, "plug"), [
    ":reading-sync-id",
    ":plugin.property.plug/reading-sync-id"
  ]);
  const spec = buildBlockPullSpec([
    null,
    "reading-sync-id",
    "reading-sync-id",
    { ident: "ref-prop", isRef: true }
  ]);
  assert.match(spec, /\{:ref-prop \[:db\/id :block\/title\]\}/);
  assert.match(buildBlockPullSpec([{ ident: "p", isRef: false }], "ref"), /\{:p /);
  assert.doesNotMatch(buildBlockPullSpec([{ ident: "p", isRef: true }], "scalar"), /\{:p /);

  assert.equal(readDescriptorValue(null, null), undefined);
  assert.equal(
    readDescriptorValue({ properties: { "reading-sync-id": "s1" } }, { ident: "reading-sync-id", name: PROP_SYNC_ID }),
    "s1"
  );
  assert.equal(isUnresolvedRefObject({ "db/id": 5 }), true);
  assert.equal(isUnresolvedRefObject({ "db/id": 5, "block/title": "ok" }), false);
  assert.equal(isUnresolvedRefObject(null), false);

  // findEntitiesBySyncIdGraphWide & findMarkdownBlockBySyncIdGraphWide
  assert.equal((await findEntitiesBySyncIdGraphWide({}, "s1", null)).match, null);
  assert.equal((await findMarkdownBlockBySyncIdGraphWide({}, "")).match, null);
  assert.equal((await findMarkdownBlockBySyncIdGraphWide({}, "s1")).match, null);

  const dbWideApi = {
    DB: {
      datascriptQuery: async (q) => {
        if (q.includes(":block/title ?target")) throw new Error("not ref");
        return [
          [{ "db/id": 1, "block/uuid": "p-u", "block/name": "book-page" }],
          [{ "db/id": 2, "block/uuid": "b-u", "block/title": "quote" }],
          [{ "db/id": 2, "block/uuid": "b-u", "block/title": "quote" }]
        ];
      }
    }
  };
  const pageHits = await findEntitiesBySyncIdGraphWide(
    dbWideApi,
    "sid-1",
    { ident: "reading-sync-id", isRef: true },
    { entityKind: "page" }
  );
  assert.equal(pageHits.duplicateCount, 1);
  assert.equal(pageHits.match["block/uuid"], "p-u");

  const blockHits = await findEntitiesBySyncIdGraphWide(
    dbWideApi,
    "sid-1",
    { ident: "reading-sync-id", isRef: false },
    { entityKind: "block" }
  );
  assert.equal(blockHits.duplicateCount, 1);
  assert.equal(blockHits.match["block/uuid"], "b-u");

  const mdWideApi = {
    DB: {
      datascriptQuery: async (q) => {
        if (q.includes(":where [?b :block/properties-text-values")) {
          throw new Error("unsupported");
        }
        return [
          [{ "block/uuid": "page-1", "block/name": "page" }],
          [{ "block/uuid": "pre-1", "block/pre-block?": true }],
          [{ "block/uuid": "blk-1", "block/content": "quote" }],
          [{ "block/uuid": "blk-2", "block/content": "quote dup" }]
        ];
      }
    }
  };
  const mdHits = await findMarkdownBlockBySyncIdGraphWide(mdWideApi, "sid-md");
  assert.equal(mdHits.duplicateCount, 2);
  assert.equal(mdHits.match["block/uuid"], "blk-1");

  // prefetchGlobalDbSyncIdMap: missing DB, failing query, and two-pass unresolved ref -> resolved ref
  assert.equal((await prefetchGlobalDbSyncIdMap({}, { isDbGraph: true })).supported, false);
  assert.equal(
    (
      await prefetchGlobalDbSyncIdMap(
        {
          DB: {
            datascriptQuery: async () => {
              throw new Error("all fail");
            }
          }
        },
        { isDbGraph: true, pluginId: "plug", trackingProps: {} }
      )
    ).supported,
    false
  );

  const twoPassDbApi = {
    DB: {
      datascriptQuery: async (q) => {
        const isRefPull = q.includes("{:plugin.property.plug/reading-sync-id");
        if (!isRefPull) {
          // Scalar pass returns unresolved db/id ref -> triggers alt ref pull pass!
          return [
            [
              {
                "db/id": 11,
                "block/uuid": "b-11",
                "block/page": { "db/id": 500 },
                "plugin.property.plug/reading-sync-id": { "db/id": 900 }
              }
            ]
          ];
        }
        return [
          [
            {
              "db/id": 11,
              "block/uuid": "b-11",
              "block/page": { "db/id": 500 },
              "plugin.property.plug/reading-sync-id": { "db/id": 900, "block/title": "sid-ref-11" }
            }
          ],
          [
            {
              "db/id": 12,
              "block/uuid": "p-12",
              "block/name": "my-book",
              "plugin.property.plug/reading-sync-id": { "db/id": 901, "block/title": "book-sid" }
            }
          ]
        ];
      }
    }
  };
  const dbPrefetch = await prefetchGlobalDbSyncIdMap(twoPassDbApi, {
    isDbGraph: true,
    pluginId: "plug",
    trackingProps: {
      syncId: { name: PROP_SYNC_ID, ident: "plugin.property.plug/reading-sync-id", isRef: false }
    }
  });
  assert.equal(dbPrefetch.supported, true);
  assert.equal(dbPrefetch.map.get("sid-ref-11")[0].pageId, 500);
  assert.equal(dbPrefetch.blockPageIds.has(500), true);
  assert.equal(dbPrefetch.map.get("book-sid")[0].isPage, true);

  // prefetchMarkdownPages (getAllPages + single-pass datascriptQuery success vs throw)
  const mdCacheOk = { pagePropsCache: new Map(), preBlockLoaded: new Set() };
  await prefetchMarkdownPages(
    {
      Editor: {
        getAllPages: async () => [
          { uuid: "mp-1", name: "book-a", properties: { "reading-sync-id": "book-ext-a" } }
        ],
        getPageProperties: async () => null
      },
      DB: {
        datascriptQuery: async () => [
          [{ "block/uuid": "mb-1", "block/content": "hi\nreading-sync-id:: md-sid-1" }],
          [{ "block/uuid": "mp-skip", "block/name": "book-a" }],
          [{ "block/uuid": "mpre-skip", "preBlock?": true }]
        ]
      }
    },
    mdCacheOk
  );
  assert.equal(mdCacheOk.mdPageSyncIdMap.get("book-ext-a")[0].uuid, "mp-1");
  assert.equal(mdCacheOk.mdBlockPrefetchSupported, true);
  assert.equal(mdCacheOk.mdBlockSyncIdMap.get("md-sid-1")[0]["block/uuid"], "mb-1");

  const mdCacheFail = { pagePropsCache: new Map(), preBlockLoaded: new Set() };
  await prefetchMarkdownPages(
    {
      Editor: { getAllPages: async () => [] },
      DB: {
        datascriptQuery: async () => {
          throw new Error("no md query");
        }
      }
    },
    mdCacheFail
  );
  assert.equal(mdCacheFail.mdBlockPrefetchSupported, false);

  // Pre-block resolution & readPagePropsSafe / readBlockPropsSafe
  assert.equal(isMarkdownPreBlock(null), false);
  assert.equal(isMarkdownPreBlock({ content: "tags:: Book\nreading-sync-id:: 1" }), true);
  assert.equal(isMarkdownPreBlock({ content: "Normal paragraph" }), false);
  assert.equal(await resolveMarkdownPreBlock({}, null, () => false, false), null);

  const preInsApi = {
    Editor: {
      getPageBlocksTree: async () => [{ uuid: "first-regular", content: "Hello" }],
      insertBlock: async () => ({ uuid: "inserted-pre" })
    }
  };
  assert.equal(
    (await resolveMarkdownPreBlock(preInsApi, { uuid: "p1" }, () => false, true)).uuid,
    "first-regular"
  );
  assert.equal(
    (await resolveMarkdownPreBlock(preInsApi, { uuid: "p1" }, () => false, false)).uuid,
    "inserted-pre"
  );
  const emptyPreApi = {
    Editor: {
      getPageBlocksTree: async () => {
        throw new Error("tree err");
      },
      appendBlockInPage: async () => ({ uuid: "appended-pre" })
    }
  };
  assert.equal(await resolveMarkdownPreBlock(emptyPreApi, { uuid: "p1" }, () => false, true), null);
  assert.equal(
    (await resolveMarkdownPreBlock(emptyPreApi, { uuid: "p1" }, () => false, false)).uuid,
    "appended-pre"
  );

  assert.deepEqual({ ...(await readPagePropsSafe({}, null)) }, {});
  const propsCache = new Map();
  const preLoaded = new Set();
  const mdPropsApi = {
    Editor: {
      getPageProperties: async () => {
        throw new Error("err");
      },
      getPageBlocksTree: async () => [
        {
          uuid: "pre-b",
          "preBlock?": true,
          properties: { author: "Ada" },
          propertiesTextValues: { year: "1843" },
          content: "reading-sync-id:: ext-ada"
        }
      ],
      getBlockProperties: async () => ({ extra: "ok" })
    }
  };
  const rp1 = await readPagePropsSafe(mdPropsApi, { uuid: "p-ada" }, false, propsCache, {
    preBlockLoaded: preLoaded
  });
  assert.equal(rp1["reading-sync-id"], "ext-ada");
  // Second call hits cache
  const rp2 = await readPagePropsSafe(mdPropsApi, { uuid: "p-ada" }, false, propsCache, {
    preBlockLoaded: preLoaded
  });
  assert.equal(rp2, rp1);
  assert.equal((await readBlockPropsSafe(mdPropsApi, { uuid: "b1" })).extra, "ok");

  // loadDbBlockIndexForPage & indexBlocksRecursively with duplicate syncIds and tuple resolution
  assert.equal((await loadDbBlockIndexForPage({}, 1, "p-u", { isDbGraph: false }, {})).size, 0);
  const idxStats = { warnings: [] };
  const dbIdxSchema = {
    isDbGraph: true,
    pluginId: "plug",
    trackingProps: {
      syncId: { name: PROP_SYNC_ID, ident: "reading-sync-id", isRef: false },
      contentHash: { name: PROP_CONTENT_HASH, ident: "reading-sync-hash", isRef: false },
      renderedHash: { name: PROP_RENDERED_HASH, ident: "reading-sync-rendered-hash", isRef: false },
      role: { name: PROP_ROLE, ident: "reading-sync-role", isRef: false }
    },
    processedProp: { name: "Processed", ident: "user.property/processed", isRef: false }
  };
  const pageIdx = await loadDbBlockIndexForPage(
    {
      DB: {
        datascriptQuery: async () => [
          [{ "db/id": 1, "block/uuid": "page-uuid", "reading-sync-id": "ignore-page" }],
          [{ "db/id": 2, "block/uuid": "dup-a", "block/title": "First", "reading-sync-id": "dup-1" }],
          [
            {
              "db/id": 3,
              "block/uuid": "dup-b",
              "block/title": "Second",
              "reading-sync-id": "dup-1",
              "reading-sync-hash": "h-merged",
              "reading-sync-rendered-hash": "rh-merged",
              "reading-sync-role": "r-merged",
              "user.property/processed": true
            }
          ]
        ]
      }
    },
    10,
    "page-uuid",
    dbIdxSchema,
    idxStats
  );
  assert.equal(pageIdx.get("dup-1").block.uuid, "dup-a");
  assert.equal(pageIdx.get("dup-1").resolvedProps.contentHash, "h-merged");
  assert.equal(pageIdx.get("dup-1").resolvedProps.processed, true);
  assert.equal(idxStats.warnings.length, 1);

  assert.equal(await resolveBlockTuple({}, ["uuid", "missing"]), null);
  const treeBySync = new Map();
  const treeByUuid = new Map();
  const treeStats = { warnings: [] };
  await indexBlocksRecursively(
    {
      Editor: {
        getBlock: async (u) =>
          u === "tuple-ok"
            ? {
                uuid: "tuple-ok",
                content: "Child\nreading-sync-id:: tree-dup",
                children: []
              }
            : { id: 77, content: "NoUuid\nreading-sync-id:: tree-dup" }
      }
    },
    [
      {
        uuid: "parent-1",
        content: "Parent",
        children: [["uuid", "tuple-ok"], ["uuid", "no-uuid"]]
      }
    ],
    treeBySync,
    treeByUuid,
    dbIdxSchema,
    treeStats
  );
  assert.equal(treeBySync.get("tree-dup").block.uuid, "tuple-ok");
  assert.equal(treeStats.warnings.length, 1);

  // Map helper guard coverage
  const gCtx = { globalSyncIdMap: new Map(), prefetchedBlockPageIds: new Set() };
  addToGlobalSyncIdMap(gCtx, "s1", {}, false); // no uuid/id -> skipped
  addToGlobalSyncIdMap(gCtx, "s1", { id: 5, pageId: 9 }, false);
  addToGlobalSyncIdMap(gCtx, "s1", { id: 5, pageId: 9 }, false); // duplicate skipped
  assert.equal(gCtx.globalSyncIdMap.get("s1").length, 1);
  const mCtx = { mdPageSyncIdMap: new Map(), mdBlockSyncIdMap: new Map() };
  addToMdPageSyncIdMap(mCtx, "ps1", { uuid: "pu1" });
  addToMdPageSyncIdMap(mCtx, "ps1", { uuid: "pu1" });
  addToMdBlockSyncIdMap(mCtx, "bs1", {}); // no uuid -> skipped
  addToMdBlockSyncIdMap(mCtx, "bs1", { uuid: "bu1" });
  addToMdBlockSyncIdMap(mCtx, "bs1", { uuid: "bu1" });
  assert.equal(mCtx.mdPageSyncIdMap.get("ps1").length, 1);
  assert.equal(mCtx.mdBlockSyncIdMap.get("bs1").length, 1);
  assert.equal(extractMdBlockSyncId(null), "");
});

// ---------------------------------------------------------------------------
// 6. src/engine/book-page.js
// ---------------------------------------------------------------------------

test("book-page: renderBookPageTitle, planBatchBookTitles, author matching, and ISBN/alias lookups", async () => {
  assert.equal(
    renderBookPageTitle(
      {
        title: "Deep Work",
        authors: ["Cal Newport"],
        year: "2016",
        sourceId: "kindle"
      },
      { bookPageTitleTemplate: "Reading//{{source}}/{{title}} ({{author}}, {{year}})" }
    ),
    "Reading/Kindle/Deep Work (Cal Newport, 2016)"
  );
  // Empty placeholders + cleanup + fallback to "Untitled Book"
  assert.equal(
    renderBookPageTitle(
      { title: "", authors: [], year: "" },
      { bookPageTitleTemplate: " / ({{author}}, {{year}}) / " }
    ),
    "Untitled Book"
  );

  // Batch disambiguation for two different books with same title + same-identity sharing
  const plans = planBatchBookTitles(
    [
      {
        book: { externalBookId: "id-1", title: "Dune", authors: ["Frank Herbert"], year: "1965" },
        entries: [{ syncId: "e1", text: "A" }]
      },
      {
        book: { externalBookId: "id-2", title: "Dune", authors: ["Brian Herbert"], year: "2000" },
        entries: [{ syncId: "e2", text: "B" }]
      },
      {
        book: { externalBookId: "id-1", title: "Dune", authors: ["Frank Herbert"] },
        entries: [{ syncId: "e3", text: "C" }]
      },
      {
        book: { externalBookId: "id-empty", title: "Skipped" },
        entries: [{ syncId: "e4", text: "No note" }]
      }
    ],
    { onlyEntriesWithNotes: false }
  );
  assert.equal(plans.get(0).targetTitle, "Dune (Frank Herbert)");
  assert.equal(plans.get(1).targetTitle, "Dune (Brian Herbert)");
  assert.equal(plans.get(2).targetTitle, "Dune (Frank Herbert)");

  // Numbered fallback when two distinct books have no author/year/source metadata
  const numPlans = planBatchBookTitles(
    [
      { book: { externalBookId: "x1", title: "Notes" }, entries: [{ syncId: "s1", text: "1" }] },
      { book: { externalBookId: "x2", title: "Notes" }, entries: [{ syncId: "s2", text: "2" }] }
    ],
    {}
  );
  assert.notEqual(numPlans.get(0).targetTitle, numPlans.get(1).targetTitle);

  assert.equal(isSameBookIdentity(null, null), false);
  assert.equal(
    isSameBookIdentity({ isbn: "0-306-40615-2" }, { isbn: "978-0-306-40615-7" }),
    true
  );
  assert.ok(
    buildDisambiguationCandidates("Focus", { authors: ["A"] }, { namespaceFirst: true, collisionSuffix: "Book" })
      .includes("Books/Focus")
  );

  // Tags, aliases, and author matching
  assert.deepEqual(extractTagNamesFromMdProp("#Book, [[Reading List]]"), ["book", "reading list"]);
  assert.deepEqual(extractAliasList(["[[Alt Title]]", "#Second"]), ["Alt Title", "Second"]);
  assert.deepEqual(tokenizeAuthorName("[[Martin Luther King, Jr. PhD]]"), [
    "martin",
    "luther",
    "king"
  ]);
  assert.equal(singleAuthorsMatch(["j", "tolkien"], ["john", "ronald", "tolkien"]), true);
  assert.equal(singleAuthorsMatch(["john", "smith"], ["jane", "smith"]), false);
  assert.equal(splitPageAuthors("Jr., Ada Lovelace & C. Babbage").length, 2);
  assert.equal(authorsOverlap(["Charles Babbage"], "Ada Lovelace and C. Babbage"), true);
  assert.equal(authorsOverlap([], "Ada Lovelace"), false);

  // resolvePropDisplayString & findPageByIsbn & findPageByTitleOrAlias
  const isbnApi = {
    Editor: {
      getPage: async (arg) => {
        if (arg === 55) return { title: "Resolved Ref" };
        if (arg === "p-isbn-u") return { id: 9, uuid: "p-isbn-u", title: "ISBN Book", name: "isbn-book" };
        return null;
      }
    },
    DB: {
      datascriptQuery: async (q) => {
        if (q.includes(":in $ ?target")) return []; // force scan fallback
        return [[{ "db/id": 9, "block/uuid": "p-isbn-u", "block/name": "isbn-book", "user.property/isbn": "9780306406157" }]];
      }
    }
  };
  assert.equal(
    await resolvePropDisplayString(isbnApi, [{ "db/id": 55 }, "Literal"], true),
    "Resolved Ref, Literal"
  );
  const foundDbIsbn = await findPageByIsbn(
    isbnApi,
    "0-306-40615-2",
    {
      isDbGraph: true,
      properties: [{ id: 1, ident: "user.property/isbn", title: "ISBN" }],
      metaProps: {}
    },
    null,
    {}
  );
  assert.equal(foundDbIsbn.uuid, "p-isbn-u");

  const mdPages = [
    { uuid: "md-1", title: "MD Book", properties: { isbn: "9780306406157", alias: "My Alias" } }
  ];
  assert.equal(
    (await findPageByIsbn({}, "0-306-40615-2", { isDbGraph: false }, mdPages, {})).uuid,
    "md-1"
  );
  assert.equal((await findPageByTitleOrAlias({}, "my alias", mdPages)).uuid, "md-1");

  assert.equal(await ensureAuthorPage({}, "", { isDbGraph: true }, false, () => false), null);
  assert.equal(
    await ensureNodeEntity({ Editor: { getPage: async () => null } }, "Ada", { isDbGraph: true }, null, true, () => false),
    null
  );
});

test("book-page: ensureBookPage DB namespace parent creation, tag collision fallback, collision policies, and metadata filling", async () => {
  // Case A & B: DB namespace missing parent creation vs colliding tag fallback
  const pagesByTitle = new Map();
  const createdPages = [];
  const upsertedProps = [];
  const dbTags = [
    { id: 1, uuid: "t-book", ident: "user.class/Book", title: "Book" },
    { id: 2, uuid: "t-author", ident: "user.class/Author", title: "Author" }
  ];
  const dbSchema = {
    isDbGraph: true,
    pluginId: "logseq-reading-sync",
    tags: dbTags,
    bookTag: dbTags[0],
    authorTag: dbTags[1],
    properties: [],
    trackingProps: {
      syncId: {
        name: PROP_SYNC_ID,
        ident: "plugin.property.logseq-reading-sync/reading-sync-id",
        isRef: false,
        hasEntity: true
      }
    },
    metaProps: {
      author: makeMetaDescriptor(
        {
          id: 11,
          ident: "user.property/author",
          title: "Author",
          "logseq.property/type": ":node",
          "db/cardinality": ":db.cardinality/one"
        },
        "Author"
      ),
      year: makeMetaDescriptor(
        { id: 12, ident: "user.property/year", title: "Year", "logseq.property/type": ":number" },
        "Year"
      ),
      url: makeMetaDescriptor(
        { id: 13, ident: "user.property/url", title: "External URL" },
        "External URL"
      ),
      citation: makeMetaDescriptor(
        { id: 14, ident: "user.property/citation", title: "Citation" },
        "Citation"
      ),
      status: makeMetaDescriptor(
        { id: 15, ident: "user.property/status", title: "Status" },
        "Status"
      ),
      isbn: makeMetaDescriptor(
        { id: 16, ident: "user.property/isbn", title: "ISBN" },
        "ISBN"
      )
    }
  };

  let nextId = 500;
  const dbApi = {
    Editor: {
      getPage: async (name) => pagesByTitle.get(String(name).toLowerCase()) || null,
      getPageProperties: async (uuid) => {
        for (const p of pagesByTitle.values()) {
          if (p.uuid === uuid) return p.properties;
        }
        return {};
      },
      createPage: async (name, properties = {}) => {
        if (name.includes("/")) {
          const parents = name.split("/").slice(0, -1);
          let prefix = "";
          for (const seg of parents) {
            prefix = prefix ? `${prefix}/${seg}` : seg;
            // Tag collision or missing parent triggers Logseq's real error!
            const isTag = dbTags.some((t) => t.title.toLowerCase() === seg.toLowerCase());
            if (isTag || !pagesByTitle.has(prefix.toLowerCase())) {
              throw new Error("Cannot create this page unless all parents are pages");
            }
          }
        }
        const p = {
          id: nextId++,
          uuid: `u-${nextId}`,
          title: name,
          name: name.toLowerCase(),
          properties: { ...properties },
          tags: []
        };
        pagesByTitle.set(name.toLowerCase(), p);
        createdPages.push(name);
        return p;
      },
      addBlockTag: async () => true,
      upsertBlockProperty: async (uuid, key, val) => {
        upsertedProps.push({ uuid, key, val });
        for (const p of pagesByTitle.values()) {
          if (p.uuid === uuid) p.properties[key] = val;
        }
      }
    },
    DB: {
      datascriptQuery: async () => []
    }
  };

  // A: Non-tag namespace "Reading/2026/Clean Architecture" auto-creates missing parent pages!
  const statsA = { warnings: [] };
  const resA = await ensureBookPage(
    dbApi,
    {
      externalBookId: "ext-ca",
      title: "Clean Architecture",
      authors: ["Robert Martin", "Co Author"],
      year: "circa 2017", // non-numeric -> triggers warning & skips numeric year write
      externalUrl: "https://example.com/ca",
      citation: "Martin 2017",
      isbn: "9780134494166"
    },
    dbSchema,
    {
      bookPageTitleTemplate: "Reading/2026/{{title}}",
      defaultBookStatus: "Reading"
    },
    { dryRun: false },
    statsA
  );
  assert.equal(resA.page.title, "Reading/2026/Clean Architecture");
  assert.ok(createdPages.includes("Reading"));
  assert.ok(createdPages.includes("Reading/2026"));
  assert.ok(statsA.warnings.some((w) => w.includes('cardinality "one"')));
  assert.ok(statsA.warnings.some((w) => w.includes("non-numeric year")));

  // B: Tag-colliding namespace "Book/Refactoring" catches error and falls back to "Refactoring (Book)"!
  const statsB = { warnings: [] };
  // Also pre-populate a preserved property check on numeric year
  const resB = await ensureBookPage(
    dbApi,
    {
      externalBookId: "ext-ref",
      title: "Refactoring",
      authors: ["Martin Fowler"],
      year: "2018"
    },
    {
      ...dbSchema,
      metaProps: {
        ...dbSchema.metaProps,
        author: makeMetaDescriptor(
          {
            id: 21,
            ident: "user.property/authors",
            title: "Authors",
            "logseq.property/type": ":node",
            "db/cardinality": ":db.cardinality/many"
          },
          "Authors"
        )
      }
    },
    { bookPageTitleTemplate: "Book/{{title}}" },
    { dryRun: false },
    statsB
  );
  assert.equal(resB.page.title, "Refactoring (Book)");
  assert.ok(statsB.warnings.some((w) => w.includes('because "Book" is a tag')));
  assert.ok(upsertedProps.some((u) => u.key === "user.property/year" && u.val === 2018));

  // C: Concept-page collision policies ("disambiguate", "namespace", "attach") on Markdown graph
  const mdConceptPage = {
    uuid: "concept-u",
    title: "Algorithms",
    name: "algorithms",
    properties: { custom: "keep-me" }
  };
  const mdPages = [mdConceptPage];
  const mdUpserts = [];
  const mdApi = {
    Editor: {
      getAllPages: async () => mdPages,
      getPage: async (name) =>
        mdPages.find((p) => p.title.toLowerCase() === String(name).toLowerCase()) || null,
      getPageProperties: async (u) => {
        const found = mdPages.find((p) => p.uuid === u);
        return found ? found.properties : {};
      },
      getPageBlocksTree: async () => [{ uuid: "pre-u", "preBlock?": true, content: "custom:: keep-me" }],
      createPage: async (name, props) => {
        const p = { uuid: `md-${name}`, title: name, name: name.toLowerCase(), properties: { ...props } };
        mdPages.push(p);
        return p;
      },
      upsertBlockProperty: async (uuid, k, v) => {
        mdUpserts.push({ uuid, k, v });
      }
    }
  };
  const mdSchema = await resolveSchema(mdApi, {}, false);

  // 1) "disambiguate" (dryRun) -> "Algorithms (Book)"
  const statsDis = { warnings: [] };
  const resDis = await ensureBookPage(
    mdApi,
    { externalBookId: "alg-1", title: "Algorithms", authors: ["Sedgewick"] },
    mdSchema,
    { pageTitleCollisionPolicy: "disambiguate" },
    { dryRun: true },
    statsDis
  );
  assert.equal(resDis.targetTitle, "Algorithms (Book)");
  assert.equal(resDis.pageCollision, "concept-page");

  // 2) "namespace" (dryRun) -> "Books/Algorithms"
  const statsNs = { warnings: [] };
  const resNs = await ensureBookPage(
    mdApi,
    { externalBookId: "alg-1", title: "Algorithms", authors: ["Sedgewick"] },
    mdSchema,
    { pageTitleCollisionPolicy: "namespace" },
    { dryRun: true },
    statsNs
  );
  assert.equal(resNs.targetTitle, "Books/Algorithms");

  // 3) "attach" (live) -> attaches tags:: Book and fills missing metadata without overwriting existing custom prop!
  mdConceptPage.properties = { custom: "keep-me" };
  const statsAtt = { warnings: [] };
  const resAtt = await ensureBookPage(
    mdApi,
    {
      externalBookId: "alg-1",
      title: "Algorithms",
      authors: ["Sedgewick"],
      year: "2011"
    },
    mdSchema,
    { pageTitleCollisionPolicy: "attach", bookTag: "Reading Book" },
    { dryRun: false },
    statsAtt
  );
  assert.equal(resAtt.page.uuid, "concept-u");
  assert.equal(resAtt.pageCollision, "concept-page");
  assert.ok(mdUpserts.some((u) => u.k === "tags" && u.v === "[[Reading Book]]"));
  assert.ok(mdUpserts.some((u) => u.k === "Author" && u.v === "[[Sedgewick]]"));
  assert.ok(mdUpserts.some((u) => u.k === "Year" && u.v === "2011"));
  assert.ok(!mdUpserts.some((u) => u.k.toLowerCase() === "custom"));

  // Section & chapter block helpers
  assert.equal(await ensureSectionBlock({}, { uuid: "p" }, [], "", true, false, () => false), null);
  const childSec = { uuid: "sec-child", title: "Synced Highlights", children: [] };
  const foundSec = await ensureSectionBlock(
    {},
    { uuid: "p" },
    [{ uuid: "top", title: "Notes", children: [childSec] }],
    "## Synced Highlights",
    true,
    false,
    () => false
  );
  assert.equal(foundSec.uuid, "sec-child");

  const chCache = new Map();
  assert.equal(
    await ensureChapterBlock({}, { uuid: "p" }, childSec, [], "45%", chCache, true, false, () => false),
    null
  );
  assert.equal(
    await ensureChapterBlock({}, { uuid: "p" }, childSec, [], "Chapter 1", chCache, true, true, () => false),
    null
  );
});

// ---------------------------------------------------------------------------
// 7. src/engine/reconcile.js & src/sync-engine.js
// ---------------------------------------------------------------------------

test("reconcile: markdown props preservation, quote-tag metadata, child updates, and journal counts", async () => {
  assert.equal(preserveForeignInlineProps("", "body"), "body");
  assert.equal(
    preserveForeignInlineProps(
      "old\nreading-sync-id:: old-id\ncustom-tag:: keep\nalready:: old-val",
      "new body\nalready:: new-val"
    ),
    "new body\nalready:: new-val\ncustom-tag:: keep"
  );
  const builtMd = buildMdBlockWithForeignAndTracking("Quote", "Quote\nuser-k:: 1", {
    [PROP_SYNC_ID]: "s1"
  });
  assert.match(builtMd.content, /user-k:: 1/);
  assert.match(builtMd.content, /reading-sync-rendered-hash:: /);
  assert.equal(buildMdBlockTextWithProps("", { a: "1", empty: "" }), "a:: 1");

  assert.equal(formatMdTagToken(""), "");
  assert.equal(formatMdTagToken("#Simple"), "#Simple");
  assert.equal(formatMdTagToken("Key Idea"), "#[[Key Idea]]");
  assert.equal(slugifyMdPropKey("Source Page", "source"), "source-page");

  assert.equal(appendMdTagIfMissing("Hello #Star", "Star"), "Hello #Star");
  assert.equal(appendMdTagIfMissing("", "Star"), "#Star");
  assert.equal(appendMdTagIfMissing("> Quoted line", "Star"), "> Quoted line\n\n#Star");
  assert.equal(appendMdTagIfMissing("Plain line", "Star"), "Plain line #Star");
  assert.match(
    appendMdQuoteTagProps("Quote text", "Quote", "location", "p. 4", "source", "My Book"),
    /source:: \[\[My Book\]\]/
  );

  assert.equal(formatJournalEntryCounts(1, 0, 1), "+1 highlight");
  assert.equal(formatJournalEntryCounts(2, 1, 3), "+2 highlights, 1 note");
  assert.equal(formatJournalEntryCounts(0, 2, 2), "+2 notes");
  assert.equal(formatJournalEntryCounts(0, 0, 1), "+1 entry");
  assert.equal(formatJournalEntryCounts(0, 0, 4), "+4 entries");

  // applyQuoteTagMetadata with node vs scalar sourceProp (isMany true/false)
  const metaCalls = [];
  const metaApi = {
    Editor: {
      addBlockTag: async (u, t) => metaCalls.push(["tag", u, t]),
      upsertBlockProperty: async (u, k, v, o) => metaCalls.push(["prop", u, k, v, o])
    }
  };
  await applyQuoteTagMetadata(
    metaApi,
    { uuid: "b1" },
    { id: 77, title: "My Book" },
    "Loc 10",
    {
      isDbGraph: true,
      quoteTag: { id: 5, uuid: "qt-u" },
      locationProp: { entity: { id: 6 }, key: "user.property/location" },
      sourceProp: { entity: { id: 7 }, key: "user.property/source", isNode: true, isMany: true }
    },
    () => false
  );
  assert.deepEqual(metaCalls[2], ["prop", "b1", "user.property/source", [77], { entityId: true }]);

  metaCalls.length = 0;
  await applyQuoteTagMetadata(
    metaApi,
    { uuid: "b1" },
    { title: "Scalar Book" },
    "",
    {
      isDbGraph: true,
      quoteTag: { id: 5, uuid: "qt-u" },
      locationProp: null,
      sourceProp: { entity: { id: 7 }, key: "user.property/source", isNode: false, isMany: false }
    },
    () => false
  );
  assert.deepEqual(metaCalls[1], ["prop", "b1", "user.property/source", "Scalar Book", undefined]);

  // formatEntryForSync in Markdown with quote-tag & colorTag on parent + child
  const mdFmt = formatEntryForSync(
    { text: "A great quote", note: "My thought", locator: "p. 12", color: "yellow" },
    { isDbGraph: false },
    { quoteStyle: "quote-tag", entryLayout: "note-first" },
    { colorTagMap: { yellow: "Important" }, sourceTitle: "Book A" }
  );
  assert.match(mdFmt.parentText, /#Important/);
  assert.match(mdFmt.childText, /#Quote/);

  assert.equal(
    await findSyncedChild(
      {},
      { children: [{ uuid: "c1", properties: { [PROP_ROLE]: ROLE_SYNCED_CHILD } }] },
      { trackingProps: { role: { ident: PROP_ROLE } } }
    ).then((c) => c.uuid),
    "c1"
  );

  // reconcileEntry: note removal clearing unedited syncedChild vs preserving user-edited syncedChild
  const mdSchema = await resolveSchema({}, {}, false);
  const childQuote = "> Original quote\n\n— p. 1";
  const childHash = model.stableHash(formatter.normalizeBlockTextForCompare(childQuote));
  const parentNote = "Original note";
  const parentHash = model.stableHash(formatter.normalizeBlockTextForCompare(parentNote));

  const updatedBlocks = [];
  const recApi = {
    Editor: {
      updateBlock: async (u, content) => updatedBlocks.push({ u, content }),
      getBlockProperties: async () => null
    }
  };
  const existingBlk = {
    uuid: "p-blk",
    content: `${parentNote}\n${PROP_SYNC_ID}:: sid-clear\n${PROP_CONTENT_HASH}:: old-h\n${PROP_RENDERED_HASH}:: ${parentHash}`,
    children: [
      {
        uuid: "c-blk",
        content: `${childQuote}\n${PROP_ROLE}:: ${ROLE_SYNCED_CHILD}\n${PROP_RENDERED_HASH}:: ${childHash}`
      }
    ]
  };
  const idx = new Map([["sid-clear", { block: existingBlk }]]);
  const rStats = {
    added: 0,
    updated: 0,
    unchanged: 0,
    skippedLocalEdit: 0,
    skippedDeleted: 0,
    warnings: []
  };
  const bStats = { added: 0, updated: 0, unchanged: 0, skippedLocalEdit: 0, skippedDeleted: 0 };

  await reconcileEntry(
    recApi,
    { uuid: "page-1", title: "Test Book" },
    null,
    { syncId: "sid-clear", text: "Original quote", note: "", locator: "p. 1", contentHash: "new-h" },
    mdSchema,
    { entryLayout: "note-first" },
    idx,
    rStats,
    bStats,
    { dryRun: false }
  );
  assert.equal(rStats.updated, 1);
  assert.ok(rStats.warnings.some((w) => w.includes("cleared the duplicate quote")));
});

test("sync-engine: filterAndDedupeEntries, prefetchedState reuse, and journal summary edge cases (0, <=10, >10 books)", async () => {
  // filterAndDedupeEntries
  const filtered = filterAndDedupeEntries(
    [
      null,
      { syncId: "s1", text: "No note", note: "" },
      { syncId: "s2", text: "With note", note: "Note 1" },
      { syncId: "s2", text: "Dup", note: "Note 2" },
      { text: "No syncId with note", note: "Keep" }
    ],
    { onlyEntriesWithNotes: true }
  );
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].syncId, "s2");

  // Empty payloads & ignored/selected books early return
  const emptyRes = await syncPayloads({}, []);
  assert.equal(emptyRes.booksProcessed, 0);

  const ignoredRes = await syncPayloads(
    {},
    [{ book: { externalBookId: "ig-1", title: "Ignored" }, entries: [{ syncId: "1", text: "a" }] }],
    {},
    { ignoredBookIds: ["ig-1"], onProgress: () => { throw new Error("progress-err-ignored"); } }
  );
  assert.equal(ignoredRes.ignoredBooksCount, 1);
  assert.equal(ignoredRes.booksProcessed, 0);

  // Markdown preview -> live sync reusing prefetchedState + Journal logging:
  // 1) Reusing existing "Reading Sync" block for <=10 books
  // 2) Truncating summary when >10 books have new entries
  // 3) No journal call when 0 new entries (unchanged re-run)
  const pages = new Map();
  const pageTrees = new Map();
  let journalCalls = 0;
  const journalInserted = [];

  const mdJournalApi = {
    App: { checkCurrentIsDbGraph: async () => false },
    Editor: {
      getAllPages: async () => Array.from(pages.values()),
      getPage: async (name) => pages.get(String(name).toLowerCase()) || null,
      getPageProperties: async (u) => {
        for (const p of pages.values()) if (p.uuid === u) return p.properties;
        return {};
      },
      getPageBlocksTree: async (u) => pageTrees.get(u) || [],
      createPage: async (name, props = {}) => {
        const p = { uuid: `p-${pages.size + 1}`, title: name, name: name.toLowerCase(), properties: { ...props } };
        pages.set(name.toLowerCase(), p);
        pageTrees.set(p.uuid, []);
        return p;
      },
      appendBlockInPage: async (pageUuid, content) => {
        const blk = { uuid: `b-${Math.random().toString(36).slice(2, 8)}`, content, children: [] };
        if (!pageTrees.has(pageUuid)) pageTrees.set(pageUuid, []);
        pageTrees.get(pageUuid).push(blk);
        return blk;
      },
      insertBlock: async (targetUuid, content) => {
        const blk = { uuid: `c-${Math.random().toString(36).slice(2, 8)}`, content, children: [] };
        journalInserted.push({ targetUuid, content });
        for (const tree of pageTrees.values()) {
          const parent = tree.find((b) => b.uuid === targetUuid);
          if (parent) parent.children.push(blk);
        }
        return blk;
      },
      upsertBlockProperty: async () => true,
      createJournalPage: async () => {
        journalCalls++;
        if (!pageTrees.has("journal-u")) {
          // Pre-populate an existing "## Reading Sync" block to test reuse!
          pageTrees.set("journal-u", [{ uuid: "existing-rs-blk", content: "## Reading Sync", children: [] }]);
        }
        return { uuid: "journal-u", name: "2026-12-27" };
      }
    },
    DB: { datascriptQuery: async () => [] }
  };

  // Build 11 books so >10 books journal summary truncation triggers!
  const elevenPayloads = Array.from({ length: 11 }, (_, idx) => ({
    book: {
      externalBookId: `book-${idx + 1}`,
      title: `Book ${idx + 1}`,
      authors: [`Author ${idx + 1}`]
    },
    entries: [
      {
        syncId: `sid-${idx + 1}`,
        entryType: idx % 2 === 0 ? "HIGHLIGHT" : "NOTE",
        text: idx % 2 === 0 ? `Quote ${idx + 1}` : "",
        note: idx % 2 === 1 ? `Note ${idx + 1}` : "",
        contentHash: `hash-${idx + 1}`
      }
    ]
  }));

  const preview11 = await previewPayloads(mdJournalApi, elevenPayloads, {
    syncSectionHeading: "",
    linkNewHighlightsInJournal: true
  });
  assert.equal(preview11.added, 11);
  assert.equal(journalCalls, 0);

  const live11 = await syncPayloads(
    mdJournalApi,
    elevenPayloads,
    {
      syncSectionHeading: "",
      linkNewHighlightsInJournal: true
    },
    { prefetchedState: preview11.prefetchedState }
  );
  assert.equal(live11.added, 11);
  assert.equal(journalCalls, 1);
  assert.equal(journalInserted.length, 1);
  assert.equal(journalInserted[0].targetUuid, "existing-rs-blk");
  assert.match(
    journalInserted[0].content,
    /^Imported notes from 11 books \(\+6 highlights, 5 notes\)$/
  );

  // Re-running with 0 new entries -> no journal call!
  const rerun11 = await syncPayloads(mdJournalApi, elevenPayloads, {
    syncSectionHeading: "",
    linkNewHighlightsInJournal: true
  });
  assert.equal(rerun11.unchanged, 11);
  assert.equal(rerun11.added, 0);
  assert.equal(journalCalls, 1);

  // Single new book without existing "Reading Sync" heading and without Editor.insertBlock + error warning branch
  pageTrees.set("journal-u", []);
  const noInsertApi = {
    ...mdJournalApi,
    Editor: {
      ...mdJournalApi.Editor,
      insertBlock: undefined
    }
  };
  const singleBookRes = await syncPayloads(
    noInsertApi,
    [
      {
        book: { externalBookId: "book-12", title: "Twelfth Book" },
        entries: [{ syncId: "sid-12", text: "Hello", contentHash: "h12" }]
      }
    ],
    { syncSectionHeading: "", linkNewHighlightsInJournal: true }
  );
  assert.equal(singleBookRes.added, 1);
  assert.ok(
    pageTrees
      .get("journal-u")
      .some((b) => b.content.includes("Reading Sync: [[Twelfth Book]] (+1 highlight)"))
  );

  // Journal error handling branch
  const errJournalApi = {
    ...mdJournalApi,
    Editor: {
      ...mdJournalApi.Editor,
      createJournalPage: async () => {
        throw new Error("journal locked");
      }
    }
  };
  const errJournalRes = await syncPayloads(
    errJournalApi,
    [
      {
        book: { externalBookId: "book-13", title: "Thirteenth Book" },
        entries: [{ syncId: "sid-13", text: "Hello 13", contentHash: "h13" }]
      }
    ],
    { syncSectionHeading: "", linkNewHighlightsInJournal: true }
  );
  assert.ok(errJournalRes.warnings.some((w) => w.includes("Could not log journal link: journal locked")));
});
