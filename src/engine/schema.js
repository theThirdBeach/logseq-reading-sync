import { createGraphWriter } from "../graph-writer.js";
import {
  PROP_SYNC_ID,
  PROP_CONTENT_HASH,
  PROP_RENDERED_HASH,
  PROP_ROLE,
  DEFAULT_META_PROP_NAMES,
  ENTITY_KIND_LABELS,
  INLINE_PROP_RE,
  PULL_PROP_ATTRS,
  stripLeadingColon,
  toEdnKeyword,
  toCamelCase,
  getEntityId,
  getEntityUuid,
  getEntityIdent,
  getEntityTitle,
  isAbortError,
  assertNotAborted,
  getPluginId
} from "./constants.js";

export function normalizeSchemaEntity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { ...raw };
  if (out.id == null && out["db/id"] != null) out.id = out["db/id"];
  if (out.uuid == null && out["block/uuid"] != null) out.uuid = out["block/uuid"];
  if (out.ident == null && out["db/ident"] != null) {
    out.ident = stripLeadingColon(out["db/ident"]);
  } else if (typeof out.ident === "string") {
    out.ident = stripLeadingColon(out.ident);
  }
  if (out.title == null && out["block/title"] != null) out.title = out["block/title"];
  if (out.name == null && out["block/name"] != null) out.name = out["block/name"];
  return out;
}

export function extractPropString(val, depth = 0) {
  if (val === undefined || val === null || depth > 5) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    return val
      .map((item) => extractPropString(item, depth + 1))
      .filter((s) => s !== "")
      .join(", ");
  }
  if (typeof val === "object") {
    if (val.title !== undefined && val.title !== null) {
      return extractPropString(val.title, depth + 1);
    }
    if (val["block/title"] !== undefined && val["block/title"] !== null) {
      return extractPropString(val["block/title"], depth + 1);
    }
    if (val.content !== undefined && val.content !== null) {
      return extractPropString(val.content, depth + 1);
    }
    return "";
  }
  return "";
}

export function extractKeywordIdent(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "string") return stripLeadingColon(val).toLowerCase();
  if (typeof val === "object") {
    const inner =
      val["db/ident"] !== undefined
        ? val["db/ident"]
        : val.ident !== undefined
          ? val.ident
          : val.title !== undefined
            ? val.title
            : val["block/title"];
    if (inner !== undefined && inner !== null) {
      return stripLeadingColon(String(inner)).toLowerCase();
    }
  }
  return "";
}

export function isDbRefProperty(prop) {
  if (!prop || typeof prop !== "object") return false;
  const nested = prop.properties && typeof prop.properties === "object" ? prop.properties : {};
  const vt = extractKeywordIdent(
    prop["db/valueType"] !== undefined
      ? prop["db/valueType"]
      : nested["db/valueType"] !== undefined
        ? nested["db/valueType"]
        : prop.valueType
  );
  if (vt === "db.type/ref") return true;

  const propType = extractKeywordIdent(
    prop["logseq.property/type"] !== undefined
      ? prop["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (propType === "default" && (!vt || vt === "db.type/ref")) return true;
  return false;
}

export function isNodeProperty(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return false;
  const nested =
    propEntity.properties && typeof propEntity.properties === "object"
      ? propEntity.properties
      : {};

  const explicitPropType = extractKeywordIdent(
    propEntity["logseq.property/type"] !== undefined
      ? propEntity["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (explicitPropType) {
    return explicitPropType === "node" || explicitPropType.endsWith("/node");
  }

  const fallbackType = extractKeywordIdent(propEntity.type);
  if (!fallbackType || ENTITY_KIND_LABELS.has(fallbackType)) {
    return false;
  }
  return fallbackType === "node" || fallbackType.endsWith("/node");
}

export function isManyCardinality(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return false;
  const nested =
    propEntity.properties && typeof propEntity.properties === "object"
      ? propEntity.properties
      : {};
  const rawCard =
    propEntity["db/cardinality"] !== undefined
      ? propEntity["db/cardinality"]
      : nested["db/cardinality"] !== undefined
        ? nested["db/cardinality"]
        : propEntity["logseq.property/cardinality"] !== undefined
          ? propEntity["logseq.property/cardinality"]
          : nested["logseq.property/cardinality"] !== undefined
            ? nested["logseq.property/cardinality"]
            : propEntity.cardinality;
  const card = extractKeywordIdent(rawCard);
  return card === "many" || card.endsWith("/many");
}

export function getPropertyKey(propEntity, fallbackName) {
  const ident = getEntityIdent(propEntity);
  if (ident) return ident;
  if (propEntity && propEntity.name) return stripLeadingColon(propEntity.name);
  const title = getEntityTitle(propEntity);
  if (title) return title;
  return fallbackName;
}

export function matchEntityScore(item, targetLower, mode, preferPluginId) {
  if (!item || typeof item !== "object") return null;
  const ident = getEntityIdent(item).toLowerCase();
  const identSuffix = ident.includes("/") ? ident.split("/").pop() : ident;
  const title = getEntityTitle(item).toLowerCase();
  const name = String(item.name || item["block/name"] || "").trim().toLowerCase();
  const orig = String(item.originalName || "").trim().toLowerCase();

  const exactMatch =
    ident === targetLower ||
    title === targetLower ||
    name === targetLower ||
    orig === targetLower;
  const suffixMatch = identSuffix === targetLower;

  if (!exactMatch && !suffixMatch) return null;

  let tier = 99;
  if (mode === "tag") {
    if (ident.startsWith("user.class/")) tier = 1;
    else if (ident.startsWith("logseq.class/")) tier = 2;
    else tier = 3;
  } else if (preferPluginId) {
    const preferredPrefix = `plugin.property.${String(preferPluginId).toLowerCase()}/`;
    if (ident.startsWith(preferredPrefix)) tier = 1;
    else if (ident === targetLower) tier = 2;
    else if (ident.startsWith("logseq.property")) tier = 3;
    else if (ident.startsWith("user.property/")) tier = 4;
    else tier = 5;
  } else {
    if (ident.startsWith("user.property/") || ident.startsWith("user.class/")) tier = 1;
    else if (ident.startsWith("logseq.property") || ident.startsWith("logseq.class/")) tier = 2;
    else if (ident.startsWith("plugin.property.")) tier = 3;
    else tier = 4;
  }

  return { tier, exactPenalty: exactMatch ? 0 : 1 };
}

export function findBestByRank(entities, targetName, mode, preferPluginId) {
  const target = stripLeadingColon(targetName).toLowerCase();
  if (!target || !Array.isArray(entities)) return null;

  let bestItem = null;
  let bestScore = null;

  for (const item of entities) {
    const score = matchEntityScore(item, target, mode, preferPluginId);
    if (!score) continue;
    if (
      !bestScore ||
      score.tier < bestScore.tier ||
      (score.tier === bestScore.tier && score.exactPenalty < bestScore.exactPenalty)
    ) {
      bestScore = score;
      bestItem = item;
    }
  }
  return bestItem;
}

export function findBestProperty(props, targetName, preferPluginId) {
  return findBestByRank(props, targetName, "property", preferPluginId);
}

export function findBestTag(tags, targetName) {
  return findBestByRank(tags, targetName, "tag", null);
}

export function findByName(entities, targetName) {
  return findBestByRank(entities, targetName, "default", null);
}

export function buildCandidateKeys(propEntity, fallbackName) {
  const keys = [];
  const seen = new Set();
  const pushKey = (raw) => {
    if (!raw) return;
    const str = String(raw).trim();
    const stripped = stripLeadingColon(str);
    const camel = toCamelCase(stripped);
    for (const variant of [
      str,
      stripped,
      stripped ? `:${stripped}` : "",
      stripped.toLowerCase(),
      camel
    ]) {
      if (variant && !seen.has(variant)) {
        seen.add(variant);
        keys.push(variant);
      }
    }
  };

  if (propEntity) {
    if (typeof propEntity === "string") {
      pushKey(propEntity);
    } else {
      pushKey(propEntity.ident);
      pushKey(propEntity["db/ident"]);
      pushKey(propEntity.name);
      pushKey(propEntity.title);
      pushKey(propEntity["block/title"]);
    }
  }
  pushKey(fallbackName);
  return keys;
}

export function hasNonEmptyPropValue(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

export function readPropValue(props, propEntity, fallbackName) {
  if (!props || typeof props !== "object") return undefined;
  const keys = buildCandidateKeys(propEntity, fallbackName);
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(props, k) && hasNonEmptyPropValue(props[k])) {
      return props[k];
    }
  }
  return undefined;
}

export function isTruthyPropValue(val) {
  if (val === undefined || val === null) return false;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const str = extractPropString(val).toLowerCase();
  if (!str) return false;
  if (str === "false" || str === "0" || str === "no") return false;
  return str === "true" || str === "1" || str === "yes";
}

export function parseInlineProperties(text) {
  const props = Object.create(null);
  if (!text) return props;
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(INLINE_PROP_RE);
    if (m) {
      const key = m[1].trim();
      const val = m[2].trim();
      props[key] = val;
      props[key.toLowerCase()] = val;
    }
  }
  return props;
}

export function mergeNonEmptyProps(...sources) {
  const out = Object.create(null);
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const [k, v] of Object.entries(src)) {
      if (hasNonEmptyPropValue(v)) {
        out[k] = v;
      }
    }
  }
  return out;
}

export function getBlockPropsMerged(block) {
  const fromTextValues =
    block && block.propertiesTextValues && typeof block.propertiesTextValues === "object"
      ? block.propertiesTextValues
      : null;
  const fromObj =
    block && block.properties && typeof block.properties === "object" ? block.properties : null;
  const fromText = parseInlineProperties(
    block && (block.content || block.title || block["block/title"] || "")
  );
  return mergeNonEmptyProps(fromText, fromTextValues, fromObj);
}

export function getBlockRawText(block, isDbGraph) {
  if (!block) return "";
  if (isDbGraph) {
    if (typeof block.title === "string" && block.title.length > 0) return block.title;
    if (typeof block["block/title"] === "string" && block["block/title"].length > 0) {
      return block["block/title"];
    }
    if (typeof block.content === "string" && block.content.length > 0) return block.content;
    if (typeof block["block/content"] === "string" && block["block/content"].length > 0) {
      return block["block/content"];
    }
    return "";
  }
  if (typeof block.content === "string" && block.content.length > 0) return block.content;
  if (typeof block.title === "string" && block.title.length > 0) return block.title;
  if (typeof block["block/title"] === "string") return block["block/title"];
  return "";
}

export function parseColorTagMap(raw) {
  const map = Object.create(null);
  if (!raw || typeof raw !== "string") return map;
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const color = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const tag = trimmed.slice(eqIdx + 1).trim().replace(/^#+/, "").trim();
    if (color && tag) {
      map[color] = tag;
    }
  }
  return map;
}

export async function queryAllDbProperties(logseqApi) {
  if (typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?p [${PULL_PROP_ATTRS}]) :where [?p :block/tags :logseq.class/Property]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query);
      if (Array.isArray(res) && res.length > 0) {
        const normalized = res
          .map((row) => normalizeSchemaEntity(Array.isArray(row) ? row[0] : row))
          .filter(Boolean);
        if (normalized.length > 0) {
          return normalized;
        }
      }
    } catch (_) {
      // Fallback to Editor.getAllProperties()
    }
  }
  if (typeof logseqApi?.Editor?.getAllProperties === "function") {
    try {
      const all = (await logseqApi.Editor.getAllProperties()) || [];
      return all.map(normalizeSchemaEntity).filter(Boolean);
    } catch (_) {
      return [];
    }
  }
  return [];
}

export async function queryPropertyByIdent(logseqApi, ident) {
  const kw = toEdnKeyword(ident);
  if (kw && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?p [${PULL_PROP_ATTRS}]) :where [?p :db/ident ${kw}]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query);
      if (Array.isArray(res) && res.length > 0 && res[0] && res[0][0]) {
        return normalizeSchemaEntity(res[0][0]);
      }
    } catch (_) {
      // Fall through to getProperty
    }
  }
  if (typeof logseqApi?.Editor?.getProperty === "function") {
    const key = stripLeadingColon(ident);
    try {
      const found = await logseqApi.Editor.getProperty(key);
      if (found) return normalizeSchemaEntity(found);
    } catch (_) {
      return null;
    }
  }
  return null;
}

export async function resolveUpsertedProperty(
  logseqApi,
  name,
  upsertResult,
  schema,
  preferPluginId
) {
  const returnedObj =
    upsertResult && typeof upsertResult === "object"
      ? normalizeSchemaEntity(upsertResult)
      : null;
  const returnedId = returnedObj
    ? getEntityId(returnedObj)
    : typeof upsertResult === "number" ||
        (typeof upsertResult === "string" && upsertResult.trim() !== "")
      ? upsertResult
      : undefined;
  const returnedUuid = returnedObj ? getEntityUuid(returnedObj) : undefined;

  const findMatch = (list) => {
    if (!Array.isArray(list) || list.length === 0) return null;
    if (returnedId !== undefined || returnedUuid !== undefined) {
      const byId = list.find((p) => {
        const pid = getEntityId(p);
        const puuid = getEntityUuid(p);
        return (
          (returnedId !== undefined && pid !== undefined && String(pid) === String(returnedId)) ||
          (returnedId !== undefined &&
            puuid !== undefined &&
            String(puuid) === String(returnedId)) ||
          (returnedUuid !== undefined &&
            puuid !== undefined &&
            String(puuid) === String(returnedUuid))
        );
      });
      if (byId) return byId;
    }
    return findBestProperty(list, name, preferPluginId);
  };

  const refreshed = await queryAllDbProperties(logseqApi);
  if (refreshed.length > 0) {
    schema.properties = refreshed;
  }
  let found = findMatch(schema.properties);

  if (!found && typeof logseqApi?.Editor?.getAllProperties === "function") {
    try {
      const all = ((await logseqApi.Editor.getAllProperties()) || [])
        .map(normalizeSchemaEntity)
        .filter(Boolean);
      if (all.length > 0) {
        const matchFromAll = findMatch(all);
        if (matchFromAll) {
          found = matchFromAll;
          schema.properties.push(matchFromAll);
        }
      }
    } catch (_) {
      // Non-fatal
    }
  }

  if (!found) {
    const fallbackIdent = `plugin.property.${schema.pluginId}/${name}`;
    found =
      (await queryPropertyByIdent(logseqApi, fallbackIdent)) ||
      (await queryPropertyByIdent(logseqApi, name));
    if (found) schema.properties.push(found);
  }

  if (!found && returnedObj) {
    found = returnedObj;
    schema.properties.push(found);
  }

  return found || null;
}

export function makeTrackingDescriptor(propEntity, fallbackName, pluginId, isDbGraph) {
  if (propEntity) {
    return {
      name: fallbackName,
      ident: getEntityIdent(propEntity) || getEntityTitle(propEntity) || fallbackName,
      isRef: isDbRefProperty(propEntity),
      hasEntity: true
    };
  }
  return {
    name: fallbackName,
    ident: isDbGraph ? `plugin.property.${pluginId}/${fallbackName}` : fallbackName,
    isRef: false,
    hasEntity: false
  };
}

export function getPropertyType(propEntity) {
  if (!propEntity || typeof propEntity !== "object") return "";
  const nested =
    propEntity.properties && typeof propEntity.properties === "object"
      ? propEntity.properties
      : {};
  const explicit = extractKeywordIdent(
    propEntity["logseq.property/type"] !== undefined
      ? propEntity["logseq.property/type"]
      : nested["logseq.property/type"]
  );
  if (explicit) return explicit.includes("/") ? explicit.split("/").pop() : explicit;
  const fallback = extractKeywordIdent(propEntity.type);
  if (!fallback || ENTITY_KIND_LABELS.has(fallback)) return "";
  return fallback.includes("/") ? fallback.split("/").pop() : fallback;
}

export function parseYearValue(rawValue, metaDef) {
  const valueType = extractKeywordIdent(metaDef && metaDef.entity && metaDef.entity["db/valueType"]);
  const isNumber =
    Boolean(metaDef) &&
    (metaDef.type === "number" ||
      valueType === "db.type/number" ||
      valueType === "db.type/long");
  if (!isNumber) return rawValue;
  const str = String(rawValue == null ? "" : rawValue).trim();
  if (!str) return null;
  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : null;
}

export function makeMetaDescriptor(propEntity, name) {
  if (!propEntity) return null;
  return {
    name,
    entity: propEntity,
    key: getPropertyKey(propEntity, name),
    ident: getEntityIdent(propEntity) || getPropertyKey(propEntity, name),
    type: getPropertyType(propEntity),
    isRef: isDbRefProperty(propEntity),
    isNode: isNodeProperty(propEntity),
    isMany: isManyCardinality(propEntity)
  };
}

export async function entityHasTag(logseqApi, entity, tagEntity, isDbGraph, skipQuery = false) {
  if (!entity || !tagEntity) return false;
  const tagId = getEntityId(tagEntity);
  const tagUuid = getEntityUuid(tagEntity);
  const tagIdent = getEntityIdent(tagEntity).toLowerCase();
  const tagTitle = getEntityTitle(tagEntity).toLowerCase();

  const matchesTagRef = (ref) => {
    if (ref === undefined || ref === null) return false;
    if (typeof ref === "string") {
      const lower = stripLeadingColon(ref).toLowerCase();
      return (
        (tagUuid && ref === tagUuid) ||
        (tagIdent && lower === tagIdent) ||
        (tagTitle && lower === tagTitle)
      );
    }
    if (typeof ref === "number") {
      return tagId !== undefined && ref === tagId;
    }
    if (typeof ref === "object") {
      const rId = getEntityId(ref);
      const rUuid = getEntityUuid(ref);
      const rIdent = getEntityIdent(ref).toLowerCase();
      const rTitle = getEntityTitle(ref).toLowerCase();
      return (
        (tagId !== undefined && rId === tagId) ||
        (tagUuid && rUuid === tagUuid) ||
        (tagIdent && rIdent === tagIdent) ||
        (tagTitle && rTitle === tagTitle)
      );
    }
    return false;
  };

  const inlineTags = []
    .concat(Array.isArray(entity.tags) ? entity.tags : [])
    .concat(Array.isArray(entity["block/tags"]) ? entity["block/tags"] : []);
  if (inlineTags.some(matchesTagRef)) {
    return true;
  }

  if (skipQuery) {
    return false;
  }

  const entityId = getEntityId(entity);
  if (isDbGraph && entityId !== undefined && typeof logseqApi?.DB?.datascriptQuery === "function") {
    const query = `[:find (pull ?t [:db/id :db/ident :block/uuid :block/title]) :in $ ?p :where [?p :block/tags ?t]]`;
    try {
      const res = await logseqApi.DB.datascriptQuery(query, entityId);
      if (Array.isArray(res)) {
        for (const row of res) {
          if (row && matchesTagRef(row[0])) return true;
        }
      }
    } catch (_) {
      // Ignore query error and fall back to inline check result
    }
  }
  return false;
}

export async function addBlockTagIfMissing(
  logseqApi,
  entity,
  tagEntity,
  isDbGraph,
  shouldAbort,
  writer,
  skipQuery = false
) {
  if (!entity || !tagEntity || typeof logseqApi?.Editor?.addBlockTag !== "function") return false;
  const entityUuid = getEntityUuid(entity);
  const tagId = getEntityUuid(tagEntity) || getEntityId(tagEntity);
  if (!entityUuid || tagId === undefined) return false;
  if (await entityHasTag(logseqApi, entity, tagEntity, isDbGraph, skipQuery)) return false;
  assertNotAborted(shouldAbort);
  if (writer) {
    await writer.addBlockTag(entityUuid, tagId);
  } else {
    await logseqApi.Editor.addBlockTag(entityUuid, tagId);
  }
  return true;
}

export async function setPropertySafe(
  logseqApi,
  blockId,
  key,
  value,
  options,
  shouldAbort,
  writer
) {
  if (typeof logseqApi?.Editor?.upsertBlockProperty !== "function") return;
  assertNotAborted(shouldAbort);
  if (writer) {
    await writer.upsertBlockProperty(blockId, key, value, options);
  } else {
    await logseqApi.Editor.upsertBlockProperty(blockId, key, value, options);
  }
}

export function detectTemplateTagCollision(settings, schema) {
  if (!schema || !schema.isDbGraph) return null;
  const s = settings && typeof settings === "object" ? settings : {};
  const rawTemplate = String(s.bookPageTitleTemplate || "{{title}}").trim() || "{{title}}";
  const collisionPolicy =
    String(s.pageTitleCollisionPolicy || "disambiguate").trim() || "disambiguate";

  let staticParents = [];
  if (rawTemplate.includes("/")) {
    const parentParts = rawTemplate.split("/").slice(0, -1);
    staticParents = parentParts
      .map((seg) => seg.trim())
      .filter((seg) => Boolean(seg) && !seg.includes("{{"));
  } else if (collisionPolicy === "namespace") {
    staticParents = ["Books"];
  }

  if (staticParents.length === 0) return null;

  const desiredBookTag = String(s.bookTag || "Book")
    .trim()
    .replace(/^#+/, "")
    .trim();
  const suffix = String(s.collisionSuffix || "Book").trim() || "Book";
  const suggestedTemplate = `{{title}} (${suffix})`;
  const tags = Array.isArray(schema.tags) ? schema.tags : [];

  for (const seg of staticParents) {
    const matchesBookTag =
      Boolean(desiredBookTag) && seg.toLowerCase() === desiredBookTag.toLowerCase();
    const matchesExistingTag = Boolean(findBestTag(tags, seg));
    if (matchesBookTag || matchesExistingTag) {
      return {
        parentSegment: seg,
        template: rawTemplate,
        suggestedTemplate
      };
    }
  }

  return null;
}

async function resolveCreatedColorTag(logseqApi, writer, tagName, createdTag, schema) {
  const returnedObj =
    createdTag && typeof createdTag === "object" ? normalizeSchemaEntity(createdTag) : null;
  const returnedId = returnedObj
    ? getEntityId(returnedObj)
    : typeof createdTag === "number" ||
        (typeof createdTag === "string" && createdTag.trim() !== "")
      ? createdTag
      : undefined;
  const returnedUuid = returnedObj ? getEntityUuid(returnedObj) : undefined;

  if (
    returnedObj &&
    (getEntityUuid(returnedObj) || getEntityId(returnedObj) !== undefined) &&
    findBestTag([returnedObj], tagName)
  ) {
    schema.tags.push(returnedObj);
    return returnedObj;
  }

  if (typeof logseqApi?.Editor?.getAllTags === "function") {
    try {
      const rawTags = writer
        ? (await writer.getAllTags()) || []
        : (await logseqApi.Editor.getAllTags()) || [];
      const refreshed = rawTags.map(normalizeSchemaEntity).filter(Boolean);
      if (refreshed.length > 0) {
        schema.tags = refreshed;
      }
      if (returnedId !== undefined || returnedUuid !== undefined) {
        const byId = schema.tags.find((t) => {
          const tid = getEntityId(t);
          const tuuid = getEntityUuid(t);
          return (
            (returnedId !== undefined && tid !== undefined && String(tid) === String(returnedId)) ||
            (returnedId !== undefined &&
              tuuid !== undefined &&
              String(tuuid) === String(returnedId)) ||
            (returnedUuid !== undefined &&
              tuuid !== undefined &&
              String(tuuid) === String(returnedUuid))
          );
        });
        if (byId) return byId;
      }
      const byName = findBestTag(schema.tags, tagName);
      if (byName) return byName;
    } catch (_) {
      // Fall through to hydrating minimal createdTag info
    }
  }

  if (returnedObj && (getEntityUuid(returnedObj) || getEntityId(returnedObj) !== undefined)) {
    const hydrated = {
      ...returnedObj,
      title: returnedObj.title || tagName
    };
    schema.tags.push(hydrated);
    return hydrated;
  }

  if (typeof createdTag === "number") {
    const hydrated = { id: createdTag, "db/id": createdTag, title: tagName };
    schema.tags.push(hydrated);
    return hydrated;
  }

  if (typeof createdTag === "string" && createdTag.trim() !== "") {
    const trimmed = createdTag.trim();
    const hydrated = { uuid: trimmed, "block/uuid": trimmed, title: tagName };
    schema.tags.push(hydrated);
    return hydrated;
  }

  return null;
}

export async function ensureMissingColorTags(logseqApi, writer, schema, settings, shouldAbort) {
  if (
    !schema ||
    !schema.isDbGraph ||
    !settings ||
    settings.createMissingColorTags !== true ||
    !Array.isArray(schema.missingColorTags) ||
    schema.missingColorTags.length === 0 ||
    typeof logseqApi?.Editor?.createTag !== "function"
  ) {
    return;
  }

  const effectiveWriter = writer || createGraphWriter(logseqApi, true);
  const missingCopy = [...schema.missingColorTags];
  for (const tagName of missingCopy) {
    if (findBestTag(schema.tags, tagName)) {
      schema.missingColorTags = schema.missingColorTags.filter(
        (t) => String(t).toLowerCase() !== String(tagName).toLowerCase()
      );
      continue;
    }
    assertNotAborted(shouldAbort);
    const createdTag = await effectiveWriter.createTag(tagName);
    const resolved = await resolveCreatedColorTag(
      logseqApi,
      effectiveWriter,
      tagName,
      createdTag,
      schema
    );
    if (resolved) {
      schema.missingColorTags = schema.missingColorTags.filter(
        (t) => String(t).toLowerCase() !== String(tagName).toLowerCase()
      );
    }
  }
}

export async function resolveSchema(logseqApi, settings = {}, isDbGraph = false, opts = {}) {
  const dryRun = Boolean(opts && opts.dryRun);
  const shouldAbort =
    typeof (opts && opts.shouldAbort) === "function" ? opts.shouldAbort : () => false;
  const writer = (opts && opts.writer) || createGraphWriter(logseqApi, isDbGraph);
  const pluginId = getPluginId(logseqApi);
  const desiredBookTag = String(settings.bookTag || "Book").trim();
  const desiredQuoteTag = String(settings.quoteTag || "Quote").trim() || "Quote";
  const desiredLocationProp = String(settings.locationProperty || "Location").trim() || "Location";
  const desiredSourceProp = String(settings.sourceProperty || "Source").trim() || "Source";

  const schema = {
    isDbGraph: Boolean(isDbGraph),
    pluginId,
    tags: [],
    properties: [],
    bookTag: null,
    matchedBookTag: false,
    authorTag: null,
    quoteTag: null,
    quoteTagMatched: false,
    locationProp: null,
    locationMatched: false,
    sourceProp: null,
    sourceMatched: false,
    processedProp: null,
    missingColorTags: [],
    willCreateColorTags: [],
    templateTagCollision: null,
    trackingProps: {
      syncId: makeTrackingDescriptor(null, PROP_SYNC_ID, pluginId, false),
      contentHash: makeTrackingDescriptor(null, PROP_CONTENT_HASH, pluginId, false),
      renderedHash: makeTrackingDescriptor(null, PROP_RENDERED_HASH, pluginId, false),
      role: makeTrackingDescriptor(null, PROP_ROLE, pluginId, false)
    },
    metaProps: {},
    matchedMetadataProps: [],
    missingMetadataProps: []
  };

  if (!isDbGraph) {
    const processedName = String(settings.processedProperty || "").trim();
    if (processedName) {
      schema.processedProp = {
        name: processedName,
        entity: null,
        key: processedName,
        ident: processedName,
        type: "",
        isRef: false,
        isNode: false,
        isMany: false
      };
    }
    return schema;
  }

  if (typeof logseqApi?.Editor?.getAllTags === "function") {
    try {
      const rawTags = (await logseqApi.Editor.getAllTags()) || [];
      schema.tags = rawTags.map(normalizeSchemaEntity).filter(Boolean);
    } catch (_) {
      schema.tags = [];
    }
  }

  schema.properties = await queryAllDbProperties(logseqApi);

  // Tracking properties: scalar string on fresh graphs avoids ref-entity bloat;
  // re-reading after upsert captures actual :db/ident and :db/valueType.
  for (const [field, name] of [
    ["syncId", PROP_SYNC_ID],
    ["contentHash", PROP_CONTENT_HASH],
    ["renderedHash", PROP_RENDERED_HASH],
    ["role", PROP_ROLE]
  ]) {
    const fallbackIdent = `plugin.property.${pluginId}/${name}`;
    let existing = findBestProperty(schema.properties, name, pluginId);

    if (!existing) {
      existing = await queryPropertyByIdent(logseqApi, fallbackIdent);
      if (!existing) {
        existing = await queryPropertyByIdent(logseqApi, name);
      }
      if (existing) schema.properties.push(existing);
    }

    if (!existing && !dryRun && typeof logseqApi?.Editor?.upsertProperty === "function") {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(name, { type: "string", hide: true });
      existing = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, pluginId);
    }

    schema.trackingProps[field] = makeTrackingDescriptor(existing, name, pluginId, true);
  }

  // Resolve book tag by name (reuse existing tag, create only if missing and not dryRun)
  if (desiredBookTag) {
    let tag = findBestTag(schema.tags, desiredBookTag);
    schema.matchedBookTag = Boolean(tag);
    if (!tag && !dryRun && typeof logseqApi?.Editor?.createTag === "function") {
      assertNotAborted(shouldAbort);
      const createdTag = await writer.createTag(desiredBookTag);
      if (createdTag) {
        tag = normalizeSchemaEntity(createdTag);
        schema.tags.push(tag);
      }
    }
    schema.bookTag = tag || null;
  }

  // Optional Author tag reuse
  schema.authorTag = findBestTag(schema.tags, "Author") || null;

  // Metadata properties: never silently create unattached plugin.property.* attributes
  const propMappings = Object.entries(DEFAULT_META_PROP_NAMES).map(([field, fallback]) => [
    field,
    settings[`${field}Property`] || fallback
  ]);

  const allowCreateMissing = settings.createMissingMetadataProperties === true && !dryRun;

  for (const [field, rawName] of propMappings) {
    const name = String(rawName || "").trim();
    if (!name) continue;
    const isOptionalIsbn = field === "isbn" && !String(settings.isbnProperty || "").trim();
    let existing = findBestProperty(schema.properties, name, null);

    if (
      !existing &&
      allowCreateMissing &&
      !isOptionalIsbn &&
      typeof logseqApi?.Editor?.upsertProperty === "function"
    ) {
      assertNotAborted(shouldAbort);
      const upsertSchema =
        field === "author"
          ? { type: "node", cardinality: "many" }
          : field === "url"
            ? { type: "url" }
            : field === "year"
              ? { type: "number" }
              : { type: "default" };
      const upsertResult = await writer.upsertProperty(name, upsertSchema);
      existing = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, null);
      if (existing) {
        const propIdent = getEntityIdent(existing) || getEntityTitle(existing) || name;
        if (schema.bookTag && typeof logseqApi?.Editor?.addTagProperty === "function") {
          const tagId = getEntityUuid(schema.bookTag) || getEntityId(schema.bookTag);
          if (tagId !== undefined) {
            try {
              assertNotAborted(shouldAbort);
              await writer.addTagProperty(tagId, propIdent);
            } catch (attachErr) {
              if (isAbortError(attachErr)) throw attachErr;
              // Non-fatal if graph rejects attaching property
            }
          }
        }
      }
    }

    if (existing) {
      schema.matchedMetadataProps.push(name);
      schema.metaProps[field] = makeMetaDescriptor(existing, name);
    } else {
      if (!isOptionalIsbn) {
        schema.missingMetadataProps.push(name);
      }
      schema.metaProps[field] = null;
    }
  }

  // Optional Zettelkasten schema lookups (never create unprompted)
  schema.quoteTag =
    findBestTag(schema.tags, desiredQuoteTag) ||
    (desiredQuoteTag.toLowerCase() === "quote"
      ? findBestTag(schema.tags, "logseq.class/Quote-block")
      : null) ||
    null;
  schema.quoteTagMatched = Boolean(schema.quoteTag);

  const locEntity = findBestProperty(schema.properties, desiredLocationProp, null);
  schema.locationProp = makeMetaDescriptor(locEntity, desiredLocationProp);
  schema.locationMatched = Boolean(schema.locationProp && schema.locationProp.entity);

  const srcEntity = findBestProperty(schema.properties, desiredSourceProp, null);
  schema.sourceProp = makeMetaDescriptor(srcEntity, desiredSourceProp);
  schema.sourceMatched = Boolean(schema.sourceProp && schema.sourceProp.entity);

  const colorTagMap = parseColorTagMap(settings.colorTagMap || "");
  const seenMissingColor = new Set();
  for (const tagName of Object.values(colorTagMap)) {
    const clean = String(tagName || "").trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seenMissingColor.has(low)) continue;
    if (!findBestTag(schema.tags, clean)) {
      seenMissingColor.add(low);
      schema.missingColorTags.push(clean);
    }
  }

  if (!dryRun && settings.createMissingColorTags === true) {
    await ensureMissingColorTags(logseqApi, writer, schema, settings, shouldAbort);
  }
  schema.willCreateColorTags =
    settings.createMissingColorTags === true ? [...schema.missingColorTags] : [];

  const processedName = String(settings.processedProperty || "").trim();
  if (processedName) {
    let procEntity = findBestProperty(schema.properties, processedName, null);
    if (
      !procEntity &&
      allowCreateMissing &&
      typeof logseqApi?.Editor?.upsertProperty === "function"
    ) {
      assertNotAborted(shouldAbort);
      const upsertResult = await writer.upsertProperty(processedName, { type: "checkbox" });
      procEntity = await resolveUpsertedProperty(
        logseqApi,
        processedName,
        upsertResult,
        schema,
        null
      );
    }
    schema.processedProp = makeMetaDescriptor(procEntity, processedName);
    if (!schema.processedProp && !schema.missingMetadataProps.includes(processedName)) {
      schema.missingMetadataProps.push(processedName);
    }
  }

  schema.templateTagCollision = detectTemplateTagCollision(settings, schema);

  return schema;
}

export async function ensureWritableSchema(logseqApi, writer, schema, settings, shouldAbort) {
  if (!schema || !schema.isDbGraph) return schema;

  const s = settings || {};
  const effectiveWriter = writer || createGraphWriter(logseqApi, true);
  const pluginId = schema.pluginId || getPluginId(logseqApi);
  for (const [field, name] of [
    ["syncId", PROP_SYNC_ID],
    ["contentHash", PROP_CONTENT_HASH],
    ["renderedHash", PROP_RENDERED_HASH],
    ["role", PROP_ROLE]
  ]) {
    const desc = schema.trackingProps && schema.trackingProps[field];
    if (desc && desc.hasEntity) continue;
    if (typeof logseqApi?.Editor?.upsertProperty === "function") {
      assertNotAborted(shouldAbort);
      const upsertResult = await effectiveWriter.upsertProperty(name, {
        type: "string",
        hide: true
      });
      const created = await resolveUpsertedProperty(
        logseqApi,
        name,
        upsertResult,
        schema,
        pluginId
      );
      if (created) {
        schema.trackingProps[field] = makeTrackingDescriptor(created, name, pluginId, true);
      }
    }
  }

  const desiredBookTag = String(s.bookTag || "Book").trim();
  if (desiredBookTag && !schema.bookTag && typeof logseqApi?.Editor?.createTag === "function") {
    assertNotAborted(shouldAbort);
    const createdTag = await effectiveWriter.createTag(desiredBookTag);
    if (createdTag) {
      const normalized = normalizeSchemaEntity(createdTag);
      schema.tags.push(normalized);
      schema.bookTag = normalized;
    }
  }

  if (
    s.createMissingMetadataProperties === true &&
    typeof logseqApi?.Editor?.upsertProperty === "function"
  ) {
    const propMappings = Object.entries(DEFAULT_META_PROP_NAMES).map(([field, fallback]) => [
      field,
      s[`${field}Property`] || fallback
    ]);
    for (const [field, rawName] of propMappings) {
      const name = String(rawName || "").trim();
      if (!name) continue;
      const isOptionalIsbn = field === "isbn" && !String(s.isbnProperty || "").trim();
      if (isOptionalIsbn || schema.metaProps[field]) continue;
      assertNotAborted(shouldAbort);
      const upsertSchema =
        field === "author"
          ? { type: "node", cardinality: "many" }
          : field === "url"
            ? { type: "url" }
            : field === "year"
              ? { type: "number" }
              : { type: "default" };
      const upsertResult = await effectiveWriter.upsertProperty(name, upsertSchema);
      const created = await resolveUpsertedProperty(logseqApi, name, upsertResult, schema, null);
      if (created) {
        schema.metaProps[field] = makeMetaDescriptor(created, name);
        if (!schema.matchedMetadataProps.includes(name)) {
          schema.matchedMetadataProps.push(name);
        }
        schema.missingMetadataProps = schema.missingMetadataProps.filter((m) => m !== name);
        const propIdent = getEntityIdent(created) || getEntityTitle(created) || name;
        if (schema.bookTag && typeof logseqApi?.Editor?.addTagProperty === "function") {
          const tagId = getEntityUuid(schema.bookTag) || getEntityId(schema.bookTag);
          if (tagId !== undefined) {
            try {
              assertNotAborted(shouldAbort);
              await effectiveWriter.addTagProperty(tagId, propIdent);
            } catch (attachErr) {
              if (isAbortError(attachErr)) throw attachErr;
            }
          }
        }
      }
    }

    const processedName = String(s.processedProperty || "").trim();
    if (processedName && !schema.processedProp) {
      assertNotAborted(shouldAbort);
      const upsertResult = await effectiveWriter.upsertProperty(processedName, {
        type: "checkbox"
      });
      const created = await resolveUpsertedProperty(
        logseqApi,
        processedName,
        upsertResult,
        schema,
        null
      );
      if (created) {
        schema.processedProp = makeMetaDescriptor(created, processedName);
        schema.missingMetadataProps = schema.missingMetadataProps.filter(
          (m) => m !== processedName
        );
      }
    }
  }

  await ensureMissingColorTags(logseqApi, effectiveWriter, schema, s, shouldAbort);
  schema.willCreateColorTags =
    s.createMissingColorTags === true ? [...(schema.missingColorTags || [])] : [];
  schema.templateTagCollision = detectTemplateTagCollision(s, schema);

  return schema;
}

export default {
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
};
