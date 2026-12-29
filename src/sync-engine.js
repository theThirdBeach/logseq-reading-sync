import formatter from "./formatter.js";
import { createGraphWriter } from "./graph-writer.js";
import {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  TEMPLATE_POLL_DELAYS_MS,
  MAX_SAMPLE_NOTES,
  getEntityId,
  isAbortError,
  assertNotAborted,
  delay,
  toIdSet,
  sanitizeWikiLinkText,
  pushSampleNote,
  safeCheckIsDbGraph,
  flushSamePageDuplicateWarnings,
  splitChapterAndSubLocator
} from "./engine/constants.js";
import { createReadOnlyLogseqProxy } from "./engine/proxy.js";
import {
  extractPropString,
  isNodeProperty,
  isManyCardinality,
  findByName,
  buildCandidateKeys,
  getBlockRawText,
  parseColorTagMap,
  detectTemplateTagCollision,
  resolveSchema,
  ensureWritableSchema
} from "./engine/schema.js";
import {
  prefetchGlobalDbSyncIdMap,
  prefetchMarkdownPages,
  loadDbBlockIndexForPage,
  resolveBlockTuple,
  indexBlocksRecursively
} from "./engine/block-index.js";
import {
  renderBookPageTitle,
  planBatchBookTitles,
  ensureBookPage,
  ensureSectionBlock,
  ensureChapterBlock
} from "./engine/book-page.js";
import {
  formatJournalEntryCounts,
  formatEntryForSync,
  reconcileEntry
} from "./engine/reconcile.js";

function filterAndDedupeEntries(entries, settings = {}) {
  const onlyNotes = settings.onlyEntriesWithNotes === true;
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    if (onlyNotes && !String(entry.note || "").trim()) continue;
    if (entry.syncId) {
      if (seen.has(entry.syncId)) continue;
      seen.add(entry.syncId);
    }
    out.push(entry);
  }
  return out;
}

async function syncPayloads(rawLogseqApi, payloads, settings = {}, opts = {}) {
  const dryRun = Boolean(opts && opts.dryRun);
  const logseqApi = dryRun ? createReadOnlyLogseqProxy(rawLogseqApi) : rawLogseqApi;
  const shouldAbort =
    typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const onProgress = typeof (opts && opts.onProgress) === "function" ? opts.onProgress : null;
  const emitProgress = (phase, completed, total, currentBook) => {
    if (!onProgress) return;
    try {
      onProgress({ phase, completed, total, currentBook: currentBook || "" });
    } catch (_) {
      // Progress listener errors must never break sync
    }
  };
  const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
  const selectedBookIds = toIdSet(opts && opts.selectedBookIds);
  const ignoredBookIds = toIdSet(opts && opts.ignoredBookIds);
  const tombstoneSyncIds = toIdSet(opts && opts.tombstoneSyncIds);
  const skipDeletedEntries = settings.skipDeletedEntries === true;
  const syncedEntryIdSet = new Set();

  const desiredQuoteTagName = String(settings.quoteTag || "Quote").trim() || "Quote";
  const desiredLocationPropName =
    String(settings.locationProperty || "Location").trim() || "Location";
  const desiredSourcePropName = String(settings.sourceProperty || "Source").trim() || "Source";

  const stats = {
    dryRun,
    booksProcessed: 0,
    ignoredBooksCount: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    skippedLocalEdit: 0,
    skippedDeleted: 0,
    syncedEntryIds: [],
    aborted: false,
    syncedBooks: [],
    sampleNotes: [],
    createdBlocks: [],
    createdBlocksTotal: 0,
    schemaReport: {
      isDbGraph: false,
      bookTag: String(settings.bookTag || "Book").trim(),
      matchedBookTag: false,
      matchedProperties: [],
      missingProperties: [],
      quoteTagName: desiredQuoteTagName,
      quoteTagMatched: false,
      locationPropertyName: desiredLocationPropName,
      locationMatched: false,
      sourcePropertyName: desiredSourcePropName,
      sourceMatched: false,
      missingColorTags: [],
      willCreateColorTags: [],
      templateTagCollision: null
    },
    warnings: [],
    errors: []
  };

  if (!Array.isArray(payloads) || payloads.length === 0) {
    emitProgress("done", 0, 0, "");
    return stats;
  }

  const activePayloads = [];
  for (const payload of payloads) {
    if (!payload || !payload.book) continue;
    const extBookId = String(payload.book.externalBookId || "").trim();
    if (ignoredBookIds && extBookId && ignoredBookIds.has(extBookId)) {
      stats.ignoredBooksCount++;
      continue;
    }
    if (!dryRun && selectedBookIds && !selectedBookIds.has(extBookId)) {
      continue;
    }
    activePayloads.push(payload);
  }

  if (activePayloads.length === 0) {
    emitProgress("done", 0, 0, "");
    return stats;
  }

  let abortWarningAdded = false;

  const markAborted = () => {
    stats.aborted = true;
    if (!abortWarningAdded) {
      abortWarningAdded = true;
      stats.warnings.push("Sync cancelled (graph changed or aborted).");
    }
  };

  emitProgress("schema", 0, activePayloads.length, "");
  const isDbGraph = await safeCheckIsDbGraph(logseqApi);
  const writer = createGraphWriter(logseqApi, isDbGraph);
  const incomingPrefetch =
    opts &&
    opts.prefetchedState &&
    typeof opts.prefetchedState === "object" &&
    Boolean(opts.prefetchedState.isDbGraph) === Boolean(isDbGraph) &&
    opts.prefetchedState.schema
      ? opts.prefetchedState
      : null;

  let schema;
  try {
    if (incomingPrefetch) {
      schema = incomingPrefetch.schema;
      if (!dryRun && isDbGraph) {
        await ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort);
      }
    } else {
      schema = await resolveSchema(logseqApi, settings, isDbGraph, {
        dryRun,
        shouldAbort,
        writer
      });
    }
  } catch (err) {
    if (isAbortError(err) || shouldAbort()) {
      markAborted();
      stats.syncedEntryIds = Array.from(syncedEntryIdSet);
      emitProgress("done", 0, activePayloads.length, "");
      return stats;
    }
    throw err;
  }

  const missingColorTags = Array.isArray(schema.missingColorTags)
    ? [...schema.missingColorTags]
    : [];
  const templateTagCollision = detectTemplateTagCollision(settings, schema);
  schema.templateTagCollision = templateTagCollision;

  stats.schemaReport = {
    isDbGraph: Boolean(schema.isDbGraph),
    bookTag: String(settings.bookTag || "Book").trim(),
    matchedBookTag: Boolean(schema.matchedBookTag),
    matchedProperties: [...schema.matchedMetadataProps],
    missingProperties: [...schema.missingMetadataProps],
    quoteTagName: desiredQuoteTagName,
    quoteTagMatched: Boolean(schema.quoteTagMatched),
    locationPropertyName: desiredLocationPropName,
    locationMatched: Boolean(schema.locationMatched),
    sourcePropertyName: desiredSourcePropName,
    sourceMatched: Boolean(schema.sourceMatched),
    missingColorTags,
    willCreateColorTags:
      schema.isDbGraph && settings.createMissingColorTags === true ? [...missingColorTags] : [],
    templateTagCollision
  };

  if (dryRun && templateTagCollision) {
    const {
      parentSegment: seg,
      template: rawTemplate,
      suggestedTemplate
    } = templateTagCollision;
    stats.warnings.push(
      `Page title template "${rawTemplate}" uses "${seg}/" as a namespace, which conflicts with the #${seg} tag in Logseq DB graphs and will fall back to "${suggestedTemplate}". Consider using "${suggestedTemplate}" or a non-tag prefix like "Reading/{{title}}".`
    );
  }

  if (
    schema.isDbGraph &&
    missingColorTags.length > 0 &&
    !(dryRun && settings.createMissingColorTags === true)
  ) {
    stats.warnings.push(
      `colorTagMap references tags not found in this DB graph: ${missingColorTags.join(", ")}.`
    );
  }

  const processedSetting = String(settings.processedProperty || "").trim();
  if (schema.isDbGraph && processedSetting && !schema.processedProp) {
    if (!stats.schemaReport.missingProperties.includes(processedSetting)) {
      stats.schemaReport.missingProperties.push(processedSetting);
    }
    stats.warnings.push(
      `Configured processedProperty "${processedSetting}" was not found in the DB graph schema; entries will not be frozen.`
    );
  }

  let effectiveQuoteStyle = settings.quoteStyle === "quote-tag" ? "quote-tag" : "blockquote";
  if (effectiveQuoteStyle === "quote-tag" && schema.isDbGraph && !schema.quoteTag) {
    effectiveQuoteStyle = "blockquote";
    stats.warnings.push(
      `quoteStyle "quote-tag" requested but no #${desiredQuoteTagName} tag was found; falling back to "blockquote".`
    );
  }

  const sectionHeading =
    settings.syncSectionHeading !== undefined ? settings.syncSectionHeading : "Synced Highlights";
  const groupByChapter = settings.groupByChapter === true;
  const titlePlans = planBatchBookTitles(activePayloads, settings, filterAndDedupeEntries);
  const cacheCtx = {
    pagePropsCache: new Map(),
    preBlockLoaded: new Set(),
    allMdPages: null,
    mdPageSyncIdMap: null,
    mdBlockPrefetchSupported: false,
    mdBlockSyncIdMap: null,
    mdBlockLookupCache: new Map(),
    globalSyncIdSupported: false,
    globalSyncIdMap: null,
    prefetchedBlockPageIds: null,
    templateEverMaterialized: false,
    consecutiveEmptyTemplateWaits: 0
  };

  if (incomingPrefetch) {
    if (schema.isDbGraph) {
      cacheCtx.globalSyncIdSupported = Boolean(incomingPrefetch.globalSyncIdSupported);
      cacheCtx.globalSyncIdMap =
        incomingPrefetch.globalSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.globalSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : new Map();
      cacheCtx.prefetchedBlockPageIds =
        incomingPrefetch.prefetchedBlockPageIds instanceof Set
          ? new Set(incomingPrefetch.prefetchedBlockPageIds)
          : new Set();
    } else {
      cacheCtx.allMdPages = Array.isArray(incomingPrefetch.allMdPages)
        ? incomingPrefetch.allMdPages.slice()
        : null;
      cacheCtx.mdPageSyncIdMap =
        incomingPrefetch.mdPageSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.mdPageSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : null;
      cacheCtx.mdBlockPrefetchSupported = Boolean(incomingPrefetch.mdBlockPrefetchSupported);
      cacheCtx.mdBlockSyncIdMap =
        incomingPrefetch.mdBlockSyncIdMap instanceof Map
          ? new Map(
              Array.from(incomingPrefetch.mdBlockSyncIdMap.entries(), ([k, v]) => [
                k,
                Array.isArray(v) ? v.slice() : v
              ])
            )
          : null;
    }
  } else if (schema.isDbGraph) {
    const prefetched = await prefetchGlobalDbSyncIdMap(logseqApi, schema);
    cacheCtx.globalSyncIdSupported = prefetched.supported;
    cacheCtx.globalSyncIdMap = prefetched.map;
    cacheCtx.prefetchedBlockPageIds = prefetched.blockPageIds;
  } else {
    await prefetchMarkdownPages(logseqApi, cacheCtx);
  }

  if (dryRun) {
    stats.prefetchedState = {
      isDbGraph: Boolean(schema.isDbGraph),
      schema,
      globalSyncIdSupported: Boolean(cacheCtx.globalSyncIdSupported),
      globalSyncIdMap: cacheCtx.globalSyncIdMap,
      prefetchedBlockPageIds: cacheCtx.prefetchedBlockPageIds,
      mdPageSyncIdMap: cacheCtx.mdPageSyncIdMap,
      allMdPages: cacheCtx.allMdPages,
      mdBlockPrefetchSupported: Boolean(cacheCtx.mdBlockPrefetchSupported),
      mdBlockSyncIdMap: cacheCtx.mdBlockSyncIdMap
    };
  }

  const booksWithNewEntries = [];

  for (let payloadIdx = 0; payloadIdx < activePayloads.length; payloadIdx++) {
    const payload = activePayloads[payloadIdx];
    if (shouldAbort()) {
      markAborted();
      break;
    }
    if (!payload || !payload.book) continue;

    const bookStats = {
      added: 0,
      addedHighlights: 0,
      addedNotes: 0,
      updated: 0,
      unchanged: 0,
      skippedLocalEdit: 0,
      skippedDeleted: 0,
      disambiguated: false,
      pageCollision: null
    };

    emitProgress("book", payloadIdx, activePayloads.length, payload.book.title || "");

    try {
      const entries = filterAndDedupeEntries(payload.entries, settings);
      if (entries.length === 0) {
        continue;
      }

      const titlePlan = titlePlans.get(payloadIdx) || null;
      const { page, pageCreated, tagAdded, targetTitle, disambiguated, pageCollision } =
        await ensureBookPage(
          logseqApi,
          payload.book,
          schema,
          settings,
          { dryRun, shouldAbort, titlePlan, cacheCtx, writer },
          stats
        );
      bookStats.disambiguated = Boolean(disambiguated);
      bookStats.pageCollision = pageCollision || null;

      if (!page && dryRun) {
        for (const entry of entries) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          if (
            skipDeletedEntries &&
            tombstoneSyncIds &&
            entry.syncId &&
            tombstoneSyncIds.has(entry.syncId)
          ) {
            stats.skippedDeleted++;
            bookStats.skippedDeleted++;
            continue;
          }
          stats.added++;
          bookStats.added++;
          if (entry.syncId) syncedEntryIdSet.add(entry.syncId);
          if (stats.sampleNotes.length < MAX_SAMPLE_NOTES) {
            const chapterInfo = groupByChapter
              ? splitChapterAndSubLocator(entry)
              : { chapter: "", subLocator: "" };
            let suppressLocator = false;
            let displayLocator = undefined;
            if (groupByChapter && chapterInfo.chapter) {
              if (chapterInfo.subLocator) {
                displayLocator = chapterInfo.subLocator;
                suppressLocator = false;
              } else {
                displayLocator = "";
                suppressLocator = true;
              }
            }
            const samplePageName = String(targetTitle || payload.book.title || "Untitled");
            const sampleFormatted = formatEntryForSync(entry, schema, settings, {
              suppressLocator,
              displayLocator,
              colorTagMap,
              quoteStyle: effectiveQuoteStyle,
              sourceTitle: samplePageName
            });
            pushSampleNote(stats, {
              bookTitle: String(payload.book.title || "Untitled"),
              pageName: samplePageName,
              parentText: sampleFormatted.parentText,
              childText: sampleFormatted.childText,
              isNewBook: true,
              isUpdate: false
            });
          }
        }
        stats.syncedBooks.push({
          externalBookId: payload.book.externalBookId || "",
          title: payload.book.title,
          pageName: targetTitle || payload.book.title,
          pageUuid: null,
          pageExists: false,
          ...bookStats
        });
        if (stats.aborted) break;
        stats.booksProcessed++;
        continue;
      }

      let tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];

      const shouldWaitForTemplate =
        tagAdded &&
        !dryRun &&
        schema.isDbGraph &&
        String(sectionHeading || "").trim() &&
        tree.length === 0 &&
        (cacheCtx.templateEverMaterialized || cacheCtx.consecutiveEmptyTemplateWaits < 2);

      if (shouldWaitForTemplate) {
        for (const waitMs of TEMPLATE_POLL_DELAYS_MS) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          await delay(waitMs);
          if (shouldAbort()) {
            markAborted();
            break;
          }
          tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
          if (tree.length > 0) {
            cacheCtx.templateEverMaterialized = true;
            cacheCtx.consecutiveEmptyTemplateWaits = 0;
            break;
          }
        }
        if (stats.aborted) break;
        if (tree.length === 0) {
          cacheCtx.consecutiveEmptyTemplateWaits++;
        }
      }

      const bySyncId = new Map();
      const byUuid = new Map();
      const dupTracker = new Map();
      const pageId = getEntityId(page);
      const shouldLoadDbIndex =
        schema.isDbGraph &&
        !pageCreated &&
        (!cacheCtx.globalSyncIdSupported ||
          (cacheCtx.prefetchedBlockPageIds && cacheCtx.prefetchedBlockPageIds.has(pageId)));

      if (shouldLoadDbIndex) {
        const dbIndex = await loadDbBlockIndexForPage(
          logseqApi,
          pageId,
          page.uuid,
          schema,
          stats,
          dupTracker
        );
        for (const [sid, record] of dbIndex.entries()) {
          bySyncId.set(sid, record);
        }
      }

      await indexBlocksRecursively(logseqApi, tree, bySyncId, byUuid, schema, stats, dupTracker);
      flushSamePageDuplicateWarnings(dupTracker, stats);

      for (const record of bySyncId.values()) {
        const blk = record && record.block;
        if (!blk || !blk.uuid) continue;
        const treeBlk = byUuid.get(blk.uuid);
        if (
          treeBlk &&
          Array.isArray(treeBlk.children) &&
          (!Array.isArray(blk.children) || blk.children.length === 0)
        ) {
          blk.children = treeBlk.children;
        }
      }

      if (entries.length > 0) {
        const sectionBlock = await ensureSectionBlock(
          logseqApi,
          page,
          tree,
          sectionHeading,
          schema.isDbGraph,
          dryRun,
          shouldAbort,
          writer
        );
        const chapterCache = new Map();
        const prepared = [];

        for (const entry of entries) {
          if (shouldAbort()) {
            markAborted();
            break;
          }
          try {
            let targetContainer = sectionBlock;
            let suppressLocator = false;
            let displayLocator = undefined;
            const chapterInfo = groupByChapter
              ? splitChapterAndSubLocator(entry)
              : { chapter: "", subLocator: "" };
            if (groupByChapter && chapterInfo.chapter) {
              const chapterBlock = await ensureChapterBlock(
                logseqApi,
                page,
                sectionBlock,
                tree,
                chapterInfo.chapter,
                chapterCache,
                schema.isDbGraph,
                dryRun,
                shouldAbort,
                writer
              );
              if (chapterBlock) targetContainer = chapterBlock;
              if (chapterBlock || dryRun) {
                if (chapterInfo.subLocator) {
                  displayLocator = chapterInfo.subLocator;
                  suppressLocator = false;
                } else {
                  displayLocator = "";
                  suppressLocator = true;
                }
              }
            }
            prepared.push({ entry, targetContainer, suppressLocator, displayLocator });
          } catch (prepErr) {
            if (isAbortError(prepErr) || shouldAbort()) {
              markAborted();
              break;
            }
            stats.errors.push(
              `${payload.book.title || "Book"} [${entry.syncId || "entry"}]: ${
                prepErr && prepErr.message ? prepErr.message : String(prepErr)
              }`
            );
          }
        }

        let orderedPrepared = prepared;
        if (settings.insertAt === "top" && !stats.aborted) {
          const buckets = new Map();
          const bucketOrder = [];
          for (const item of prepared) {
            const key = item.targetContainer ? item.targetContainer.uuid : "__page_root__";
            if (!buckets.has(key)) {
              buckets.set(key, []);
              bucketOrder.push(key);
            }
            buckets.get(key).push(item);
          }
          orderedPrepared = [];
          for (const key of bucketOrder) {
            const reversed = buckets.get(key).reverse();
            for (let ri = 0; ri < reversed.length; ri++) {
              orderedPrepared.push(reversed[ri]);
            }
          }
        }

        if (!stats.aborted) {
          for (const item of orderedPrepared) {
            if (shouldAbort()) {
              markAborted();
              break;
            }
            try {
              await reconcileEntry(
                logseqApi,
                page,
                item.targetContainer,
                item.entry,
                schema,
                settings,
                bySyncId,
                stats,
                bookStats,
                {
                  dryRun,
                  suppressLocator: item.suppressLocator,
                  displayLocator: item.displayLocator,
                  colorTagMap,
                  quoteStyle: effectiveQuoteStyle,
                  shouldAbort,
                  pageTree: tree,
                  cacheCtx,
                  tombstoneSyncIds,
                  syncedEntryIdSet,
                  writer,
                  bookTitle: payload.book.title || page.title || "Book",
                  pageName:
                    page.title || page.name || targetTitle || payload.book.title || "Untitled",
                  sourceTitle: page.title || payload.book.title || "Book"
                }
              );
            } catch (entryErr) {
              if (isAbortError(entryErr) || shouldAbort()) {
                markAborted();
                break;
              }
              stats.errors.push(
                `${payload.book.title || "Book"} [${item.entry.syncId || "entry"}]: ${
                  entryErr && entryErr.message ? entryErr.message : String(entryErr)
                }`
              );
            }
          }
        }
      }

      if (bookStats.added > 0 && !dryRun) {
        booksWithNewEntries.push({
          pageTitle: sanitizeWikiLinkText(page.title || payload.book.title),
          added: bookStats.added,
          addedHighlights: bookStats.addedHighlights,
          addedNotes: bookStats.addedNotes
        });
      }

      stats.syncedBooks.push({
        externalBookId: payload.book.externalBookId || "",
        title: payload.book.title,
        pageName: page.title || page.name || payload.book.title,
        pageUuid: page.uuid || null,
        pageExists: !pageCreated,
        ...bookStats
      });

      if (stats.aborted) break;
      stats.booksProcessed++;
    } catch (err) {
      if (isAbortError(err) || shouldAbort()) {
        markAborted();
        break;
      }
      stats.errors.push(
        `${payload.book.title || "Book"}: ${err && err.message ? err.message : String(err)}`
      );
    }
  }

  if (
    settings.linkNewHighlightsInJournal === true &&
    booksWithNewEntries.length > 0 &&
    !dryRun &&
    !stats.aborted &&
    !shouldAbort() &&
    typeof logseqApi?.Editor?.createJournalPage === "function" &&
    typeof logseqApi?.Editor?.appendBlockInPage === "function"
  ) {
    try {
      assertNotAborted(shouldAbort);
      const journal = await writer.createJournalPage(new Date());
      if (journal && journal.uuid) {
        let parentBlock = null;
        if (typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
          try {
            const jTree = (await logseqApi.Editor.getPageBlocksTree(journal.uuid)) || [];
            for (const rawTop of jTree) {
              const top = await resolveBlockTuple(logseqApi, rawTop);
              if (!top) continue;
              const norm = formatter.normalizeHeadingText(getBlockRawText(top, schema.isDbGraph));
              if (norm === "reading sync") {
                parentBlock = top;
                break;
              }
            }
          } catch (_) {
            // Fall through to creating a new parent block
          }
        }
        if (!parentBlock) {
          assertNotAborted(shouldAbort);
          parentBlock = await writer.appendBlockInPage(journal.uuid, "Reading Sync");
        }

        const canInsertChild =
          parentBlock &&
          parentBlock.uuid &&
          typeof logseqApi?.Editor?.insertBlock === "function";

        const linesToLog = [];
        if (booksWithNewEntries.length > 10) {
          const totalHighlights = booksWithNewEntries.reduce(
            (s, b) => s + b.addedHighlights,
            0
          );
          const totalNotes = booksWithNewEntries.reduce((s, b) => s + b.addedNotes, 0);
          const totalAdded = booksWithNewEntries.reduce((s, b) => s + b.added, 0);
          const countText = formatJournalEntryCounts(totalHighlights, totalNotes, totalAdded);
          linesToLog.push(`Imported notes from ${booksWithNewEntries.length} books (${countText})`);
        } else {
          for (const item of booksWithNewEntries) {
            const countText = formatJournalEntryCounts(
              item.addedHighlights,
              item.addedNotes,
              item.added
            );
            linesToLog.push(`[[${item.pageTitle}]] (${countText})`);
          }
        }

        for (const line of linesToLog) {
          assertNotAborted(shouldAbort);
          if (canInsertChild) {
            await writer.insertBlock(parentBlock.uuid, line, { sibling: false });
          } else {
            await writer.appendBlockInPage(journal.uuid, `Reading Sync: ${line}`);
          }
        }
      }
    } catch (journalErr) {
      if (isAbortError(journalErr) || shouldAbort()) {
        markAborted();
      } else {
        stats.warnings.push(
          `Could not log journal link: ${
            journalErr && journalErr.message ? journalErr.message : String(journalErr)
          }`
        );
      }
    }
  }

  stats.syncedEntryIds = Array.from(syncedEntryIdSet);
  emitProgress(
    "done",
    stats.aborted ? stats.booksProcessed : activePayloads.length,
    activePayloads.length,
    ""
  );
  return stats;
}

async function previewPayloads(logseqApi, payloads, settings = {}, opts = {}) {
  return syncPayloads(logseqApi, payloads, settings, { ...(opts || {}), dryRun: true });
}

export {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  createReadOnlyLogseqProxy,
  syncPayloads,
  previewPayloads,
  resolveSchema,
  ensureWritableSchema,
  detectTemplateTagCollision,
  filterAndDedupeEntries,
  findByName,
  extractPropString,
  isNodeProperty,
  isManyCardinality,
  parseColorTagMap,
  renderBookPageTitle,
  buildCandidateKeys
};

export default {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  createReadOnlyLogseqProxy,
  syncPayloads,
  previewPayloads,
  resolveSchema,
  ensureWritableSchema,
  detectTemplateTagCollision,
  filterAndDedupeEntries,
  findByName,
  extractPropString,
  isNodeProperty,
  isManyCardinality,
  parseColorTagMap,
  renderBookPageTitle,
  buildCandidateKeys
};
