import {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  INLINE_PROP_RE,
  PULL_BLOCK_ATTRS,
  PULL_GLOBAL_PREFETCH_ATTRS,
  stripLeadingColon,
  toEdnKeyword,
  getEntityId,
  getEntityUuid,
  assertNotAborted,
  getPluginId,
  recordSyncIdOccurrence,
  flushSamePageDuplicateWarnings
} from "./constants.js";
import {
  extractPropString,
  readPropValue,
  parseInlineProperties,
  mergeNonEmptyProps,
  getBlockPropsMerged
} from "./schema.js";

export function getTrackingAttrCandidates(trackingDesc, fallbackName, pluginId) {
  const descIdent =
    typeof trackingDesc === "string"
      ? trackingDesc
      : trackingDesc && trackingDesc.ident
        ? trackingDesc.ident
        : "";
  const baseName =
    trackingDesc && typeof trackingDesc === "object" && trackingDesc.name
      ? trackingDesc.name
      : fallbackName;
  const rawList = [descIdent, pluginId ? `plugin.property.${pluginId}/${baseName}` : "", baseName];
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    const kw = toEdnKeyword(raw);
    if (kw && !seen.has(kw)) {
      seen.add(kw);
      out.push(kw);
    }
  }
  return out;
}

export function buildBlockPullSpec(descriptors, modeOverride, baseAttrs = PULL_BLOCK_ATTRS) {
  const parts = [baseAttrs];
  const seen = new Set();
  for (const desc of descriptors) {
    if (!desc) continue;
    const kw = toEdnKeyword(typeof desc === "string" ? desc : desc.ident);
    if (!kw || seen.has(kw)) continue;
    seen.add(kw);
    const useRef =
      modeOverride === "ref" ? true : modeOverride === "scalar" ? false : Boolean(desc.isRef);
    parts.push(useRef ? `{${kw} [:db/id :block/title]}` : kw);
  }
  return parts.join(" ");
}

export function readDescriptorValue(raw, desc) {
  if (!raw || typeof raw !== "object" || !desc) return undefined;
  const val = readPropValue(raw, desc.ident, desc.name);
  if (val !== undefined) return val;
  if (raw.properties && typeof raw.properties === "object") {
    return readPropValue(raw.properties, desc.ident, desc.name);
  }
  return undefined;
}

export function isUnresolvedRefObject(val) {
  return (
    Boolean(val) &&
    typeof val === "object" &&
    !Array.isArray(val) &&
    val["db/id"] !== undefined &&
    val.title === undefined &&
    val["block/title"] === undefined &&
    val.content === undefined
  );
}

export async function findEntitiesBySyncIdGraphWide(logseqApi, syncId, trackingDesc, opts = {}) {
  const empty = { match: null, matches: [], duplicateCount: 0 };
  if (!syncId || typeof logseqApi?.DB?.datascriptQuery !== "function") {
    return empty;
  }

  const pluginId = opts.pluginId || getPluginId(logseqApi);
  const isRefHint = Boolean(trackingDesc && typeof trackingDesc === "object" && trackingDesc.isRef);
  const attrKeywords = getTrackingAttrCandidates(trackingDesc, PROP_SYNC_ID, pluginId);
  const target = String(syncId);

  const seenKeys = new Set();
  const collected = [];

  const pushHit = (hit) => {
    if (!hit || typeof hit !== "object") return;
    if (opts.entityKind === "page" && !(hit["block/name"] || hit.name)) return;
    if (opts.entityKind === "block" && (hit["block/name"] || hit.name)) return;
    const dedupKey =
      getEntityUuid(hit) || (getEntityId(hit) !== undefined ? `id:${getEntityId(hit)}` : "");
    if (dedupKey && seenKeys.has(dedupKey)) return;
    if (dedupKey) seenKeys.add(dedupKey);
    collected.push(hit);
  };

  for (const attrKw of attrKeywords) {
    const refQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?v] [?v :block/title ?target]]`;
    const scalarQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?target]]`;
    const queries = isRefHint ? [refQuery, scalarQuery] : [scalarQuery, refQuery];

    for (const query of queries) {
      try {
        const res = await logseqApi.DB.datascriptQuery(query, target);
        if (Array.isArray(res)) {
          for (const row of res) {
            if (row && row[0]) pushHit(row[0]);
          }
        }
      } catch (_) {
        // Attribute may not exist yet or may have the opposite valueType
      }
    }
  }

  return {
    match: collected[0] || null,
    matches: collected,
    duplicateCount: collected.length
  };
}

export async function findMarkdownBlockBySyncIdGraphWide(logseqApi, syncId) {
  const empty = { match: null, matches: [], duplicateCount: 0 };
  if (!syncId) return empty;
  if (typeof logseqApi?.DB?.datascriptQuery !== "function") return empty;
  const queryFn = logseqApi.DB.datascriptQuery.bind(logseqApi.DB);

  const target = String(syncId);
  const seenKeys = new Set();
  const collected = [];
  const pushHit = (hit) => {
    if (!hit || typeof hit !== "object") return;
    if (hit["block/name"] || hit.name) return;
    if (hit["block/pre-block?"] || hit["preBlock?"]) return;
    const uuid = getEntityUuid(hit);
    if (!uuid || seenKeys.has(uuid)) return;
    seenKeys.add(uuid);
    collected.push(hit);
  };

  const queries = [
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :in $ ?target :where [?b :block/properties ?props] [(get ?props :reading-sync-id) ?sid] [(= ?sid ?target)]]`,
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :in $ ?target :where [?b :block/properties-text-values ?props] [(get ?props :reading-sync-id) ?sid] [(= ?sid ?target)]]`
  ];

  for (const q of queries) {
    try {
      const res = await queryFn(q, target);
      if (Array.isArray(res)) {
        for (const row of res) {
          const hit = Array.isArray(row) ? row[0] : row;
          if (hit) pushHit(hit);
        }
      }
    } catch (_) {
      // Markdown datascriptQuery may be unavailable or differ in syntax
    }
  }

  return {
    match: collected[0] || null,
    matches: collected,
    duplicateCount: collected.length
  };
}

export function addToGlobalSyncIdMap(cacheCtx, sid, entity, isPage, pageIdOverride) {
  if (!cacheCtx || !cacheCtx.globalSyncIdMap || !sid || !entity) return;
  const uuid = getEntityUuid(entity);
  const id = getEntityId(entity);
  const dedupKey = uuid || (id !== undefined ? `id:${id}` : "");
  if (!dedupKey) return;

  let list = cacheCtx.globalSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.globalSyncIdMap.set(sid, list);
  }
  const alreadyExists = list.some((item) => {
    const existingKey = item.uuid || (item.id !== undefined ? `id:${item.id}` : "");
    return existingKey && existingKey === dedupKey;
  });
  if (alreadyExists) return;

  const rawPage =
    pageIdOverride !== undefined
      ? pageIdOverride
      : entity["block/page"] !== undefined
        ? entity["block/page"]
        : entity.pageId;
  const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;

  list.push({ entity, id, uuid, pageId, isPage: Boolean(isPage) });
  if (!isPage && pageId !== undefined && pageId !== null && cacheCtx.prefetchedBlockPageIds) {
    cacheCtx.prefetchedBlockPageIds.add(pageId);
  }
}

export function addToMdPageSyncIdMap(cacheCtx, sid, page) {
  if (!cacheCtx || !cacheCtx.mdPageSyncIdMap || !sid || !page) return;
  let list = cacheCtx.mdPageSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.mdPageSyncIdMap.set(sid, list);
  }
  const uuid = getEntityUuid(page);
  if (uuid && list.some((p) => getEntityUuid(p) === uuid)) return;
  list.push(page);
}

export function addToMdBlockSyncIdMap(cacheCtx, sid, block) {
  if (!cacheCtx || !cacheCtx.mdBlockSyncIdMap || !sid || !block) return;
  const uuid = getEntityUuid(block);
  if (!uuid) return;
  let list = cacheCtx.mdBlockSyncIdMap.get(sid);
  if (!list) {
    list = [];
    cacheCtx.mdBlockSyncIdMap.set(sid, list);
  }
  if (list.some((b) => getEntityUuid(b) === uuid)) return;
  list.push(block);
}

export function extractMdBlockSyncId(hit) {
  if (!hit || typeof hit !== "object") return "";
  const props = hit["block/properties"] || hit.properties;
  const textProps = hit["block/properties-text-values"] || hit.propertiesTextValues;
  const fromProps = readPropValue(props, null, PROP_SYNC_ID);
  const fromTextProps = readPropValue(textProps, null, PROP_SYNC_ID);
  const direct = extractPropString(fromProps !== undefined ? fromProps : fromTextProps);
  if (direct) return direct;
  const rawContent = hit["block/content"] || hit.content || hit.title || hit["block/title"] || "";
  if (rawContent) {
    const inline = parseInlineProperties(rawContent);
    return extractPropString(readPropValue(inline, null, PROP_SYNC_ID));
  }
  return "";
}

export async function prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx) {
  const map = new Map();
  cacheCtx.mdBlockSyncIdMap = map;
  cacheCtx.mdBlockPrefetchSupported = false;
  if (typeof logseqApi?.DB?.datascriptQuery !== "function") return;
  const queryFn = logseqApi.DB.datascriptQuery.bind(logseqApi.DB);

  const queries = [
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :where [?b :block/properties ?props] [(get ?props :reading-sync-id) ?sid]]`,
    `[:find (pull ?b [:block/uuid :block/content :block/properties :block/properties-text-values :block/name :block/pre-block?]) :where [?b :block/properties-text-values ?props] [(get ?props :reading-sync-id) ?sid]]`
  ];

  let anySucceeded = false;
  for (const q of queries) {
    try {
      const res = await queryFn(q);
      anySucceeded = true;
      if (!Array.isArray(res) || res.length === 0) continue;
      for (const row of res) {
        const hit = Array.isArray(row) ? row[0] : row;
        if (!hit || typeof hit !== "object") continue;
        if (hit["block/name"] || hit.name) continue;
        if (hit["block/pre-block?"] || hit["preBlock?"]) continue;
        const sid = extractMdBlockSyncId(hit);
        if (sid) {
          addToMdBlockSyncIdMap(cacheCtx, sid, hit);
        }
      }
    } catch (_) {
      // Markdown single-pass datascriptQuery may be unavailable or differ in syntax
    }
  }
  cacheCtx.mdBlockPrefetchSupported = anySucceeded;
}

export async function prefetchGlobalDbSyncIdMap(logseqApi, schema) {
  const map = new Map();
  const blockPageIds = new Set();
  if (!schema || !schema.isDbGraph || typeof logseqApi?.DB?.datascriptQuery !== "function") {
    return { supported: false, map, blockPageIds };
  }

  const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
  const attrKeywords = getTrackingAttrCandidates(syncIdDesc, PROP_SYNC_ID, schema.pluginId);
  const isRefHint = Boolean(syncIdDesc && typeof syncIdDesc === "object" && syncIdDesc.isRef);
  const seenPerSid = new Map();
  let anyQuerySucceeded = false;

  const recordEntity = (raw, attrKw) => {
    if (!raw || typeof raw !== "object") return false;
    const rawSid = readDescriptorValue(raw, syncIdDesc) ?? readPropValue(raw, attrKw, PROP_SYNC_ID);
    if (rawSid === undefined || isUnresolvedRefObject(rawSid)) return true;
    const sid = extractPropString(rawSid);
    if (!sid) return false;
    const uuid = getEntityUuid(raw);
    const id = getEntityId(raw);
    const dedupKey = uuid || (id !== undefined ? `id:${id}` : "");
    if (!dedupKey) return false;

    let seen = seenPerSid.get(sid);
    if (!seen) {
      seen = new Set();
      seenPerSid.set(sid, seen);
    }
    if (seen.has(dedupKey)) return false;
    seen.add(dedupKey);

    const isPage = Boolean(raw["block/name"] || raw.name);
    const rawPage = raw["block/page"] !== undefined ? raw["block/page"] : raw.pageId;
    const pageId = rawPage && typeof rawPage === "object" ? getEntityId(rawPage) : rawPage;

    let list = map.get(sid);
    if (!list) {
      list = [];
      map.set(sid, list);
    }
    list.push({ entity: raw, id, uuid, pageId, isPage });
    if (!isPage && pageId !== undefined && pageId !== null) {
      blockPageIds.add(pageId);
    }
    return false;
  };

  for (const attrKw of attrKeywords) {
    const baseDesc = { name: PROP_SYNC_ID, ident: stripLeadingColon(attrKw), isRef: isRefHint };
    const altDesc = { name: PROP_SYNC_ID, ident: stripLeadingColon(attrKw), isRef: !isRefHint };
    const passSpecs = [
      `${buildBlockPullSpec([baseDesc], null, PULL_GLOBAL_PREFETCH_ATTRS)} {:block/page [:db/id]}`,
      `${buildBlockPullSpec([altDesc], null, PULL_GLOBAL_PREFETCH_ATTRS)} {:block/page [:db/id]}`
    ];

    let passSucceeded = false;
    let needsAlt = false;
    for (let passIdx = 0; passIdx < passSpecs.length; passIdx++) {
      if (passIdx === 1 && passSucceeded && !needsAlt) break;
      const query = `[:find (pull ?b [${passSpecs[passIdx]}]) :where [?b ${attrKw} _]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query);
        anyQuerySucceeded = true;
        passSucceeded = true;
        if (!Array.isArray(res) || res.length === 0) continue;
        for (const row of res) {
          const raw = Array.isArray(row) ? row[0] : row;
          if (recordEntity(raw, attrKw)) needsAlt = true;
        }
      } catch (_) {
        // Attribute may not exist yet or pull syntax may disagree with valueType
      }
    }
  }

  return { supported: anyQuerySucceeded, map, blockPageIds };
}

export function isMarkdownPreBlock(block) {
  if (!block || typeof block !== "object") return false;
  if (block["preBlock?"] === true || block.preBlock === true) return true;
  const raw = String(block.content || block.title || "").replace(/\r\n/g, "\n").trim();
  if (!raw) return true;
  return raw.split("\n").every((line) => INLINE_PROP_RE.test(line));
}

export async function resolveMarkdownPreBlock(logseqApi, page, shouldAbort, dryRun, writer) {
  if (!page || !page.uuid) return null;
  let tree = [];
  if (typeof logseqApi?.Editor?.getPageBlocksTree === "function") {
    try {
      tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
    } catch (_) {
      tree = [];
    }
  }

  if (Array.isArray(tree) && tree.length > 0) {
    const explicit = tree.find((b) => b && (b["preBlock?"] === true || b.preBlock === true));
    if (explicit && explicit.uuid) return explicit;
    if (tree[0] && tree[0].uuid && isMarkdownPreBlock(tree[0])) return tree[0];
    if (!dryRun && tree[0] && tree[0].uuid) {
      if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
        assertNotAborted(shouldAbort);
        const prep = writer
          ? await writer.prependBlockInPage(page.uuid, "")
          : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
        return prep || tree[0];
      }
      if (typeof logseqApi?.Editor?.insertBlock === "function") {
        assertNotAborted(shouldAbort);
        const ins = writer
          ? await writer.insertBlock(tree[0].uuid, "", { before: true, sibling: true })
          : await logseqApi.Editor.insertBlock(tree[0].uuid, "", { before: true, sibling: true });
        return ins || tree[0];
      }
    }
    return tree[0] && tree[0].uuid ? tree[0] : null;
  }

  if (!dryRun) {
    if (typeof logseqApi?.Editor?.prependBlockInPage === "function") {
      assertNotAborted(shouldAbort);
      const prep = writer
        ? await writer.prependBlockInPage(page.uuid, "")
        : await logseqApi.Editor.prependBlockInPage(page.uuid, "");
      return prep || null;
    }
    if (typeof logseqApi?.Editor?.appendBlockInPage === "function") {
      assertNotAborted(shouldAbort);
      const app = writer
        ? await writer.appendBlockInPage(page.uuid, "")
        : await logseqApi.Editor.appendBlockInPage(page.uuid, "");
      return app || null;
    }
  }
  return null;
}

export async function readPagePropsSafe(
  logseqApi,
  page,
  isDbGraph = true,
  pagePropsCache = null,
  scanOpts = null
) {
  if (!page) return Object.create(null);
  const cacheKey = page.uuid || "";
  const skipPreBlockWhenPropsPresent = Boolean(scanOpts && scanOpts.skipPreBlockWhenPropsPresent);
  const preBlockLoaded =
    scanOpts && scanOpts.preBlockLoaded instanceof Set ? scanOpts.preBlockLoaded : null;

  if (pagePropsCache && cacheKey && pagePropsCache.has(cacheKey)) {
    if (
      isDbGraph ||
      skipPreBlockWhenPropsPresent ||
      (preBlockLoaded && preBlockLoaded.has(cacheKey))
    ) {
      return pagePropsCache.get(cacheKey);
    }
  }

  let apiProps = null;
  if (typeof logseqApi?.Editor?.getPageProperties === "function") {
    try {
      const p = await logseqApi.Editor.getPageProperties(page.uuid || page.id || page.name);
      if (p && typeof p === "object") apiProps = p;
    } catch (_) {
      // Fall through
    }
  }

  const baseProps = mergeNonEmptyProps(page.propertiesTextValues, page.properties, apiProps);
  const shouldSkipPreBlock =
    isDbGraph ||
    !page.uuid ||
    typeof logseqApi?.Editor?.getPageBlocksTree !== "function" ||
    (skipPreBlockWhenPropsPresent && Object.keys(baseProps).length > 0);

  let preBlockProps = null;
  let preBlockTextProps = null;
  let preBlockInlineProps = null;
  if (!shouldSkipPreBlock) {
    try {
      const tree = (await logseqApi.Editor.getPageBlocksTree(page.uuid)) || [];
      const preBlock =
        tree.find(
          (b) =>
            b && (b["preBlock?"] === true || b["block/pre-block?"] === true || b.preBlock === true)
        ) || (tree[0] && isMarkdownPreBlock(tree[0]) ? tree[0] : null);
      if (preBlock) {
        if (preBlock.propertiesTextValues && typeof preBlock.propertiesTextValues === "object") {
          preBlockTextProps = preBlock.propertiesTextValues;
        }
        if (preBlock.properties && typeof preBlock.properties === "object") {
          preBlockProps = preBlock.properties;
        }
        preBlockInlineProps = parseInlineProperties(preBlock.content || preBlock.title || "");
      }
      if (preBlockLoaded && cacheKey) preBlockLoaded.add(cacheKey);
    } catch (_) {
      // Non-fatal
    }
  }

  const merged = mergeNonEmptyProps(
    preBlockInlineProps,
    preBlockTextProps,
    preBlockProps,
    baseProps
  );
  if (pagePropsCache && cacheKey) {
    pagePropsCache.set(cacheKey, merged);
  }
  return merged;
}

export async function readBlockPropsSafe(logseqApi, block) {
  const merged = getBlockPropsMerged(block);
  if (typeof logseqApi?.Editor?.getBlockProperties === "function" && block && block.uuid) {
    try {
      const p = await logseqApi.Editor.getBlockProperties(block.uuid);
      if (p && typeof p === "object") {
        return mergeNonEmptyProps(merged, p);
      }
    } catch (_) {
      // Fall through
    }
  }
  return merged;
}

export async function prefetchMarkdownPages(logseqApi, cacheCtx) {
  if (typeof logseqApi?.Editor?.getAllPages === "function") {
    const allMdPages = (await logseqApi.Editor.getAllPages()) || [];
    cacheCtx.allMdPages = allMdPages;
    cacheCtx.mdPageSyncIdMap = new Map();
    const scanOpts = {
      skipPreBlockWhenPropsPresent: true,
      preBlockLoaded: cacheCtx.preBlockLoaded
    };
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(
        logseqApi,
        p,
        false,
        cacheCtx.pagePropsCache,
        scanOpts
      );
      const sid = extractPropString(readPropValue(props, null, PROP_SYNC_ID));
      if (sid) {
        addToMdPageSyncIdMap(cacheCtx, sid, p);
      }
    }
  }
  await prefetchGlobalMdSyncIdMap(logseqApi, cacheCtx);
}

export async function loadDbBlockIndexForPage(
  logseqApi,
  pageId,
  pageUuid,
  schema,
  stats,
  dupTracker
) {
  const index = new Map();
  if (
    !schema ||
    !schema.isDbGraph ||
    pageId === undefined ||
    pageId === null ||
    typeof logseqApi?.DB?.datascriptQuery !== "function"
  ) {
    return index;
  }

  const localDupTracker = dupTracker || new Map();
  const syncIdDesc = schema.trackingProps && schema.trackingProps.syncId;
  const contentHashDesc = schema.trackingProps && schema.trackingProps.contentHash;
  const renderedHashDesc = schema.trackingProps && schema.trackingProps.renderedHash;
  const roleDesc = schema.trackingProps && schema.trackingProps.role;
  const processedDesc = schema.processedProp;

  const trackingSet = new Set(
    [syncIdDesc, contentHashDesc, renderedHashDesc, roleDesc].filter(Boolean)
  );
  const descriptors = [
    syncIdDesc,
    contentHashDesc,
    renderedHashDesc,
    roleDesc,
    processedDesc
  ].filter(Boolean);
  const alternateDescriptors = descriptors.map((desc) =>
    trackingSet.has(desc) ? { ...desc, isRef: !Boolean(desc.isRef) } : desc
  );
  const attrKeywords = getTrackingAttrCandidates(syncIdDesc, PROP_SYNC_ID, schema.pluginId);

  const recordRow = (raw, attrKw) => {
    if (!raw || typeof raw !== "object") return { needsAltPull: false };
    if (raw["block/name"] || raw.name) return { needsAltPull: false };
    if (pageUuid && getEntityUuid(raw) === pageUuid) return { needsAltPull: false };

    const rawSid = readDescriptorValue(raw, syncIdDesc) ?? readPropValue(raw, attrKw, PROP_SYNC_ID);
    const rawContentHash = readDescriptorValue(raw, contentHashDesc);
    const rawRenderedHash = readDescriptorValue(raw, renderedHashDesc);
    const rawRole = readDescriptorValue(raw, roleDesc);
    const rawProcessed = processedDesc ? readDescriptorValue(raw, processedDesc) : undefined;

    const needsAltPull =
      isUnresolvedRefObject(rawSid) ||
      isUnresolvedRefObject(rawContentHash) ||
      isUnresolvedRefObject(rawRenderedHash) ||
      isUnresolvedRefObject(rawRole);

    const sid = extractPropString(rawSid);
    if (!sid) return { needsAltPull };

    const blockUuid = getEntityUuid(raw);
    const blockId = getEntityId(raw);
    const blockKey = blockUuid || (blockId !== undefined ? `id:${blockId}` : "");
    if (blockKey) {
      recordSyncIdOccurrence(localDupTracker, sid, blockKey);
    }

    const contentHashStr = extractPropString(rawContentHash);
    const renderedHashStr = extractPropString(rawRenderedHash);
    const roleStr = extractPropString(rawRole);

    const existing = index.get(sid);
    if (!existing) {
      const resolvedProps = {
        syncId: sid,
        contentHash: contentHashStr,
        renderedHash: renderedHashStr,
        role: roleStr,
        processed: rawProcessed
      };

      if (syncIdDesc && syncIdDesc.ident) resolvedProps[syncIdDesc.ident] = sid;
      if (contentHashDesc && contentHashDesc.ident && resolvedProps.contentHash) {
        resolvedProps[contentHashDesc.ident] = resolvedProps.contentHash;
      }
      if (renderedHashDesc && renderedHashDesc.ident && resolvedProps.renderedHash) {
        resolvedProps[renderedHashDesc.ident] = resolvedProps.renderedHash;
      }
      if (roleDesc && roleDesc.ident && resolvedProps.role) {
        resolvedProps[roleDesc.ident] = resolvedProps.role;
      }
      if (processedDesc && processedDesc.ident && rawProcessed !== undefined) {
        resolvedProps[processedDesc.ident] = rawProcessed;
      }

      index.set(sid, {
        block: {
          ...raw,
          id: blockId,
          uuid: blockUuid,
          title: raw.title !== undefined ? raw.title : raw["block/title"] || "",
          content: raw.content !== undefined ? raw.content : raw["block/content"] || "",
          properties: raw.properties || raw["block/properties"] || {}
        },
        resolvedProps
      });
    } else if (existing.resolvedProps) {
      if (!existing.resolvedProps.contentHash && contentHashStr) {
        existing.resolvedProps.contentHash = contentHashStr;
        if (contentHashDesc && contentHashDesc.ident) {
          existing.resolvedProps[contentHashDesc.ident] = contentHashStr;
        }
      }
      if (!existing.resolvedProps.renderedHash && renderedHashStr) {
        existing.resolvedProps.renderedHash = renderedHashStr;
        if (renderedHashDesc && renderedHashDesc.ident) {
          existing.resolvedProps[renderedHashDesc.ident] = renderedHashStr;
        }
      }
      if (!existing.resolvedProps.role && roleStr) {
        existing.resolvedProps.role = roleStr;
        if (roleDesc && roleDesc.ident) {
          existing.resolvedProps[roleDesc.ident] = roleStr;
        }
      }
      if (existing.resolvedProps.processed === undefined && rawProcessed !== undefined) {
        existing.resolvedProps.processed = rawProcessed;
        if (processedDesc && processedDesc.ident) {
          existing.resolvedProps[processedDesc.ident] = rawProcessed;
        }
      }
    }

    return { needsAltPull };
  };

  for (const attrKw of attrKeywords) {
    let sawRowsForAttr = false;
    let needsAltForAttr = false;

    for (const passIdx of [0, 1]) {
      const passDescriptors = passIdx === 0 ? descriptors : alternateDescriptors;
      if (passIdx === 1 && sawRowsForAttr && !needsAltForAttr) break;

      const pullSpec = buildBlockPullSpec(passDescriptors, null);
      const query = `[:find (pull ?b [${pullSpec}]) :in $ ?pageId :where [?b :block/page ?pageId] [?b ${attrKw} _]]`;
      try {
        const res = await logseqApi.DB.datascriptQuery(query, pageId);
        if (!Array.isArray(res) || res.length === 0) continue;
        sawRowsForAttr = true;
        for (const row of res) {
          const raw = row && row[0];
          const { needsAltPull } = recordRow(raw, attrKw);
          if (needsAltPull) needsAltForAttr = true;
        }
      } catch (_) {
        // Try alternate pull mode / attribute keyword
      }
    }
  }

  if (!dupTracker) {
    flushSamePageDuplicateWarnings(localDupTracker, stats);
  }

  return index;
}

export async function resolveBlockTuple(logseqApi, maybeBlock) {
  if (Array.isArray(maybeBlock) && maybeBlock[0] === "uuid" && maybeBlock[1]) {
    if (typeof logseqApi?.Editor?.getBlock === "function") {
      try {
        return (
          (await logseqApi.Editor.getBlock(maybeBlock[1], { includeChildren: true })) || null
        );
      } catch (_) {
        return null;
      }
    }
    return null;
  }
  return maybeBlock || null;
}

export async function indexBlocksRecursively(
  logseqApi,
  blocks,
  bySyncId,
  byUuid,
  schema,
  stats,
  dupTracker
) {
  if (!Array.isArray(blocks)) return;
  const localDupTracker = dupTracker || new Map();
  const syncIdDesc = schema && schema.trackingProps && schema.trackingProps.syncId;
  const syncIdIdent =
    syncIdDesc && typeof syncIdDesc === "object" ? syncIdDesc.ident : PROP_SYNC_ID;

  for (const rawBlk of blocks) {
    const blk = await resolveBlockTuple(logseqApi, rawBlk);
    if (!blk) continue;
    const uuid = getEntityUuid(blk);
    if (uuid) byUuid.set(uuid, blk);

    const props = getBlockPropsMerged(blk);
    const rawSid = readPropValue(props, syncIdIdent, PROP_SYNC_ID);
    const sid = extractPropString(rawSid);
    if (sid) {
      const blockId = getEntityId(blk);
      const blockKey = uuid || (blockId !== undefined ? `id:${blockId}` : "");
      if (blockKey) {
        recordSyncIdOccurrence(localDupTracker, sid, blockKey);
      }
    }
    if (sid && !bySyncId.has(sid)) {
      const contentHashDesc = schema && schema.trackingProps && schema.trackingProps.contentHash;
      const renderedHashDesc = schema && schema.trackingProps && schema.trackingProps.renderedHash;
      const roleDesc = schema && schema.trackingProps && schema.trackingProps.role;
      const processedDesc = schema && schema.processedProp;

      bySyncId.set(sid, {
        block: blk,
        resolvedProps: {
          syncId: sid,
          contentHash: contentHashDesc
            ? extractPropString(readPropValue(props, contentHashDesc.ident, PROP_CONTENT_HASH))
            : extractPropString(readPropValue(props, null, PROP_CONTENT_HASH)),
          renderedHash: renderedHashDesc
            ? extractPropString(readPropValue(props, renderedHashDesc.ident, PROP_RENDERED_HASH))
            : extractPropString(readPropValue(props, null, PROP_RENDERED_HASH)),
          role: roleDesc
            ? extractPropString(readPropValue(props, roleDesc.ident, PROP_ROLE))
            : extractPropString(readPropValue(props, null, PROP_ROLE)),
          processed: processedDesc
            ? readPropValue(props, processedDesc.ident, processedDesc.name)
            : undefined
        }
      });
    }

    if (Array.isArray(blk.children) && blk.children.length > 0) {
      await indexBlocksRecursively(
        logseqApi,
        blk.children,
        bySyncId,
        byUuid,
        schema,
        stats,
        localDupTracker
      );
    }
  }

  if (!dupTracker) {
    flushSamePageDuplicateWarnings(localDupTracker, stats);
  }
}

export default {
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
};
