import model from "../model.js";
import formatter from "../formatter.js";
import { createGraphWriter } from "../graph-writer.js";
import {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  ROLE_SYNCED_CHILD,
  INLINE_PROP_RE,
  getEntityId,
  getEntityUuid,
  isAbortError,
  assertNotAborted,
  sanitizeWikiLinkText,
  pushSampleNote,
  recordCreatedBlock
} from "./constants.js";
import {
  extractPropString,
  findBestTag,
  readPropValue,
  isTruthyPropValue,
  getBlockRawText,
  entityHasTag,
  addBlockTagIfMissing,
  setPropertySafe
} from "./schema.js";
import {
  findEntitiesBySyncIdGraphWide,
  findMarkdownBlockBySyncIdGraphWide,
  addToGlobalSyncIdMap,
  addToMdBlockSyncIdMap,
  resolveBlockTuple,
  isMarkdownPreBlock,
  readBlockPropsSafe
} from "./block-index.js";

export function preserveForeignInlineProps(existingRawText, nextContent) {
  const nextStr = String(nextContent == null ? "" : nextContent).replace(/\r\n/g, "\n");
  if (!existingRawText) return nextStr;

  const existingNextKeys = new Set();
  for (const line of nextStr.split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (m) existingNextKeys.add(m[1].trim().toLowerCase());
  }

  const preserved = [];
  for (const line of String(existingRawText).replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (!m) continue;
    const keyLower = m[1].trim().toLowerCase();
    if (keyLower.startsWith("reading-sync-")) continue;
    if (existingNextKeys.has(keyLower)) continue;
    existingNextKeys.add(keyLower);
    preserved.push(line);
  }

  if (preserved.length === 0) return nextStr;
  return nextStr ? `${nextStr}\n${preserved.join("\n")}` : preserved.join("\n");
}

export function buildMdBlockWithForeignAndTracking(baseBody, existingRawText, trackingProps) {
  const withForeign = preserveForeignInlineProps(existingRawText, baseBody);
  const effectiveRenderedHash = model.stableHash(
    formatter.normalizeBlockTextForCompare(withForeign)
  );
  const lines = [];
  if (withForeign) lines.push(withForeign);
  for (const [k, v] of Object.entries({
    ...trackingProps,
    [PROP_RENDERED_HASH]: effectiveRenderedHash
  })) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      lines.push(`${k}:: ${v}`);
    }
  }
  return {
    content: lines.join("\n"),
    renderedHash: effectiveRenderedHash
  };
}

export function buildMdBlockTextWithProps(body, propMap) {
  const lines = body ? [body] : [];
  for (const [k, v] of Object.entries(propMap)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      lines.push(`${k}:: ${v}`);
    }
  }
  return lines.join("\n");
}

export function formatMdTagToken(tagName) {
  const cleanTag = String(tagName || "").trim().replace(/^#+/, "").trim();
  if (!cleanTag) return "";
  return /\s/.test(cleanTag) ? `#[[${cleanTag}]]` : `#${cleanTag}`;
}

export function slugifyMdPropKey(raw, fallback) {
  return (
    String(raw || fallback)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-") || fallback
  );
}

export function appendMdTagIfMissing(text, tagName) {
  const token = formatMdTagToken(tagName);
  if (!token) return text;
  const base = String(text || "");
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRe = new RegExp(`(?:^|[^\\w#\\-/])${escaped}(?:$|[^\\w#\\-/])`, "i");
  if (tagRe.test(base)) return base;
  if (!base) return token;
  const lines = base.replace(/\r\n/g, "\n").split("\n");
  const lastLine = lines[lines.length - 1] || "";
  if (/^\s*>/.test(lastLine)) {
    return `${base}\n\n${token}`;
  }
  return `${base} ${token}`;
}

export function appendMdQuoteTagProps(
  text,
  quoteTagName,
  locationKey,
  locatorValue,
  sourceKey,
  sourceTitle
) {
  let out = appendMdTagIfMissing(text, quoteTagName);
  const propLines = [];
  if (locationKey && locatorValue) {
    propLines.push(`${locationKey}:: ${locatorValue}`);
  }
  if (sourceKey && sourceTitle) {
    propLines.push(`${sourceKey}:: [[${sourceTitle}]]`);
  }
  if (propLines.length > 0) {
    out = out ? `${out}\n${propLines.join("\n")}` : propLines.join("\n");
  }
  return out;
}

export function formatJournalEntryCounts(addedHighlights, addedNotes, totalAdded) {
  const parts = [];
  if (addedHighlights > 0) {
    parts.push(`${addedHighlights} ${addedHighlights === 1 ? "highlight" : "highlights"}`);
  }
  if (addedNotes > 0) {
    parts.push(`${addedNotes} ${addedNotes === 1 ? "note" : "notes"}`);
  }
  if (parts.length === 0) {
    parts.push(`${totalAdded} ${totalAdded === 1 ? "entry" : "entries"}`);
  }
  return `+${parts.join(", ")}`;
}

export async function applyQuoteTagMetadata(
  logseqApi,
  blk,
  page,
  entryLocator,
  schema,
  shouldAbort,
  writer
) {
  if (!blk || !blk.uuid || !schema.isDbGraph || !schema.quoteTag) return;
  await addBlockTagIfMissing(logseqApi, blk, schema.quoteTag, true, shouldAbort, writer);

  if (schema.locationProp && schema.locationProp.entity && entryLocator) {
    await setPropertySafe(
      logseqApi,
      blk.uuid,
      schema.locationProp.key,
      entryLocator,
      undefined,
      shouldAbort,
      writer
    );
  }

  if (schema.sourceProp && schema.sourceProp.entity && page) {
    const pageId = getEntityId(page);
    if (schema.sourceProp.isNode && pageId !== undefined) {
      const value = schema.sourceProp.isMany ? [pageId] : pageId;
      await setPropertySafe(
        logseqApi,
        blk.uuid,
        schema.sourceProp.key,
        value,
        { entityId: true },
        shouldAbort,
        writer
      );
    } else {
      const pageTitle = page.title || page.name || "";
      if (pageTitle) {
        const value = schema.sourceProp.isMany ? [pageTitle] : pageTitle;
        await setPropertySafe(
          logseqApi,
          blk.uuid,
          schema.sourceProp.key,
          value,
          undefined,
          shouldAbort,
          writer
        );
      }
    }
  }
}

export function formatEntryForSync(entry, schema, settings, opts) {
  const requestedQuoteStyle =
    opts && (opts.quoteStyle === "quote-tag" || opts.quoteStyle === "blockquote")
      ? opts.quoteStyle
      : settings.quoteStyle === "quote-tag"
        ? "quote-tag"
        : "blockquote";
  const hasQuoteTag = schema.isDbGraph ? Boolean(schema.quoteTag) : true;
  const quoteStyle =
    requestedQuoteStyle === "quote-tag" && !hasQuoteTag ? "blockquote" : requestedQuoteStyle;
  const suppressLocator = Boolean(opts && opts.suppressLocator);
  const hasDisplayLocator = Boolean(opts && opts.displayLocator !== undefined);
  const entryForFormat =
    hasDisplayLocator && opts.displayLocator !== entry.locator
      ? { ...entry, locator: opts.displayLocator }
      : entry;
  const colorTagMap = opts && opts.colorTagMap ? opts.colorTagMap : Object.create(null);
  const entryColorKey = String((entry && entry.color) || "").trim().toLowerCase();
  const matchedColorTag =
    entryColorKey && Object.prototype.hasOwnProperty.call(colorTagMap, entryColorKey)
      ? colorTagMap[entryColorKey] || ""
      : "";
  const sourceTitle = sanitizeWikiLinkText((opts && opts.sourceTitle) || "this book");
  const hasLocationProp = schema.isDbGraph
    ? Boolean(schema.locationProp && schema.locationProp.entity)
    : true;

  const formatted =
    formatter.formatEntryBlocks(entryForFormat, {
      entryLayout: settings.entryLayout || "note-first",
      quoteStyle,
      suppressLocator,
      hasLocationProp,
      includeSourceLink: settings.includeSourceLink === true,
      sourceTitle
    }) || {};

  let parentText = formatted.parentText || "";
  let childText = formatted.childText || null;
  const parentIsQuote = Boolean(formatted.parentIsQuote);
  const childIsQuote = Boolean(formatted.childIsQuote);
  const entryLocator = entry.locator || formatted.locator || "";

  if (!schema.isDbGraph && matchedColorTag) {
    parentText = appendMdTagIfMissing(parentText, matchedColorTag);
  }

  if (!schema.isDbGraph && quoteStyle === "quote-tag") {
    const mdQuoteTagName = String(settings.quoteTag || "Quote").trim() || "Quote";
    const mdLocationKey = slugifyMdPropKey(settings.locationProperty, "location");
    const mdSourceKey = slugifyMdPropKey(settings.sourceProperty, "source");
    const mdLocatorVal = suppressLocator ? "" : entryLocator;
    if (parentIsQuote) {
      parentText = appendMdQuoteTagProps(
        parentText,
        mdQuoteTagName,
        mdLocationKey,
        mdLocatorVal,
        mdSourceKey,
        sourceTitle
      );
    }
    if (childText && childIsQuote) {
      childText = appendMdQuoteTagProps(
        childText,
        mdQuoteTagName,
        mdLocationKey,
        mdLocatorVal,
        mdSourceKey,
        sourceTitle
      );
    }
  }

  return {
    quoteStyle,
    matchedColorTag,
    parentText,
    childText,
    parentIsQuote,
    childIsQuote,
    entryLocator
  };
}

export async function findSyncedChild(logseqApi, parentBlock, schema) {
  const children = Array.isArray(parentBlock && parentBlock.children) ? parentBlock.children : [];
  const roleIdent = schema.trackingProps.role.ident;
  for (const rawChild of children) {
    const child = await resolveBlockTuple(logseqApi, rawChild);
    if (!child) continue;
    const props = await readBlockPropsSafe(logseqApi, child);
    const role = extractPropString(readPropValue(props, roleIdent, PROP_ROLE));
    if (role === ROLE_SYNCED_CHILD) {
      return child;
    }
  }
  return null;
}

export async function reconcileEntry(
  logseqApi,
  page,
  parentContainer,
  entry,
  schema,
  settings,
  indexBySyncId,
  stats,
  bookStats,
  opts
) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort =
    typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, schema.isDbGraph);
  const bookTitle =
    (opts && opts.bookTitle) || (page && (page.title || page.name)) || "this book";
  const sourceTitle = sanitizeWikiLinkText(
    (opts && opts.sourceTitle) || (page && (page.title || page.name)) || bookTitle
  );
  const samplePageName =
    (page && (page.title || page.name)) || (opts && opts.pageName) || bookTitle || "Untitled";

  const {
    quoteStyle,
    matchedColorTag,
    parentText,
    childText,
    parentIsQuote,
    childIsQuote,
    entryLocator
  } = formatEntryForSync(entry, schema, settings, { ...(opts || {}), sourceTitle });

  const mdProcessedName =
    !schema.isDbGraph && schema.processedProp ? schema.processedProp.name : "";
  const parentTextForHash = mdProcessedName
    ? `${parentText}\n${mdProcessedName}:: false`
    : parentText;
  const parentRenderedHash = model.stableHash(
    formatter.normalizeBlockTextForCompare(parentTextForHash)
  );
  const childRenderedHash = childText
    ? model.stableHash(formatter.normalizeBlockTextForCompare(childText))
    : "";

  const syncIdIdent = schema.trackingProps.syncId.ident;
  const contentHashIdent = schema.trackingProps.contentHash.ident;
  const renderedHashIdent = schema.trackingProps.renderedHash.ident;
  const roleIdent = schema.trackingProps.role.ident;

  // Check book page index first, then graph-wide prefetch map (or targeted fallback query)
  const cacheCtx = (opts && opts.cacheCtx) || null;
  const tombstoneSyncIds = (opts && opts.tombstoneSyncIds) || null;
  const syncedEntryIdSet = (opts && opts.syncedEntryIdSet) || null;
  const recordSyncedEntryId = () => {
    if (syncedEntryIdSet && entry.syncId) syncedEntryIdSet.add(entry.syncId);
  };

  const indexed = indexBySyncId.get(entry.syncId) || null;
  let existing = indexed ? indexed.block || indexed : null;
  const resolvedProps = indexed && indexed.resolvedProps ? indexed.resolvedProps : null;

  if (!existing) {
    let lookup;
    if (
      schema.isDbGraph &&
      cacheCtx &&
      cacheCtx.globalSyncIdSupported &&
      cacheCtx.globalSyncIdMap
    ) {
      const prefetched = (cacheCtx.globalSyncIdMap.get(entry.syncId) || []).filter(
        (item) => item && !item.isPage
      );
      lookup = {
        match: prefetched[0] ? prefetched[0].entity : null,
        matches: prefetched.map((item) => item.entity),
        duplicateCount: prefetched.length
      };
    } else if (schema.isDbGraph) {
      lookup = await findEntitiesBySyncIdGraphWide(
        logseqApi,
        entry.syncId,
        schema.trackingProps.syncId,
        { pluginId: schema.pluginId, entityKind: "block" }
      );
    } else if (cacheCtx && cacheCtx.mdBlockPrefetchSupported && cacheCtx.mdBlockSyncIdMap) {
      const prefetched = cacheCtx.mdBlockSyncIdMap.get(entry.syncId) || [];
      lookup = {
        match: prefetched[0] || null,
        matches: prefetched,
        duplicateCount: prefetched.length
      };
    } else if (
      cacheCtx &&
      cacheCtx.mdBlockLookupCache &&
      cacheCtx.mdBlockLookupCache.has(entry.syncId)
    ) {
      lookup = cacheCtx.mdBlockLookupCache.get(entry.syncId);
    } else {
      lookup = await findMarkdownBlockBySyncIdGraphWide(logseqApi, entry.syncId);
      if (cacheCtx && cacheCtx.mdBlockLookupCache) {
        cacheCtx.mdBlockLookupCache.set(entry.syncId, lookup);
      }
    }
    if (lookup.duplicateCount > 1) {
      stats.warnings.push(
        `Duplicate blocks (${lookup.duplicateCount}) found for sync ID ${entry.syncId}; reusing first match.`
      );
    }
    const hit = lookup.match;
    if (hit && getEntityUuid(hit)) {
      const hitUuid = getEntityUuid(hit);
      existing =
        (typeof logseqApi?.Editor?.getBlock === "function"
          ? await logseqApi.Editor.getBlock(hitUuid, { includeChildren: true })
          : null) || {
          id: getEntityId(hit),
          uuid: hitUuid,
          content: hit.content || hit["block/content"] || hit.title || hit["block/title"] || "",
          title: hit.title || hit["block/title"] || "",
          properties: hit.properties || hit["block/properties"] || {},
          propertiesTextValues:
            hit.propertiesTextValues || hit["block/properties-text-values"] || undefined,
          children: []
        };
    }
  }

  const recordAddedEntry = () => {
    stats.added++;
    bookStats.added++;
    const entryType = String((entry && entry.entryType) || "").toUpperCase();
    if (entryType === "NOTE" || entryType === "BOOK_NOTE") {
      bookStats.addedNotes = (bookStats.addedNotes || 0) + 1;
    } else {
      bookStats.addedHighlights = (bookStats.addedHighlights || 0) + 1;
    }
    recordSyncedEntryId();
  };

  if (!existing) {
    if (
      settings.skipDeletedEntries === true &&
      tombstoneSyncIds &&
      entry.syncId &&
      tombstoneSyncIds.has(entry.syncId)
    ) {
      stats.skippedDeleted++;
      bookStats.skippedDeleted++;
      return;
    }
    if (dryRun) {
      recordAddedEntry();
      pushSampleNote(stats, {
        bookTitle: String(bookTitle || "Untitled"),
        pageName: samplePageName,
        parentText,
        childText,
        isNewBook: false,
        isUpdate: false
      });
      return;
    }

    const mdProps = {
      [PROP_SYNC_ID]: entry.syncId,
      [PROP_CONTENT_HASH]: entry.contentHash,
      [PROP_RENDERED_HASH]: parentRenderedHash
    };
    if (!schema.isDbGraph && schema.processedProp && schema.processedProp.name) {
      mdProps[schema.processedProp.name] = "false";
    }

    const contentToInsert = schema.isDbGraph
      ? parentText
      : buildMdBlockTextWithProps(parentText, mdProps);

    const insertOpts = { sibling: false, before: settings.insertAt === "top" };
    let created;
    if (parentContainer) {
      assertNotAborted(shouldAbort);
      created = await writer.insertBlock(parentContainer.uuid, contentToInsert, insertOpts);
    } else if (settings.insertAt === "top") {
      let mdPreBlock = null;
      if (!schema.isDbGraph) {
        let currentTree = opts && Array.isArray(opts.pageTree) ? opts.pageTree : null;
        if (!currentTree && typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
          try {
            currentTree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
          } catch (_) {
            currentTree = [];
          }
        }
        const firstBlock =
          Array.isArray(currentTree) && currentTree[0]
            ? await resolveBlockTuple(logseqApi, currentTree[0])
            : null;
        if (
          firstBlock &&
          firstBlock.uuid &&
          (firstBlock["preBlock?"] === true ||
            firstBlock["block/pre-block?"] === true ||
            isMarkdownPreBlock(firstBlock))
        ) {
          mdPreBlock = firstBlock;
        }
      }
      assertNotAborted(shouldAbort);
      if (mdPreBlock && typeof logseqApi?.Editor?.insertBlock === "function") {
        created = await writer.insertBlock(mdPreBlock.uuid, contentToInsert, {
          sibling: true,
          before: false
        });
      } else if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
        created = await writer.prependBlockInPage(page.uuid, contentToInsert);
      } else {
        created = await writer.appendBlockInPage(page.uuid, contentToInsert);
      }
    } else {
      assertNotAborted(shouldAbort);
      created = await writer.appendBlockInPage(page.uuid, contentToInsert);
    }

    try {
      if (created && created.uuid && schema.isDbGraph) {
        // Commit-marker write order: syncId FIRST, contentHash LAST so partial
        // writes are healed on retry instead of stranded as "unchanged".
        await setPropertySafe(
          logseqApi,
          created.uuid,
          syncIdIdent,
          entry.syncId,
          undefined,
          shouldAbort,
          writer
        );
        await setPropertySafe(
          logseqApi,
          created.uuid,
          renderedHashIdent,
          parentRenderedHash,
          undefined,
          shouldAbort,
          writer
        );

        if (schema.processedProp && schema.processedProp.entity) {
          await setPropertySafe(
            logseqApi,
            created.uuid,
            schema.processedProp.key,
            false,
            undefined,
            shouldAbort,
            writer
          );
        }

        if (quoteStyle === "quote-tag" && parentIsQuote) {
          await applyQuoteTagMetadata(
            logseqApi,
            created,
            page,
            entryLocator,
            schema,
            shouldAbort,
            writer
          );
        }

        if (matchedColorTag) {
          const colorTag = findBestTag(schema.tags, matchedColorTag);
          if (colorTag) {
            await addBlockTagIfMissing(logseqApi, created, colorTag, true, shouldAbort, writer);
          }
        }
      }

      if (created && created.uuid && childText) {
        const childContent = schema.isDbGraph
          ? childText
          : buildMdBlockTextWithProps(childText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD,
              [PROP_RENDERED_HASH]: childRenderedHash
            });
        assertNotAborted(shouldAbort);
        const childCreated = await writer.insertBlock(created.uuid, childContent, {
          sibling: false
        });
        if (childCreated && childCreated.uuid && schema.isDbGraph) {
          await setPropertySafe(
            logseqApi,
            childCreated.uuid,
            roleIdent,
            ROLE_SYNCED_CHILD,
            undefined,
            shouldAbort,
            writer
          );
          await setPropertySafe(
            logseqApi,
            childCreated.uuid,
            renderedHashIdent,
            childRenderedHash,
            undefined,
            shouldAbort,
            writer
          );
          if (quoteStyle === "quote-tag" && childIsQuote) {
            await applyQuoteTagMetadata(
              logseqApi,
              childCreated,
              page,
              entryLocator,
              schema,
              shouldAbort,
              writer
            );
          }
        }
      }

      if (created && created.uuid && schema.isDbGraph) {
        // Commit marker written LAST
        await setPropertySafe(
          logseqApi,
          created.uuid,
          contentHashIdent,
          entry.contentHash,
          undefined,
          shouldAbort,
          writer
        );
      }
    } catch (postInsertErr) {
      if (created && isAbortError(postInsertErr)) {
        if (created.uuid) {
          recordCreatedBlock(stats, {
            bookTitle,
            pageName: samplePageName,
            uuid: created.uuid,
            syncId: entry.syncId || "",
            entryType: entry.entryType || "HIGHLIGHT"
          });
        }
        recordAddedEntry();
      }
      throw postInsertErr;
    }

    if (created) {
      if (created.uuid) {
        recordCreatedBlock(stats, {
          bookTitle,
          pageName: samplePageName,
          uuid: created.uuid,
          syncId: entry.syncId || "",
          entryType: entry.entryType || "HIGHLIGHT"
        });
      }
      const cachedProps = {
        syncId: entry.syncId,
        contentHash: entry.contentHash,
        renderedHash: parentRenderedHash,
        role: "",
        processed: schema.processedProp ? false : undefined
      };
      created.properties = {
        ...(created.properties || {}),
        [syncIdIdent]: entry.syncId,
        [contentHashIdent]: entry.contentHash,
        [renderedHashIdent]: parentRenderedHash
      };
      if (schema.processedProp && schema.processedProp.entity) {
        created.properties[schema.processedProp.key] = false;
      }
      indexBySyncId.set(entry.syncId, { block: created, resolvedProps: cachedProps });
      if (schema.isDbGraph) {
        addToGlobalSyncIdMap(cacheCtx, entry.syncId, created, false, getEntityId(page));
      } else {
        addToMdBlockSyncIdMap(cacheCtx, entry.syncId, created);
        if (cacheCtx && cacheCtx.mdBlockLookupCache) {
          cacheCtx.mdBlockLookupCache.set(entry.syncId, {
            match: created,
            matches: [created],
            duplicateCount: 1
          });
        }
      }
    }
    recordAddedEntry();
    return;
  }

  // Existing entry found — never duplicate!
  const existingProps = await readBlockPropsSafe(logseqApi, existing);
  const storedHash =
    (resolvedProps && resolvedProps.contentHash) ||
    extractPropString(readPropValue(existingProps, contentHashIdent, PROP_CONTENT_HASH));
  if (storedHash === entry.contentHash) {
    stats.unchanged++;
    bookStats.unchanged++;
    recordSyncedEntryId();
    return;
  }

  if (settings.updateEditedEntries === false && storedHash) {
    stats.unchanged++;
    bookStats.unchanged++;
    recordSyncedEntryId();
    return;
  }

  // Freeze updates if user marked the entry as processed
  if (schema.processedProp) {
    const processedVal =
      resolvedProps && resolvedProps.processed !== undefined
        ? resolvedProps.processed
        : readPropValue(existingProps, schema.processedProp.ident, schema.processedProp.name);
    if (isTruthyPropValue(processedVal)) {
      stats.skippedLocalEdit++;
      bookStats.skippedLocalEdit++;
      recordSyncedEntryId();
      return;
    }
  }

  // Local-edit safety guard (fail closed): only overwrite when renderedHash matches
  // (or when recovering an uncommitted partial insert with no storedHash whose text matches).
  const storedRenderedHash =
    (resolvedProps && resolvedProps.renderedHash) ||
    extractPropString(readPropValue(existingProps, renderedHashIdent, PROP_RENDERED_HASH));
  const existingRawText = getBlockRawText(existing, schema.isDbGraph);
  const currentNormText = formatter.normalizeBlockTextForCompare(existingRawText);
  const currentRenderedHash = model.stableHash(currentNormText);
  const isUncommittedExactMatch = !storedHash && currentRenderedHash === parentRenderedHash;

  if (currentNormText && !isUncommittedExactMatch) {
    if (!storedRenderedHash || currentRenderedHash !== storedRenderedHash) {
      stats.skippedLocalEdit++;
      bookStats.skippedLocalEdit++;
      recordSyncedEntryId();
      if (!storedRenderedHash) {
        stats.warnings.push(
          `Skipped updating a note in "${bookTitle}" because we couldn't tell whether you edited it in Logseq. Left it untouched to be safe.`
        );
      }
      return;
    }
  }

  if (dryRun) {
    stats.updated++;
    bookStats.updated++;
    recordSyncedEntryId();
    pushSampleNote(stats, {
      bookTitle: String(bookTitle || "Untitled"),
      pageName: samplePageName,
      parentText,
      childText,
      isNewBook: false,
      isUpdate: true
    });
    return;
  }

  let effectiveParentRenderedHash = parentRenderedHash;
  let updatedParentContent = parentText;

  if (!schema.isDbGraph) {
    const mdBuilt = buildMdBlockWithForeignAndTracking(parentText, existingRawText, {
      [PROP_SYNC_ID]: entry.syncId,
      [PROP_CONTENT_HASH]: entry.contentHash
    });
    updatedParentContent = mdBuilt.content;
    effectiveParentRenderedHash = mdBuilt.renderedHash;
  }

  assertNotAborted(shouldAbort);
  await writer.updateBlock(existing.uuid, updatedParentContent);
  try {
    if (schema.isDbGraph) {
      await setPropertySafe(
        logseqApi,
        existing.uuid,
        renderedHashIdent,
        effectiveParentRenderedHash,
        undefined,
        shouldAbort,
        writer
      );

      if (quoteStyle === "quote-tag" && parentIsQuote) {
        await applyQuoteTagMetadata(
          logseqApi,
          existing,
          page,
          entryLocator,
          schema,
          shouldAbort,
          writer
        );
      }

      if (!storedHash) {
        if (schema.processedProp && schema.processedProp.entity) {
          const curProc = readPropValue(
            existingProps,
            schema.processedProp.ident,
            schema.processedProp.name
          );
          if (curProc === undefined) {
            await setPropertySafe(
              logseqApi,
              existing.uuid,
              schema.processedProp.key,
              false,
              undefined,
              shouldAbort,
              writer
            );
          }
        }
        if (matchedColorTag) {
          const colorTag = findBestTag(schema.tags, matchedColorTag);
          if (colorTag) {
            await addBlockTagIfMissing(logseqApi, existing, colorTag, true, shouldAbort, writer);
          }
        }
      }
    }

    // Reconcile synced child without touching user-written child blocks
    const syncedChild = await findSyncedChild(logseqApi, existing, schema);
    if (childText) {
      if (
        schema.isDbGraph &&
        quoteStyle === "quote-tag" &&
        !parentIsQuote &&
        schema.quoteTag &&
        (await entityHasTag(logseqApi, existing, schema.quoteTag, true))
      ) {
        stats.warnings.push(
          `A highlight in "${bookTitle}" now has a note attached in your reader. Its #Quote tag is still on the note itself if you'd like to remove it.`
        );
      }

      if (syncedChild && syncedChild.uuid) {
        const childProps = await readBlockPropsSafe(logseqApi, syncedChild);
        const storedChildRenderedHash = extractPropString(
          readPropValue(childProps, renderedHashIdent, PROP_RENDERED_HASH)
        );
        const childRawText = getBlockRawText(syncedChild, schema.isDbGraph);
        const currentChildNorm = formatter.normalizeBlockTextForCompare(childRawText);
        const currentChildHash = model.stableHash(currentChildNorm);
        const canUpdateChild =
          !currentChildNorm ||
          (storedChildRenderedHash && currentChildHash === storedChildRenderedHash) ||
          (!storedHash && currentChildHash === childRenderedHash);

        if (canUpdateChild) {
          let nextChildContent = childText;
          let effectiveChildRenderedHash = childRenderedHash;
          if (!schema.isDbGraph) {
            const childBuilt = buildMdBlockWithForeignAndTracking(childText, childRawText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD
            });
            nextChildContent = childBuilt.content;
            effectiveChildRenderedHash = childBuilt.renderedHash;
          }
          assertNotAborted(shouldAbort);
          await writer.updateBlock(syncedChild.uuid, nextChildContent);
          if (schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              syncedChild.uuid,
              renderedHashIdent,
              effectiveChildRenderedHash,
              undefined,
              shouldAbort,
              writer
            );
          }
        } else {
          stats.skippedLocalEdit++;
          bookStats.skippedLocalEdit++;
          if (!storedChildRenderedHash) {
            stats.warnings.push(
              `Skipped updating a quote in "${bookTitle}" because we couldn't tell whether you edited it in Logseq. Left it untouched to be safe.`
            );
          }
        }
      } else {
        const nextChildContent = schema.isDbGraph
          ? childText
          : buildMdBlockTextWithProps(childText, {
              [PROP_ROLE]: ROLE_SYNCED_CHILD,
              [PROP_RENDERED_HASH]: childRenderedHash
            });
        assertNotAborted(shouldAbort);
        const newChild = await writer.insertBlock(existing.uuid, nextChildContent, {
          sibling: false
        });
        if (newChild && newChild.uuid && schema.isDbGraph) {
          await setPropertySafe(
            logseqApi,
            newChild.uuid,
            roleIdent,
            ROLE_SYNCED_CHILD,
            undefined,
            shouldAbort,
            writer
          );
          await setPropertySafe(
            logseqApi,
            newChild.uuid,
            renderedHashIdent,
            childRenderedHash,
            undefined,
            shouldAbort,
            writer
          );
          if (quoteStyle === "quote-tag" && childIsQuote) {
            await applyQuoteTagMetadata(
              logseqApi,
              newChild,
              page,
              entryLocator,
              schema,
              shouldAbort,
              writer
            );
          }
        }
      }
    } else if (syncedChild && syncedChild.uuid) {
      // Remote note was cleared (childText transitioned to null): clear unedited synced-child
      // non-destructively (using updateBlock) so duplicate quote text is not left behind.
      const childProps = await readBlockPropsSafe(logseqApi, syncedChild);
      const storedChildRenderedHash = extractPropString(
        readPropValue(childProps, renderedHashIdent, PROP_RENDERED_HASH)
      );
      const childRawText = getBlockRawText(syncedChild, schema.isDbGraph);
      const currentChildNorm = formatter.normalizeBlockTextForCompare(childRawText);
      if (currentChildNorm) {
        const currentChildHash = model.stableHash(currentChildNorm);
        if (storedChildRenderedHash && currentChildHash === storedChildRenderedHash) {
          const emptyHash = model.stableHash("");
          const clearedContent = schema.isDbGraph
            ? ""
            : buildMdBlockWithForeignAndTracking("", childRawText, {
                [PROP_ROLE]: ROLE_SYNCED_CHILD
              }).content;
          assertNotAborted(shouldAbort);
          await writer.updateBlock(syncedChild.uuid, clearedContent);
          if (schema.isDbGraph) {
            await setPropertySafe(
              logseqApi,
              syncedChild.uuid,
              renderedHashIdent,
              emptyHash,
              undefined,
              shouldAbort,
              writer
            );
          }
          stats.warnings.push(
            `A note was removed in your reader for "${bookTitle}", so we cleared the duplicate quote underneath it. You can delete the blank line whenever you like.`
          );
        } else {
          stats.skippedLocalEdit++;
          bookStats.skippedLocalEdit++;
          stats.warnings.push(
            `A note was removed in your reader for "${bookTitle}", but we left your copy in Logseq untouched to protect any edits you made.`
          );
        }
      }
    }

    if (schema.isDbGraph) {
      // Commit marker written LAST
      await setPropertySafe(
        logseqApi,
        existing.uuid,
        contentHashIdent,
        entry.contentHash,
        undefined,
        shouldAbort,
        writer
      );
    }
  } catch (postUpdateErr) {
    if (isAbortError(postUpdateErr)) {
      stats.updated++;
      bookStats.updated++;
      recordSyncedEntryId();
    }
    throw postUpdateErr;
  }

  if (resolvedProps) {
    resolvedProps.contentHash = entry.contentHash;
    resolvedProps.renderedHash = effectiveParentRenderedHash;
  }

  stats.updated++;
  bookStats.updated++;
  recordSyncedEntryId();
}

export default {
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
};
