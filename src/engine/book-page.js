import formatter from "../formatter.js";
import { createGraphWriter } from "../graph-writer.js";
import {
  PROP_SYNC_ID,
  DEFAULT_META_PROP_NAMES,
  PULL_BLOCK_ATTRS,
  toEdnKeyword,
  getEntityId,
  getEntityUuid,
  getEntityIdent,
  getEntityTitle,
  isAbortError,
  assertNotAborted,
  normalizeIsbn,
  sanitizeWikiLinkText,
  sanitizeTemplateValue,
  formatSourceDisplayName,
  getFirstAuthor,
  extractChapterHeading
} from "./constants.js";
import {
  extractPropString,
  isDbRefProperty,
  findBestProperty,
  findBestTag,
  buildCandidateKeys,
  readPropValue,
  getBlockRawText,
  parseYearValue,
  makeMetaDescriptor,
  entityHasTag,
  addBlockTagIfMissing,
  setPropertySafe
} from "./schema.js";
import {
  buildBlockPullSpec,
  readDescriptorValue,
  findEntitiesBySyncIdGraphWide,
  addToGlobalSyncIdMap,
  addToMdPageSyncIdMap,
  resolveBlockTuple,
  resolveMarkdownPreBlock,
  readPagePropsSafe
} from "./block-index.js";

export { buildCandidateKeys };

export function renderBookPageTitle(book, settings) {
  const rawTemplate =
    sanitizeWikiLinkText((settings && settings.bookPageTitleTemplate) || "{{title}}") ||
    "{{title}}";
  const values = Object.assign(Object.create(null), {
    title: sanitizeTemplateValue(book && book.title) || "Untitled Book",
    author: getFirstAuthor(book),
    year: sanitizeTemplateValue(book && book.year),
    source: sanitizeTemplateValue(
      (book && (book.sourceName || formatSourceDisplayName(book.sourceId))) || ""
    )
  });
  let rendered = rawTemplate.replace(/\{\{\s*(title|author|year|source)\s*\}\}/gi, (_, key) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : "";
  });
  rendered = rendered
    .replace(/\/{2,}/g, "/")
    .replace(/\(\s*(?:[,;:\-–—/|]\s*)+/g, "(")
    .replace(/(?:\s*[,;:\-–—/|])+\s*\)/g, ")")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+[-–—/|:]\s+(?=[-–—/|:]\s)/g, " ")
    .replace(/^\s*[,;:\-–—/|]+\s*/, "")
    .replace(/\s*[,;:\-–—/|]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return rendered || values.title;
}

export function buildDisambiguationCandidates(baseTitle, book, opts = {}) {
  const candidates = [];
  const seen = new Set();
  const push = (t) => {
    const clean = String(t || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  if (opts.namespaceFirst && !/^Books\//i.test(baseTitle)) {
    push(`Books/${baseTitle}`);
  }
  if (opts.collisionSuffix) {
    const suffix = sanitizeTemplateValue(opts.collisionSuffix) || "Book";
    push(`${baseTitle} (${suffix})`);
  }
  const firstAuthor = getFirstAuthor(book);
  const year = sanitizeTemplateValue(book && book.year);
  const sourceName = sanitizeTemplateValue(
    (book && (book.sourceName || formatSourceDisplayName(book.sourceId))) || ""
  );

  if (firstAuthor) push(`${baseTitle} (${firstAuthor})`);
  if (firstAuthor && year) push(`${baseTitle} (${firstAuthor}, ${year})`);
  if (year) push(`${baseTitle} (${year})`);
  if (sourceName) push(`${baseTitle} (${sourceName})`);
  return candidates;
}

export function isSameBookIdentity(bookA, bookB) {
  if (!bookA || !bookB) return false;
  if (
    bookA.externalBookId &&
    bookB.externalBookId &&
    bookA.externalBookId === bookB.externalBookId
  ) {
    return true;
  }
  const isbnA = normalizeIsbn(bookA.isbn);
  const isbnB = normalizeIsbn(bookB.isbn);
  if (isbnA && isbnB && isbnA === isbnB) {
    return true;
  }
  return false;
}

function defaultFilterEntries(entries, settings = {}) {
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

export function planBatchBookTitles(payloads, settings, filterEntriesFn = defaultFilterEntries) {
  const plans = new Map();
  const activeItems = [];
  for (let i = 0; i < payloads.length; i++) {
    const payload = payloads[i];
    if (!payload || !payload.book) continue;
    const entries = filterEntriesFn(payload.entries, settings);
    if (entries.length === 0) continue;
    const baseTitle = renderBookPageTitle(payload.book, settings);
    activeItems.push({ index: i, book: payload.book, baseTitle });
  }

  // Group active books by rendered base title (case-insensitive)
  const groups = new Map();
  for (const item of activeItems) {
    const key = item.baseTitle.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const reservedLower = new Set();
  for (const item of activeItems) {
    const group = groups.get(item.baseTitle.toLowerCase());
    const distinctBooks = [];
    for (const member of group) {
      if (!distinctBooks.some((b) => isSameBookIdentity(b, member.book))) {
        distinctBooks.push(member.book);
      }
    }
    if (distinctBooks.length <= 1) {
      reservedLower.add(item.baseTitle.toLowerCase());
      plans.set(item.index, {
        baseTitle: item.baseTitle,
        targetTitle: item.baseTitle,
        disambiguated: false,
        pageCollision: null,
        reason: ""
      });
    }
  }

  // Disambiguate ALL distinct books in colliding title groups
  for (const group of groups.values()) {
    const distinctBooks = [];
    for (const member of group) {
      if (!distinctBooks.some((b) => isSameBookIdentity(b, member.book))) {
        distinctBooks.push(member.book);
      }
    }
    if (distinctBooks.length <= 1) continue;

    const assignedByIdentity = [];
    for (const item of group) {
      const existingAssign = assignedByIdentity.find((a) => isSameBookIdentity(a.book, item.book));
      if (existingAssign) {
        plans.set(item.index, { ...existingAssign.plan });
        continue;
      }

      const candidates = buildDisambiguationCandidates(item.baseTitle, item.book);
      let chosen = candidates.find((c) => !reservedLower.has(c.toLowerCase())) || "";
      if (!chosen) {
        let n = 2;
        while (reservedLower.has(`${item.baseTitle} (${n})`.toLowerCase())) n++;
        chosen = `${item.baseTitle} (${n})`;
      }
      reservedLower.add(chosen.toLowerCase());
      const plan = {
        baseTitle: item.baseTitle,
        targetTitle: chosen,
        disambiguated: true,
        pageCollision: "same-title",
        reason: `Saved "${item.baseTitle}" as "${chosen}" because multiple books in this sync share the same title.`
      };
      assignedByIdentity.push({ book: item.book, plan });
      plans.set(item.index, plan);
    }
  }

  return plans;
}

export function extractTagNamesFromMdProp(rawTags) {
  const out = [];
  if (!rawTags) return out;
  const list = Array.isArray(rawTags) ? rawTags : String(rawTags).split(/[,\n]+/);
  for (const item of list) {
    const cleaned = String(item || "")
      .trim()
      .replace(/^#+/, "")
      .replace(/^\[\[/, "")
      .replace(/\]\]$/, "")
      .trim()
      .toLowerCase();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

export function extractAliasList(rawAliases) {
  if (!rawAliases) return [];
  const list = Array.isArray(rawAliases) ? rawAliases : String(rawAliases).split(/[,\n]+/);
  return list
    .map((item) => sanitizeWikiLinkText(String(item || "").replace(/^#+/, "")))
    .filter(Boolean);
}

export const AUTHOR_SUFFIXES = new Set([
  "jr",
  "sr",
  "ii",
  "iii",
  "iv",
  "v",
  "phd",
  "md",
  "esq"
]);

export function tokenizeAuthorName(raw) {
  const cleaned = String(raw || "")
    .replace(/\[\[/g, "")
    .replace(/\]\]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!cleaned) return [];
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  while (tokens.length > 1 && AUTHOR_SUFFIXES.has(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  return tokens;
}

export function singleAuthorsMatch(aTokens, bTokens) {
  if (!aTokens.length || !bTokens.length) return false;
  if (aTokens.join(" ") === bTokens.join(" ")) return true;
  if (aTokens.length < 2 || bTokens.length < 2) return false;
  const aLast = aTokens[aTokens.length - 1];
  const bLast = bTokens[bTokens.length - 1];
  if (aLast !== bLast) return false;
  const aFirst = aTokens[0];
  const bFirst = bTokens[0];
  if (aFirst === bFirst) return true;
  if (aFirst.length === 1 && bFirst.startsWith(aFirst)) return true;
  if (bFirst.length === 1 && aFirst.startsWith(bFirst)) return true;
  return false;
}

export function splitPageAuthors(pageAuthorStr) {
  const str = String(pageAuthorStr || "").replace(/\[\[/g, "").replace(/\]\]/g, "");
  const parts = str
    .split(/(?:[,;\n]|\s+(?:&|and)\s+)/i)
    .map((p) => p.trim())
    .filter(Boolean);
  const out = [];
  for (const part of parts) {
    const toks = tokenizeAuthorName(part);
    if (toks.length === 0) continue;
    if (toks.length === 1 && AUTHOR_SUFFIXES.has(toks[0])) continue;
    out.push(toks);
  }
  return out;
}

export function authorsOverlap(bookAuthors, pageAuthorStr) {
  if (!Array.isArray(bookAuthors) || bookAuthors.length === 0) return false;
  const pageAuthorList = splitPageAuthors(pageAuthorStr);
  if (pageAuthorList.length === 0) return false;
  for (const author of bookAuthors) {
    const aTokens = tokenizeAuthorName(author);
    if (aTokens.length === 0) continue;
    for (const pTokens of pageAuthorList) {
      if (singleAuthorsMatch(aTokens, pTokens)) return true;
    }
  }
  return false;
}

export async function resolvePropDisplayString(logseqApi, val, isDbGraph) {
  if (!Array.isArray(val)) {
    const direct = extractPropString(val);
    if (direct) return direct;
    if (!isDbGraph || !val || typeof val !== "object") return "";
    if (val["db/id"] !== undefined && typeof logseqApi?.Editor?.getPage === "function") {
      try {
        const refPage = await logseqApi.Editor.getPage(val["db/id"]);
        return refPage ? getEntityTitle(refPage) : "";
      } catch (_) {
        return "";
      }
    }
    return "";
  }
  const resolved = [];
  for (const item of val) {
    const itemStr = await resolvePropDisplayString(logseqApi, item, isDbGraph);
    if (itemStr) resolved.push(itemStr);
  }
  return resolved.join(", ");
}

export async function findPageByIsbn(logseqApi, isbn, schema, allMdPages, settings, cacheCtx) {
  const targetIsbn = normalizeIsbn(isbn);
  if (!targetIsbn) return null;
  const isbnPropName = String(
    (settings && settings.isbnProperty) || DEFAULT_META_PROP_NAMES.isbn
  ).trim();

  if (schema.isDbGraph && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const isbnDesc = schema.metaProps && schema.metaProps.isbn;
    const isbnProp =
      (isbnDesc && isbnDesc.entity) || findBestProperty(schema.properties, isbnPropName, null);
    if (isbnProp) {
      const attrKw = toEdnKeyword(getEntityIdent(isbnProp) || isbnPropName || "ISBN");
      if (attrKw) {
        const refQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?v] [?v :block/title ?target]]`;
        const scalarQuery = `[:find (pull ?b [${PULL_BLOCK_ATTRS}]) :in $ ?target :where [?b ${attrKw} ?target]]`;
        const rawIsbn = String(isbn).trim();
        const targets = Array.from(new Set([rawIsbn, targetIsbn].filter(Boolean)));
        const isRef = isDbRefProperty(isbnProp);
        const queries = isRef ? [refQuery, scalarQuery] : [scalarQuery, refQuery];
        const toPageObj = async (hit) => {
          const hitUuid = getEntityUuid(hit);
          return (
            (await logseqApi.Editor.getPage(hitUuid)) || {
              id: getEntityId(hit),
              uuid: hitUuid,
              title: hit.title || hit["block/title"] || "",
              name: hit.name || hit["block/name"] || "",
              properties: hit.properties || hit["block/properties"] || {}
            }
          );
        };
        for (const q of queries) {
          for (const t of targets) {
            try {
              const res = await logseqApi.DB.datascriptQuery(q, t);
              if (Array.isArray(res)) {
                for (const row of res) {
                  const hit = row && row[0];
                  if (hit && (hit["block/name"] || hit.name) && getEntityUuid(hit)) {
                    return toPageObj(hit);
                  }
                }
              }
            } catch (_) {
              // Opposite valueType or attribute missing
            }
          }
        }

        const descForPull = isbnDesc || makeMetaDescriptor(isbnProp, isbnPropName);
        const scanSpecs = [
          buildBlockPullSpec([descForPull], null),
          buildBlockPullSpec([{ ...descForPull, isRef: !Boolean(descForPull.isRef) }], null)
        ];
        for (const pullSpec of scanSpecs) {
          const scanQuery = `[:find (pull ?b [${pullSpec}]) :where [?b :block/name _] [?b ${attrKw} _]]`;
          try {
            const res = await logseqApi.DB.datascriptQuery(scanQuery);
            if (!Array.isArray(res)) continue;
            for (const row of res) {
              const hit = row && row[0];
              if (!hit || !(hit["block/name"] || hit.name) || !getEntityUuid(hit)) continue;
              const rawVal = readDescriptorValue(hit, descForPull);
              const valStr = await resolvePropDisplayString(logseqApi, rawVal, true);
              if (valStr && normalizeIsbn(valStr) === targetIsbn) {
                return toPageObj(hit);
              }
            }
          } catch (_) {
            // Try alternate pull spec
          }
        }
      }
    }
    return null;
  }

  if (Array.isArray(allMdPages)) {
    const scanOpts = cacheCtx
      ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded }
      : { skipPreBlockWhenPropsPresent: true };
    const cache = cacheCtx ? cacheCtx.pagePropsCache : null;
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(logseqApi, p, false, cache, scanOpts);
      const pIsbn = normalizeIsbn(extractPropString(readPropValue(props, null, isbnPropName)));
      if (pIsbn && pIsbn === targetIsbn) return p;
    }
  }
  return null;
}

export async function findPageByTitleOrAlias(logseqApi, candidateTitle, allMdPages, cacheCtx) {
  if (!candidateTitle) return null;
  if (typeof logseqApi?.Editor?.getPage === "function") {
    const found = await logseqApi.Editor.getPage(candidateTitle);
    if (found) return found;
  }
  if (Array.isArray(allMdPages)) {
    const targetLower = String(candidateTitle).trim().toLowerCase();
    const scanOpts = cacheCtx
      ? { skipPreBlockWhenPropsPresent: true, preBlockLoaded: cacheCtx.preBlockLoaded }
      : { skipPreBlockWhenPropsPresent: true };
    const cache = cacheCtx ? cacheCtx.pagePropsCache : null;
    for (const p of allMdPages) {
      const props = await readPagePropsSafe(logseqApi, p, false, cache, scanOpts);
      const aliases = extractAliasList(readPropValue(props, null, "alias"));
      if (aliases.some((a) => a.toLowerCase() === targetLower)) {
        return p;
      }
    }
  }
  return null;
}

export async function inspectCandidatePage(logseqApi, candidate, book, schema, settings, cacheCtx) {
  const props = await readPagePropsSafe(
    logseqApi,
    candidate,
    schema.isDbGraph,
    cacheCtx ? cacheCtx.pagePropsCache : null,
    cacheCtx ? { preBlockLoaded: cacheCtx.preBlockLoaded } : null
  );
  const syncIdKey = schema.trackingProps.syncId.ident;
  const existingSyncId = extractPropString(readPropValue(props, syncIdKey, PROP_SYNC_ID));
  const isbnPropDef = schema.isDbGraph ? schema.metaProps.isbn : null;
  const isbnPropName = String(settings.isbnProperty || DEFAULT_META_PROP_NAMES.isbn).trim();
  const rawExistingIsbn = isbnPropDef
    ? readPropValue(props, isbnPropDef.entity, isbnPropDef.name)
    : readPropValue(props, null, isbnPropName);
  const existingIsbn = normalizeIsbn(
    await resolvePropDisplayString(logseqApi, rawExistingIsbn, schema.isDbGraph)
  );
  const bookIsbn = normalizeIsbn(book.isbn);

  const authorPropDef = schema.isDbGraph ? schema.metaProps.author : null;
  const authorPropName = String(settings.authorProperty || DEFAULT_META_PROP_NAMES.author).trim();
  const rawExistingAuthor = authorPropDef
    ? readPropValue(props, authorPropDef.entity, authorPropDef.name)
    : readPropValue(props, null, authorPropName);
  const existingAuthorStr = await resolvePropDisplayString(
    logseqApi,
    rawExistingAuthor,
    schema.isDbGraph
  );

  const desiredBookTag = String(settings.bookTag || "Book").trim();
  let hasBookTag = false;
  if (schema.isDbGraph) {
    hasBookTag = schema.bookTag
      ? await entityHasTag(logseqApi, candidate, schema.bookTag, true)
      : false;
  } else {
    const tags = extractTagNamesFromMdProp(readPropValue(props, null, "tags"));
    hasBookTag = Boolean(desiredBookTag && tags.includes(desiredBookTag.toLowerCase()));
  }

  const syncIdMatches = Boolean(existingSyncId && existingSyncId === book.externalBookId);
  const syncIdConflicts = Boolean(existingSyncId && existingSyncId !== book.externalBookId);
  const isbnMatches = Boolean(bookIsbn && existingIsbn && bookIsbn === existingIsbn);
  const isbnConflicts = Boolean(bookIsbn && existingIsbn && bookIsbn !== existingIsbn);
  const hasBothAuthors = Boolean(
    Array.isArray(book.authors) && book.authors.length > 0 && existingAuthorStr
  );
  const authorMatches = hasBothAuthors && authorsOverlap(book.authors, existingAuthorStr);
  const authorConflicts = hasBothAuthors && !authorMatches;

  if (syncIdMatches) {
    return { verdict: "reuse" };
  }
  if (syncIdConflicts || isbnConflicts || authorConflicts) {
    return { verdict: "conflict-same-title" };
  }
  if (hasBookTag || isbnMatches || authorMatches) {
    return { verdict: "reuse" };
  }
  return { verdict: "conflict-concept" };
}

export async function ensureNodeEntity(
  logseqApi,
  name,
  schema,
  tagEntity,
  dryRun,
  shouldAbort,
  writer
) {
  const cleanName = sanitizeWikiLinkText(name);
  if (!cleanName) return null;
  let entityPage = await logseqApi.Editor.getPage(cleanName);
  if (!entityPage) {
    if (dryRun) return null;
    assertNotAborted(shouldAbort);
    entityPage = writer
      ? await writer.createPage(cleanName, {}, { redirect: false, createFirstBlock: false })
      : await logseqApi.Editor.createPage(
          cleanName,
          {},
          { redirect: false, createFirstBlock: false }
        );
    if (entityPage && schema.isDbGraph && tagEntity) {
      await addBlockTagIfMissing(logseqApi, entityPage, tagEntity, true, shouldAbort, writer, true);
    }
  }
  return entityPage;
}

export async function ensureAuthorPage(
  logseqApi,
  authorName,
  schema,
  dryRun,
  shouldAbort,
  writer
) {
  return ensureNodeEntity(
    logseqApi,
    authorName,
    schema,
    schema.authorTag,
    dryRun,
    shouldAbort,
    writer
  );
}

export async function ensureBookPage(logseqApi, book, schema, settings, opts, stats) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort =
    typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, schema.isDbGraph);
  const titlePlan = (opts && opts.titlePlan) || null;
  const baseTitle = (titlePlan && titlePlan.baseTitle) || renderBookPageTitle(book, settings);
  let desiredTitle = (titlePlan && titlePlan.targetTitle) || baseTitle;
  let disambiguated = Boolean(titlePlan && titlePlan.disambiguated);
  let pageCollision = (titlePlan && titlePlan.pageCollision) || null;
  if (titlePlan && titlePlan.reason) {
    stats.warnings.push(titlePlan.reason);
  }

  const collisionPolicy =
    settings.pageTitleCollisionPolicy === "attach" ||
    settings.pageTitleCollisionPolicy === "namespace"
      ? settings.pageTitleCollisionPolicy
      : "disambiguate";
  const collisionSuffix = String(settings.collisionSuffix || "Book").trim() || "Book";

  const cacheCtx = (opts && opts.cacheCtx) || null;
  const pagePropsCache = cacheCtx ? cacheCtx.pagePropsCache : null;
  const preBlockLoaded = cacheCtx ? cacheCtx.preBlockLoaded : null;
  const invalidatePagePropsCache = (uuid) => {
    if (!uuid) return;
    if (pagePropsCache) pagePropsCache.delete(uuid);
    if (preBlockLoaded) preBlockLoaded.delete(uuid);
  };

  let page = null;
  let pageCreated = false;
  let tagAdded = false;
  let allMdPages = null;

  // 1. Lookup by stable externalBookId (survives page renames!)
  if (schema.isDbGraph) {
    let lookup;
    if (cacheCtx && cacheCtx.globalSyncIdSupported && cacheCtx.globalSyncIdMap) {
      const prefetched = (cacheCtx.globalSyncIdMap.get(book.externalBookId) || []).filter(
        (item) => item && item.isPage
      );
      lookup = {
        match: prefetched[0] ? prefetched[0].entity : null,
        matches: prefetched.map((item) => item.entity),
        duplicateCount: prefetched.length
      };
    } else {
      lookup = await findEntitiesBySyncIdGraphWide(
        logseqApi,
        book.externalBookId,
        schema.trackingProps.syncId,
        { pluginId: schema.pluginId, entityKind: "page" }
      );
    }
    if (lookup.duplicateCount > 1) {
      stats.warnings.push(
        `Duplicate pages (${lookup.duplicateCount}) found for book sync ID ${book.externalBookId}; reusing first match.`
      );
    }
    const hit = lookup.match;
    if (hit && getEntityUuid(hit)) {
      const hitUuid = getEntityUuid(hit);
      page = (await logseqApi.Editor.getPage(hitUuid)) || {
        id: getEntityId(hit),
        uuid: hitUuid,
        title: hit.title || hit["block/title"] || desiredTitle,
        name: hit.name || hit["block/name"] || desiredTitle.toLowerCase(),
        properties: hit.properties || hit["block/properties"] || {}
      };
    }
  } else if (typeof logseqApi?.Editor?.getAllPages === "function") {
    if (cacheCtx && Array.isArray(cacheCtx.allMdPages)) {
      allMdPages = cacheCtx.allMdPages;
    } else {
      allMdPages = (await logseqApi.Editor.getAllPages()) || [];
      if (cacheCtx) cacheCtx.allMdPages = allMdPages;
    }
    let matches;
    if (cacheCtx && cacheCtx.mdPageSyncIdMap) {
      matches = cacheCtx.mdPageSyncIdMap.get(book.externalBookId) || [];
    } else {
      matches = [];
      const scanOpts = { skipPreBlockWhenPropsPresent: true, preBlockLoaded };
      for (const p of allMdPages) {
        const props = await readPagePropsSafe(logseqApi, p, false, pagePropsCache, scanOpts);
        if (extractPropString(readPropValue(props, null, PROP_SYNC_ID)) === book.externalBookId) {
          matches.push(p);
        }
      }
    }
    if (matches.length > 1) {
      stats.warnings.push(
        `Duplicate pages (${matches.length}) found for book sync ID ${book.externalBookId}; reusing first match.`
      );
    }
    if (matches.length > 0) page = matches[0];
  }

  // 2. Match by ISBN across sources (unifies same book from different e-readers)
  if (!page && book.isbn) {
    page = await findPageByIsbn(logseqApi, book.isbn, schema, allMdPages, settings, cacheCtx);
  }

  // 3. Match by rendered page title / book.title / alias:: with conflict checks
  if (!page) {
    let existingCandidate = await findPageByTitleOrAlias(
      logseqApi,
      desiredTitle,
      allMdPages,
      cacheCtx
    );

    if (
      !existingCandidate &&
      !disambiguated &&
      book.title &&
      book.title.toLowerCase() !== desiredTitle.toLowerCase()
    ) {
      const fallbackCandidate = await findPageByTitleOrAlias(
        logseqApi,
        book.title,
        allMdPages,
        cacheCtx
      );
      if (fallbackCandidate) {
        const fallbackCheck = await inspectCandidatePage(
          logseqApi,
          fallbackCandidate,
          book,
          schema,
          settings,
          cacheCtx
        );
        if (fallbackCheck.verdict === "reuse") {
          existingCandidate = fallbackCandidate;
        }
      }
    }

    if (existingCandidate) {
      const check = await inspectCandidatePage(
        logseqApi,
        existingCandidate,
        book,
        schema,
        settings,
        cacheCtx
      );
      if (check.verdict === "reuse") {
        page = existingCandidate;
      } else if (check.verdict === "conflict-concept" && collisionPolicy === "attach") {
        page = existingCandidate;
        pageCollision = "concept-page";
        const safeTitle = sanitizeWikiLinkText(
          getEntityTitle(existingCandidate) || desiredTitle
        );
        stats.warnings.push(
          `Added this book's details and highlights to your existing "[[${safeTitle}]]" page, as set in your Settings.`
        );
      } else {
        const isConcept = check.verdict === "conflict-concept";
        const candidateNames = buildDisambiguationCandidates(baseTitle, book, {
          namespaceFirst: isConcept && collisionPolicy === "namespace",
          collisionSuffix:
            isConcept && collisionPolicy === "disambiguate" ? collisionSuffix : ""
        });

        let resolvedTitle = "";
        for (const altTitle of candidateNames) {
          const altExisting = await findPageByTitleOrAlias(
            logseqApi,
            altTitle,
            allMdPages,
            cacheCtx
          );
          if (!altExisting) {
            resolvedTitle = altTitle;
            break;
          }
          const altCheck = await inspectCandidatePage(
            logseqApi,
            altExisting,
            book,
            schema,
            settings,
            cacheCtx
          );
          if (altCheck.verdict === "reuse") {
            page = altExisting;
            resolvedTitle = altTitle;
            break;
          }
        }

        if (!resolvedTitle && !page) {
          let n = 2;
          while (n < 100) {
            const numbered = `${baseTitle} (${n})`;
            const numExisting = await findPageByTitleOrAlias(
              logseqApi,
              numbered,
              allMdPages,
              cacheCtx
            );
            if (!numExisting) {
              resolvedTitle = numbered;
              break;
            }
            const numCheck = await inspectCandidatePage(
              logseqApi,
              numExisting,
              book,
              schema,
              settings,
              cacheCtx
            );
            if (numCheck.verdict === "reuse") {
              page = numExisting;
              resolvedTitle = numbered;
              break;
            }
            n++;
          }
        }

        if (resolvedTitle) {
          desiredTitle = resolvedTitle;
        }
        disambiguated = true;
        pageCollision = isConcept ? "concept-page" : "same-title";
        stats.warnings.push(
          isConcept
            ? `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" looks like a concept page; using "${desiredTitle}" for this book.`
            : `Existing page "${getEntityTitle(existingCandidate) || baseTitle}" belongs to a different book; using "${desiredTitle}" instead.`
        );
      }
    }
  }

  // 4. In dry-run, never create missing pages
  if (!page && dryRun) {
    return {
      page: null,
      pageCreated: false,
      tagAdded: false,
      targetTitle: desiredTitle,
      disambiguated,
      pageCollision
    };
  }

  // 5. Create page if missing
  if (!page) {
    const initialProps = {};
    if (!schema.isDbGraph) {
      initialProps[PROP_SYNC_ID] = book.externalBookId;
      const desiredTag = sanitizeWikiLinkText(settings.bookTag || "Book");
      if (desiredTag) {
        initialProps.tags = /\s/.test(desiredTag) ? `[[${desiredTag}]]` : desiredTag;
      }
      const initialMeta = [
        ["author", book.authors],
        ["year", book.year],
        ["url", book.externalUrl],
        ["citation", book.citation],
        ["status", String(settings.defaultBookStatus || "").trim()]
      ];
      for (const [field, rawValue] of initialMeta) {
        const hasVal = Array.isArray(rawValue) ? rawValue.length > 0 : Boolean(rawValue);
        if (!hasVal) continue;
        const propName = String(
          settings[`${field}Property`] || DEFAULT_META_PROP_NAMES[field] || field
        ).trim();
        if (!propName) continue;
        const val =
          field === "author" && Array.isArray(rawValue)
            ? rawValue
                .map((a) => sanitizeWikiLinkText(a))
                .filter(Boolean)
                .map((a) => `[[${a}]]`)
                .join(", ")
            : Array.isArray(rawValue)
              ? rawValue.join(", ")
              : rawValue;
        if (val) initialProps[propName] = val;
      }
      if (book.isbn) {
        const isbnPropName = String(settings.isbnProperty || DEFAULT_META_PROP_NAMES.isbn).trim();
        if (isbnPropName) initialProps[isbnPropName] = book.isbn;
      }
    }
    assertNotAborted(shouldAbort);
    try {
      page = await writer.createPage(desiredTitle, initialProps, {
        redirect: false,
        createFirstBlock: false
      });
    } catch (createErr) {
      if (isAbortError(createErr)) throw createErr;
      const errMsg =
        createErr && createErr.message ? createErr.message : String(createErr || "");
      if (schema.isDbGraph && desiredTitle.includes("/") && /all parents are pages/i.test(errMsg)) {
        const originalTitle = desiredTitle;
        const parts = originalTitle
          .split("/")
          .map((seg) => seg.trim())
          .filter(Boolean);
        const parentSegments = parts.slice(0, -1);
        const collidingParent = parentSegments.find((seg) =>
          Boolean(findBestTag(schema.tags, seg))
        );

        if (!collidingParent && parentSegments.length > 0) {
          let prefix = "";
          for (const seg of parentSegments) {
            prefix = prefix ? `${prefix}/${seg}` : seg;
            try {
              const existingParent =
                typeof logseqApi?.Editor?.getPage === "function"
                  ? await logseqApi.Editor.getPage(prefix)
                  : null;
              if (!existingParent) {
                assertNotAborted(shouldAbort);
                await writer.createPage(
                  prefix,
                  {},
                  {
                    redirect: false,
                    createFirstBlock: false
                  }
                );
              }
            } catch (parentErr) {
              if (isAbortError(parentErr)) throw parentErr;
            }
          }
          try {
            assertNotAborted(shouldAbort);
            page = await writer.createPage(originalTitle, initialProps, {
              redirect: false,
              createFirstBlock: false
            });
          } catch (retryErr) {
            if (isAbortError(retryErr)) throw retryErr;
            const retryMsg =
              retryErr && retryErr.message ? retryErr.message : String(retryErr || "");
            if (!/all parents are pages/i.test(retryMsg)) {
              throw retryErr;
            }
          }
        }

        if (!page) {
          const leaf = parts[parts.length - 1] || baseTitle;
          const suffix = sanitizeWikiLinkText(settings.collisionSuffix || "Book") || "Book";
          const fallbackTitle = `${leaf} (${suffix})`;
          const reasonParent = collidingParent || parentSegments[0] || originalTitle;
          desiredTitle = fallbackTitle;
          stats.warnings.push(
            `Could not create namespace page "${originalTitle}" because "${reasonParent}" is a tag (not a page) in this Logseq DB graph; created "${fallbackTitle}" instead. Use a template like "{{title}} (Book)" or a non-tag namespace.`
          );
          assertNotAborted(shouldAbort);
          page = await writer.createPage(fallbackTitle, initialProps, {
            redirect: false,
            createFirstBlock: false
          });
        }
      } else {
        throw createErr;
      }
    }
    if (!schema.isDbGraph && page && cacheCtx) {
      if (Array.isArray(cacheCtx.allMdPages)) {
        cacheCtx.allMdPages.push(page);
      }
      addToMdPageSyncIdMap(cacheCtx, book.externalBookId, page);
    }
    pageCreated = true;
  }

  if (!page) {
    throw new Error(`Could not find or create page for book: ${desiredTitle}`);
  }

  if (dryRun) {
    return {
      page,
      pageCreated: false,
      tagAdded: false,
      targetTitle: desiredTitle,
      disambiguated,
      pageCollision
    };
  }

  // Tag page with configured bookTag ONLY if not already tagged (avoids template race)
  if (schema.isDbGraph && schema.bookTag) {
    tagAdded = await addBlockTagIfMissing(
      logseqApi,
      page,
      schema.bookTag,
      true,
      shouldAbort,
      writer,
      pageCreated
    );
  }

  // Record stable externalBookId on the page
  const existingProps = await readPagePropsSafe(
    logseqApi,
    page,
    schema.isDbGraph,
    pagePropsCache,
    { preBlockLoaded }
  );
  let mdPreBlock = null;
  const getMdPropTargetUuid = async () => {
    if (schema.isDbGraph) return page.uuid;
    if (!mdPreBlock) {
      mdPreBlock = await resolveMarkdownPreBlock(logseqApi, page, shouldAbort, dryRun, writer);
    }
    return (mdPreBlock && mdPreBlock.uuid) || page.uuid;
  };

  const syncIdKey = schema.trackingProps.syncId.ident;
  if (!extractPropString(readPropValue(existingProps, syncIdKey, PROP_SYNC_ID))) {
    const targetUuid = await getMdPropTargetUuid();
    await setPropertySafe(
      logseqApi,
      targetUuid,
      syncIdKey,
      book.externalBookId,
      undefined,
      shouldAbort,
      writer
    );
    invalidatePagePropsCache(page.uuid);
    if (schema.isDbGraph) {
      addToGlobalSyncIdMap(cacheCtx, book.externalBookId, page, true);
    } else {
      addToMdPageSyncIdMap(cacheCtx, book.externalBookId, page);
    }
  }

  // Attach bookTag on existing Markdown page when policy === "attach"
  if (!schema.isDbGraph && pageCollision === "concept-page" && collisionPolicy === "attach") {
    const desiredTag = sanitizeWikiLinkText(settings.bookTag || "Book");
    if (desiredTag) {
      const currentTags = extractTagNamesFromMdProp(readPropValue(existingProps, null, "tags"));
      if (!currentTags.includes(desiredTag.toLowerCase())) {
        const formattedTag = /\s/.test(desiredTag) ? `[[${desiredTag}]]` : desiredTag;
        const existingRawTags = extractPropString(readPropValue(existingProps, null, "tags"));
        const nextTags = existingRawTags ? `${existingRawTags}, ${formattedTag}` : formattedTag;
        const targetUuid = await getMdPropTargetUuid();
        await setPropertySafe(
          logseqApi,
          targetUuid,
          "tags",
          nextTags,
          undefined,
          shouldAbort,
          writer
        );
        invalidatePagePropsCache(page.uuid);
      }
    }
  }

  // Populate ONLY currently empty metadata properties (never overwrite user edits)
  const metaValues = [
    ["author", book.authors],
    ["year", book.year],
    ["url", book.externalUrl],
    ["citation", book.citation],
    ["status", String(settings.defaultBookStatus || "").trim()],
    ["isbn", book.isbn]
  ];

  for (const [field, rawValue] of metaValues) {
    const hasVal = Array.isArray(rawValue) ? rawValue.length > 0 : Boolean(rawValue);
    if (!hasVal) continue;

    if (schema.isDbGraph) {
      const metaDef = schema.metaProps[field];
      if (!metaDef || !metaDef.entity) continue;
      const currentVal = readPropValue(existingProps, metaDef.entity, metaDef.name);
      if (currentVal !== undefined) continue;

      if (metaDef.isNode) {
        const names = Array.isArray(rawValue)
          ? rawValue.map((v) => sanitizeWikiLinkText(v)).filter(Boolean)
          : [
              sanitizeWikiLinkText(String(rawValue).replace(/^\[\[/, "").replace(/\]\]$/, ""))
            ].filter(Boolean);
        if (names.length === 0) continue;

        const nodeTag = field === "author" ? schema.authorTag : null;
        if (field === "author" && names.length > 1 && !metaDef.isMany) {
          stats.warnings.push(
            `Book "${book.title || desiredTitle}" has ${names.length} authors (${names.join(", ")}), but "${metaDef.name}" has cardinality "one"; storing only "${names[0]}".`
          );
        }

        if (metaDef.isMany) {
          const ids = [];
          for (const name of names) {
            const nodePage = await ensureNodeEntity(
              logseqApi,
              name,
              schema,
              nodeTag,
              false,
              shouldAbort,
              writer
            );
            const nodeId = getEntityId(nodePage);
            if (nodeId !== undefined) ids.push(nodeId);
          }
          if (ids.length > 0) {
            await setPropertySafe(
              logseqApi,
              page.uuid,
              metaDef.key,
              ids,
              { entityId: true },
              shouldAbort,
              writer
            );
            invalidatePagePropsCache(page.uuid);
          }
        } else {
          const nodePage = await ensureNodeEntity(
            logseqApi,
            names[0],
            schema,
            nodeTag,
            false,
            shouldAbort,
            writer
          );
          const nodeId = getEntityId(nodePage);
          if (nodeId !== undefined) {
            await setPropertySafe(
              logseqApi,
              page.uuid,
              metaDef.key,
              nodeId,
              { entityId: true },
              shouldAbort,
              writer
            );
            invalidatePagePropsCache(page.uuid);
          }
        }
      } else {
        let val = Array.isArray(rawValue) ? rawValue.join(", ") : rawValue;
        if (field === "year") {
          const parsedYear = parseYearValue(val, metaDef);
          if (parsedYear === null) {
            if (String(val == null ? "" : val).trim()) {
              stats.warnings.push(
                `Skipped writing non-numeric year "${val}" to numeric property "${metaDef.name}" on "${book.title || desiredTitle}".`
              );
            }
            continue;
          }
          val = parsedYear;
        }
        await setPropertySafe(
          logseqApi,
          page.uuid,
          metaDef.key,
          val,
          undefined,
          shouldAbort,
          writer
        );
        invalidatePagePropsCache(page.uuid);
      }
    } else {
      const propName = String(
        settings[`${field}Property`] || DEFAULT_META_PROP_NAMES[field] || field
      ).trim();
      if (!propName) continue;
      const currentVal = readPropValue(existingProps, null, propName);
      if (currentVal !== undefined) continue;
      const val =
        field === "author" && Array.isArray(rawValue)
          ? rawValue
              .map((a) => sanitizeWikiLinkText(a))
              .filter(Boolean)
              .map((a) => `[[${a}]]`)
              .join(", ")
          : Array.isArray(rawValue)
            ? rawValue.join(", ")
            : rawValue;
      if (!val) continue;
      const targetUuid = await getMdPropTargetUuid();
      await setPropertySafe(logseqApi, targetUuid, propName, val, undefined, shouldAbort, writer);
      invalidatePagePropsCache(page.uuid);
    }
  }

  return { page, pageCreated, tagAdded, targetTitle: desiredTitle, disambiguated, pageCollision };
}

export async function ensureSectionBlock(
  logseqApi,
  page,
  tree,
  sectionHeading,
  isDbGraph,
  dryRun,
  shouldAbort,
  writer
) {
  const cleanHeading = String(sectionHeading || "").trim();
  if (!cleanHeading) return null;

  const targetNorm = formatter.normalizeHeadingText(cleanHeading);
  const topBlocks = [];
  for (const rawTop of tree || []) {
    const topBlock = await resolveBlockTuple(logseqApi, rawTop);
    if (!topBlock) continue;
    if (formatter.normalizeHeadingText(getBlockRawText(topBlock, isDbGraph)) === targetNorm) {
      return topBlock;
    }
    topBlocks.push(topBlock);
  }

  for (const topBlock of topBlocks) {
    for (const rawChild of Array.isArray(topBlock.children) ? topBlock.children : []) {
      const childBlock = await resolveBlockTuple(logseqApi, rawChild);
      if (!childBlock) continue;
      if (formatter.normalizeHeadingText(getBlockRawText(childBlock, isDbGraph)) === targetNorm) {
        return childBlock;
      }
    }
  }

  if (dryRun) return null;
  const textToInsert = isDbGraph ? cleanHeading.replace(/^#{1,6}\s+/, "").trim() : cleanHeading;
  if (!textToInsert) return null;
  assertNotAborted(shouldAbort);
  return writer
    ? writer.appendBlockInPage(page.uuid, textToInsert)
    : logseqApi.Editor.appendBlockInPage(page.uuid, textToInsert);
}

export async function ensureChapterBlock(
  logseqApi,
  page,
  sectionBlock,
  tree,
  locatorOrEntry,
  chapterCache,
  isDbGraph,
  dryRun,
  shouldAbort,
  writer
) {
  const cleanLocator = formatter.sanitizeImportedText(extractChapterHeading(locatorOrEntry));
  if (!cleanLocator) return null;
  const norm = formatter.normalizeHeadingText(cleanLocator);
  if (!norm) return null;
  if (chapterCache.has(norm)) return chapterCache.get(norm);

  const candidates = sectionBlock
    ? Array.isArray(sectionBlock.children)
      ? sectionBlock.children
      : []
    : Array.isArray(tree)
      ? tree
      : [];

  for (const rawChild of candidates) {
    const child = await resolveBlockTuple(logseqApi, rawChild);
    if (!child) continue;
    if (formatter.normalizeHeadingText(getBlockRawText(child, isDbGraph)) === norm) {
      chapterCache.set(norm, child);
      return child;
    }
  }

  if (dryRun) return null;
  assertNotAborted(shouldAbort);
  const created = sectionBlock
    ? writer
      ? await writer.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false })
      : await logseqApi.Editor.insertBlock(sectionBlock.uuid, cleanLocator, { sibling: false })
    : writer
      ? await writer.appendBlockInPage(page.uuid, cleanLocator)
      : await logseqApi.Editor.appendBlockInPage(page.uuid, cleanLocator);

  if (created) {
    if (sectionBlock) {
      if (!Array.isArray(sectionBlock.children)) sectionBlock.children = [];
      sectionBlock.children.push(created);
    } else if (Array.isArray(tree)) {
      tree.push(created);
    }
    chapterCache.set(norm, created);
  }
  return created || null;
}

export default {
  renderBookPageTitle,
  buildCandidateKeys,
  buildDisambiguationCandidates,
  isSameBookIdentity,
  planBatchBookTitles,
  extractTagNamesFromMdProp,
  extractAliasList,
  AUTHOR_SUFFIXES,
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
};
